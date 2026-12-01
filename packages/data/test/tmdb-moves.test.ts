import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSchema } from '../src/schema.js';
import { readTmdbMoves, ackTmdbMoves, recordTmdbMoves, TMDB_MOVES_MAX } from '../src/tmdb-moves.js';
import { applyTmdbMatches, clearAll } from '../src/writes.js';

// A row moved to another TMDB id (a rename re-match, or the rule update) is recorded, so the app moves what it keyed by
// the old id (watchlist, progress) along with it, once.
function rows() {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec(`insert into vod_movies(stream_id, source_id, name, direct_url, tmdb_id, match_attempted) values
    ('moved', 's1', 'Kidnapped', 'u', 801112, 0), ('same', 's1', 'Heat', 'u', 949, 0), ('first', 's1', 'Up', 'u', null, null), ('miss', 's1', 'X', 'u', 5, 0)`);
  db.exec("insert into vod_series(series_id, source_id, name, tmdb_id, match_attempted) values ('sr', 's1', 'Lost', 1, 0)");
  return db;
}

test('a row matched to a different TMDB id is recorded as a move; the same id, a first match and no match are not', () => {
  const db = rows();
  applyTmdbMatches(db, 'movie', [
    { id: 'moved', tmdb_id: 43037, popularity: 1, matchAttemptedMs: 9 },
    { id: 'same', tmdb_id: 949, popularity: 1, matchAttemptedMs: 9 },
    { id: 'first', tmdb_id: 7, popularity: 1, matchAttemptedMs: 9 },
    { id: 'miss', matchAttemptedMs: 9 },
  ]);
  applyTmdbMatches(db, 'series', [{ id: 'sr', tmdb_id: 4607, popularity: 1, matchAttemptedMs: 9 }]);
  expect(readTmdbMoves(db)).toEqual([
    { seq: 1, kind: 'movie', itemId: 'moved', from: 801112, to: 43037 },
    { seq: 2, kind: 'series', itemId: 'sr', from: 1, to: 4607 },
  ]);
});

test('confirmed moves are dropped; later ones stay, numbered on', () => {
  const db = rows();
  recordTmdbMoves(db, [{ kind: 'movie', itemId: 'a', from: 1, to: 2 }, { kind: 'movie', itemId: 'b', from: 3, to: 4 }]);
  ackTmdbMoves(db, 1);
  recordTmdbMoves(db, [{ kind: 'series', itemId: 'c', from: 5, to: 6 }]);
  expect(readTmdbMoves(db).map((m) => [m.seq, m.itemId])).toEqual([[2, 'b'], [3, 'c']]);
  ackTmdbMoves(db, 99);
  expect(readTmdbMoves(db)).toEqual([]);
});

test('the list is capped (the oldest go first) and clear all empties it', () => {
  const db = rows();
  recordTmdbMoves(db, Array.from({ length: TMDB_MOVES_MAX + 5 }, (_, i) => ({ kind: 'movie' as const, itemId: `m${i}`, from: i, to: i + 1 })));
  const moves = readTmdbMoves(db);
  expect(moves.length).toBe(TMDB_MOVES_MAX);
  expect(moves[0].itemId).toBe('m5');
  clearAll(db);
  expect(readTmdbMoves(db)).toEqual([]);
});

test('a junk stored value reads as no moves (and is replaced by the next record)', () => {
  const db = rows();
  db.prepare("insert into meta(key, value) values ('tmdb_moves', 'not json')").run();
  expect(readTmdbMoves(db)).toEqual([]);
  recordTmdbMoves(db, [{ kind: 'movie', itemId: 'a', from: 1, to: 2 }]);
  expect(readTmdbMoves(db).length).toBe(1);
});

test('clear all keeps the numbering going (a confirmation still on its way cannot drop new moves)', () => {
  const db = rows();
  recordTmdbMoves(db, [{ kind: 'movie', itemId: 'a', from: 1, to: 2 }, { kind: 'movie', itemId: 'b', from: 3, to: 4 }]);
  clearAll(db);
  recordTmdbMoves(db, [{ kind: 'movie', itemId: 'c', from: 5, to: 6 }]);
  ackTmdbMoves(db, 2);                                   // the old confirmation arrives late
  expect(readTmdbMoves(db).map((m) => [m.seq, m.itemId])).toEqual([[3, 'c']]);
});

test('a confirmation and new moves recorded at the same time (two connections) lose nothing', () => {
  const file = `${mkdtempSync(path.join(tmpdir(), 'moves-'))}/data.sqlite`;
  const a = new DatabaseSync(file); createSchema(a); a.exec('pragma journal_mode = wal');
  const b = new DatabaseSync(file, { timeout: 0 });
  recordTmdbMoves(a, [{ kind: 'movie', itemId: 'a', from: 1, to: 2 }]);
  // Between the confirmation's read and its write, the sync lane records a move on its own connection.
  let pending = true;
  const raced = { prepare: (sql: string) => { const st = a.prepare(sql); if (!sql.startsWith('select value from meta')) return st;
    return { get: (...args: never[]) => { const r = st.get(...args); if (pending) { try { recordTmdbMoves(b, [{ kind: 'movie', itemId: 'b', from: 3, to: 4 }]); pending = false; } catch { /* busy: the confirmation holds the lock */ } } return r; } }; },
    exec: (sql: string) => a.exec(sql) } as never;
  ackTmdbMoves(raced, 1);
  if (pending) recordTmdbMoves(b, [{ kind: 'movie', itemId: 'b', from: 3, to: 4 }]);
  expect(readTmdbMoves(a).map((m) => [m.seq, m.itemId])).toEqual([[2, 'b']]);
});
