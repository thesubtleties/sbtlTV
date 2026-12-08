/**
 * Desktop side of the setup format (the shared format and validator live in @sbtltv/core):
 * exporting, building and importing with this computer's AppSettings. Pure (type-only imports).
 */
import type { AppSettings } from './storage.js';
import { SETUP_SETTING_KEYS, isSetupSettingKey, validateSetupBody as validateShared, type SetupBody as SharedBody, type SetupPart, type SetupSettingKey, type SetupSettingValues, type SetupSource, type UserLists } from '@sbtltv/core';
export { SETUP_SETTING_KEYS, describeSetup, type SetupPart, type SetupPreview, type SetupSource, type UserLists } from '@sbtltv/core';

/** A setup as desktop reads it: the shared body, its settings typed as this app's settings. */
export type SetupBody = SharedBody<Partial<AppSettings>>;
// Compile time: every checked value fits the desktop setting of the same name (appearance and subtitles are only
// size-checked; getSettings normalises them), so the cast below hides no mismatch.
type Loose = 'appearance' | 'subtitles';
type Mismatch = { [K in Exclude<SetupSettingKey, Loose>]: SetupSettingValues[K] extends NonNullable<AppSettings[K]> ? never : K }[Exclude<SetupSettingKey, Loose>];
const settingsAgree: [Mismatch] extends [never] ? true : Mismatch = true; void settingsAgree;
export const validateSetupBody = (raw: unknown): SetupBody => validateShared(raw) as SetupBody;
const SECRET_STORED_KEYS = new Set(['encryptedTmdbApiKey', 'encryptedPosterDbApiKey', 'encryptedSubdlApiKey']);

export function settingsForExport(s: AppSettings): Partial<AppSettings> {
  const out: Record<string, unknown> = {};
  for (const k of SETUP_SETTING_KEYS) if (s[k] !== undefined) out[k] = s[k];
  return out as Partial<AppSettings>;
}

/** Stored settings an import leaves alone: everything that does not travel and is not a secret. */
export function keptOnImport<T extends Record<string, unknown>>(stored: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(stored)) if (!isSetupSettingKey(k) && !SECRET_STORED_KEYS.has(k)) out[k] = v;
  return out as Partial<T>;
}

const LIST_NAMES: Record<string, string> = { favorites: 'favorites', watchlist: 'watchlist', progress: 'watch progress' };

/**
 * Why this computer's own setup can't be exported, from validateSetupBody's
 * message: which source and what, in words (the stored data broke a rule a file
 * must follow, e.g. a source address that isn't http(s)).
 */
export function explainExportProblem(message: string, sources: { name: string }[]): string {
  const source = /^invalid: sources\[(\d+)\]\.(\w+)/.exec(message);
  if (source) {
    const name = sources[Number(source[1])]?.name ?? 'A source';
    const field = source[2];
    const why = field === 'url' ? 'its address has to start with http:// or https://'
      : field === 'epg_url' ? 'its guide address has to start with http:// or https://'
      : field === 'playlist' ? 'its playlist is too large'
      : 'one of its details is too long';
    return `${name} can't be exported: ${why}.`;
  }
  const setting = /^invalid: settings\.(\w+)/.exec(message);
  if (setting) return `A setting has a value sbtlTV can't export (${setting[1]}).`;
  const list = /^invalid: lists\.(\w+)/.exec(message);
  if (list) return `Your ${LIST_NAMES[list[1]] ?? list[1]} can't be exported: there are too many.`;
  return "Your setup can't be exported. Details are in the debug log.";
}

/**
 * The body of an export or a backup from this computer's setup: only the ticked
 * parts; passwords only with 'logins'. A file playlist still waiting to be
 * imported (pending) travels as that content, since its channels aren't stored yet.
 */
export function buildSetupBody(
  parts: SetupPart[],
  stored: { sources: SetupSource[]; settings: AppSettings },
  lists: UserLists,
  playlists: Record<string, string>,
  meta: { app: string; exportedAt: string; platform: string },
  pending: Record<string, string> = {},
): SetupBody {
  const { sources, settings } = stored;
  const body: SetupBody = { ...meta, includes: parts };
  if (parts.includes('sources')) {
    body.sources = sources.map((s) => {
      const playlist = pending[s.id] ?? playlists[s.id];
      return {
        id: s.id, name: s.name, type: s.type, url: s.url, enabled: s.enabled,
        ...(s.epg_url !== undefined && { epg_url: s.epg_url }),
        ...(s.auto_load_epg !== undefined && { auto_load_epg: s.auto_load_epg }),
        ...(s.username !== undefined && { username: s.username }),
        ...(parts.includes('logins') && s.password && { password: s.password }),
        ...(playlist !== undefined && { playlist }),
      };
    });
  }
  if (parts.includes('settings')) body.settings = settingsForExport(settings);
  if (parts.includes('apiKeys')) body.apiKeys = { ...(settings.tmdbApiKey && { tmdb: settings.tmdbApiKey }), ...(settings.posterDbApiKey && { posterDb: settings.posterDbApiKey }), ...(settings.subdlApiKey && { subdl: settings.subdlApiKey }) };
  const l: UserLists = {};
  if (parts.includes('favorites') && lists.favorites) l.favorites = lists.favorites;
  if (parts.includes('watchlist') && lists.watchlist) l.watchlist = lists.watchlist;
  if (parts.includes('progress') && lists.progress) l.progress = lists.progress;
  if (parts.includes('settings') && lists.lastCategory) l.lastCategory = lists.lastCategory;
  if (Object.keys(l).length) body.lists = l;
  return body;
}
