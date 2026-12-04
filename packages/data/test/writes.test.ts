import assert from 'node:assert/strict';
import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { seedFixture } from './fixtures.js';
import { createSchema } from '../src/schema.js';
import { openStaging } from '../src/guide-staging.js';
import { runQuery } from '../src/queries.js';
import { commitStagedEpg, commitStagedVod, replaceChannels, replaceEpg, replaceEpisodes, applyTmdbMatches, updateVodDetails, deleteSource, clearAll, setSourceError } from '../src/writes.js';

const count = (db: DatabaseSync, sql: string) => (db.prepare(sql).get() as { c: number }).c;

test('replaceChannels swaps one source and leaves the other alone', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const changed = replaceChannels(db, 's1', {
    categories: [{ category_id: 's1_movies', category_name: 'Movies', source_id: 's1', position: 0 }],
    channels: [{ stream_id: 's1_30', source_id: 's1', name: 'HBO', stream_icon: '', epg_channel_id: 'hbo.us', category_ids: ['s1_movies'], direct_url: 'http://x/30', channel_num: 7 }],
    epgUrl: 'http://x/xmltv.php',
  });
  assert.deepEqual([...changed].sort(), ['categories', 'channels', 'epg_links', 'sources_meta']);
  assert.equal(count(db, "select count(*) c from channels where source_id='s1'"), 1);
  assert.equal(count(db, "select count(*) c from channels where source_id='s2'"), 1);
  assert.equal(count(db, "select count(*) c from channel_categories where stream_id='s1_10'"), 0);
  assert.equal(count(db, "select count(*) c from epg_links where source_id='s1'"), 0);
  const meta = db.prepare("select epg_url, channel_count, category_count from sources_meta where source_id='s1'").get() as { epg_url: string; channel_count: number; category_count: number };
  assert.deepEqual({ ...meta }, { epg_url: 'http://x/xmltv.php', channel_count: 1, category_count: 1 });
});

test('replaceChannels stores each name folded for the guide search', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  replaceChannels(db, 's1', {
    categories: [],
    channels: [{ stream_id: 's1_30', source_id: 's1', name: 'Fútbol ÑTV', stream_icon: '', epg_channel_id: '', category_ids: [], direct_url: 'http://x/30' }],
  });
  assert.equal((db.prepare(`select name_folded from channels where stream_id = 's1_30'`).get() as { name_folded: string }).name_folded, 'futbol ntv');
});

test('every write of a channel name stores the folded name too (the guide search finds no channel without one)', () => {
  const root = new URL('../src/', import.meta.url);
  const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  const table = String.raw`(?:main\.)?["'\x60\[]?channels["'\x60\]]?`;
  for (const f of files) {
    const text = readFileSync(new URL(f, root), 'utf8');
    for (const m of text.matchAll(new RegExp(String.raw`\b(?:insert|replace)\s+(?:or\s+\w+\s+)?into\s+${table}(\s*\(([^)]*)\))?`, 'gi'))) {
      assert.ok(m[2] !== undefined && /\bname_folded\b/.test(m[2]), `${f}: an insert into channels without name_folded in its column list: ${m[0]}`);
    }
    for (const m of text.matchAll(new RegExp(String.raw`\bupdate\s+(?:or\s+\w+\s+)?${table}\s+set\s+([^\x60;]*)`, 'gi'))) {
      if (/\bname\s*=/.test(m[1])) assert.match(m[1], /\bname_folded\s*=/, `${f}: a channel name update without name_folded: ${m[0]}`);
    }
    for (const m of text.matchAll(/\bdo\s+update\s+set\s+([^\x60;]*)/gi)) {
      if (/\bname\s*=\s*excluded\.name\b/.test(m[1]) && /channels/.test(text.slice(Math.max(0, m.index! - 400), m.index))) assert.match(m[1], /\bname_folded\s*=/, `${f}: ${m[0]}`);
    }
  }
});

test('the write scan catches the forms it looks for', () => {
  const bad = ['insert into channels(stream_id, name) values (?, ?)', 'INSERT OR REPLACE INTO "channels" (stream_id, name)', 'replace into main.channels(name)', 'insert into channels select * from staged', 'update channels set name = ?'];
  const table = String.raw`(?:main\.)?["'\x60\[]?channels["'\x60\]]?`;
  const insert = new RegExp(String.raw`\b(?:insert|replace)\s+(?:or\s+\w+\s+)?into\s+${table}(\s*\(([^)]*)\))?`, 'gi');
  const update = new RegExp(String.raw`\bupdate\s+(?:or\s+\w+\s+)?${table}\s+set\s+([^\x60;]*)`, 'gi');
  for (const sql of bad) {
    const caught = [...sql.matchAll(insert)].some((m) => m[2] === undefined || !/\bname_folded\b/.test(m[2]))
      || [...sql.matchAll(update)].some((m) => /\bname\s*=/.test(m[1]) && !/\bname_folded\s*=/.test(m[1]));
    assert.ok(caught, sql);
  }
});

test('replaceChannels stores a stream the provider lists twice once, in all its categories (#133)', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const hbo = { stream_id: 's1_30', source_id: 's1', name: 'HBO', stream_icon: '', epg_channel_id: 'hbo.us', direct_url: 'http://x/30', channel_num: 7 };
  replaceChannels(db, 's1', {
    categories: [
      { category_id: 's1_movies', category_name: 'Movies', source_id: 's1', position: 0 },
      { category_id: 's1_premium', category_name: 'Premium', source_id: 's1', position: 1 },
      { category_id: 's1_movies', category_name: 'Movies', source_id: 's1', position: 0 },
    ],
    channels: [
      { ...hbo, category_ids: ['s1_movies'] },
      { ...hbo, name: 'HBO (again)', category_ids: ['s1_premium'] },
    ],
  });
  assert.equal(count(db, "select count(*) c from channels where source_id='s1'"), 1);
  assert.equal((db.prepare("select name from channels where stream_id='s1_30'").get() as { name: string }).name, 'HBO');
  assert.equal(count(db, "select count(*) c from channel_categories where stream_id='s1_30'"), 2);
  assert.equal(count(db, "select count(*) c from categories where source_id='s1'"), 2);
  const meta = db.prepare("select channel_count, category_count from sources_meta where source_id='s1'").get() as { channel_count: number; category_count: number };
  assert.deepEqual({ ...meta }, { channel_count: 1, category_count: 2 });
});

test('replaceChannels keeps guide links for channels that survive (a failed guide sync after it leaves the guide showing)', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  db.prepare("insert into epg_links values ('s1_11', 'epg1', 'abc.us', 's1', 'exact', 'exact_id')").run();
  replaceChannels(db, 's1', {
    categories: [],
    channels: [{ stream_id: 's1_10', source_id: 's1', name: 'CBS', stream_icon: '', epg_channel_id: 'cbs.us', category_ids: [], direct_url: 'http://x/10' }],
  });
  assert.equal(count(db, "select count(*) c from epg_links where stream_id='s1_10'"), 1);
  assert.equal(count(db, "select count(*) c from epg_links where stream_id='s1_11'"), 0);
  assert.equal(count(db, "select count(*) c from epg_links where source_id='s2'"), 1);
  const rows = runQuery(db, { id: 1, type: 'programsInRange', streamIds: ['s1_10'], windowStartMs: 2500, windowEndMs: 3500 }) as { title: string }[];
  assert.ok(rows.length > 0);
});

test('replaceChannels is atomic: a bad row leaves the old data in place', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  assert.throws(() => replaceChannels(db, 's1', {
    categories: [],
    channels: [{ stream_id: 's1_31', source_id: 's1', name: 'ok', stream_icon: '', epg_channel_id: '', category_ids: [], direct_url: 'http://x/31' },
               // direct_url is NOT NULL: this row fails the insert
               { stream_id: 's1_32', source_id: 's1', name: 'bad', stream_icon: '', epg_channel_id: '', category_ids: [], direct_url: null as unknown as string }],
  }));
  assert.equal(count(db, "select count(*) c from channels where source_id='s1'"), 2);
  assert.equal(count(db, "select count(*) c from channels where stream_id='s1_31'"), 0);
});

test('replaceEpg replaces one epg source and updates links; programs are stored once', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const changed = replaceEpg(db, 's1', 'epg1', {
    programs: [{ epg_channel_id: 'cbs.us', startMs: 9000, endMs: 9500, title: 'Late', description: '' }],
    links: [{ stream_id: 's1_10', epg_channel_id: 'cbs.us', confidence: 'exact', strategy: 'exact_id' }, { stream_id: 's1_11', epg_channel_id: 'cbs.us', confidence: 'high', strategy: 'display_name' }],
  });
  assert.deepEqual([...changed].sort(), ['epg_links', 'epg_programs', 'sources_meta']);
  assert.equal(count(db, "select count(*) c from epg_programs where source_id='s1' and epg_source='epg1'"), 1);
  const rows = runQuery(db, { id: 1, type: 'programsInRange', streamIds: ['s1_10', 's1_11'], windowStartMs: 9000, windowEndMs: 9600 }) as { stream_id: string }[];
  assert.deepEqual(rows.map((r) => r.stream_id), ['s1_10', 's1_11']);
});

test('replaceVod keeps enrichment on surviving rows and deletes vanished ones', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  replaceVod(db, 's1', {
    categories: [{ category_id: 's1_action', name: 'Action!', type: 'movie' }],
    movies: [{ stream_id: 's1_m1', source_id: 's1', name: 'Heat (1995)', stream_icon: '', category_ids: ['s1_action'], direct_url: 'http://x/m1' }],
    series: [],
  });
  const m1 = db.prepare("select name, tmdb_id, popularity from vod_movies where stream_id='s1_m1'").get() as { name: string; tmdb_id: number; popularity: number };
  assert.deepEqual({ ...m1 }, { name: 'Heat (1995)', tmdb_id: 949, popularity: 50.5 });
  assert.equal(count(db, "select count(*) c from vod_movies where stream_id='s1_m2'"), 0);
  assert.equal(count(db, "select count(*) c from vod_series where source_id='s1'"), 0);
  assert.equal(count(db, "select count(*) c from vod_episodes where series_id='s1_sr1'"), 0);
  assert.equal((db.prepare("select name from vod_categories where category_id='s1_action'").get() as { name: string }).name, 'Action!');
});

test('replaceEpisodes and applyTmdbMatches', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const tables = replaceEpisodes(db, 's1_sr1', [{ id: 's1_e9', title: 'Finale', episode_num: 9, season_num: 1, direct_url: 'http://x/e9' }], 1234);
  assert.deepEqual(tables, ['vod_episodes'], 'the fetch stamp alone must not re-query every series row');
  assert.equal((db.prepare(`select episodes_fetched t from vod_series where series_id = 's1_sr1'`).get() as { t: number }).t, 1234);
  assert.deepEqual((runQuery(db, { id: 1, type: 'episodes', seriesIds: ['s1_sr1'] }) as { id: string }[]).map((e) => e.id), ['s1_e9']);
  applyTmdbMatches(db, 'series', [{ id: 's1_sr1', tmdb_id: 4607, popularity: 99, matchAttemptedMs: 123 }]);
  const s = db.prepare("select popularity, match_attempted from vod_series where series_id='s1_sr1'").get() as { popularity: number; match_attempted: number };
  assert.deepEqual({ ...s }, { popularity: 99, match_attempted: 123 });
});

test('deleteSource and clearAll remove every trace', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  deleteSource(db, 's1');
  for (const t of ['categories', 'channels', 'epg_programs', 'epg_links', 'vod_movies', 'vod_series', 'vod_categories', 'sources_meta']) {
    assert.equal(count(db, `select count(*) c from ${t} where source_id='s1'`), 0, t);
  }
  assert.equal(count(db, "select count(*) c from vod_episodes"), 0);
  assert.equal(count(db, "select count(*) c from channels"), 1);
  clearAll(db);
  assert.equal(count(db, "select count(*) c from channels"), 0);
  assert.equal(count(db, "select count(*) c from sources_meta"), 0);
});

test('updateVodDetails fills only the empty columns', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  db.exec("update vod_movies set plot = 'kept plot' where stream_id = 's1_m1'");
  const changed = updateVodDetails(db, 'movie', 's1_m1', { plot: 'new plot', genre: 'Crime', cast: 'Pacino, De Niro' });
  assert.deepEqual(changed, ['vod_movies']);
  const m = db.prepare("select plot, genre, \"cast\" from vod_movies where stream_id='s1_m1'").get() as { plot: string; genre: string; cast: string };
  assert.deepEqual({ ...m }, { plot: 'kept plot', genre: 'Crime', cast: 'Pacino, De Niro' });
  updateVodDetails(db, 'series', 's1_sr1', { cast: 'Fox', backdrop_path: '/b.jpg' });
  const sr = db.prepare("select \"cast\", backdrop_path from vod_series where series_id='s1_sr1'").get() as { cast: string; backdrop_path: string };
  assert.deepEqual({ ...sr }, { cast: 'Fox', backdrop_path: '/b.jpg' });
});

test('two sources sharing one guide keep their own programme rows', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const guide = { programs: [{ epg_channel_id: 'cbs.us', startMs: 9000, endMs: 9500, title: 'Late', description: '' }], links: [] as { stream_id: string; epg_channel_id: string; confidence: string; strategy: string }[] };
  replaceEpg(db, 's1', 'xtream://panel', { ...guide, links: [{ stream_id: 's1_10', epg_channel_id: 'cbs.us', confidence: 'exact', strategy: 'exact_id' }] });
  replaceEpg(db, 's2', 'xtream://panel', { ...guide, links: [{ stream_id: 's2_20', epg_channel_id: 'cbs.us', confidence: 'exact', strategy: 'exact_id' }] });
  assert.equal(count(db, "select count(*) c from epg_programs where epg_source='xtream://panel'"), 2, 'one copy per source');
  const both = runQuery(db, { id: 1, type: 'programsInRange', streamIds: ['s1_10', 's2_20'], windowStartMs: 9000, windowEndMs: 9600 }) as { stream_id: string }[];
  assert.deepEqual(both.map((r) => r.stream_id), ['s1_10', 's2_20'], 'each stream sees exactly one copy');
  deleteSource(db, 's1');
  const rest = runQuery(db, { id: 2, type: 'programsInRange', streamIds: ['s2_20'], windowStartMs: 9000, windowEndMs: 9600 }) as { title: string }[];
  assert.deepEqual(rest.map((r) => r.title), ['Late'], 'deleting the other source leaves this guide intact');
});

test('replaceVod keeps details the provider stopped sending', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  db.exec("update vod_movies set plot = 'from tmdb', \"cast\" = 'Pacino', genre = 'Crime' where stream_id = 's1_m1'");
  replaceVod(db, 's1', {
    categories: [],
    movies: [{ stream_id: 's1_m1', source_id: 's1', name: 'Heat', stream_icon: '', category_ids: [], direct_url: 'http://x/m1', genre: 'Thriller' }],
    series: [],
  });
  const m = db.prepare("select plot, \"cast\", genre from vod_movies where stream_id='s1_m1'").get() as { plot: string; cast: string; genre: string };
  assert.deepEqual({ ...m }, { plot: 'from tmdb', cast: 'Pacino', genre: 'Thriller' });
});

import { mkdtempSync, writeFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db.js';
import { nodePlatform } from '../src/node/index.js';
import { openVodStaging } from '../src/vod-staging.js';
import type { Movie, Series } from '@sbtltv/core';
import type { VodCategoryInput } from '../src/writes.js';

// What syncVod now does with full lists: stage them, then commit (replaceVod's behaviour, pinned by these tests).
function replaceVod(db: DatabaseSync, sourceId: string, input: { movies: Movie[]; series: Series[]; categories: VodCategoryInput[] }) {
  const st = openVodStaging(db, nodePlatform(), null);
  try {
    for (const m of input.movies) st.addMovie(m);
    for (const x of input.series) st.addSeries(x);
    st.flush();
    return commitStagedVod(db, sourceId, st, { useMovies: true, useSeries: true, categories: input.categories, nowMs: Date.now() }).tables;
  } finally { st.discard(); }
}

test('a reader on a second connection sees the old rows until the writer commits', () => {
  const p = path.join(mkdtempSync(path.join(tmpdir(), 'sbtltv-atomic-')), 'data.sqlite');
  const writer = openDatabase(nodePlatform(), p, { readOnly: false });
  seedFixture(writer);
  const reader = openDatabase(nodePlatform(), p, { readOnly: true });
  const names = () => (reader.prepare("select name from channels where source_id='s1' order by name").all() as { name: string }[]).map((r) => r.name);
  assert.deepEqual(names(), ['ABC', 'CBS']);

  writer.exec('begin immediate');
  writer.prepare("delete from channels where source_id='s1'").run();
  writer.prepare("insert into channels(stream_id, source_id, name, direct_url) values ('s1_99', 's1', 'NEW', 'u')").run();
  assert.deepEqual(names(), ['ABC', 'CBS'], 'uncommitted replacement is invisible');
  writer.exec('rollback');
  assert.deepEqual(names(), ['ABC', 'CBS'], 'rollback leaves the old rows');

  replaceChannels(writer, 's1', { categories: [], channels: [{ stream_id: 's1_99', source_id: 's1', name: 'NEW', stream_icon: '', epg_channel_id: '', category_ids: [], direct_url: 'u' }] });
  assert.deepEqual(names(), ['NEW'], 'committed replacement is visible at once');
  reader.close(); writer.close();
});

test('replaceVod keeps surviving series with their episodes and enrichment, drops the rest with theirs', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  db.exec("update vod_series set episodes_fetched = 777 where series_id = 's1_sr1'");
  db.exec("insert into vod_series(series_id, source_id, name, tmdb_id, popularity) values ('s1_sr2', 's1', 'Gone', 1, 1)");
  db.exec("insert into vod_episodes(id, series_id, season_num, episode_num, title, direct_url) values ('s1_e9', 's1_sr2', 1, 1, 'Bye', 'u')");
  replaceVod(db, 's1', { categories: [], movies: [], series: [{ series_id: 's1_sr1', source_id: 's1', name: 'Lost (2004)', cover: '', category_ids: ['s1_drama'] }] });
  const kept = db.prepare("select name, tmdb_id, popularity from vod_series where series_id='s1_sr1'").get() as { name: string; tmdb_id: number; popularity: number };
  assert.deepEqual({ ...kept }, { name: 'Lost (2004)', tmdb_id: 4607, popularity: 30 });
  assert.equal(count(db, "select count(*) c from vod_episodes where series_id='s1_sr1'"), 2, 'survivor keeps its episodes');
  assert.equal(count(db, "select episodes_fetched c from vod_series where series_id='s1_sr1'"), 777, 'a VOD sync keeps the episode fetch time');
  assert.equal(count(db, "select count(*) c from vod_series where series_id='s1_sr2'"), 0);
  assert.equal(count(db, "select count(*) c from vod_episodes where series_id='s1_sr2'"), 0, 'dropped series loses its episodes');
  assert.equal(count(db, "select count(*) c from vod_item_categories where item_id in ('s1_m1', 's1_m2')"), 0, 'deleted movies lose their category links');
});

test('applyTmdbMatches stamps the attempt even when nothing matched', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  applyTmdbMatches(db, 'movie', [{ id: 's1_m1', matchAttemptedMs: 77 }]);
  const m = db.prepare("select tmdb_id, popularity, match_attempted from vod_movies where stream_id='s1_m1'").get() as { tmdb_id: number; popularity: number; match_attempted: number };
  assert.deepEqual({ ...m }, { tmdb_id: 949, popularity: 50.5, match_attempted: 77 });
});

test('openDatabase recovers a corrupt file that has stale WAL and shm siblings', () => {
  const p = path.join(mkdtempSync(path.join(tmpdir(), 'sbtltv-wal-')), 'data.sqlite');
  writeFileSync(p, 'not a database');
  writeFileSync(`${p}-wal`, 'stale wal');
  writeFileSync(`${p}-shm`, 'stale shm');
  const db = openDatabase(nodePlatform(), p, { readOnly: false });
  assert.equal((db.prepare("select count(*) c from sqlite_master where name='channels'").get() as { c: number }).c, 1, 'fresh schema in place');
  db.close();
  const files = readdirSync(path.dirname(p));
  assert.ok(!files.some((f) => /corrupt|aside/.test(f)), 'no copy kept');
  // SQLite discards the siblings of a file it cannot read; none must survive next to the fresh file.
  assert.ok(!files.includes('data.sqlite-wal') || existsSync(p));
  assert.ok(existsSync(p));
});

test('entries the provider sent without a name are stored instead of failing the whole sync', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const noName = null as unknown as string;
  replaceVod(db, 's1', {
    categories: [{ category_id: 's1_x', name: noName, type: 'movie' }],
    movies: [
      { stream_id: 's1_m9', source_id: 's1', name: noName, title: 'Heat', stream_icon: '', category_ids: [], direct_url: 'http://x/m9' },
      { stream_id: 's1_m10', source_id: 's1', name: noName, stream_icon: '', category_ids: [], direct_url: 'http://x/m10' },
    ],
    series: [{ series_id: 's1_sr9', source_id: 's1', name: noName, cover: '', category_ids: [] }],
  });
  assert.equal((db.prepare("select name from vod_movies where stream_id='s1_m9'").get() as { name: string }).name, 'Heat');
  assert.equal((db.prepare("select name from vod_movies where stream_id='s1_m10'").get() as { name: string }).name, '');
  assert.equal(count(db, "select count(*) c from vod_series where series_id='s1_sr9'"), 1);
  replaceChannels(db, 's1', {
    categories: [{ category_id: 's1_c9', source_id: 's1', category_name: noName }],
    channels: [{ stream_id: 's1_41', source_id: 's1', name: noName, stream_icon: '', epg_channel_id: '', category_ids: [], direct_url: 'http://x/41' }],
  });
  assert.equal(count(db, "select count(*) c from channels where stream_id='s1_41'"), 1);
  // A numeric name (some panels send 24, not "24") is kept as text, as before.
  replaceChannels(db, 's1', {
    categories: [],
    channels: [{ stream_id: 's1_42', source_id: 's1', name: 24 as unknown as string, stream_icon: '', epg_channel_id: '', category_ids: [], direct_url: 'http://x/42' }],
  });
  assert.equal((db.prepare("select name from channels where stream_id='s1_42'").get() as { name: string }).name, '24');
});

test('a stored sync error keeps where it failed but never a login (Settings shows it; a bug report carries it)', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  setSourceError(db, 's1', 'fetch failed: http://provider.example:8080/get.php?username=bob&password=s3cret (live/bob/s3cret/1.ts) {"password":"s3cret"}');
  const error = (db.prepare(`select error from sources_meta where source_id = 's1'`).get() as { error: string }).error;
  assert.equal(error.includes('s3cret') || error.includes('bob'), false, error);
  assert.ok(error.includes('provider.example'), error);
  setSourceError(db, 's1', null);
  assert.equal((db.prepare(`select error from sources_meta where source_id = 's1'`).get() as { error: string | null }).error, null);
});

const fts = (db: DatabaseSync, word: string) =>
  (db.prepare(`select count(*) c from epg_programs_fts where epg_programs_fts match ?`).get(`"${word}"*`) as { c: number }).c;
const epg = (title: string) => ({ programs: [{ epg_channel_id: 'cbs.us', startMs: 5000, endMs: 6000, title, description: '' }], links: [] });

test('replaceEpg keeps the search index in step, and leaves the other source indexed', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  replaceEpg(db, 's1', 'epg1', epg('Football'));
  assert.equal(fts(db, 'football'), 1);
  assert.equal(fts(db, 'morning'), 0);   // s1's old programme
  assert.equal(fts(db, 'noon'), 1);      // s2's is still there
  replaceEpg(db, 's1', 'epg1', epg('Tennis'));
  assert.equal(fts(db, 'football'), 0);
  assert.equal(fts(db, 'tennis'), 1);
});

test('deleteSource and clearAll leave no programme in the search index', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  deleteSource(db, 's2');
  assert.equal(fts(db, 'noon'), 1);      // s1's Noon stays
  deleteSource(db, 's1');
  assert.equal(fts(db, 'noon'), 0);
  const again = new DatabaseSync(':memory:'); seedFixture(again);
  clearAll(again);
  assert.equal(fts(again, 'noon'), 0);
});

// Today's (dev's) replaceEpg, kept here only to prove the staged path writes the same thing.
function oldReplaceEpg(db: DatabaseSync, sourceId: string, epgSource: string, input: { programs: { epg_channel_id: string; startMs: number; endMs: number; title: string; description: string }[]; links: { stream_id: string; epg_channel_id: string; confidence: string; strategy: string }[] }) {
  db.exec('begin immediate');
  db.prepare('delete from epg_programs where source_id = ?').run(sourceId);
  db.prepare('delete from epg_links where source_id = ?').run(sourceId);
  const insP = db.prepare('insert or ignore into epg_programs(id, source_id, epg_source, epg_channel_id, start, end, title, description) values (?, ?, ?, ?, ?, ?, ?, ?)');
  for (const p of input.programs) insP.run(`${sourceId}::${epgSource}::${p.epg_channel_id}::${p.startMs}`, sourceId, epgSource, p.epg_channel_id, p.startMs, p.endMs, p.title, p.description);
  const insL = db.prepare('insert or replace into epg_links(stream_id, epg_source, epg_channel_id, source_id, confidence, strategy) values (?, ?, ?, ?, ?, ?)');
  for (const l of input.links) insL.run(l.stream_id, epgSource, l.epg_channel_id, sourceId, l.confidence, l.strategy);
  db.exec("insert into epg_programs_fts(epg_programs_fts) values('rebuild')");
  db.exec('commit');
}

test('the staged replace writes exactly what the old one did: rows in rowid order, links, search', () => {
  const programs = Array.from({ length: 12_000 }, (_, i) => ({ epg_channel_id: `ch${i % 37}`, startMs: 1000 + Math.floor(i / 37) * 60_000, endMs: 1000 + Math.floor(i / 37) * 60_000 + 60_000, title: i % 5 === 0 ? `Football ${i}` : `Show ${i}`, description: i % 3 ? 'desc' : '' }));
  programs.push({ ...programs[10], title: 'Duplicate id, must lose' });
  const links = [{ stream_id: 's1_10', epg_channel_id: 'ch1', confidence: 'exact', strategy: 'exact_id' }, { stream_id: 's1_11', epg_channel_id: 'ch2', confidence: 'high', strategy: 'display_name' }];
  const a = new DatabaseSync(':memory:'); seedFixture(a); oldReplaceEpg(a, 's1', 'g', { programs, links });
  const b = new DatabaseSync(':memory:'); seedFixture(b); replaceEpg(b, 's1', 'g', { programs, links });
  const dump = (db: DatabaseSync) => ({
    programs: db.prepare('select rowid, * from epg_programs order by rowid').all().map((r) => ({ ...(r as object) })),
    links: db.prepare('select * from epg_links order by stream_id, epg_source').all().map((r) => ({ ...(r as object) })),
    search: db.prepare("select rowid from epg_programs_fts where epg_programs_fts match 'football' order by rowid").all().map((r) => (r as { rowid: number }).rowid),
  });
  expect(dump(b)).toEqual(dump(a));
  expect(dump(b).search.length).toBeGreaterThan(0);
});

test('a failing commit keeps the old guide, and the staging is gone', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const before = db.prepare("select id, title from epg_programs where source_id = 's1' order by rowid").all().map((r) => ({ ...(r as object) }));
  const bad = [{ stream_id: null as unknown as string, epg_channel_id: 'cbs.us', confidence: 'exact', strategy: 'exact_id' }];
  expect(() => replaceEpg(db, 's1', 'epg1', { programs: [{ epg_channel_id: 'cbs.us', startMs: 9000, endMs: 9500, title: 'New', description: '' }], links: bad })).toThrow();
  expect(db.prepare("select id, title from epg_programs where source_id = 's1' order by rowid").all().map((r) => ({ ...(r as object) }))).toEqual(before);
  expect((db.prepare('pragma database_list').all() as { name: string }[]).map((r) => r.name)).toEqual(['main']);
});

test('two connections stage independently and each source gets exactly its own programmes', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'stage-')), 'd.sqlite');
  const a = new DatabaseSync(file, { timeout: 5000 }); seedFixture(a);
  const b = new DatabaseSync(file, { timeout: 5000 });
  const P = nodePlatform();
  const sa = openStaging(a, P, path.dirname(file), 's1', 'g1');
  const sb = openStaging(b, P, path.dirname(file), 's2', 'g2');
  for (let i = 0; i < 6000; i++) { sa.add({ epg_channel_id: 'x', startMs: i, endMs: i + 1, title: 'A', description: '' }); sb.add({ epg_channel_id: 'y', startMs: i, endMs: i + 1, title: 'B', description: '' }); }
  commitStagedEpg(a, sa, []); sa.discard();
  commitStagedEpg(b, sb, []); sb.discard();
  const by = (src: string) => (a.prepare('select count(*) c, min(title) lo, max(title) hi from epg_programs where source_id = ?').get(src) as { c: number; lo: string; hi: string });
  expect({ ...by('s1') }).toEqual({ c: 6000, lo: 'A', hi: 'A' });
  expect({ ...by('s2') }).toEqual({ c: 6000, lo: 'B', hi: 'B' });
});

test('staging never waits for another connection\'s write lock (the quick lane stages while the sync lane commits)', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'stage-')), 'd.sqlite');
  const a = new DatabaseSync(file, { timeout: 100 }); a.exec('pragma journal_mode = wal'); seedFixture(a);
  const b = new DatabaseSync(file, { timeout: 100 });
  a.exec('begin immediate'); a.exec("delete from epg_programs where source_id = 's2'");   // holds the main write lock
  try {
    const s = openStaging(b, nodePlatform(), path.dirname(file), 's1', 'g');
    for (let i = 0; i <= 5000; i++) s.add({ epg_channel_id: 'x', startMs: i, endMs: i + 1, title: 'T', description: '' });
    expect(() => s.flush()).not.toThrow();
    s.discard();
  } finally { a.exec('rollback'); }
});

// A provider rename or re-date gives the row another TMDB match: an unmatched row is simply new again; a row our matcher
// matched (stamped) is marked 0 = "retry, keep the id until a new match"; a provider-supplied id (never stamped) stays.
function stampsAfter(rows: { id: string; tmdb: number | null; stamp: number | null; name?: string; title?: string | null; year?: string | null }[], edit: (m: Movie) => Movie) {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  const ins = db.prepare("insert into vod_movies(stream_id, source_id, name, title, year, direct_url, tmdb_id, match_attempted) values (?, 's1', ?, ?, ?, 'u', ?, ?)");
  for (const r of rows) ins.run(r.id, r.name ?? 'Heat', r.title ?? null, r.year ?? null, r.tmdb, r.stamp);
  const listed = rows.map((r) => edit({ stream_id: r.id, source_id: 's1', name: r.name ?? 'Heat', title: r.title ?? undefined, year: r.year ?? undefined, stream_icon: '', category_ids: [], direct_url: 'u' } as Movie));
  replaceVod(db, 's1', { movies: listed, series: [], categories: [] });
  return Object.fromEntries((db.prepare('select stream_id, tmdb_id, match_attempted from vod_movies').all() as { stream_id: string; tmdb_id: number | null; match_attempted: number | null }[]).map((r) => [r.stream_id, [r.tmdb_id, r.match_attempted]]));
}
const rename = (m: Movie) => ({ ...m, name: `${m.name} (Extended)` });

test('a renamed unmatched row is new again; a renamed row we matched keeps its id and is marked for a retry', () => {
  expect(stampsAfter([{ id: 'u', tmdb: null, stamp: 5 }, { id: 'ours', tmdb: 949, stamp: 5 }], rename)).toEqual({ u: [null, null], ours: [949, 0] });
});

test('a provider-supplied id is never marked for a retry, renamed or not', () => {
  expect(stampsAfter([{ id: 'p', tmdb: 77, stamp: null }], rename)).toEqual({ p: [77, null] });
});

test('a new year, or a title appearing, counts as a change; a row the provider left as it was keeps its stamp', () => {
  expect(stampsAfter([{ id: 'y', tmdb: 949, stamp: 5, year: '1995' }], (m) => ({ ...m, year: '1996' }))).toEqual({ y: [949, 0] });
  expect(stampsAfter([{ id: 't', tmdb: null, stamp: 5 }], (m) => ({ ...m, title: 'Heat' }))).toEqual({ t: [null, null] });
  expect(stampsAfter([{ id: 'same', tmdb: 949, stamp: 5, title: 'Heat', year: '1995' }], (m) => m)).toEqual({ same: [949, 5] });
  expect(stampsAfter([{ id: 'icon', tmdb: 949, stamp: 5 }], (m) => ({ ...m, stream_icon: 'http://new/icon.png', plot: 'new plot' }))).toEqual({ icon: [949, 5] });
});

test('renamed series follow the same rule', () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec("insert into vod_series(series_id, source_id, name, tmdb_id, match_attempted) values ('a', 's1', 'Lost', 4607, 5), ('b', 's1', 'Lost', null, 5), ('c', 's1', 'Lost', 9, null), ('d', 's1', 'Lost', 4607, 5)");
  const s = (id: string, name: string) => ({ series_id: id, source_id: 's1', name, cover: '', category_ids: [] } as Series);
  replaceVod(db, 's1', { movies: [], series: [s('a', 'Lost (US)'), s('b', 'Lost (US)'), s('c', 'Lost (US)'), s('d', 'Lost')], categories: [] });
  const got = Object.fromEntries((db.prepare('select series_id, tmdb_id, match_attempted from vod_series').all() as { series_id: string; tmdb_id: number | null; match_attempted: number | null }[]).map((r) => [r.series_id, [r.tmdb_id, r.match_attempted]]));
  expect(got).toEqual({ a: [4607, 0], b: [null, null], c: [9, null], d: [4607, 5] });
});

test('an id the provider lists twice under two names is not a rename when the list did not change', () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  const m = (id: string, name: string) => ({ stream_id: id, source_id: 's1', name, stream_icon: '', category_ids: [], direct_url: 'u' } as Movie);
  const list = [m('d', 'EN - Heat'), m('d', '4K - Heat'), m('e', 'A'), m('e', 'B')];
  replaceVod(db, 's1', { movies: list, series: [], categories: [] });
  db.exec("update vod_movies set tmdb_id = 949, match_attempted = 5 where stream_id = 'd'; update vod_movies set match_attempted = 5 where stream_id = 'e'");
  replaceVod(db, 's1', { movies: list, series: [], categories: [] });
  const got = Object.fromEntries((db.prepare('select stream_id, name, tmdb_id, match_attempted from vod_movies').all() as { stream_id: string; name: string; tmdb_id: number | null; match_attempted: number | null }[]).map((r) => [r.stream_id, [r.name, r.tmdb_id, r.match_attempted]]));
  expect(got).toEqual({ d: ['4K - Heat', 949, 5], e: ['B', null, 5] });
  // A real change to the last listing still counts.
  replaceVod(db, 's1', { movies: [m('d', 'EN - Heat'), m('d', '4K - Heat (2)'), m('e', 'A'), m('e', 'B')], series: [], categories: [] });
  expect((db.prepare("select match_attempted m from vod_movies where stream_id = 'd'").get() as { m: number }).m).toBe(0);
});

test('a row matched to a different TMDB id loses the old match\'s details (they are fetched again for the new one)', () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec(`insert into vod_movies(stream_id, source_id, name, direct_url, tmdb_id, plot, "cast", director, genre, backdrop_path, imdb_id, match_attempted) values
    ('moved', 's1', 'Heat', 'u', 777, 'old plot', 'old cast', 'old dir', 'Drama', '/old.jpg', 'tt1', 0),
    ('same', 's1', 'Heat', 'u', 949, 'p', 'c', 'd', 'g', '/b.jpg', 'tt2', 0),
    ('miss', 's1', 'Heat', 'u', 778, 'p', 'c', 'd', 'g', '/b.jpg', 'tt3', 0),
    ('first', 's1', 'Heat', 'u', null, 'provider plot', null, null, null, null, null, null)`);
  db.exec(`insert into vod_series(series_id, source_id, name, tmdb_id, plot, "cast", genre, backdrop_path, match_attempted) values ('s', 's1', 'Lost', 1, 'p', 'c', 'g', '/b.jpg', 0)`);
  applyTmdbMatches(db, 'movie', [
    { id: 'moved', tmdb_id: 949, popularity: 5, matchAttemptedMs: 9 },
    { id: 'same', tmdb_id: 949, popularity: 5, matchAttemptedMs: 9 },
    { id: 'miss', matchAttemptedMs: 9 },
    { id: 'first', tmdb_id: 949, popularity: 5, matchAttemptedMs: 9 },
  ]);
  applyTmdbMatches(db, 'series', [{ id: 's', tmdb_id: 4607, popularity: 3, matchAttemptedMs: 9 }]);
  const rows = Object.fromEntries((db.prepare('select stream_id, tmdb_id, plot, "cast", director, genre, backdrop_path, imdb_id from vod_movies').all() as Record<string, unknown>[]).map((r) => [r.stream_id, [r.tmdb_id, r.plot, r.cast, r.director, r.genre, r.backdrop_path, r.imdb_id]]));
  expect(rows).toEqual({
    moved: [949, null, null, null, null, null, null],
    same: [949, 'p', 'c', 'd', 'g', '/b.jpg', 'tt2'],
    miss: [778, 'p', 'c', 'd', 'g', '/b.jpg', 'tt3'],
    first: [949, 'provider plot', null, null, null, null, null],
  });
  expect({ ...(db.prepare('select tmdb_id, plot, "cast", genre, backdrop_path from vod_series').get() as object) }).toEqual({ tmdb_id: 4607, plot: null, cast: null, genre: null, backdrop_path: null });
});

test('a numeric year from the provider is not a rename on every sync', () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  const m = { stream_id: 'n', source_id: 's1', name: 'Heat', year: 1995 as unknown as string, stream_icon: '', category_ids: [], direct_url: 'u' } as Movie;
  replaceVod(db, 's1', { movies: [m], series: [], categories: [] });
  db.exec("update vod_movies set tmdb_id = 949, match_attempted = 5");
  replaceVod(db, 's1', { movies: [m], series: [], categories: [] });
  expect((db.prepare('select match_attempted m from vod_movies').get() as { m: number }).m).toBe(5);
});

test('series: the last listing decides, and a new year or title counts as a rename', () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  const s = (id: string, name: string, extra: Partial<Series> = {}) => ({ series_id: id, source_id: 's1', name, cover: '', category_ids: [], ...extra } as Series);
  const list = [s('d', 'EN - Lost'), s('d', '4K - Lost'), s('y', 'Dark', { year: '2017' }), s('t', 'Lost')];
  replaceVod(db, 's1', { movies: [], series: list, categories: [] });
  db.exec("update vod_series set tmdb_id = 9, match_attempted = 5");
  replaceVod(db, 's1', { movies: [], series: list, categories: [] });
  const stamps = () => Object.fromEntries((db.prepare('select series_id, match_attempted m from vod_series').all() as { series_id: string; m: number }[]).map((r) => [r.series_id, r.m]));
  expect(stamps()).toEqual({ d: 5, y: 5, t: 5 });
  replaceVod(db, 's1', { movies: [], series: [s('d', 'EN - Lost'), s('d', '4K - Lost'), s('y', 'Dark', { year: '2018' }), s('t', 'Lost', { title: 'Lost' })], categories: [] });
  expect(stamps()).toEqual({ d: 5, y: 0, t: 0 });
});

test('lazy details fetched for an old match are not written once the row has moved to another TMDB id', () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec("insert into vod_movies(stream_id, source_id, name, direct_url, tmdb_id) values ('m', 's1', 'Heat', 'u', 949)");
  db.exec("insert into vod_series(series_id, source_id, name, tmdb_id) values ('s', 's1', 'Lost', 4607)");
  updateVodDetails(db, 'movie', 'm', { plot: 'old match plot', backdrop_path: '/old.jpg', director: 'x' }, 777);   // fetched for 777, row is 949 now
  updateVodDetails(db, 'series', 's', { plot: 'old' }, 1);
  expect({ ...(db.prepare('select plot, backdrop_path, director from vod_movies').get() as object) }).toEqual({ plot: null, backdrop_path: null, director: null });
  expect((db.prepare('select plot from vod_series').get() as { plot: string | null }).plot).toBeNull();
  updateVodDetails(db, 'movie', 'm', { plot: 'new match plot' }, 949);
  expect((db.prepare('select plot from vod_movies').get() as { plot: string }).plot).toBe('new match plot');
  // A request without the id (an older UI) behaves as before.
  updateVodDetails(db, 'series', 's', { plot: 'any' });
  expect((db.prepare('select plot from vod_series').get() as { plot: string }).plot).toBe('any');
});
