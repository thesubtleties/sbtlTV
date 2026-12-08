// What a desktop "Send a setup" does on the TV (spec 2026-12-06 section 6). One plan drives both the preview and the
// apply, so what the person accepts is exactly what happens. Same merge rule as desktop: only what was sent changes.
import { DESKTOP_ONLY_SETTING_KEYS, TV_SETTING_KEYS, previewHost, type SetupBody, type SetupSettingValues, type TvSettingKey } from '@sbtltv/core';
import type { ApiKeyKind, SettingsStore, StoreSnapshot, TvSource } from './types';

export interface SourcePlan {
  name: string; type: 'xtream' | 'm3u' | 'epg'; host: string | null;
  action: 'add' | 'replace' | 'skip';
  login: 'included' | 'kept' | 'none' | 'needs-password';
  reason?: 'from-file';
}
export interface ReceivedPlan {
  sources: SourcePlan[]; apiKeys: string[]; settings: TvSettingKey[]; layoutIgnored: boolean;
  lists: { favorites: number; watchlist: number; progress: number };
}
const KEY_NAMES: Record<ApiKeyKind, string> = { tmdb: 'TMDB', posterDb: 'RatingPosterDB', subdl: 'SubDL' };
const KEY_KINDS = Object.keys(KEY_NAMES) as ApiKeyKind[];

/** Applies `body` to `next` (a draft the caller owns) and says what it did. */
function build(body: SetupBody, next: StoreSnapshot): ReceivedPlan {
  const sources: SourcePlan[] = [];
  for (const s of body.sources ?? []) {
    if (s.url.startsWith('imported:')) { sources.push({ name: s.name, type: s.type, host: null, action: 'skip', login: 'none', reason: 'from-file' }); continue; }
    const old = next.sources.find((x) => x.id === s.id);
    const rec: TvSource = { id: s.id, name: s.name, type: s.type, enabled: s.enabled, ...(s.auto_load_epg !== undefined && { auto_load_epg: s.auto_load_epg }), ...(s.type === 'xtream' && { server: s.url }) };
    let login: SourcePlan['login'] = 'none';
    if (s.type === 'xtream') {
      // A kept password only for the same server: never one stored for a different address
      const oldSec = next.secrets.sources[s.id];
      const sameServer = old?.type === 'xtream' && old.server === s.url && oldSec?.server === s.url;
      const password = s.password ?? (sameServer ? oldSec?.password : undefined);
      login = s.password ? 'included' : password ? 'kept' : 'needs-password';
      next.secrets.sources[s.id] = { server: s.url, ...(s.username !== undefined && { username: s.username }), ...(password !== undefined && { password }), ...(s.epg_url && { epg_url: s.epg_url }) };
    } else {
      next.secrets.sources[s.id] = { url: s.url, ...(s.epg_url && { epg_url: s.epg_url }) };
    }
    const at = next.sources.findIndex((x) => x.id === s.id);
    if (at >= 0) next.sources[at] = rec; else next.sources.push(rec);
    sources.push({ name: s.name, type: s.type, host: previewHost(s.url), action: old ? 'replace' : 'add', login });
  }
  const apiKeys: string[] = [];
  for (const k of KEY_KINDS) { const v = body.apiKeys?.[k]; if (v) { next.secrets.apiKeys[k] = v; apiKeys.push(KEY_NAMES[k]); } }
  const got = body.settings ?? {};
  const settings = TV_SETTING_KEYS.filter((k) => got[k] !== undefined);
  const put = <K extends TvSettingKey>(k: K, v: SetupSettingValues[K]) => { next.settings[k] = v; };
  for (const k of settings) put(k, got[k]!);
  return {
      sources, apiKeys, settings,
      layoutIgnored: DESKTOP_ONLY_SETTING_KEYS.some((k) => got[k] !== undefined),
      lists: { favorites: body.lists?.favorites?.length ?? 0, watchlist: body.lists?.watchlist?.length ?? 0, progress: body.lists?.progress?.length ?? 0 },
  };
}

/** What applying would do (a snapshot is the store's copy, so planning never touches the store). */
export const planReceived = (body: SetupBody, current: StoreSnapshot): ReceivedPlan => build(body, current);

/** Applies it in the store's save queue, on the state current at that moment. */
export const applyReceived = (store: SettingsStore, body: SetupBody): Promise<ReceivedPlan> => store.update((draft) => build(body, draft));

const TYPE: Record<SourcePlan['type'], string> = { xtream: 'Xtream', m3u: 'M3U', epg: 'Guide' };
export function previewLines(p: ReceivedPlan): string[] {
  const out: string[] = [];
  for (const s of p.sources) {
    if (s.action === 'skip') { out.push(`Skips ${s.name}: from a file, not on TV yet`); continue; }
    const login = s.login === 'included' ? ' with its login' : s.login === 'kept' ? ', keeps the saved login' : s.login === 'needs-password' ? ': needs its password' : '';
    out.push(`${s.action === 'add' ? 'Adds' : 'Replaces'} ${s.name} (${TYPE[s.type]}${s.host ? `, ${s.host}` : ''})${login}`);
  }
  if (p.apiKeys.length) out.push(`API keys: ${p.apiKeys.join(', ')}`);
  if (p.settings.length) out.push(`Settings: ${p.settings.length} received`);
  if (p.layoutIgnored) out.push("Desktop layout settings aren't used on TV");
  const l = p.lists;
  const lists = [l.favorites && `favorites (${l.favorites})`, l.watchlist && `watchlist (${l.watchlist})`, l.progress && `watch progress (${l.progress})`].filter(Boolean);
  if (lists.length) out.push(`Not on TV yet: ${lists.join(', ')}`);
  return out;
}
