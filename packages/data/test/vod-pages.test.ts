import assert from 'node:assert/strict';
import { test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { vodLetter, type VodLetters, type VodPageRow } from '@sbtltv/core';
import { createSchema } from '../src/schema.js';
import { runQuery, vodPageQuery } from '../src/queries.js';
import { seeded } from './fixtures.js';

// Movies (or series) for source s1 unless given; categories via vod_item_categories.
function seedVod(names: string[], opts: { kind?: 'movie' | 'series'; source?: string; category?: string; idPrefix?: string } = {}): DatabaseSync {
  const db = new DatabaseSync(':memory:'); createSchema(db); addVod(db, names, opts); return db;
}
function addVod(db: DatabaseSync, names: string[], { kind = 'movie', source = 's1', category, idPrefix = source }: { kind?: 'movie' | 'series'; source?: string; category?: string; idPrefix?: string } = {}): void {
  const ins = kind === 'movie'
    ? db.prepare(`insert into vod_movies(stream_id, source_id, name, direct_url, stream_icon, year, rating) values (?, ?, ?, 'u', ?, ?, ?)`)
    : db.prepare(`insert into vod_series(series_id, source_id, name, cover, year, rating) values (?, ?, ?, ?, ?, ?)`);
  const cat = db.prepare(`insert into vod_item_categories(item_id, item_type, category_id) values (?, ?, ?)`);
  names.forEach((name, i) => {
    const id = `${idPrefix}_${kind[0]}${i}`;
    ins.run(id, source, name, i % 3 === 0 ? '' : `http://img/${i}.jpg`, i % 2 ? '1999' : null, i % 2 ? '7.1' : null);
    if (category) cat.run(id, kind, category);
  });
}
const letters = (db: DatabaseSync, over: Record<string, unknown> = {}) =>
  runQuery(db, { id: 1, type: 'vodLetters', kind: 'movie', by: { kind: 'all' }, sourceIds: [], ...over } as never) as VodLetters;
// The order every page follows, straight from SQL (reference).
function fullOrder(db: DatabaseSync, where = '1'): { id: string; name: string }[] {
  return (db.prepare(`select stream_id as id, name from vod_movies where ${where} order by name collate nocase, stream_id`).all() as { id: string; name: string }[]).map((r) => ({ ...r }));
}

test('vodLetters: counts per letter, # for anything not an ASCII letter, starts where each letter begins', () => {
  const db = seedVod(['alien', 'Alien', '12 Angry Men', 'Zodiac', 'Élite', 'brazil', ' Spaced', '[Rec]', 'Babe', '日本']);
  const r = letters(db);
  assert.equal(r.total, 10);
  const order = fullOrder(db);
  for (const l of r.letters) {
    if (l.letter === '#') { assert.equal(l.start, 0); continue; }
    assert.equal(vodLetter(order[l.start].name), l.letter, `${l.letter} starts at ${l.start}`);
    assert.ok(l.start === 0 || vodLetter(order[l.start - 1].name) !== l.letter, `${l.letter} block starts exactly at ${l.start}`);
  }
  const want = new Map<string, number>(); for (const { name } of order) want.set(vodLetter(name), (want.get(vodLetter(name)) ?? 0) + 1);
  assert.deepEqual(Object.fromEntries(r.letters.map((l) => [l.letter, l.count])), Object.fromEntries(want));
  assert.deepEqual(r.letters.map((l) => l.letter), ['#', 'A', 'B', 'Z']);   // rail order, letters with titles only
});

test('vodLetters: empty library and empty category', () => {
  const db = seedVod([]);
  assert.deepEqual(letters(db), { total: 0, letters: [] });
  addVod(db, ['Alien'], { category: 'c1' });
  assert.deepEqual(letters(db, { by: { kind: 'categories', categoryIds: ['nope'] } }), { total: 0, letters: [] });
});

test('vodLetters: sources and categories narrow the counts; series work the same', () => {
  const db = seedVod(['Alien', 'Babe'], { category: 'c1' });
  addVod(db, ['Avatar', 'Cars'], { source: 's2' });
  addVod(db, ['Lost', 'Atlanta'], { kind: 'series' });
  assert.equal(letters(db).total, 4);
  assert.equal(letters(db, { sourceIds: ['s2'] }).total, 2);
  assert.equal(letters(db, { by: { kind: 'categories', categoryIds: ['c1'] } }).total, 2);
  assert.deepEqual(letters(db, { kind: 'series' }).letters.map((l) => [l.letter, l.start]), [['A', 0], ['L', 1]]);
});

test('vodLetters fuzz: every letter start lands on its first title', () => {
  const rnd = seeded(9);
  const starts = ['', ' ', '1', '#', '[', '_', '~', 'a', 'A', 'b', 'B', 'z', 'Z', 'é', 'É', 'ı', '日', '🎬', 'm', 'M', 'q'];
  const names = Array.from({ length: 2000 }, () => starts[Math.floor(rnd() * starts.length)] + ['lien', 'abe', ' x', '', 'zz'][Math.floor(rnd() * 5)]);
  const db = seedVod(names);
  const r = letters(db); const order = fullOrder(db);
  assert.equal(r.total, order.length);
  assert.equal(r.letters.reduce((n, l) => n + l.count, 0), order.length);
  for (const l of r.letters) if (l.letter !== '#') {
    assert.equal(vodLetter(order[l.start].name), l.letter);
    assert.equal(order.slice(l.start, l.start + l.count).every((x) => vodLetter(x.name) === l.letter), true, `${l.letter} is one block`);
  }
});

const page = (db: DatabaseSync, at: unknown, over: Record<string, unknown> = {}) =>
  runQuery(db, { id: 1, type: 'vodPage', kind: 'movie', by: { kind: 'all' }, sourceIds: [], at, limit: 7, ...over } as never) as VodPageRow[];
// Every row, page by page, forwards from the top or backwards from the end.
function walk(db: DatabaseSync, dir: 'after' | 'before', over: Record<string, unknown> = {}): VodPageRow[] {
  const out: VodPageRow[] = [];
  let p = dir === 'after' ? page(db, { kind: 'letter', letter: '#' }, over) : page(db, { kind: 'before', key: { name: '\u{10FFFF}', id: '\u{10FFFF}' } }, over);
  while (p.length) {
    if (dir === 'after') out.push(...p); else out.unshift(...p);
    const edge = dir === 'after' ? p[p.length - 1] : p[0];
    p = page(db, { kind: dir, key: { name: edge.name, id: edge.id } }, over);
  }
  return out;
}
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

test('vodPage: paging forwards and backwards gives every title once, in order (case-insensitive ties included)', () => {
  const db = seedVod(['alien', 'Alien', 'ALIEN', 'alien', 'Babe', 'babe', '12 Monkeys', 'Zodiac', 'Élite', ' Spaced', 'Cars', 'cars 2', 'Up', 'up', 'UP', 'Her', 'her', '日本', '🎬', '']);
  const order = fullOrder(db);
  assert.deepEqual(ids(walk(db, 'after')), ids(order));
  assert.deepEqual(ids(walk(db, 'before')), ids(order));
});

test('vodPage: rows carry the slim fields; no poster is null', () => {
  const db = seedVod(['Alien', 'Babe', 'Cars']);
  const rows = page(db, { kind: 'letter', letter: '#' });
  assert.deepEqual(rows.map((r) => ({ ...r })), [
    { id: 's1_m0', name: 'Alien', poster: null, year: null, rating: null },
    { id: 's1_m1', name: 'Babe', poster: 'http://img/1.jpg', year: '1999', rating: '7.1' },
    { id: 's1_m2', name: 'Cars', poster: 'http://img/2.jpg', year: null, rating: null },
  ]);
});

test('vodPage: a letter page starts where vodLetters says that letter starts', () => {
  const rnd = seeded(4);
  const starts = ['', '1', '[', '~', 'a', 'B', 'c', 'Z', 'é', '日', 'm', 'M'];
  const db = seedVod(Array.from({ length: 500 }, (_, i) => starts[Math.floor(rnd() * starts.length)] + `x${i}`));
  const order = fullOrder(db);
  for (const l of letters(db).letters) assert.deepEqual(ids(page(db, { kind: 'letter', letter: l.letter })), ids(order.slice(l.start, l.start + 7)), l.letter);
});

test('vodPage: a cursor row deleted by a sync still continues from its place', () => {
  const db = seedVod(['Alien', 'Babe', 'Cars', 'Dune', 'Eraserhead']);
  const first = page(db, { kind: 'letter', letter: '#' }, { limit: 2 });
  db.exec(`delete from vod_movies where stream_id = '${first[1].id}'`);
  assert.deepEqual(page(db, { kind: 'after', key: { name: first[1].name, id: first[1].id } }, { limit: 2 }).map((r) => r.name), ['Cars', 'Dune']);
});

test('vodPage: sources, categories and series; empty results', () => {
  const db = seedVod(['Alien', 'Babe'], { category: 'c1' });
  addVod(db, ['Avatar'], { source: 's2' });
  addVod(db, ['Lost', 'Atlanta'], { kind: 'series' });
  assert.deepEqual(page(db, { kind: 'letter', letter: '#' }, { sourceIds: ['s2'] }).map((r) => r.name), ['Avatar']);
  assert.deepEqual(page(db, { kind: 'letter', letter: '#' }, { by: { kind: 'categories', categoryIds: ['c1'] } }).map((r) => r.name), ['Alien', 'Babe']);
  assert.deepEqual(page(db, { kind: 'letter', letter: '#' }, { kind: 'series' }).map((r) => r.name), ['Atlanta', 'Lost']);
  assert.deepEqual(page(db, { kind: 'letter', letter: 'Q' }), []);
  assert.deepEqual(page(seedVod([]), { kind: 'letter', letter: '#' }), []);
});

test('vodPage: the default page is 60 rows', () => {
  const db = seedVod(Array.from({ length: 100 }, (_, i) => `t${String(i).padStart(3, '0')}`));
  assert.equal((runQuery(db, { id: 1, type: 'vodPage', kind: 'movie', by: { kind: 'all' }, sourceIds: [], at: { kind: 'letter', letter: '#' } } as never) as VodPageRow[]).length, 60);
});

test('vodPage seeks to its position in the name index (cost does not grow with depth), for every position', () => {
  const db = seedVod([]);
  const at = [{ kind: 'after', key: { name: 'm', id: 'x' } }, { kind: 'before', key: { name: 'm', id: 'x' } }, { kind: 'letter', letter: 'M' }] as const;
  for (const kind of ['movie', 'series'] as const) for (const a of at) for (const sourceIds of [[], ['s1', 's2']]) {
    const { sql, params } = vodPageQuery(kind, { kind: 'all' }, sourceIds, a, 60);
    const plan = (db.prepare(`explain query plan ${sql}`).all(params) as { detail: string }[]).map((r) => r.detail).join(' | ');
    assert.match(plan, /SEARCH vod_\w+ USING (COVERING )?INDEX vod_\w+_name_nocase/, `${kind} ${JSON.stringify(a)}: ${plan}`);
    assert.doesNotMatch(plan, /TEMP B-TREE/, plan);
  }
  const { sql, params } = vodPageQuery('movie', { kind: 'all' }, [], { kind: 'letter', letter: '#' }, 60);   // the top: a scan from the start, in order
  assert.doesNotMatch((db.prepare(`explain query plan ${sql}`).all(params) as { detail: string }[]).map((r) => r.detail).join(' | '), /TEMP B-TREE/);
});

test('vodPage with several sources: every page walk gives exactly the selected sources, in the one order', () => {
  const db = seedVod(['Alien', 'babe', 'Cars', 'alien', 'Zed'], { source: 's1' });
  addVod(db, ['Avatar', 'Babe', 'ZZ Top', 'cars'], { source: 's2' });
  addVod(db, ['Arrival', 'Brazil', 'Cube'], { source: 's3' });
  const want = fullOrder(db, `source_id in ('s1', 's3')`);
  assert.deepEqual(ids(walk(db, 'after', { sourceIds: ['s1', 's3'] })), ids(want));
  assert.deepEqual(ids(walk(db, 'before', { sourceIds: ['s1', 's3'] })), ids(want));
});
