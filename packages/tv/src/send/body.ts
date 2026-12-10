// The TV's setup as a desktop (or another TV) receives it: the picked parts only (spec 2026-12-06 section 8). As
// desktop: without "logins" an Xtream source travels without its username and password, and an M3U address goes as it
// is. Lists stay out (Sync carries them).
import { validateSetupBody, type SetupBody, type SetupPart, type SetupSource } from '@sbtltv/core';
import { TV_VERSION } from '../app-version';
import type { SettingsStore } from '../settings/types';

export type TvSendPart = 'sources' | 'logins' | 'apiKeys' | 'settings';
export type SetupSourceStore = Pick<SettingsStore, 'sources' | 'apiKey' | 'settings'>;

export function buildTvSetup(store: SetupSourceStore, parts: TvSendPart[], exportedAt: string): SetupBody {
  const includes: SetupPart[] = [];
  const body: Omit<SetupBody, 'includes'> = { app: TV_VERSION, exportedAt, platform: 'tv' };
  if (parts.includes('sources')) {
    const logins = parts.includes('logins');
    const sources: SetupSource[] = store.sources().map((s) => ({
      id: s.id, name: s.name, type: s.type, url: s.url,
      ...(logins && s.username !== undefined && { username: s.username }), ...(logins && s.password !== undefined && { password: s.password }),
      ...(s.epg_url !== undefined && { epg_url: s.epg_url }), ...(s.auto_load_epg !== undefined && { auto_load_epg: s.auto_load_epg }),
      enabled: s.enabled,
    }));
    if (sources.length) {
      body.sources = sources;
      includes.push('sources');
      if (sources.some((s) => s.password)) includes.push('logins');
    }
  }
  if (parts.includes('settings')) {
    const settings = store.settings();
    if (Object.keys(settings).length) { body.settings = settings; includes.push('settings'); }
  }
  if (parts.includes('apiKeys')) {
    const keys = Object.fromEntries((['tmdb', 'posterDb', 'subdl'] as const).map((k) => [k, store.apiKey(k)]).filter(([, v]) => v));
    if (Object.keys(keys).length) { body.apiKeys = keys; includes.push('apiKeys'); }
  }
  if (!includes.length) throw new Error('invalid: nothing picked');
  return validateSetupBody({ ...body, includes });
}
