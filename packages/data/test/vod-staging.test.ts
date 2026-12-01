import assert from 'node:assert/strict';
import { test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { Movie, Series } from '@sbtltv/core';
import { createSchema } from '../src/schema.js';
import { nodePlatform } from '../src/node/index.js';
import { openVodStaging } from '../src/vod-staging.js';
import { commitStagedVod, type VodCategoryInput } from '../src/writes.js';
import { referenceReplaceVod } from './vod-reference.js';

const NOW = 1_764_000_000_000;
const dump = (db: DatabaseSync) => Object.fromEntries(['vod_movies', 'vod_series', 'vod_item_categories', 'vod_categories', 'vod_episodes', 'sources_meta']
  .map((t) => [t, db.prepare(`select * from ${t} order by 1, 2, 3`).all()]));

function seed(db: DatabaseSync) {
  createSchema(db);
  db.exec(`insert into vod_movies(stream_id, source_id, name, direct_url, plot, tmdb_id, popularity, match_attempted, added) values
    ('s1_1','s1','Old', 'u0', 'kept plot', 11, 3.5, 99, 5), ('s1_gone','s1','Gone', 'u0', null, null, null, null, 5), ('s2_1','s2','Other source', 'u0', null, null, null, null, 5);
    insert into vod_series(series_id, source_id, name, cover, tmdb_id) values ('s1_a','s1','Show','c', 7), ('s1_b','s1','Vanishing','c', null), ('s1_1','s1','Same id as a movie','c', null);
    insert into vod_episodes(id, series_id, season_num, episode_num, title, direct_url) values ('e1','s1_a',1,1,'t','u'), ('e2','s1_b',1,1,'t','u');
    insert into vod_item_categories(item_id, item_type, category_id) values ('s1_1','movie','s1_vod_1'), ('s1_gone','movie','s1_vod_1'), ('s1_a','series','s1_series_1'), ('s1_1','series','s1_series_1');`);
}

let seedN = 3; const rnd = () => (seedN = (seedN * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
const maybe = <T>(v: T) => (rnd() < 0.5 ? v : undefined);
function randomMovies(): Movie[] {
  return Array.from({ length: Math.floor(rnd() * 8) }, () => ({
    stream_id: pick(['s1_1', 's1_2', 's1_3', 's1_new']), source_id: 's1', name: pick(['Heat', '', 'Heat']), title: maybe('T'),
    year: maybe(pick(['1995', 2001] as never[])), stream_icon: pick(['', 'i']), direct_url: 'u', plot: maybe(pick(['', 'p'])),
    cast: maybe('c'), director: maybe(''), genre: maybe('g'), release_date: maybe(''), rating: maybe(pick(['7', 8] as never[])),
    tmdb_id: maybe(pick([1, 2])), category_ids: pick([[], ['s1_vod_1'], ['s1_vod_1', 's1_vod_2']]),
  })) as Movie[];
}
// Series ids include s1_1, which is also a movie id: Xtream numbers movies and series separately.
function randomSeries(): Series[] {
  return Array.from({ length: Math.floor(rnd() * 6) }, () => ({
    series_id: pick(['s1_a', 's1_c', 's1_1']), source_id: 's1', name: pick(['Show', 'New', undefined]), title: maybe('T'), year: maybe('2001'),
    cover: pick(['', 'c2']), plot: maybe(''), cast: maybe('c'), genre: maybe('g'), release_date: maybe('d'), rating: maybe('5'),
    tmdb_id: maybe(9), category_ids: pick([[], ['s1_series_1']]),
  })) as Series[];
}

test('staged commit equals replaceVod on random lists (duplicates, empty fields, enrichment, vanished rows)', () => {
  for (let n = 0; n < 200; n++) {
    const movies = randomMovies(); const series = randomSeries();
    const categories: VodCategoryInput[] = [{ category_id: 's1_vod_1', name: 'Action', type: 'movie' }, { category_id: 's1_series_1', name: 'Drama', type: 'series' }];
    const a = new DatabaseSync(':memory:'); seed(a); referenceReplaceVod(a, 's1', { movies, series, categories }, NOW);
    const b = new DatabaseSync(':memory:'); seed(b);
    const st = openVodStaging(b, nodePlatform(), null);
    for (const m of movies) st.addMovie(m);
    for (const s of series) st.addSeries(s);
    st.flush();
    try { commitStagedVod(b, 's1', st, { useMovies: true, useSeries: true, categories, nowMs: NOW }); } finally { st.discard(); }
    assert.deepEqual(dump(b), dump(a), `case ${n}`);
  }
});

test('a half that is not used is left exactly as it was (as re-applying the stored rows did)', () => {
  const movies = randomMovies();
  const a = new DatabaseSync(':memory:'); seed(a);
  const stored = (db: DatabaseSync) => db.prepare(`select series_id, source_id, name, title, year, cover, plot, "cast", genre, release_date, rating, tmdb_id,
    (select json_group_array(category_id) from vod_item_categories ic where ic.item_id = s.series_id and ic.item_type = 'series') as cats from vod_series s where source_id = 's1'`).all()
    .map((r: any) => ({ ...r, cover: r.cover ?? '', category_ids: JSON.parse(r.cats) })) as unknown as Series[];
  const existingCats: VodCategoryInput[] = [{ category_id: 's1_series_1', name: 'Drama', type: 'series' }];
  const categories: VodCategoryInput[] = [{ category_id: 's1_vod_1', name: 'Action', type: 'movie' }, ...existingCats];
  referenceReplaceVod(a, 's1', { movies, series: stored(a), categories }, NOW);
  const b = new DatabaseSync(':memory:'); seed(b);
  const st = openVodStaging(b, nodePlatform(), null);
  for (const m of movies) st.addMovie(m);
  st.flush();
  try { commitStagedVod(b, 's1', st, { useMovies: true, useSeries: false, categories, nowMs: NOW }); } finally { st.discard(); }
  assert.deepEqual(dump(b), dump(a));
});

test("a half that is not used keeps its links even when its ids equal the other half's (movies only, series only)", () => {
  for (const [useMovies, useSeries] of [[true, false], [false, true]] as const) {
    const movies = [{ stream_id: 's1_1', source_id: 's1', name: 'M', stream_icon: '', direct_url: 'u', category_ids: ['s1_vod_1'] }] as Movie[];
    const series = [{ series_id: 's1_1', source_id: 's1', name: 'S', cover: '', category_ids: ['s1_series_1'] }] as Series[];
    const categories: VodCategoryInput[] = [{ category_id: 's1_vod_1', name: 'Action', type: 'movie' }, { category_id: 's1_series_1', name: 'Drama', type: 'series' }];
    const b = new DatabaseSync(':memory:'); seed(b);
    const before = b.prepare("select item_type, category_id from vod_item_categories where item_id = 's1_1' order by 1, 2").all();
    const st = openVodStaging(b, nodePlatform(), null);
    if (useMovies) for (const m of movies) st.addMovie(m);
    if (useSeries) for (const x of series) st.addSeries(x);
    st.flush();
    try { commitStagedVod(b, 's1', st, { useMovies, useSeries, categories, nowMs: NOW }); } finally { st.discard(); }
    const kept = useMovies ? 'series' : 'movie';
    const keptLinks = b.prepare("select item_type, category_id from vod_item_categories where item_id = 's1_1' and item_type = ? order by 2").all(kept);
    assert.deepEqual(keptLinks, before.filter((r: any) => r.item_type === kept), `use movies ${useMovies}, series ${useSeries}`);
  }
});

test('the commit flushes what is still buffered, and reports how many movies it removed', () => {
  const b = new DatabaseSync(':memory:'); seed(b);
  const st = openVodStaging(b, nodePlatform(), null);
  st.addMovie({ stream_id: 's1_1', source_id: 's1', name: 'Kept', stream_icon: '', direct_url: 'u', category_ids: [] } as Movie);
  // no flush: the commit must not see an empty staging table (that would delete every movie of the source)
  let out;
  try { out = commitStagedVod(b, 's1', st, { useMovies: true, useSeries: false, categories: [], nowMs: NOW }); } finally { st.discard(); }
  assert.deepEqual(b.prepare("select stream_id from vod_movies where source_id = 's1' order by 1").all().map((r: any) => r.stream_id), ['s1_1']);
  assert.equal(out.removedMovies, 1);   // s1_gone
  assert.ok(out.tables.includes('vod_movies'));
});

test('a list longer than one staging batch (2,000 rows) equals replaceVod too', () => {
  const movies = Array.from({ length: 4321 }, (_, i) => ({ stream_id: `s1_${i % 3000}`, source_id: 's1', name: `M${i}`, stream_icon: '', direct_url: `u${i}`,
    plot: i % 2 ? '' : `p${i}`, category_ids: i % 5 ? ['s1_vod_1'] : [] })) as Movie[];
  const categories: VodCategoryInput[] = [{ category_id: 's1_vod_1', name: 'Action', type: 'movie' }];
  const a = new DatabaseSync(':memory:'); seed(a); referenceReplaceVod(a, 's1', { movies, series: [], categories }, NOW);
  const b = new DatabaseSync(':memory:'); seed(b);
  const st = openVodStaging(b, nodePlatform(), null);
  for (const m of movies) st.addMovie(m);
  try { commitStagedVod(b, 's1', st, { useMovies: true, useSeries: true, categories, nowMs: NOW }); } finally { st.discard(); }
  assert.deepEqual(dump(b), dump(a));
});

test('movies skipped, series applied: exactly as re-applying the stored movies did', () => {
  const series = randomSeries();
  const a = new DatabaseSync(':memory:'); seed(a);
  const storedMovies = (db: DatabaseSync) => db.prepare(`select stream_id, source_id, name, title, year, stream_icon, direct_url, plot, "cast", director, genre, release_date, duration, rating, tmdb_id,
    (select json_group_array(category_id) from vod_item_categories ic where ic.item_id = m.stream_id and ic.item_type = 'movie') as cats from vod_movies m where source_id = 's1'`).all()
    .map((r: any) => ({ ...r, stream_icon: r.stream_icon ?? '', category_ids: JSON.parse(r.cats) })) as unknown as Movie[];
  const categories: VodCategoryInput[] = [{ category_id: 's1_vod_1', name: 'Action', type: 'movie' }, { category_id: 's1_series_1', name: 'Drama', type: 'series' }];
  referenceReplaceVod(a, 's1', { movies: storedMovies(a), series, categories }, NOW);
  const b = new DatabaseSync(':memory:'); seed(b);
  const st = openVodStaging(b, nodePlatform(), null);
  for (const x of series) st.addSeries(x);
  try { commitStagedVod(b, 's1', st, { useMovies: false, useSeries: true, categories, nowMs: NOW }); } finally { st.discard(); }
  assert.deepEqual(dump(b), dump(a));
});
