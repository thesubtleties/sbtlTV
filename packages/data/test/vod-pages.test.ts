import assert from 'node:assert/strict';
import { test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { vodLetter, type VodLetters, type VodPageRow } from '@sbtltv/core';
import { createSchema } from '../src/schema.js';
import { runQuery, vodPageSql } from '../src/queries.js';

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
function fullOrder(db: DatabaseSync, kind: 'movie' | 'series' = 'movie', where = '1'): { id: string; name: string }[] {
  const [t, id] = kind === 'movie' ? ['vod_movies', 'stream_id'] : ['vod_series', 'series_id'];
  return (db.prepare(`select ${id} as id, name from ${t} where ${where} order by name collate nocase, ${id}`).all() as { id: string; name: string }[]).map((r) => ({ ...r }));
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
  let seed = 9; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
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
  let p = dir === 'after' ? page(db, { letter: '#' }, over) : page(db, { before: { name: '\u{10FFFF}', id: '\u{10FFFF}' } }, over);
  while (p.length) {
    if (dir === 'after') out.push(...p); else out.unshift(...p);
    const edge = dir === 'after' ? p[p.length - 1] : p[0];
    p = page(db, { [dir]: { name: edge.name, id: edge.id } }, over);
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
  const rows = page(db, { letter: '#' });
  assert.deepEqual(rows.map((r) => ({ ...r })), [
    { id: 's1_m0', name: 'Alien', poster: null, year: null, rating: null },
    { id: 's1_m1', name: 'Babe', poster: 'http://img/1.jpg', year: '1999', rating: '7.1' },
    { id: 's1_m2', name: 'Cars', poster: 'http://img/2.jpg', year: null, rating: null },
  ]);
});

test('vodPage: a letter page starts where vodLetters says that letter starts', () => {
  let seed = 4; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const starts = ['', '1', '[', '~', 'a', 'B', 'c', 'Z', 'é', '日', 'm', 'M'];
  const db = seedVod(Array.from({ length: 500 }, (_, i) => starts[Math.floor(rnd() * starts.length)] + `x${i}`));
  const order = fullOrder(db);
  for (const l of letters(db).letters) assert.deepEqual(ids(page(db, { letter: l.letter })), ids(order.slice(l.start, l.start + 7)), l.letter);
});

test('vodPage: a cursor row deleted by a sync still continues from its place', () => {
  const db = seedVod(['Alien', 'Babe', 'Cars', 'Dune', 'Eraserhead']);
  const first = page(db, { letter: '#' }, { limit: 2 });
  db.exec(`delete from vod_movies where stream_id = '${first[1].id}'`);
  assert.deepEqual(page(db, { after: { name: first[1].name, id: first[1].id } }, { limit: 2 }).map((r) => r.name), ['Cars', 'Dune']);
});

test('vodPage: sources, categories and series; empty results', () => {
  const db = seedVod(['Alien', 'Babe'], { category: 'c1' });
  addVod(db, ['Avatar'], { source: 's2' });
  addVod(db, ['Lost', 'Atlanta'], { kind: 'series' });
  assert.deepEqual(page(db, { letter: '#' }, { sourceIds: ['s2'] }).map((r) => r.name), ['Avatar']);
  assert.deepEqual(page(db, { letter: '#' }, { by: { kind: 'categories', categoryIds: ['c1'] } }).map((r) => r.name), ['Alien', 'Babe']);
  assert.deepEqual(page(db, { letter: '#' }, { kind: 'series' }).map((r) => r.name), ['Atlanta', 'Lost']);
  assert.deepEqual(page(db, { letter: 'Q' }), []);
  assert.deepEqual(page(seedVod([]), { letter: '#' }), []);
});

test('vodPage: the default page is 60 rows', () => {
  const db = seedVod(Array.from({ length: 100 }, (_, i) => `t${String(i).padStart(3, '0')}`));
  assert.equal((runQuery(db, { id: 1, type: 'vodPage', kind: 'movie', by: { kind: 'all' }, sourceIds: [], at: { letter: '#' } } as never) as VodPageRow[]).length, 60);
});

test('vodPage seeks to its position in the name index (cost does not grow with depth), for every position', () => {
  const db = seedVod([]);
  for (const kind of ['movie', 'series'] as const) for (const at of [{ after: { name: 'm', id: 'x' } }, { before: { name: 'm', id: 'x' } }, { letter: 'M' }] as const) {
    const plan = (db.prepare(`explain query plan ${vodPageSql(kind, { kind: 'all' }, at)}`).all({ $sources: '[]', $limit: 60, ...('letter' in at ? { $l: 'M' } : { $n: 'm', $i: 'x' }) }) as { detail: string }[]).map((r) => r.detail).join(' | ');
    assert.match(plan, /SEARCH vod_(movies|series) USING INDEX vod_(movies|series)_name_nocase \(name[<>]\?\)/, `${kind} ${JSON.stringify(at)}: ${plan}`);
    assert.doesNotMatch(plan, /TEMP B-TREE/, plan);
  }
});
