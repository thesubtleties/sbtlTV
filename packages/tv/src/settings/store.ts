// The TV's settings, sources and secrets (spec 2026-12-06 section 5). Plain settings in tv-settings.json; logins,
// provider addresses and API keys in secrets.bin, sealed by the vault (Android Keystore).
// Integrity: changes are saved one at a time, and a change becomes current only once both files are written (a failed
// save changes nothing). Secrets are written first; an Xtream login carries the server it was given for, so a crash
// between the two files can never pair a new password with the old address (the login is then simply not used).
import { isTvSettingKey, validateSetupBody, type Source } from '@sbtltv/core';
import type { ApiKeyKind, Secrets, SettingsStore, SourceChange, SourceInput, SourceSecrets, SourceSummary, StoreFiles, StoreSnapshot, TvSettingValues, TvSource, Vault } from './types';

export type * from './types';

/** The vault's code for a box that can never open again (no key, failed tag, damaged data). */
export const LOST = 'ERR_SECRET_LOST';

export class AddressNeedsPassword extends Error { constructor() { super('a new server address needs the password again'); } }

const ID = /^[A-Za-z0-9_-]{1,200}$/;
const empty = (): Secrets => ({ sources: {}, apiKeys: {} });
const isWebUrl = (u: string) => { try { const p = new URL(u).protocol; return p === 'http:' || p === 'https:'; } catch { return false; } };

/**
 * The same rules as a received setup (the shared validator), limited to the settings a TV keeps. The validator drops
 * a value it doesn't allow (a received setup still brings everything else); a local write refuses it instead.
 */
function checkSettings(values: TvSettingValues): void {
  for (const k of Object.keys(values)) if (!isTvSettingKey(k)) throw new Error(`invalid: settings.${k}`);
  const kept = validateSetupBody({ app: 'tv', exportedAt: '', platform: 'tv', includes: [], settings: values }).settings ?? {};
  for (const [k, v] of Object.entries(values)) if (v !== undefined && !(k in kept)) throw new Error(`invalid: settings.${k}`);
}

function checkInput(i: SourceInput): void {
  if (!i.name || i.name.length > 200) throw new Error('invalid: name');
  if (i.id !== undefined && !ID.test(i.id)) throw new Error('invalid: id');
  if (!isWebUrl(i.url)) throw new Error('invalid: url');
  if (i.epg_url !== undefined && i.epg_url !== '' && !isWebUrl(i.epg_url)) throw new Error('invalid: epg_url');
  if (i.type === 'xtream' && (!i.username || !i.password)) throw new Error('invalid: login');
}

export async function openSettingsStore(deps: { files: StoreFiles; vault: Vault; dir: string; newId: () => string }): Promise<SettingsStore> {
  const plainPath = `${deps.dir}/tv-settings.json`;
  const secretPath = `${deps.dir}/secrets.bin`;
  let cur: StoreSnapshot = { sources: [], secrets: empty(), settings: {} };
  let secretsLost = false;

  const plainText = await deps.files.read(plainPath);
  if (plainText) {
    try { const p = JSON.parse(plainText) as { sources?: TvSource[]; settings?: TvSettingValues }; cur.sources = p.sources ?? []; cur.settings = p.settings ?? {}; }
    catch { /* unreadable: start empty (writes are atomic and synced, so this is rare) */ }
  }
  const sealed = await deps.files.read(secretPath);
  // An empty file is a damaged one (a write cut short), never "no secrets"
  if (sealed !== null) {
    try { cur.secrets = { ...empty(), ...(JSON.parse(await deps.vault.open(sealed)) as Partial<Secrets>) }; }
    catch (e) {
      // Reset only on proven loss (the vault says so, or the file is damaged); anything else fails this open, and the
      // next open tries again with everything still in place
      const lost = sealed === '' || e instanceof SyntaxError || (e as { code?: unknown }).code === LOST;
      if (!lost) throw e;
      secretsLost = true; cur.secrets = empty(); await deps.vault.reset();
    }
  }
  const ids = new Set(cur.sources.map((s) => s.id));
  for (const id of Object.keys(cur.secrets.sources)) if (!ids.has(id)) delete cur.secrets.sources[id];
  // Logins saved before they carried their server: they belong to the address stored with them
  for (const s of cur.sources) { const sec = cur.secrets.sources[s.id]; if (s.type === 'xtream' && sec && sec.server === undefined && sec.password !== undefined) sec.server = s.server; }

  const listeners = new Set<() => void>();
  let queue: Promise<unknown> = Promise.resolve();
  async function write(next: StoreSnapshot): Promise<void> {
    await deps.files.writeAtomic(secretPath, await deps.vault.seal(JSON.stringify(next.secrets)));
    await deps.files.writeAtomic(plainPath, JSON.stringify({ version: 1, sources: next.sources, settings: next.settings }));
  }
  // A fresh box under the new key, so the next open doesn't count the old one as lost again
  if (secretsLost) await write(cur);

  const copy = (x: StoreSnapshot): StoreSnapshot => JSON.parse(JSON.stringify(x)) as StoreSnapshot;
  /** One change at a time: `change` builds the next state from the current one; it is current only once written. */
  function commit(change: (next: StoreSnapshot) => void): Promise<void> {
    const run = queue.then(async () => {
      const next = copy(cur);
      change(next);
      await write(next);
      cur = next;
      for (const f of [...listeners]) { try { f(); } catch { /* one listener can't stop the others */ } }
    });
    queue = run.catch(() => undefined);
    return run;
  }

  const find = (state: StoreSnapshot, id: string) => { const s = state.sources.find((x) => x.id === id); if (!s) throw new Error('no such source'); return s; };
  /** The login only with the server it was given for. */
  const loginFor = (s: TvSource, sec: SourceSecrets) => (s.type !== 'xtream' || sec.server === s.server ? sec : { epg_url: sec.epg_url });
  function toSource(s: TvSource): Source | null {
    const sec = loginFor(s, cur.secrets.sources[s.id] ?? {});
    const url = s.type === 'xtream' ? s.server : sec.url;
    if (!url) return null;
    return {
      id: s.id, name: s.name, type: s.type, url, enabled: s.enabled,
      ...(sec.username !== undefined && { username: sec.username }), ...(sec.password !== undefined && { password: sec.password }),
      ...(sec.epg_url !== undefined && { epg_url: sec.epg_url }), ...(s.auto_load_epg !== undefined && { auto_load_epg: s.auto_load_epg }),
    };
  }
  function put(state: StoreSnapshot, id: string, i: SourceInput): void {
    const rec: TvSource = { id, name: i.name, type: i.type, enabled: i.enabled ?? true, ...(i.auto_load_epg !== undefined && { auto_load_epg: i.auto_load_epg }), ...(i.type === 'xtream' && { server: i.url }) };
    const sec: SourceSecrets = i.type === 'xtream'
      ? { username: i.username, password: i.password, server: i.url, ...(i.epg_url && { epg_url: i.epg_url }) }
      : { url: i.url, ...(i.epg_url && { epg_url: i.epg_url }) };
    const at = state.sources.findIndex((x) => x.id === id);
    if (at >= 0) state.sources[at] = rec; else state.sources.push(rec);
    state.secrets.sources[id] = sec;
  }

  return {
    get secretsLost() { return secretsLost; },
    sources: () => cur.sources.map(toSource).filter((s): s is Source => s !== null),
    summaries: (): SourceSummary[] => cur.sources.map((s) => {
      const sec = loginFor(s, cur.secrets.sources[s.id] ?? {});
      return { id: s.id, name: s.name, type: s.type, enabled: s.enabled, server: s.server ?? null, hasLogin: s.type === 'xtream' ? !!sec.password : !!sec.url };
    }),
    apiKey: (k: ApiKeyKind) => cur.secrets.apiKeys[k],
    settings: () => ({ ...cur.settings }),
    async addSource(i) { checkInput(i); const id = i.id ?? deps.newId(); await commit((n) => put(n, id, i)); return id; },
    updateSource(id, change: SourceChange) {
      return commit((n) => {
        const old = find(n, id); const sec: SourceSecrets = loginFor(old, n.secrets.sources[id] ?? {});
        const oldUrl = (old.type === 'xtream' ? old.server : sec.url) ?? '';
        // A kept password must never go to a different server: a new Xtream address comes with its password
        if (old.type === 'xtream' && change.url !== undefined && change.url !== oldUrl && change.password === undefined) throw new AddressNeedsPassword();
        const next: SourceInput = {
          id, type: old.type, name: change.name ?? old.name, url: change.url ?? oldUrl, enabled: change.enabled ?? old.enabled,
          auto_load_epg: change.auto_load_epg ?? old.auto_load_epg, username: change.username ?? sec.username,
          password: change.password ?? sec.password, epg_url: change.epg_url ?? sec.epg_url,
        };
        checkInput(next); put(n, id, next);
      });
    },
    removeSource(id) { return commit((n) => { find(n, id); n.sources = n.sources.filter((s) => s.id !== id); delete n.secrets.sources[id]; }); },
    setApiKey(k, v) {
      if (v !== null && v.length > 500) return Promise.reject(new Error('invalid: key'));
      return commit((n) => { if (v === null || v === '') delete n.secrets.apiKeys[k]; else n.secrets.apiKeys[k] = v; });
    },
    async setSettings(values) { checkSettings(values); await commit((n) => { n.settings = { ...n.settings, ...values }; }); },
    update<T>(change: (draft: StoreSnapshot) => T) { let out!: T; return commit((n) => { out = change(n); }).then(() => out); },
    snapshot: (): StoreSnapshot => copy(cur),
    onChange(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
}
