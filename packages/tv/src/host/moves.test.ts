import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { createSchema, readTmdbMoves, recordTmdbMoves, type Db } from '@sbtltv/data';
import { ackAllTmdbMoves } from './moves';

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
