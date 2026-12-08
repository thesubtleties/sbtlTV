// The TV's settings, sources and secrets (spec 2026-12-06 section 5). Plain settings in tv-settings.json; logins,
// provider addresses and API keys in secrets.bin, sealed by the vault (Android Keystore). Secrets are written first,
// so a crash in between leaves at most orphan secrets (pruned on open), never a record pointing at missing ones.
import { isTvSettingKey, validateSetupBody, type Source } from '@sbtltv/core';
import type { ApiKeyKind, Secrets, SettingsStore, SourceChange, SourceInput, SourceSecrets, SourceSummary, StoreFiles, StoreSnapshot, TvSettingValues, TvSource, Vault } from './types';

export type * from './types';

export class AddressNeedsPassword extends Error { constructor() { super('a new server address needs the password again'); } }

const ID = /^[A-Za-z0-9_-]{1,200}$/;
const empty = (): Secrets => ({ sources: {}, apiKeys: {} });
const isWebUrl = (u: string) => { try { const p = new URL(u).protocol; return p === 'http:' || p === 'https:'; } catch { return false; } };

/** The same rules as a received setup (the shared validator), limited to the settings a TV keeps. */
function checkSettings(values: TvSettingValues): void {
  for (const k of Object.keys(values)) if (!isTvSettingKey(k)) throw new Error(`invalid: settings.${k}`);
  validateSetupBody({ app: 'tv', exportedAt: '', platform: 'tv', includes: [], settings: values });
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
  let sources: TvSource[] = [];
  let settings: TvSettingValues = {};
  let secrets = empty();
  let secretsLost = false;

  const plainText = await deps.files.read(plainPath);
  if (plainText) {
    try { const p = JSON.parse(plainText) as { sources?: TvSource[]; settings?: TvSettingValues }; sources = p.sources ?? []; settings = p.settings ?? {}; }
    catch { /* unreadable: start empty (writes are atomic, so this is rare) */ }
  }
  const sealed = await deps.files.read(secretPath);
  if (sealed) {
    try { secrets = { ...empty(), ...(JSON.parse(await deps.vault.open(sealed)) as Partial<Secrets>) }; }
    catch { secretsLost = true; secrets = empty(); await deps.vault.reset(); }
  }
  const ids = new Set(sources.map((s) => s.id));
  for (const id of Object.keys(secrets.sources)) if (!ids.has(id)) delete secrets.sources[id];
  // A fresh box under the new key, so the next open doesn't count the old one as lost again
  if (secretsLost) await deps.files.writeAtomic(secretPath, await deps.vault.seal(JSON.stringify(secrets)));

  const listeners = new Set<() => void>();
  async function persist(): Promise<void> {
    await deps.files.writeAtomic(secretPath, await deps.vault.seal(JSON.stringify(secrets)));
    await deps.files.writeAtomic(plainPath, JSON.stringify({ version: 1, sources, settings }));
    for (const f of [...listeners]) { try { f(); } catch { /* one listener can't stop the others */ } }
  }

  const find = (id: string) => { const s = sources.find((x) => x.id === id); if (!s) throw new Error('no such source'); return s; };
  function toSource(s: TvSource): Source | null {
    const sec: SourceSecrets = secrets.sources[s.id] ?? {};
    const url = s.type === 'xtream' ? s.server : sec.url;
    if (!url) return null;
    return {
      id: s.id, name: s.name, type: s.type, url, enabled: s.enabled,
      ...(sec.username !== undefined && { username: sec.username }), ...(sec.password !== undefined && { password: sec.password }),
      ...(sec.epg_url !== undefined && { epg_url: sec.epg_url }), ...(s.auto_load_epg !== undefined && { auto_load_epg: s.auto_load_epg }),
    };
  }
  function put(id: string, i: SourceInput): void {
    const rec: TvSource = { id, name: i.name, type: i.type, enabled: i.enabled ?? true, ...(i.auto_load_epg !== undefined && { auto_load_epg: i.auto_load_epg }), ...(i.type === 'xtream' && { server: i.url }) };
    const sec: SourceSecrets = i.type === 'xtream'
      ? { username: i.username, password: i.password, ...(i.epg_url && { epg_url: i.epg_url }) }
      : { url: i.url, ...(i.epg_url && { epg_url: i.epg_url }) };
    const at = sources.findIndex((x) => x.id === id);
    if (at >= 0) sources[at] = rec; else sources.push(rec);
    secrets.sources[id] = sec;
  }

  return {
    get secretsLost() { return secretsLost; },
    sources: () => sources.map(toSource).filter((s): s is Source => s !== null),
    summaries: (): SourceSummary[] => sources.map((s) => ({
      id: s.id, name: s.name, type: s.type, enabled: s.enabled, server: s.server ?? null,
      hasLogin: s.type === 'xtream' ? !!secrets.sources[s.id]?.password : !!secrets.sources[s.id]?.url,
    })),
    apiKey: (k: ApiKeyKind) => secrets.apiKeys[k],
    settings: () => ({ ...settings }),
    async addSource(i) { checkInput(i); const id = i.id ?? deps.newId(); put(id, i); await persist(); return id; },
    async updateSource(id, change: SourceChange) {
      const cur = find(id); const sec: SourceSecrets = secrets.sources[id] ?? {};
      const curUrl = (cur.type === 'xtream' ? cur.server : sec.url) ?? '';
      // A kept password must never go to a different server: a new Xtream address comes with its password
      if (cur.type === 'xtream' && change.url !== undefined && change.url !== curUrl && change.password === undefined) throw new AddressNeedsPassword();
      const next: SourceInput = {
        id, type: cur.type, name: change.name ?? cur.name, url: change.url ?? curUrl, enabled: change.enabled ?? cur.enabled,
        auto_load_epg: change.auto_load_epg ?? cur.auto_load_epg, username: change.username ?? sec.username,
        password: change.password ?? sec.password, epg_url: change.epg_url ?? sec.epg_url,
      };
      checkInput(next); put(id, next); await persist();
    },
    async removeSource(id) { find(id); sources = sources.filter((s) => s.id !== id); delete secrets.sources[id]; await persist(); },
    async setApiKey(k, v) {
      if (v === null || v === '') delete secrets.apiKeys[k];
      else { if (v.length > 500) throw new Error('invalid: key'); secrets.apiKeys[k] = v; }
      await persist();
    },
    async setSettings(values) { checkSettings(values); settings = { ...settings, ...values }; await persist(); },
    async replaceAll(next: StoreSnapshot) { sources = next.sources; secrets = next.secrets; settings = next.settings; await persist(); },
    snapshot: (): StoreSnapshot => JSON.parse(JSON.stringify({ sources, secrets, settings })) as StoreSnapshot,
    onChange(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
}
