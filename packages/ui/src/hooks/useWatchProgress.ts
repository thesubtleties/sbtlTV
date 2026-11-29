import { useCallback } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type StoredWatchProgress } from '../db';
import { syncOut } from '../services/sync/outbox';
import { progressRecord } from '../services/sync/records';
import { seriesKey, episodeProgressId, movieProgressId } from '../services/continue-watching/series-key';

/** Get watch progress for a movie by stream_id */
export function useMovieProgress(streamId?: string): StoredWatchProgress | undefined {
  return useLiveQuery(
    () => streamId ? db.watchProgress.get(movieProgressId(streamId)) : undefined,
    [streamId]
  );
}

/** Get watch progress for a movie by tmdb_id (any source) */
export function useMovieProgressByTmdb(tmdbId?: number): StoredWatchProgress | undefined {
  return useLiveQuery(
    () => tmdbId ? db.watchProgress.where('tmdb_id').equals(tmdbId).first() : undefined,
    [tmdbId]
  );
}

/** Get watch progress for an episode */
export function useEpisodeProgress(
  seriesTmdbId?: number, season?: number, episode?: number
): StoredWatchProgress | undefined {
  return useLiveQuery(
    () => (seriesTmdbId && season != null && episode != null)
      ? db.watchProgress.get(episodeProgressId(String(seriesTmdbId), season, episode))
      : undefined,
    [seriesTmdbId, season, episode]
  );
}

/** Update watch progress — called from mpv onStatus */
export async function updateWatchProgress(opts: {
  type: 'movie' | 'episode';
  streamId: string;
  tmdbId?: number;
  seriesTmdbId?: number;
  seriesStreamId?: string;
  seasonNum?: number;
  episodeNum?: number;
  name?: string;
  position: number;
  duration: number;
  sourceId?: string;
  subDelay?: number;
  /** With subDelay: the subtitle speed and SubDL file; undefined with subDelay keeps the stored ones */
  subSpeed?: number;
  subdlId?: string | null;
  subdlAi?: boolean;
}, how: { sync?: boolean } = {}): Promise<void> {
  if (opts.duration <= 0) return;

  const progress = Math.round((opts.position / opts.duration) * 100);
  const completed = progress >= 90;

  let id: string;
  if (opts.type === 'episode' && opts.seasonNum != null && opts.episodeNum != null) {
    const skey = seriesKey({ seriesTmdbId: opts.seriesTmdbId, sourceId: opts.sourceId, seriesStreamId: opts.seriesStreamId });
    id = skey ? episodeProgressId(skey, opts.seasonNum, opts.episodeNum) : movieProgressId(opts.streamId);
  } else {
    id = movieProgressId(opts.streamId);
  }

  let row: StoredWatchProgress | undefined;
  // put() replaces the whole record. A save that has not decided the subtitle
  // delay yet (undefined: the play started and the saved delay is not restored
  // yet) keeps the stored one; a number (0 clears) replaces it.
  await db.transaction('rw', db.watchProgress, async () => {
    type SubtitleFields = Pick<StoredWatchProgress, 'sub_delay' | 'sub_delay_stream_id' | 'sub_speed' | 'sub_subdl_id' | 'sub_subdl_ai'>;
    let delayFields: SubtitleFields = {};
    if (opts.subDelay === undefined) {
      const prev = await db.watchProgress.get(id);
      if (prev && (prev.sub_delay || prev.sub_speed || prev.sub_subdl_id)) {
        delayFields = { sub_delay: prev.sub_delay, sub_delay_stream_id: prev.sub_delay_stream_id, sub_speed: prev.sub_speed, sub_subdl_id: prev.sub_subdl_id, sub_subdl_ai: prev.sub_subdl_ai };
      }
    } else {
      const speed = opts.subSpeed !== undefined && opts.subSpeed !== 1 ? opts.subSpeed : undefined;
      const subdlId = opts.subdlId ?? undefined;
      if (opts.subDelay !== 0 || speed !== undefined || subdlId !== undefined) {
        delayFields = {
          ...(opts.subDelay !== 0 && { sub_delay: opts.subDelay }),
          ...(speed !== undefined && { sub_speed: speed }),
          ...(subdlId !== undefined && { sub_subdl_id: subdlId, ...(opts.subdlAi && { sub_subdl_ai: true }) }),
          sub_delay_stream_id: opts.streamId,
        };
      }
    }
    row = {
      id,
      type: opts.type,
      tmdb_id: opts.tmdbId,
      stream_id: opts.streamId,
      series_tmdb_id: opts.seriesTmdbId,
      series_stream_id: opts.seriesStreamId,
      season_num: opts.seasonNum,
      episode_num: opts.episodeNum,
      position: opts.position,
      duration: opts.duration,
      progress,
      completed,
      name: opts.name,
      updated_at: new Date(),
      source_id: opts.sourceId,
      ...delayFields,
    };
    await db.watchProgress.put(row);
    // A stand-in from sync (this title's progress from another computer, before this one had a copy) gives way to this copy
    if (opts.type === 'movie' && opts.tmdbId && id !== `movie_tmdb_${opts.tmdbId}`) await db.watchProgress.delete(`movie_tmdb_${opts.tmdbId}`);
  });
  // The 15-second saves while playing stay here; pause, stop and quit send (spec: push on pause/stop/close)
  if (row && how.sync !== false) syncOut([progressRecord(row)]);
}

/** Deletes progress rows; each with TMDB identity goes to sync as a removal (when sync is on). */
export async function clearProgressIds(ids: string[]): Promise<void> {
  const rows = (await db.watchProgress.bulkGet(ids)).filter((r): r is StoredWatchProgress => !!r);
  await db.watchProgress.bulkDelete(ids);
  const at = Date.now();
  syncOut(rows.map((r) => progressRecord(r, true, at)));
}

/** A movie's Continue Watching card: every copy of it (the row shows one card per TMDB title). */
export async function clearMovieTitle(tmdbId: number | undefined, id: string): Promise<void> {
  const ids = tmdbId != null
    ? (await db.watchProgress.where('tmdb_id').equals(tmdbId).toArray()).filter((r) => r.type === 'movie' && !r.completed).map((r) => r.id)
    : [];
  await clearProgressIds([...new Set([id, ...ids])]);
}

/** A series' episode records by either INDEXED key (series_tmdb_id, the v13 series_stream_id), no full scan. Both:
 *  a series' TMDB id can change after episodes were watched (a later match, or a re-match after a provider rename). */
export async function seriesProgressRecords(series: { tmdbId?: number; seriesStreamId?: string }): Promise<StoredWatchProgress[]> {
  const [byTmdb, byStream] = await Promise.all([
    series.tmdbId != null ? db.watchProgress.where('series_tmdb_id').equals(series.tmdbId).toArray() : Promise.resolve([]),
    series.seriesStreamId ? db.watchProgress.where('series_stream_id').equals(series.seriesStreamId).toArray() : Promise.resolve([]),
  ]);
  return [...new Map([...byTmdb, ...byStream].map((r) => [r.id, r])).values()];
}

/** A whole series group by identity (either key). */
export async function clearProgressSeries(id: { tmdbId?: number; seriesStreamId?: string }): Promise<void> {
  if (id.tmdbId == null && !id.seriesStreamId) return;
  await clearProgressIds((await seriesProgressRecords(id)).map((r) => r.id));
}

/** "S{season}_E{episode}" -> progress; when an episode has two records (before and after a TMDB id change), the newest. */
export function episodeProgressMapOf(items: StoredWatchProgress[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const item of [...items].sort((a, b) => +a.updated_at - +b.updated_at)) {
    if (item.season_num == null || item.episode_num == null) continue;
    map.set(`S${item.season_num}_E${item.episode_num}`, item.progress);
  }
  return map;
}

/** Clear progress: a single id (movie/episode), or an entire series group by identity. */
export function useClearProgress() {
  const clearOne = useCallback(async (id: string) => {
    try { await clearProgressIds([id]); }
    catch (e) { console.error('clearOne failed', e); }
  }, []);
  const clearSeries = useCallback(async (id: { tmdbId?: number; seriesStreamId?: string }) => {
    try { await clearProgressSeries(id); }
    catch (e) { console.error('clearSeries failed', e); }
  }, []);
  return { clearOne, clearSeries };
}

export type ProgressLookup = {
  streamId?: string; tmdbId?: number; seriesTmdbId?: number; seriesStreamId?: string;
  sourceId?: string; seasonNum?: number; episodeNum?: number;
};

/** The progress record a play resumes from (same lookup order as before). */
export async function findProgressEntry(type: 'movie' | 'episode', opts: ProgressLookup): Promise<StoredWatchProgress | undefined> {
  let entry: StoredWatchProgress | undefined;
  if (type === 'episode' && opts.seasonNum != null && opts.episodeNum != null) {
    const skey = seriesKey({ seriesTmdbId: opts.seriesTmdbId, sourceId: opts.sourceId, seriesStreamId: opts.seriesStreamId });
    if (skey) entry = await db.watchProgress.get(episodeProgressId(skey, opts.seasonNum, opts.episodeNum));
    if (!entry && opts.streamId) entry = await db.watchProgress.where('stream_id').equals(opts.streamId).first();
  } else if (type === 'movie') {
    if (opts.tmdbId) entry = await db.watchProgress.where('tmdb_id').equals(opts.tmdbId).first();
    if (!entry && opts.streamId) entry = await db.watchProgress.get(movieProgressId(opts.streamId));
  }
  return entry;
}

/** One-time DB lookup for resume position (seconds). Returns 0 if none or completed. */
export async function getResumePosition(type: 'movie' | 'episode', opts: ProgressLookup): Promise<number> {
  const entry = await findProgressEntry(type, opts);
  if (!entry || entry.completed) return 0;
  // Don't resume if less than 10s in — not worth it
  if (entry.position < 10) return 0;
  return entry.position;
}

/**
 * The subtitle delay saved for this exact copy of an unfinished item, with the
 * duration it was saved at (the player checks that against the file it opens).
 * Movies look up this copy's own record first: with two copies of a movie the
 * TMDB lookup can return the other copy's record.
 */
export async function getSubtitleDelayCandidate(type: 'movie' | 'episode', opts: ProgressLookup): Promise<{ delay: number; duration: number; speed?: number; subdlId?: string; ai?: boolean } | null> {
  if (!opts.streamId) return null;
  const own = type === 'movie' ? await db.watchProgress.get(movieProgressId(opts.streamId)) : undefined;
  const entry = own ?? await findProgressEntry(type, opts);
  if (!entry || entry.completed || entry.sub_delay_stream_id !== opts.streamId) return null;
  if (!entry.sub_delay && !entry.sub_speed && !entry.sub_subdl_id) return null;
  return {
    delay: entry.sub_delay ?? 0,
    duration: entry.duration,
    ...(entry.sub_speed && { speed: entry.sub_speed }),
    ...(entry.sub_subdl_id && { subdlId: entry.sub_subdl_id }),
    ...(entry.sub_subdl_ai && { ai: true }),
  };
}

const EMPTY_PROGRESS_MAP = new Map<string, number>();

/** Bulk progress map for movies — one query, O(1) lookup per card.
 *  Keyed by both tmdb_id and stream_id so lookup always hits. */
export function useMovieProgressMap(): Map<string, number> {
  return useLiveQuery(async () => {
    const items = await db.watchProgress.where('type').equals('movie').toArray();
    const map = new Map<string, number>();
    for (const item of items) {
      if (item.tmdb_id) map.set(`tmdb_${item.tmdb_id}`, item.progress);
      if (item.stream_id) map.set(`stream_${item.stream_id}`, item.progress);
    }
    return map;
  }, []) ?? EMPTY_PROGRESS_MAP;
}

const EMPTY_EPISODE_MAP = new Map<string, number>();

/** Bulk progress map for episodes of a series — one query, O(1) lookup per row.
 *  Keyed by "S{season}_E{episode}" for easy lookup from episode rows. */
export function useEpisodeProgressMap(
  series: { tmdbId?: number; sourceId?: string; seriesStreamId?: string }
): Map<string, number> {
  return useLiveQuery(async () => {
    if (series.tmdbId == null && !series.seriesStreamId) return EMPTY_EPISODE_MAP;
    return episodeProgressMapOf(await seriesProgressRecords(series));
  }, [series.tmdbId, series.sourceId, series.seriesStreamId]) ?? EMPTY_EPISODE_MAP;
}

/** Look up progress for a movie from the bulk map */
export function getMovieProgress(map: Map<string, number>, item: { tmdb_id?: number; stream_id?: string }): number {
  if (item.tmdb_id) {
    const p = map.get(`tmdb_${item.tmdb_id}`);
    if (p !== undefined) return p;
  }
  if (item.stream_id) {
    const p = map.get(`stream_${item.stream_id}`);
    if (p !== undefined) return p;
  }
  return 0;
}
