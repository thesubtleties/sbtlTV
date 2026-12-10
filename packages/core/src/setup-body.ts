/**
 * What a setup holds, checked strictly before anything changes, and which settings travel between
 * computers (and to a TV). Shared by desktop and the TV app. Pure: no Node or app imports.
 */
export type SetupPart = 'sources' | 'logins' | 'settings' | 'apiKeys' | 'favorites' | 'watchlist' | 'progress';
const PARTS: readonly SetupPart[] = ['sources', 'logins', 'settings', 'apiKeys', 'favorites', 'watchlist', 'progress'];

export interface SetupSource {
  id: string; name: string; type: 'xtream' | 'm3u' | 'epg'; url: string;
  username?: string; password?: string; epg_url?: string; auto_load_epg?: boolean; enabled: boolean;
  /** File-based M3U only (url "imported:<name>"): the playlist rebuilt from its channels */
  playlist?: string;
}
export interface UserLists { favorites?: unknown[]; watchlist?: unknown[]; progress?: unknown[]; lastCategory?: string }
export interface SetupBody<S = SetupSettings> {
  app: string; exportedAt: string; platform: string; includes: SetupPart[];
  sources?: SetupSource[]; settings?: S; apiKeys?: { tmdb?: string; posterDb?: string; subdl?: string }; lists?: UserLists;
}
export interface SetupPreview {
  app: string; exportedAt: string; platform: string;
  sources: { name: string; type: string; withLogin: boolean; fromFile: boolean; host: string | null }[];
  settings: boolean;
  /** Which keys it carries, by product name (TMDB, RatingPosterDB, SubDL) */
  apiKeys: string[];
  favorites: number; watchlist: number; progress: number;
}

/**
 * Settings that are about the person, not the computer: these travel, with the values the checks below allow. Not
 * allowLanSources: it lowers the guard on what sources may reach, and a file from someone else must not be able to
 * turn that on. appearance and subtitles are only size-checked here; the app normalises them before use.
 */
export interface SetupSettingValues {
  theme: 'dark' | 'light'; lastSourceId: string; vodRefreshHours: number; epgRefreshHours: number;
  movieGenresEnabled: number[]; seriesGenresEnabled: number[]; rpdbBackdropsEnabled: boolean;
  channelSortOrder: 'alphabetical' | 'number' | 'provider'; categorySortOrder: 'alphabetical' | 'provider';
  categoryBarWidth: number; channelColumnWidth: number; guideOpacity: number;
  liveSourceOrder: string[]; vodSourceOrder: string[]; sportsMatchupEnabled: boolean; guideMorphEnabled: boolean;
  guideSearchHideAdult: boolean; autoplayNextEpisode: boolean;
  appearance: Record<string, unknown>; subtitles: Record<string, unknown>;
}
export type SetupSettingKey = keyof SetupSettingValues;
export type SetupSettings = Partial<SetupSettingValues>;

const MAX_SOURCES = 200;
const MAX_PLAYLIST = 64 * 1024 * 1024;
const MAX_LIST = 200_000;
const MAX_TEXT = 2000;

function fail(what: string): never { throw new Error(`invalid: ${what}`); }
function isObj(v: unknown): v is Record<string, unknown> { return !!v && typeof v === 'object' && !Array.isArray(v); }
function only(o: Record<string, unknown>, allowed: readonly string[], what: string) {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) fail(`${what}.${k}`);
}
function text(v: unknown, what: string, max = MAX_TEXT): string {
  if (typeof v !== 'string' || v.length > max) fail(what);
  return v;
}
function webUrl(v: unknown, what: string): string {
  const s = text(v, what);
  let u: URL;
  try { u = new URL(s); } catch { fail(what); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') fail(what);
  return s;
}

function validateSource(raw: unknown, i: number): SetupSource {
  const w = `sources[${i}]`;
  if (!isObj(raw)) fail(w);
  only(raw, ['id', 'name', 'type', 'url', 'username', 'password', 'epg_url', 'auto_load_epg', 'enabled', 'playlist'], w);
  const type = raw.type;
  if (type !== 'xtream' && type !== 'm3u' && type !== 'epg') fail(`${w}.type`);
  const id = text(raw.id, `${w}.id`, 200);
  if (!/^[A-Za-z0-9_-]+$/.test(id)) fail(`${w}.id`);
  const url = text(raw.url, `${w}.url`);
  const fromFile = type === 'm3u' && url.startsWith('imported:');
  if (!fromFile) webUrl(url, `${w}.url`);
  if (raw.playlist !== undefined && (!fromFile || typeof raw.playlist !== 'string' || raw.playlist.length > MAX_PLAYLIST)) fail(`${w}.playlist`);
  if (raw.epg_url !== undefined && raw.epg_url !== '') webUrl(raw.epg_url, `${w}.epg_url`);
  if (typeof raw.enabled !== 'boolean') fail(`${w}.enabled`);
  if (raw.auto_load_epg !== undefined && typeof raw.auto_load_epg !== 'boolean') fail(`${w}.auto_load_epg`);
  return {
    id, name: text(raw.name, `${w}.name`), type, url, enabled: raw.enabled,
    ...(raw.username !== undefined && { username: text(raw.username, `${w}.username`) }),
    ...(raw.password !== undefined && { password: text(raw.password, `${w}.password`) }),
    ...(raw.epg_url !== undefined && { epg_url: raw.epg_url as string }),
    ...(raw.auto_load_epg !== undefined && { auto_load_epg: raw.auto_load_epg as boolean }),
    ...(raw.playlist !== undefined && { playlist: raw.playlist as string }),
  };
}

// Each setting that travels, with the values the app can live with: a file from
// someone else must not be able to store a value the app breaks on at start.
type Check = (v: unknown) => boolean;
const oneOf = (...values: string[]): Check => (v) => typeof v === 'string' && values.includes(v);
const bool: Check = (v) => typeof v === 'boolean';
const num = (min: number, max: number): Check => (v) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const shortText: Check = (v) => typeof v === 'string' && v.length <= 200;
const list = (item: Check): Check => (v) => Array.isArray(v) && v.length <= 1000 && v.every(item);
const record: Check = (v) => isObj(v) && JSON.stringify(v).length <= 10_000;  // normalised by getSettings
/**
 * Every setting that travels: its check, and whether a TV keeps it (false = desktop layout, meaningless on a TV).
 * A new setting needs both decisions here.
 */
const SETTINGS = {
  theme: { check: oneOf('dark', 'light'), tv: true },
  lastSourceId: { check: shortText, tv: true },
  vodRefreshHours: { check: num(0, 24 * 365), tv: true },
  epgRefreshHours: { check: num(0, 24 * 365), tv: true },
  movieGenresEnabled: { check: list((v) => Number.isInteger(v)), tv: true },
  seriesGenresEnabled: { check: list((v) => Number.isInteger(v)), tv: true },
  rpdbBackdropsEnabled: { check: bool, tv: true },
  channelSortOrder: { check: oneOf('alphabetical', 'number', 'provider'), tv: true },
  categorySortOrder: { check: oneOf('alphabetical', 'provider'), tv: true },
  categoryBarWidth: { check: num(0, 4000), tv: false },
  channelColumnWidth: { check: num(0, 4000), tv: false },
  guideOpacity: { check: num(0, 1), tv: false },
  liveSourceOrder: { check: list(shortText), tv: true },
  vodSourceOrder: { check: list(shortText), tv: true },
  sportsMatchupEnabled: { check: bool, tv: true },
  guideMorphEnabled: { check: bool, tv: false },
  guideSearchHideAdult: { check: bool, tv: true },
  autoplayNextEpisode: { check: bool, tv: true },
  appearance: { check: record, tv: true },
  subtitles: { check: record, tv: true },
} as const satisfies Record<SetupSettingKey, { check: Check; tv: boolean }>;

export const SETUP_SETTING_KEYS = Object.keys(SETTINGS) as readonly SetupSettingKey[];
export const isSetupSettingKey = (k: string): k is SetupSettingKey => Object.prototype.hasOwnProperty.call(SETTINGS, k);
export type TvSettingKey = { [K in SetupSettingKey]: (typeof SETTINGS)[K]['tv'] extends true ? K : never }[SetupSettingKey];
export const isTvSettingKey = (k: string): k is TvSettingKey => isSetupSettingKey(k) && SETTINGS[k].tv;
export const TV_SETTING_KEYS: readonly TvSettingKey[] = SETUP_SETTING_KEYS.filter(isTvSettingKey);
export const DESKTOP_ONLY_SETTING_KEYS: readonly Exclude<SetupSettingKey, TvSettingKey>[] = SETUP_SETTING_KEYS.filter((k): k is Exclude<SetupSettingKey, TvSettingKey> => !SETTINGS[k].tv);

/**
 * Only the settings that travel, each with a value this version allows. Anything else is dropped (never stored), not
 * refused: a setup from a newer version, with a setting or value this one doesn't know, still brings everything else.
 */
function validateSettings(raw: unknown): SetupSettings {
  if (!isObj(raw)) fail('settings');
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) if (v !== undefined && isSetupSettingKey(k) && SETTINGS[k].check(v)) out[k] = v;
  return out as SetupSettings;   // each value passed its key's check above
}

function validateList(v: unknown, what: string): unknown[] {
  if (!Array.isArray(v) || v.length > MAX_LIST) fail(what);
  return v;
}

export function validateSetupBody(raw: unknown): SetupBody {
  if (!isObj(raw)) fail('body');
  only(raw, ['app', 'exportedAt', 'platform', 'includes', 'sources', 'settings', 'apiKeys', 'lists'], 'body');
  const includes = raw.includes;
  if (!Array.isArray(includes) || !includes.every((p) => PARTS.includes(p as SetupPart))) fail('includes');
  const body: SetupBody = { app: text(raw.app, 'app', 50), exportedAt: text(raw.exportedAt, 'exportedAt', 50), platform: text(raw.platform, 'platform', 50), includes: includes as SetupPart[] };
  if (raw.sources !== undefined) {
    if (!Array.isArray(raw.sources) || raw.sources.length > MAX_SOURCES) fail('sources');
    body.sources = raw.sources.map(validateSource);
    if (new Set(body.sources.map((s) => s.id)).size !== body.sources.length) fail('sources: duplicate id');
  }
  if (raw.settings !== undefined) body.settings = validateSettings(raw.settings);
  if (raw.apiKeys !== undefined) {
    if (!isObj(raw.apiKeys)) fail('apiKeys');
    only(raw.apiKeys, ['tmdb', 'posterDb', 'subdl'], 'apiKeys');
    body.apiKeys = {
      ...(raw.apiKeys.tmdb !== undefined && { tmdb: text(raw.apiKeys.tmdb, 'apiKeys.tmdb', 500) }),
      ...(raw.apiKeys.posterDb !== undefined && { posterDb: text(raw.apiKeys.posterDb, 'apiKeys.posterDb', 500) }),
      ...(raw.apiKeys.subdl !== undefined && { subdl: text(raw.apiKeys.subdl, 'apiKeys.subdl', 500) }),
    };
  }
  if (raw.lists !== undefined) {
    if (!isObj(raw.lists)) fail('lists');
    only(raw.lists, ['favorites', 'watchlist', 'progress', 'lastCategory'], 'lists');
    body.lists = {
      ...(raw.lists.favorites !== undefined && { favorites: validateList(raw.lists.favorites, 'lists.favorites') }),
      ...(raw.lists.watchlist !== undefined && { watchlist: validateList(raw.lists.watchlist, 'lists.watchlist') }),
      ...(raw.lists.progress !== undefined && { progress: validateList(raw.lists.progress, 'lists.progress') }),
      ...(raw.lists.lastCategory !== undefined && { lastCategory: text(raw.lists.lastCategory, 'lists.lastCategory', 500) }),
    };
  }
  return body;
}

/** Where a source connects, for the preview: the hostname only (no port, path, query or login). */
export function previewHost(url: string): string | null {
  try { return new URL(url).hostname || null; } catch { return null; }
}

export function describeSetup(body: SetupBody<object>): SetupPreview {
  return {
    app: body.app, exportedAt: body.exportedAt, platform: body.platform,
    sources: (body.sources ?? []).map((s) => ({ name: s.name, type: s.type, withLogin: !!s.password, fromFile: s.url.startsWith('imported:'), host: previewHost(s.url) })),
    settings: body.settings !== undefined,
    apiKeys: [body.apiKeys?.tmdb && 'TMDB', body.apiKeys?.posterDb && 'RatingPosterDB', body.apiKeys?.subdl && 'SubDL'].filter((k): k is string => !!k),
    favorites: body.lists?.favorites?.length ?? 0,
    watchlist: body.lists?.watchlist?.length ?? 0,
    progress: body.lists?.progress?.length ?? 0,
  };
}
