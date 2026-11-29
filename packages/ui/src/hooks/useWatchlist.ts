import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { liveQuery } from 'dexie';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type StoredWatchlistItem } from '../db';
import { syncOut } from '../services/sync/outbox';
import { watchlistRecord } from '../services/sync/records';
import { useDataQuery } from '../data/useDataQuery';
import { useEnabledSourceIds } from './useSourceFiltering';

const NO_ITEMS: StoredWatchlistItem[] = [];

function wlId(type: 'movie' | 'series', key: string): string {
  return `${type}_${key}`;
}

/**
 * Build a dedup/sort key for watchlist items.
 * Movies use stream_id, series use series_id — but watchlist entries store the
 * id as `stream_id` for both (it's how the toggle persists the value).
 * This helper makes the coupling between storage key and lookup key explicit.
 */
function wlSortKey(tmdbId: number | undefined, streamOrSeriesId: string | undefined): string {
  return tmdbId ? `tmdb_${tmdbId}` : streamOrSeriesId ?? '';
}

/** A title's entry under its TMDB id or its stream id: the id can change after it was put on the list (a later match,
 *  or a re-match after a provider rename), and the entry keeps the key it was saved under. */
export async function findWatchlistEntry(type: 'movie' | 'series', tmdbId?: number, streamId?: string): Promise<StoredWatchlistItem | undefined> {
  if (tmdbId) { const e = await db.watchlist.get(wlId(type, String(tmdbId))); if (e) return e; }
  if (!streamId) return undefined;
  return (await db.watchlist.get(wlId(type, streamId))) ?? db.watchlist.where('type').equals(type).filter((w) => w.stream_id === streamId).first();
}

// Every poster card asks "on the list?", so the cards share one in-memory index per type: the list is read once and
// again only when it changes (one subscription however many cards are mounted), and a card's check is a map lookup.
export interface WatchlistIndex { byId: Map<string, StoredWatchlistItem>; byStream: Map<string, StoredWatchlistItem> }

export function buildWatchlistIndex(items: StoredWatchlistItem[]): WatchlistIndex {
  return { byId: new Map(items.map((i) => [i.id, i])), byStream: new Map(items.filter((i) => i.stream_id).map((i) => [i.stream_id!, i])) };
}

/** findWatchlistEntry over the index: TMDB key, then the stream key, then any entry holding this stream id. */
export function watchlistEntryIn(index: WatchlistIndex, type: 'movie' | 'series', tmdbId?: number, streamId?: string): StoredWatchlistItem | undefined {
  return (tmdbId ? index.byId.get(wlId(type, String(tmdbId))) : undefined)
    ?? (streamId ? index.byId.get(wlId(type, streamId)) ?? index.byStream.get(streamId) : undefined);
}

const EMPTY_INDEX = buildWatchlistIndex([]);
const indexStores = new Map<'movie' | 'series', { subscribe(listener: () => void): () => void; get(): WatchlistIndex }>();

export function watchlistIndexStore(type: 'movie' | 'series') {
  let store = indexStores.get(type);
  if (store) return store;
  let snapshot = EMPTY_INDEX;
  const listeners = new Set<() => void>();
  let live: { unsubscribe(): void } | null = null;
  store = {
    get: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      live ??= liveQuery(() => db.watchlist.where('type').equals(type).toArray()).subscribe({
        next: (items) => { snapshot = buildWatchlistIndex(items); for (const l of [...listeners]) l(); },
        error: () => { /* the cards keep the last index */ },
      });
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) { live?.unsubscribe(); live = null; }
      };
    },
  };
  indexStores.set(type, store);
  return store;
}

export function useIsOnWatchlist(type: 'movie' | 'series', tmdbId?: number, streamId?: string): boolean {
  const store = watchlistIndexStore(type);
  const index = useSyncExternalStore(store.subscribe, store.get);
  return watchlistEntryIn(index, type, tmdbId, streamId) !== undefined;
}

/** Adds or removes a title; with a TMDB id the change also goes to sync (when it's on). */
export async function toggleWatchlist(
  type: 'movie' | 'series',
  opts: { tmdbId?: number; streamId?: string; name: string; posterPath?: string }
): Promise<void> {
  const key = opts.tmdbId ? String(opts.tmdbId) : opts.streamId;
  if (!key) return;

  const id = wlId(type, key);
  const existing = await findWatchlistEntry(type, opts.tmdbId, opts.streamId);
  if (existing) {
    await db.watchlist.delete(existing.id);
    const tmdbId = existing.tmdb_id ?? opts.tmdbId;
    if (tmdbId) syncOut([watchlistRecord(type, tmdbId, opts.name, Date.now(), true)]);
  } else {
    const added = new Date();
    await db.watchlist.put({
      id,
      type,
      tmdb_id: opts.tmdbId,
      stream_id: opts.streamId,
      name: opts.name,
      poster_path: opts.posterPath,
      added,
    });
    if (opts.tmdbId) syncOut([watchlistRecord(type, opts.tmdbId, opts.name, +added)]);
  }
}

export function useToggleWatchlist() {
  return useCallback(toggleWatchlist, []);
}

// Watchlist entries stay on Dexie; the movie and series rows come from the data
// process by tmdb_id (cross-source) or by the stored id when there is no match.
function useWatchlistKeys(type: 'movie' | 'series') {
  const items = useLiveQuery(() => db.watchlist.where('type').equals(type).toArray(), [type]) ?? NO_ITEMS;
  const byTmdb = useMemo(() => items.filter((i) => i.tmdb_id).map((i) => i.tmdb_id!), [items]);
  // Every entry's own row too, by stream id: an entry saved under an old TMDB id still finds its title after a re-match.
  const byStream = useMemo(() => items.filter((i) => i.stream_id).map((i) => i.stream_id!), [items]);
  return { items, byTmdb, byStream };
}

/** Rows found by TMDB id (any source) or by an entry's stream id, one per title, in the order they were added. A row is
 *  matched to its entry by TMDB id, else by stream id (its TMDB id may have changed since). */
export function orderWatchlistRows<T>(items: StoredWatchlistItem[], rows: T[], tmdbOf: (row: T) => number | undefined, streamOf: (row: T) => string): T[] {
  const seen = new Set<string>();
  const deduped = rows.filter((r) => {
    const key = wlSortKey(tmdbOf(r), streamOf(r));
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const added = new Map<string, number>();
  for (const i of items) {
    if (i.tmdb_id) added.set(`tmdb_${i.tmdb_id}`, +i.added);
    if (i.stream_id) added.set(i.stream_id, +i.added);
  }
  const addedOf = (r: T) => (tmdbOf(r) ? added.get(`tmdb_${tmdbOf(r)}`) : undefined) ?? added.get(streamOf(r)) ?? 0;
  return deduped.sort((a, b) => addedOf(a) - addedOf(b));
}

export function useWatchlistMovies() {
  const enabledIds = useEnabledSourceIds();
  const { items, byTmdb, byStream } = useWatchlistKeys('movie');
  const { data: tmdbMovies } = useDataQuery(
    byTmdb.length > 0 ? { type: 'movies', by: { kind: 'tmdbIds', tmdbIds: byTmdb }, sourceIds: enabledIds } : null,
    ['vod_movies'], [byTmdb.join(','), enabledIds.join(',')],
  );
  const { data: streamMovies } = useDataQuery(
    byStream.length > 0 ? { type: 'movies', by: { kind: 'ids', streamIds: byStream }, sourceIds: enabledIds } : null,
    ['vod_movies'], [byStream.join(','), enabledIds.join(',')],
  );
  return useMemo(() => {
    if (items.length === 0) return [];
    return orderWatchlistRows(items, [...(tmdbMovies ?? []), ...(streamMovies ?? [])], (m) => m.tmdb_id, (m) => m.stream_id);
  }, [items, tmdbMovies, streamMovies]);
}

export function useWatchlistSeries() {
  const enabledIds = useEnabledSourceIds();
  const { items, byTmdb, byStream } = useWatchlistKeys('series');
  const { data: tmdbSeries } = useDataQuery(
    byTmdb.length > 0 ? { type: 'series', by: { kind: 'tmdbIds', tmdbIds: byTmdb }, sourceIds: enabledIds } : null,
    ['vod_series'], [byTmdb.join(','), enabledIds.join(',')],
  );
  const { data: streamSeries } = useDataQuery(
    byStream.length > 0 ? { type: 'series', by: { kind: 'ids', seriesIds: byStream }, sourceIds: enabledIds } : null,
    ['vod_series'], [byStream.join(','), enabledIds.join(',')],
  );
  // Note: watchlist entries store the id as stream_id for both movies and series
  return useMemo(() => {
    if (items.length === 0) return [];
    return orderWatchlistRows(items, [...(tmdbSeries ?? []), ...(streamSeries ?? [])], (s) => s.tmdb_id, (s) => s.series_id);
  }, [items, tmdbSeries, streamSeries]);
}
