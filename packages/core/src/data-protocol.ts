import type { Channel, Category, Movie, Series, Episode, Source } from './types';
import type { GuideSearchResult } from './guide-search';

// ---- Tables the data process owns (rebuildable) ----
export type DataTable =
  | 'sources_meta' | 'categories' | 'channels' | 'epg_programs' | 'epg_links'
  | 'vod_categories' | 'vod_movies' | 'vod_series' | 'vod_episodes';

// ---- Rows as the renderer receives them (Dates already converted) ----
export interface SourceMetaRow {
  source_id: string;
  epg_url?: string;
  last_synced?: Date;
  vod_last_synced?: Date;
  channel_count: number;
  category_count: number;
  vod_movie_count?: number;
  vod_series_count?: number;
  error?: string;
}
export interface CategoryRow extends Category { channel_count?: number }
export type ChannelRow = Channel & { tv_archive_days?: number };
export interface ProgramRow {
  id: string;            // `${sourceId}::${epgSource}::${epgChannelId}::${startMs}`
  stream_id: string;     // the stream this row was joined to
  title: string;
  description: string;
  start: Date;
  end: Date;
  source_id: string;
}
export interface MovieRow extends Movie {
  imdb_id?: string; added?: Date; backdrop_path?: string; popularity?: number; match_attempted?: Date;
}
export interface SeriesRow extends Series {
  imdb_id?: string; added?: Date; backdrop_path?: string; popularity?: number; match_attempted?: Date;
}
export interface EpisodeRow extends Episode { series_id: string }
export interface VodCategoryRow { category_id: string; source_id: string; name: string; type: 'movie' | 'series' }

/** How the guide orders channels: A to Z, by the provider's numbers (unnumbered after, in provider order), or as the provider lists them. */
export type ChannelSortOrder = 'alphabetical' | 'number' | 'provider';
/** One channel in one group, as a playlist line (setup export of a file-based M3U). */
export interface PlaylistRow { name: string; stream_icon: string | null; epg_channel_id: string | null; channel_num: number | null; direct_url: string; group_name: string | null }

// ---- Requests (renderer -> data process) ----
export type DataRequest =
  | { id: number; type: 'categories'; sourceIds: string[] }                       // [] = all
  // sourceOrder: the live source priority (first = highest), so sources keep their place in provider order
  | { id: number; type: 'channels'; categoryId: string | null; sourceIds: string[]; sort: ChannelSortOrder; sourceOrder?: string[] }
  | { id: number; type: 'channelsByIds'; streamIds: string[] }
  | { id: number; type: 'channelsByGuideIds'; guideIds: string[]; sourceIds: string[] }   // synced favorites; [] = all sources
  | { id: number; type: 'favoriteGuides'; streamIds: string[] }   // each channel's guide id for a synced favorite
  | { id: number; type: 'channelCount'; sourceIds: string[] }
  | { id: number; type: 'channelSearch'; query: string; sourceIds: string[]; limit: number }
  | { id: number; type: 'guideSearch'; query: string; sourceIds: string[]; nowMs: number; hideAdult: boolean }
  | { id: number; type: 'programsInRange'; streamIds: string[]; windowStartMs: number; windowEndMs: number }
  | { id: number; type: 'currentProgram'; streamId: string; nowMs: number }
  | { id: number; type: 'syncStatus' }
  | { id: number; type: 'movies'; by: MovieSelector; sourceIds: string[]; limit?: number }
  | { id: number; type: 'series'; by: SeriesSelector; sourceIds: string[]; limit?: number }
  | { id: number; type: 'episodes'; seriesIds: string[] }
  | { id: number; type: 'vodCategories'; kind: 'movie' | 'series'; sourceIds: string[] }
  | { id: number; type: 'vodCounts'; sourceIds: string[] }
  | { id: number; type: 'playlistRows'; sourceId: string }   // a file-based playlist, to rebuild it (setup export)
  | { id: number; type: 'vodPage'; kind: VodKind; by: VodBrowseSelector; sourceIds: string[]; at: VodPagePosition; limit?: number }
  | { id: number; type: 'vodLetters'; kind: VodKind; by: VodBrowseSelector; sourceIds: string[] }
  | { id: number; type: 'syncNow'; sourceId?: string; what: 'channels' | 'vod' | 'all' }
  // maxAgeMs: skip when the stored list is newer than that. prefetch: a hover warm-up;
  // it queues behind opens, and a newer prefetch replaces one still waiting.
  // auto: the app asked on its own (Continue Watching), not the user: it does not unpark a parked fetch.
  | { id: number; type: 'syncEpisodes'; seriesId: string; maxAgeMs?: number; prefetch?: boolean; auto?: boolean }
  | { id: number; type: 'rematchEpg'; sourceId: string }
  /** tmdbId: the id the details were fetched for; they are dropped if the row has since moved to another match. */
  | { id: number; type: 'updateVodDetails'; kind: 'movie' | 'series'; itemId: string; fields: VodDetailFields; tmdbId?: number }
  | { id: number; type: 'importPlaylist'; sourceId: string; content: string }   // an M3U file the user picked
  | { id: number; type: 'clearAll' }
  | { id: number; type: 'tmdbMoves' }
  | { id: number; type: 'ackTmdbMoves'; upTo: number };

// A row moved to another TMDB id; the app moves what it keyed by `from` (watchlist, progress) to `to`, then confirms.
export interface TmdbMove { seq: number; kind: 'movie' | 'series'; itemId: string; from: number; to: number }

// Details the renderer fetched from TMDB on demand; only empty columns are filled.
export interface VodDetailFields { plot?: string; genre?: string; cast?: string; director?: string; backdrop_path?: string }

// 'categories' returns every item in any of the given categories (VodBrowse groups
// same-named categories across sources); 'all' is the whole library, as the browse
// page loads today when no category is selected.
export type MovieSelector =
  | { kind: 'categories'; categoryIds: string[] }
  | { kind: 'all' }
  | { kind: 'tmdbIds'; tmdbIds: number[] }
  | { kind: 'ids'; streamIds: string[] }
  | { kind: 'search'; text: string }
  | { kind: 'popular' };
export type SeriesSelector =
  | { kind: 'categories'; categoryIds: string[] }
  | { kind: 'all' }
  | { kind: 'tmdbIds'; tmdbIds: number[] }
  | { kind: 'ids'; seriesIds: string[] }
  | { kind: 'search'; text: string }
  | { kind: 'popular' };

// TV library pages (vodPage / vodLetters): the whole library A-Z, a page at a time.
export type VodKind = 'movie' | 'series';
export type VodBrowseSelector = Extract<MovieSelector, { kind: 'all' | 'categories' }>;
export const VOD_LETTERS = ['#', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z'] as const;
export type VodLetter = typeof VOD_LETTERS[number];
/** A title's rail letter: its first character if an ASCII letter (SQLite's NOCASE order folds ASCII only, so each
 * letter's titles stay one block), else #. */
export function vodLetter(name: string): VodLetter {
  const c = name.charAt(0);
  return /^[A-Za-z]$/.test(c) ? (c.toUpperCase() as VodLetter) : '#';
}
/** A row of the order (name collate nocase, id); pages continue after or before it, whether or not it still exists. */
export interface VodPageKey { name: string; id: string }
export type VodPagePosition = { kind: 'after' | 'before'; key: VodPageKey } | { kind: 'letter'; letter: VodLetter };
export interface VodPageRow { id: string; name: string; poster: string | null; year: string | null; rating: string | null }
/** start: index of the letter's first title in the order; # = 0 (its titles sit before A and after Z). */
export interface VodLetterCount { letter: VodLetter; count: number; start: number }
export interface VodLetters { total: number; letters: VodLetterCount[] }

// ---- Replies ----
export type ReplyFor<R extends DataRequest> =
  R extends { type: 'categories' } ? CategoryRow[] :
  R extends { type: 'channelsByGuideIds' } ? (ChannelRow & { guide_ids: string[] })[] :
  R extends { type: 'favoriteGuides' } ? { stream_id: string; guide: string }[] :
  R extends { type: 'channels' | 'channelsByIds' | 'channelSearch' } ? ChannelRow[] :
  R extends { type: 'channelCount' } ? number :
  R extends { type: 'guideSearch' } ? GuideSearchResult :
  R extends { type: 'programsInRange' } ? ProgramRow[] :
  R extends { type: 'currentProgram' } ? ProgramRow | null :
  R extends { type: 'syncStatus' } ? SourceMetaRow[] :
  R extends { type: 'movies' } ? MovieRow[] :
  R extends { type: 'series' } ? SeriesRow[] :
  R extends { type: 'episodes' } ? EpisodeRow[] :
  R extends { type: 'vodCategories' } ? VodCategoryRow[] :
  R extends { type: 'vodCounts' } ? { movies: number; series: number } :
  R extends { type: 'vodPage' } ? VodPageRow[] :
  R extends { type: 'vodLetters' } ? VodLetters :
  R extends { type: 'syncEpisodes' } ? { accepted: true; queued: boolean } :   // queued false only when the stored list is fresh
  R extends { type: 'tmdbMoves' } ? TmdbMove[] :
  R extends { type: 'syncNow' | 'rematchEpg' | 'updateVodDetails' | 'importPlaylist' | 'clearAll' | 'ackTmdbMoves' } ? { accepted: true } :
  never;

// A request without its id, one variant at a time (a plain Omit over the union
// would lose the discriminant). Clients take a body and add the id.
export type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;
export type DataRequestBody = DistributiveOmit<DataRequest, 'id'>;
export type ReplyForBody<B extends DataRequestBody> = ReplyFor<Extract<DataRequest, { type: B['type'] }>>;

export type DataReply =
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: string };

// ---- Events (data process -> renderer) ----
export interface SyncProgress {
  sourceId: string;
  stage: 'channels' | 'epg' | 'vod' | 'episodes' | 'tmdb';
  state: 'started' | 'finished' | 'failed';
  message?: string;
  counts?: Record<string, number>;
  seriesId?: string;     // episodes stage only
  parked?: true;         // crashed its worker twice in a row: no automatic retry; `message` says how to retry
}
export type DataEvent =
  | { kind: 'changed'; table: DataTable; sourceId: string | null }
  | { kind: 'sync'; progress: SyncProgress }
  | { kind: 'ready' };

// ---- Control (main <-> data process, over parentPort) ----
export interface DataSettings {
  epgRefreshHours: number;
  vodRefreshHours: number;
  allowLanSources: boolean;
  debugLoggingEnabled: boolean;
}
export type ControlMessage =
  | { type: 'init'; dbPath: string; tempDir: string; sources: Source[]; settings: DataSettings; appVersion: string }
  | { type: 'sources'; sources: Source[] }
  | { type: 'settings'; settings: DataSettings }
  | { type: 'deleteSource'; sourceId: string }
  | { type: 'renderer-port' }   // a MessagePortMain travels with this message
  | { type: 'shutdown' };
export type ControlReply =
  | { type: 'ready' }
  | { type: 'log'; category: string; message: string }
  | { type: 'sync'; progress: SyncProgress }
  | { type: 'fatal'; error: string }
  | { type: 'reset'; reason: string };

// ---- Guards ----
export function isDataRequest(value: unknown): value is DataRequest {
  return typeof value === 'object' && value !== null
    && typeof (value as { id?: unknown }).id === 'number'
    && typeof (value as { type?: unknown }).type === 'string';
}
export function isDataEvent(value: unknown): value is DataEvent {
  const k = (value as { kind?: unknown } | null)?.kind;
  return k === 'changed' || k === 'sync' || k === 'ready';
}
