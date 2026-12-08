import type { Db } from './platform.js';
import { isDataRequest, VOD_LETTERS, type DataReply, type DataRequest, type VodDetailFields } from '@sbtltv/core';
import { runQuery } from './queries.js';

export type SyncJob =
  | { kind: 'channels'; sourceId: string }
  | { kind: 'vod'; sourceId: string }
  | { kind: 'episodes'; sourceId: string; seriesId: string; prefetch?: true }
  | { kind: 'rematch'; sourceId: string }
  | { kind: 'vodDetails'; itemKind: 'movie' | 'series'; itemId: string; fields: VodDetailFields; tmdbId?: number }
  | { kind: 'ackTmdbMoves'; upTo: number }
  | { kind: 'importPlaylist'; sourceId: string; content: string }
  | { kind: 'deleteSource'; sourceId: string }
  | { kind: 'clearAll' };

/** manual: the user asked for this job (a Sync press, opening a series): it runs even when parked. */
export interface EnqueueOptions { manual?: boolean }

// Whether two jobs would do the same work (a scheduler pass and a Sync button,
// or two scheduler passes): the lanes collapse such a job against the queue and
// the job in flight. Jobs carrying data never collapse. Episodes compare by series
// only: a hover prefetch and an open of the same series are the same job.
export function isSameJob(a: SyncJob, b: SyncJob): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'channels': case 'vod': case 'rematch': case 'deleteSource': return a.sourceId === (b as { sourceId: string }).sourceId;
    case 'episodes': return a.seriesId === (b as { seriesId: string }).seriesId;
    case 'clearAll': return true;
    default: return false;
  }
}

// Plain string sets, not derived from the DataRequest union: a new request
// variant must be added here (and to validateRequest) or it is refused at runtime.
const CONTROL = new Set(['syncNow', 'syncEpisodes', 'rematchEpg', 'updateVodDetails', 'importPlaylist', 'clearAll', 'ackTmdbMoves']);
const READS = new Set(['categories', 'channels', 'channelsByIds', 'channelsByGuideIds', 'favoriteGuides', 'channelCount', 'channelSearch', 'guideSearch', 'programsInRange', 'currentProgram', 'syncStatus', 'movies', 'series', 'episodes', 'vodCategories', 'vodCounts', 'playlistRows', 'tmdbMoves', 'vodPage', 'vodLetters']);

// Answers one renderer message: reads run against the read connection, control
// requests are acknowledged and queued for the worker. Anything that is not a
// request envelope is ignored; an unknown type gets an error reply.
// Shape checks for what isDataRequest does not cover: fields typed as arrays
// must be arrays (a stray string would widen a filter to "all sources"), lists
// have a size cap so one request cannot pin the read thread, limits are clamped,
// and numbers are numbers. Throws a message the renderer can show.
const MAX_LIST = 100_000;
const MAX_LIMIT = 10_000;
const MAX_TEXT = 1_000;
const MAX_SEARCH = 200;
function bad(what: string): never { throw new Error(`invalid request: ${what}`); }
function list(v: unknown, name: string, item: 'string' | 'number'): void {
  if (!Array.isArray(v)) bad(`${name} must be an array`);
  if (v.length > MAX_LIST) bad(`${name} has more than ${MAX_LIST} entries`);
  for (const x of v) if (typeof x !== item) bad(`${name} must contain ${item}s`);
}
function num(v: unknown, name: string): void { if (typeof v !== 'number' || !Number.isFinite(v)) bad(`${name} must be a number`); }
function text(v: unknown, name: string): void { if (typeof v !== 'string' || v.length > MAX_TEXT) bad(`${name} must be a string of at most ${MAX_TEXT} characters`); }
function selector(by: unknown, idField: 'streamIds' | 'seriesIds'): void {
  const b = by as { kind?: unknown; categoryIds?: unknown; tmdbIds?: unknown; text?: unknown } & Record<string, unknown>;
  if (!b || typeof b !== 'object') bad('by must be an object');
  switch (b.kind) {
    case 'categories': list(b.categoryIds, 'categoryIds', 'string'); break;
    case 'tmdbIds': list(b.tmdbIds, 'tmdbIds', 'number'); break;
    case 'ids': list(b[idField], idField, 'string'); break;
    case 'search': text(b.text, 'text'); break;
    case 'all': case 'popular': break;
    default: bad('unknown selector');
  }
}
const MAX_VOD_PAGE = 200;
// A cursor is a whole stored name (provider titles have no length limit): a cap below a real title would stop paging
// past it, and a shortened cursor sorts earlier (rows would repeat). Only a sanity bound.
const MAX_CURSOR_TEXT = 1_000_000;
function vodKind(v: unknown): void { if (v !== 'movie' && v !== 'series') bad('kind must be movie or series'); }
function vodBrowse(r: Record<string, unknown>): void {
  vodKind(r.kind);
  list(r.sourceIds, 'sourceIds', 'string');
  const b = r.by as { kind?: unknown; categoryIds?: unknown } | null;
  if (!b || typeof b !== 'object') bad('by must be an object');
  if (b.kind === 'categories') list(b.categoryIds, 'categoryIds', 'string');
  else if (b.kind !== 'all') bad('by must be all or categories');
}
function pageKey(key: unknown): void {
  const k = key as { name?: unknown; id?: unknown } | null;
  if (!k || typeof k !== 'object') bad('key must be an object');
  for (const [field, value] of [['name', k.name], ['id', k.id]] as const) {
    if (typeof value !== 'string') bad(`key.${field} must be a string`);
    if (value.length > MAX_CURSOR_TEXT) bad(`key.${field} is longer than ${MAX_CURSOR_TEXT}`);
  }
}
export function validateRequest(req: DataRequest): DataRequest {
  const r = req as DataRequest & Record<string, unknown>;
  switch (r.type) {
    case 'categories': case 'channelCount': case 'vodCounts': list(r.sourceIds, 'sourceIds', 'string'); break;
    case 'channels': list(r.sourceIds, 'sourceIds', 'string'); if (r.categoryId !== null) text(r.categoryId, 'categoryId'); if (r.sort !== 'alphabetical' && r.sort !== 'number' && r.sort !== 'provider') bad('sort'); if (r.sourceOrder !== undefined) list(r.sourceOrder, 'sourceOrder', 'string'); break;
    case 'channelsByIds': list(r.streamIds, 'streamIds', 'string'); break;
    case 'channelsByGuideIds': list(r.guideIds, 'guideIds', 'string'); list(r.sourceIds, 'sourceIds', 'string'); break;
    case 'favoriteGuides': list(r.streamIds, 'streamIds', 'string'); break;
    case 'channelSearch': list(r.sourceIds, 'sourceIds', 'string'); text(r.query, 'query'); num(r.limit, 'limit'); if ((r.limit as number) < 1) bad('limit must be positive'); r.limit = Math.min(r.limit as number, MAX_LIMIT); break;
    case 'guideSearch': list(r.sourceIds, 'sourceIds', 'string'); text(r.query, 'query'); if ((r.query as string).length > MAX_SEARCH) bad(`query is longer than ${MAX_SEARCH}`); num(r.nowMs, 'nowMs'); if (typeof r.hideAdult !== 'boolean') bad('hideAdult must be a boolean'); break;
    case 'programsInRange': list(r.streamIds, 'streamIds', 'string'); num(r.windowStartMs, 'windowStartMs'); num(r.windowEndMs, 'windowEndMs'); break;
    case 'currentProgram': text(r.streamId, 'streamId'); num(r.nowMs, 'nowMs'); break;
    case 'syncStatus': case 'clearAll': break;
    case 'playlistRows': text(r.sourceId, 'sourceId'); break;
    case 'movies': case 'series':
      list(r.sourceIds, 'sourceIds', 'string'); selector(r.by, r.type === 'movies' ? 'streamIds' : 'seriesIds');
      if (r.limit !== undefined) { num(r.limit, 'limit'); if ((r.limit as number) < 1) bad('limit must be positive'); r.limit = Math.min(r.limit as number, MAX_LIMIT); }
      break;
    case 'episodes': list(r.seriesIds, 'seriesIds', 'string'); break;
    case 'vodLetters': vodBrowse(r); break;
    case 'vodPage': {
      vodBrowse(r);
      const at = r.at as { kind?: unknown; key?: unknown; letter?: unknown } | null;
      if (!at || typeof at !== 'object') bad('at must be an object');
      if (at.kind === 'after' || at.kind === 'before') pageKey(at.key);
      else if (at.kind === 'letter') { if (!(VOD_LETTERS as readonly unknown[]).includes(at.letter)) bad('letter must be # or A-Z'); }
      else bad('at.kind must be after, before or letter');
      if (r.limit !== undefined) {
        if (!Number.isInteger(r.limit) || (r.limit as number) < 1) bad('limit must be a positive integer');
        r.limit = Math.min(r.limit as number, MAX_VOD_PAGE);
      }
      break;
    }
    case 'vodCategories': list(r.sourceIds, 'sourceIds', 'string'); vodKind(r.kind); break;
    case 'syncNow': if (r.sourceId !== undefined) text(r.sourceId, 'sourceId'); if (!['channels', 'vod', 'all'].includes(r.what as string)) bad('what'); break;
    case 'syncEpisodes':
      text(r.seriesId, 'seriesId');
      if (r.maxAgeMs !== undefined) { num(r.maxAgeMs, 'maxAgeMs'); if ((r.maxAgeMs as number) < 0) bad('maxAgeMs must not be negative'); }
      if (r.prefetch !== undefined && typeof r.prefetch !== 'boolean') bad('prefetch must be a boolean');
      if (r.auto !== undefined && typeof r.auto !== 'boolean') bad('auto must be a boolean');
      break;
    case 'rematchEpg': text(r.sourceId, 'sourceId'); break;
    case 'ackTmdbMoves': if (!Number.isInteger(r.upTo)) bad('upTo'); break;
    case 'updateVodDetails': vodKind(r.kind); text(r.itemId, 'itemId'); if (!r.fields || typeof r.fields !== 'object') bad('fields'); if (r.tmdbId !== undefined && !Number.isInteger(r.tmdbId)) bad('tmdbId'); break;
    case 'importPlaylist': text(r.sourceId, 'sourceId'); if (typeof r.content !== 'string' || r.content.length > 64 * 1024 * 1024) bad('content must be a string under 64MB'); break;
  }
  return req;
}

export function routeRendererMessage(db: Db, msg: unknown, send: (reply: DataReply) => void, enqueue: (job: SyncJob, opts?: EnqueueOptions) => void, sourceIdsForAll: () => string[] = () => [], now: () => number = Date.now): void {
  if (!isDataRequest(msg)) return;
  let req = msg as DataRequest;
  try {
    if (!READS.has(req.type) && !CONTROL.has(req.type)) throw new Error(`unknown request type: ${String(req.type)}`);
    req = validateRequest(req);
    if (CONTROL.has(req.type)) {
      // Everything the renderer asks for is the user's request (it runs even when parked), except a hover prefetch.
      const manual = { manual: true };
      if (req.type === 'syncNow') {
        const ids = req.sourceId ? [req.sourceId] : sourceIdsForAll();
        for (const sourceId of ids) {
          if (req.what !== 'vod') enqueue({ kind: 'channels', sourceId }, manual);
          if (req.what !== 'channels') enqueue({ kind: 'vod', sourceId }, manual);
        }
      } else if (req.type === 'syncEpisodes') {
        const row = db.prepare('select source_id, episodes_fetched from vod_series where series_id = ?').get(req.seriesId) as { source_id: string; episodes_fetched: number | null } | undefined;
        const sourceId = row?.source_id ?? req.seriesId.slice(0, req.seriesId.indexOf('_'));
        const fresh = req.maxAgeMs !== undefined && row?.episodes_fetched != null && now() - row.episodes_fetched < req.maxAgeMs;
        if (!fresh) enqueue({ kind: 'episodes', sourceId, seriesId: req.seriesId, ...(req.prefetch ? { prefetch: true as const } : {}) }, { manual: !req.prefetch && !req.auto });
        send({ id: req.id, ok: true, data: { accepted: true, queued: !fresh } });
        return;
      } else if (req.type === 'rematchEpg') {
        enqueue({ kind: 'rematch', sourceId: req.sourceId }, manual);
      } else if (req.type === 'updateVodDetails') {
        enqueue({ kind: 'vodDetails', itemKind: req.kind, itemId: req.itemId, fields: req.fields, ...(req.tmdbId !== undefined ? { tmdbId: req.tmdbId } : {}) }, manual);
      } else if (req.type === 'ackTmdbMoves') {
        enqueue({ kind: 'ackTmdbMoves', upTo: req.upTo }, manual);
      } else if (req.type === 'importPlaylist') {
        enqueue({ kind: 'importPlaylist', sourceId: req.sourceId, content: req.content }, manual);
      } else {
        enqueue({ kind: 'clearAll' }, manual);
      }
      send({ id: req.id, ok: true, data: { accepted: true } });
      return;
    }
    send({ id: req.id, ok: true, data: runQuery(db, req) });
  } catch (e) {
    send({ id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
}
