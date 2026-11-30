/**
 * Rows the data layer moved to another TMDB id (a re-match after a provider rename, or a matcher rule update): what this
 * computer saved FROM THAT ROW under the old id (its watchlist entry, its watch progress) moves to the new id, and the
 * change goes out through Sync so the other computers follow. Entries saved from another provider's copy of the old id
 * stay: that copy is still that film. Then the moves are confirmed, so this runs once per move.
 */
import type { TmdbMove } from '@sbtltv/core';
import { db, type StoredWatchProgress } from '../db';
import { data } from '../data/client';
import { syncOut } from './sync/outbox';
import { progressRecord, watchlistRecord } from './sync/records';
import { episodeProgressId } from './continue-watching/series-key';

export async function applyTmdbMoves(moves: TmdbMove[]): Promise<void> {
  for (const m of moves) {
    await moveWatchlistEntry(m);
    if (m.kind === 'movie') await moveMovieProgress(m);
    else await moveEpisodeProgress(m);
  }
}

async function moveWatchlistEntry(m: TmdbMove): Promise<void> {
  const old = await db.watchlist.get(`${m.kind}_${m.from}`);
  if (!old || old.stream_id !== m.itemId) return;
  const id = `${m.kind}_${m.to}`;
  await db.transaction('rw', db.watchlist, async () => {
    await db.watchlist.delete(old.id);
    if (!(await db.watchlist.get(id))) await db.watchlist.put({ ...old, id, tmdb_id: m.to });
  });
  syncOut([watchlistRecord(m.kind, m.from, old.name, Date.now(), true), watchlistRecord(m.kind, m.to, old.name, +old.added)]);
}

async function moveMovieProgress(m: TmdbMove): Promise<void> {
  const rows = (await db.watchProgress.where('tmdb_id').equals(m.from).toArray()).filter((p) => p.type === 'movie' && p.stream_id === m.itemId);
  for (const p of rows) {
    const moved: StoredWatchProgress = { ...p, tmdb_id: m.to };
    await db.watchProgress.put(moved);
    syncOut([progressRecord(p, true, Date.now()), progressRecord(moved)]);
  }
}

async function moveEpisodeProgress(m: TmdbMove): Promise<void> {
  const rows = (await db.watchProgress.where('series_tmdb_id').equals(m.from).toArray()).filter((p) => p.type === 'episode' && p.series_stream_id === m.itemId && p.season_num != null && p.episode_num != null);
  for (const p of rows) {
    const id = episodeProgressId(String(m.to), p.season_num!, p.episode_num!);
    const moved: StoredWatchProgress = { ...p, id, series_tmdb_id: m.to };
    await db.transaction('rw', db.watchProgress, async () => {
      const there = await db.watchProgress.get(id);
      await db.watchProgress.delete(p.id);
      if (!there || +there.updated_at < +p.updated_at) await db.watchProgress.put(moved);
    });
    syncOut([progressRecord(p, true, Date.now()), progressRecord(moved)]);
  }
}

let running: Promise<void> | null = null;

/** Reads the pending moves, applies them, confirms them. One run at a time. */
export function applyPendingTmdbMoves(): Promise<void> {
  running ??= (async () => {
    try {
      const moves = await data.query({ type: 'tmdbMoves' });
      if (moves.length === 0) return;
      await applyTmdbMoves(moves);
      await data.query({ type: 'ackTmdbMoves', upTo: Math.max(...moves.map((m) => m.seq)) });
    } finally {
      running = null;
    }
  })();
  return running;
}
