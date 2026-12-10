import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { createSchema, readTmdbMoves, recordTmdbMoves, type Db } from '@sbtltv/data';
import { ackAllTmdbMoves, confirmMoves, movesUpTo } from './moves';

const db = () => { const d = new DatabaseSync(':memory:'); createSchema(d as unknown as Db); return d as unknown as Db; };

test('confirms every recorded move (the TV has no watchlist/progress to carry them to)', () => {
  const d = db();
  recordTmdbMoves(d, [{ kind: 'movie', itemId: 'a', from: 1, to: 2 }, { kind: 'series', itemId: 'b', from: 3, to: 4 }]);
  expect(ackAllTmdbMoves(d)).toBe(2);
  expect(readTmdbMoves(d)).toEqual([]);
});
test('nothing recorded: nothing written', () => {
  expect(ackAllTmdbMoves(db())).toBe(0);
});
test('numbering goes on after a confirm (a later move is not dropped by an old confirm)', () => {
  const d = db();
  recordTmdbMoves(d, [{ kind: 'movie', itemId: 'a', from: 1, to: 2 }]);
  ackAllTmdbMoves(d);
  recordTmdbMoves(d, [{ kind: 'movie', itemId: 'c', from: 5, to: 6 }]);
  expect(readTmdbMoves(d).map((m) => m.itemId)).toEqual(['c']);
  expect(readTmdbMoves(d)[0].seq).toBe(2);
});
test('confirms only what it read: a move recorded before the confirm commits stays (PR C lanes)', () => {
  const d = db();
  recordTmdbMoves(d, [{ kind: 'movie', itemId: 'a', from: 1, to: 2 }]);
  let injected = false;
  const racing = new Proxy(d as object, { get(t, k) {
    const v = Reflect.get(t, k);
    if (k !== 'exec') return typeof v === 'function' ? v.bind(t) : v;
    return (sql: string) => { (v as (s: string) => void).call(t, sql); if (sql === 'begin immediate' && !injected) { injected = true; recordTmdbMoves(d, [{ kind: 'movie', itemId: 'late', from: 7, to: 8 }]); } };
  } }) as Db;
  expect(ackAllTmdbMoves(racing)).toBe(1);
  expect(readTmdbMoves(d).map((m) => m.itemId)).toEqual(['late']);
});

test('the host must name its moves policy; ack-all confirms, anything else is refused', () => {
  const d = db();
  recordTmdbMoves(d, [{ kind: 'movie', itemId: 'a', from: 1, to: 2 }]);
  expect(confirmMoves(d, 'ack-all')).toBe(1);
  expect(() => confirmMoves(d, undefined as never)).toThrow('TMDB moves policy');
});

test('movesUpTo: the last recorded seq under ack-all, null when nothing is recorded, refused without a policy', () => {
  const d = db();
  expect(movesUpTo(d, 'ack-all')).toBe(null);
  recordTmdbMoves(d, [{ kind: 'movie', itemId: 'a', from: 1, to: 2 }, { kind: 'movie', itemId: 'b', from: 3, to: 4 }]);
  expect(movesUpTo(d, 'ack-all')).toBe(2);
  expect(readTmdbMoves(d)).toHaveLength(2);   // reading writes nothing (the quick lane's job confirms)
  expect(() => movesUpTo(d, undefined as never)).toThrow('TMDB moves policy');
});

test("policy 'ui': the data worker confirms nothing (the UI carries the moves into the lists, then confirms them)", () => {
  const d = db();
  recordTmdbMoves(d, [{ kind: 'movie', itemId: 'a', from: 1, to: 2 }]);
  expect(movesUpTo(d, 'ui')).toBe(null);
  expect(confirmMoves(d, 'ui')).toBe(0);
  expect(readTmdbMoves(d)).toHaveLength(1);
});
