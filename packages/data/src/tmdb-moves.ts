/**
 * Rows moved to another TMDB id (a re-match after a provider rename, or a matcher rule update), kept in the data file's
 * meta until the app has moved what it keys by TMDB id (watchlist, watch progress, their Sync records) along with them
 * and confirmed (ackTmdbMoves). Without this a title saved under the old id would stay pointed at it: shown as another
 * film, or stuck in My List.
 */
import type { TmdbMove } from '@sbtltv/core';
import type { Db } from './platform.js';

export type { TmdbMove };
export const TMDB_MOVES_MAX = 2000;   // the oldest go first: an app that never confirms must not grow the file
const KEY = 'tmdb_moves';

interface Stored { next: number; items: TmdbMove[] }

function load(db: Db): Stored {
  const row = db.prepare('select value from meta where key = ?').get(KEY) as { value: string } | undefined | null;
  try {
    const v = row ? JSON.parse(row.value) as Stored : null;
    if (v && Number.isInteger(v.next) && Array.isArray(v.items)) return v;
  } catch { /* junk reads as none */ }
  return { next: 1, items: [] };
}

function save(db: Db, s: Stored): void {
  db.prepare('insert into meta(key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(KEY, JSON.stringify(s));
}

// Called inside the writer's transaction (applyTmdbMatches).
export function recordTmdbMoves(db: Db, moves: Omit<TmdbMove, 'seq'>[]): void {
  if (moves.length === 0) return;
  const s = load(db);
  for (const m of moves) s.items.push({ seq: s.next++, ...m });
  if (s.items.length > TMDB_MOVES_MAX) s.items = s.items.slice(-TMDB_MOVES_MAX);
  save(db, s);
}

export function readTmdbMoves(db: Db): TmdbMove[] {
  return load(db).items;
}

export function ackTmdbMoves(db: Db, upTo: number): void {
  const s = load(db);
  const items = s.items.filter((m) => m.seq > upTo);
  if (items.length !== s.items.length) save(db, { next: s.next, items });
}

export function clearTmdbMoves(db: Db): void {
  db.prepare('delete from meta where key = ?').run(KEY);
}
