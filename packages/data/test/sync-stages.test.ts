import assert from 'node:assert/strict';
import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { TITLE_NORM_VERSION, type Source, type DataTable, type SyncProgress, type Movie, type Series, type Category } from '@sbtltv/core';
import { createSchema } from '../src/schema.js';
import { nodePlatform } from '../src/node/index.js';
import { openTitles, titlesMeta } from '../src/tmdb-store.js';
import { matchBasis, readMatchBasis, saveMatchBasis, MATCH_RULES_VERSION } from '../src/tmdb-retries.js';
import { syncChannels, syncVod, syncEpisodes, matchTmdb, makeXtreamClient, xtreamVodClient, type StageContext, type ChannelClient, type VodClient } from '../src/sync-stages.js';

function ctx(db: DatabaseSync) {
  const changed: [DataTable[], string | null][] = [];
  const progress: SyncProgress[] = [];
  const c: StageContext = { db, platform: nodePlatform(), tempDir: '/tmp', tmdbPath: '/nonexistent/tmdb-titles.sqlite', stagingDir: mkdtempSync(path.join(tmpdir(), 'stg-')), allowLanSources: false, log: () => {}, progress: (p) => progress.push(p), changed: (t, s) => changed.push([t, s]) };
  return { c, changed, progress };
}
// A VodClient whose lists stream from arrays (or throw); failAfter makes a list break part-way.
function vodFake(p: { movies?: Movie[] | Error; series?: Series[] | Error; movieCats?: Category[] | Error; seriesCats?: Category[] | Error; failAfter?: number; seriesInfo?: VodClient['getSeriesInfo'] }): VodClient {
  const list = <T>(v: T[] | Error | undefined) => async (onItem: (x: T) => void) => {
    if (v instanceof Error) throw v;
    let n = 0;
    for (const x of v ?? []) { if (p.failAfter !== undefined && n === p.failAfter) throw new Error('connection reset'); onItem(x); n++; }
    return n;
  };
  const cats = (v: Category[] | Error | undefined) => async () => { if (v instanceof Error) throw v; return v ?? []; };
  return { getVodCategories: cats(p.movieCats), getSeriesCategories: cats(p.seriesCats), streamMovies: list(p.movies), streamSeries: list(p.series), getSeriesInfo: p.seriesInfo ?? (async () => []) };
}
const source: Source = { id: 's1', name: 'P', type: 'xtream', url: 'http://x', username: 'u', password: 'p', enabled: true };

test('syncChannels stores categories and channels and reports progress', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  const { c, changed, progress } = ctx(db);
  const client: ChannelClient = {
    async testConnection() { return {}; },
    async getLiveCategories() { return [{ category_id: 's1_1', category_name: 'News', source_id: 's1' }]; },
    async getLiveStreams() { return [{ stream_id: 's1_10', name: 'CBS', stream_icon: '', epg_channel_id: 'cbs.us', category_ids: ['s1_1'], direct_url: 'http://x/10', source_id: 's1' }]; },
    getServerEpgUrl() { return 'http://x/xmltv.php'; },
  };
  const out = await syncChannels(c, source, client);
  assert.equal(out?.channels.length, 1);
  assert.equal(out?.epgUrl, 'http://x/xmltv.php');
  assert.equal((db.prepare("select count(*) c from channels").get() as { c: number }).c, 1);
  assert.deepEqual(progress.map((p) => p.state), ['started', 'finished']);
  assert.ok(changed.some(([t]) => t.includes('channels')));
});

test('syncChannels keeps the old data and records the error when the fetch fails', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec("insert into channels(stream_id, source_id, name, direct_url) values ('s1_old', 's1', 'Old', 'u')");
  const { c, progress } = ctx(db);
  const client: ChannelClient = { async testConnection() { throw new Error('boom'); }, async getLiveCategories() { return []; }, async getLiveStreams() { return []; } };
  assert.equal(await syncChannels(c, source, client), null);
  assert.equal((db.prepare("select count(*) c from channels where stream_id='s1_old'").get() as { c: number }).c, 1);
  assert.equal((db.prepare("select error from sources_meta where source_id='s1'").get() as { error: string }).error, 'boom');
  assert.equal(progress.at(-1)?.state, 'failed');
});

test('syncChannels treats a failed connection test result as an error', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  const { c } = ctx(db);
  const client: ChannelClient = { async testConnection() { return { success: false, error: 'Authentication failed' }; }, async getLiveCategories() { return []; }, async getLiveStreams() { return []; } };
  assert.equal(await syncChannels(c, source, client), null);
  assert.equal((db.prepare("select error from sources_meta where source_id='s1'").get() as { error: string }).error, 'Authentication failed');
});

test('syncVod skips an empty list when data already exists, and syncEpisodes replaces a series', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec("insert into vod_movies(stream_id, source_id, name, title, year, direct_url, plot) values ('s1_m0', 's1', 'Kept (1999)', 'Kept', '1999', 'u', 'a plot')");
  const { c } = ctx(db);
  const vod = vodFake({
    movieCats: [], movies: [],
    seriesCats: [{ category_id: 's1_d', category_name: 'Drama', source_id: 's1' }],
    series: [{ series_id: 's1_sr', name: 'Lost', cover: '', category_ids: ['s1_d'], source_id: 's1' }],
    seriesInfo: async () => [{ season_number: 1, episodes: [{ id: 's1_e1', title: 'Pilot', episode_num: 1, season_num: 1, direct_url: 'u' }] }] as never,
  });
  const out = await syncVod(c, source, vod);
  assert.deepEqual(out, { movies: 1, series: 1 });
  assert.equal((db.prepare("select count(*) c from vod_movies").get() as { c: number }).c, 1, 'empty movie list did not wipe existing movies');
  const kept = db.prepare("select title, year, plot from vod_movies where stream_id='s1_m0'").get() as { title: string; year: string; plot: string };
  assert.deepEqual({ ...kept }, { title: 'Kept', year: '1999', plot: 'a plot' }, 'kept rows keep their provider fields');
  assert.equal(await syncEpisodes(c, source, vod, 's1_sr'), 1);
  assert.equal((db.prepare("select title from vod_episodes where series_id='s1_sr'").get() as { title: string }).title, 'Pilot');
});

test('syncChannels stores an imported playlist from its content and skips it when there is none', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  const { c, progress } = ctx(db);
  const imported: Source = { id: 's9', name: 'File', type: 'm3u', url: 'imported:File', enabled: true };
  const m3u = '#EXTM3U url-tvg="http://x/guide.xml"\n#EXTINF:-1 tvg-id="cbs.us" group-title="News",CBS\nhttp://x/cbs\n';
  const out = await syncChannels(c, imported, null, m3u);
  assert.equal(out?.channels.length, 1);
  assert.equal(out?.epgUrl, 'http://x/guide.xml');
  assert.equal((db.prepare("select count(*) c from channels where source_id='s9'").get() as { c: number }).c, 1);
  // A scheduled sync has nothing to fetch for an imported file: keep the rows, no error, no progress.
  progress.length = 0;
  assert.equal(await syncChannels(c, imported, null), null);
  assert.equal((db.prepare("select count(*) c from channels where source_id='s9'").get() as { c: number }).c, 1);
  assert.equal((db.prepare("select error from sources_meta where source_id='s9'").get() as { error: string | null }).error, null);
  assert.deepEqual(progress, []);
});

import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { syncEpg } from '../src/sync-stages.js';

test('syncVod replaces movies and keeps series untouched when the series fetch rejects', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec("insert into vod_series(series_id, source_id, name, tmdb_id, plot) values ('s1_sr', 's1', 'Kept', 4607, 'a plot'); insert into vod_episodes(id, series_id, season_num, episode_num, title, direct_url) values ('s1_e1', 's1_sr', 1, 1, 'Pilot', 'u')");
  const { c, progress } = ctx(db);
  const vod = vodFake({
    movieCats: [{ category_id: 's1_a', category_name: 'Action', source_id: 's1' }],
    movies: [{ stream_id: 's1_m1', name: 'Heat', stream_icon: '', category_ids: ['s1_a'], direct_url: 'u', source_id: 's1' }],
    seriesCats: new Error('panel down'), series: new Error('panel down'),
  });
  assert.deepEqual(await syncVod(c, source, vod), { movies: 1, series: 1 });
  const kept = db.prepare("select name, tmdb_id, plot from vod_series where series_id='s1_sr'").get() as { name: string; tmdb_id: number; plot: string };
  assert.deepEqual({ ...kept }, { name: 'Kept', tmdb_id: 4607, plot: 'a plot' });
  assert.equal((db.prepare("select count(*) c from vod_episodes where series_id='s1_sr'").get() as { c: number }).c, 1);
  assert.equal((db.prepare("select count(*) c from vod_movies where stream_id='s1_m1'").get() as { c: number }).c, 1);
  assert.equal(progress.at(-1)?.state, 'finished');
});

const GUIDE = `<?xml version="1.0" encoding="UTF-8"?><tv>
  <channel id="cbs.us"><display-name>CBS</display-name></channel>
  <programme start="20260921120000 +0000" stop="20260921130000 +0000" channel="cbs.us"><title>Noon</title></programme>
</tv>`;

function serve(handler: Parameters<typeof createServer>[1]): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      resolve({ url: `http://127.0.0.1:${port}`, close: () => server.close() });
    });
  });
}

const cbs = { stream_id: 's1_10', name: 'CBS', stream_icon: '', epg_channel_id: 'cbs.us', category_ids: [], direct_url: 'u', source_id: 's1' };

test('syncEpg stores the guide from the URLs that work when one of several fails', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  const { c, progress } = ctx(db);
  c.tempDir = mkdtempSync(path.join(tmpdir(), 'epg-stage-')); c.allowLanSources = true;
  const logs: string[] = []; c.log = (_cat, m) => logs.push(m);
  const { url, close } = await serve((req, res) => {
    if (req.url === '/bad') { res.writeHead(500); res.end(); return; }
    res.writeHead(200); res.end(GUIDE);
  });
  try {
    const stored = await syncEpg(c, source, [cbs], `${url}/bad, ${url}/good.xml`, 'override');
    assert.equal(stored, 1);
    assert.equal((db.prepare("select count(*) c from epg_links where stream_id='s1_10'").get() as { c: number }).c, 1);
    assert.ok(logs.some((m) => /1\/2 EPG URLs failed/.test(m)));
    assert.equal(progress.at(-1)?.state, 'finished');
  } finally { close(); }
});

test('syncEpg keeps the old guide when nothing in the new one matches, and fails cleanly when every URL fails', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec("insert into epg_programs values ('s1::old::x::1', 's1', 'old', 'x', 1, 2, 'Old', ''); insert into epg_links values ('s1_10', 'old', 'x', 's1', 'exact', 'exact_id')");
  const { c, progress } = ctx(db);
  c.tempDir = mkdtempSync(path.join(tmpdir(), 'epg-stage-')); c.allowLanSources = true;
  const { url, close } = await serve((_req, res) => { res.writeHead(200); res.end(GUIDE); });
  try {
    const unrelated = { ...cbs, stream_id: 's1_10', name: 'Zzz', epg_channel_id: 'nothing.here' };
    assert.equal(await syncEpg(c, source, [unrelated], `${url}/guide.xml`, 'override'), 0);
    assert.equal((db.prepare("select title from epg_programs").get() as { title: string }).title, 'Old', 'old programmes survive');
    assert.equal(progress.at(-1)?.state, 'finished');
  } finally { close(); }
  assert.equal(await syncEpg(c, source, [cbs], 'http://127.0.0.1:1/nothing', 'override'), 0);
  assert.equal(progress.at(-1)?.state, 'failed');
  assert.equal((db.prepare("select count(*) c from epg_programs").get() as { c: number }).c, 1, 'a failed download keeps the old guide');
});

test('data-process log lines name a source by id, never by its name', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  const { c } = ctx(db);
  const logs: string[] = []; c.log = (_cat, m) => logs.push(m);
  const named: Source = { ...source, name: 'Acme Premium TV' };
  const failing: ChannelClient = { async testConnection() { throw new Error('boom'); }, async getLiveCategories() { return []; }, async getLiveStreams() { return []; } };
  await syncChannels(c, named, failing);
  await syncChannels(c, { ...named, type: 'm3u', url: 'imported:x' }, null);
  await syncEpg(c, named, [], 'http://127.0.0.1:1/nothing', 'override');
  assert.ok(logs.length >= 4, logs.join('\n'));
  assert.deepEqual(logs.filter((m) => m.includes('Acme')), []);
  // The rematch line lives in the worker (not callable here): no log call in src/data prints a name (source.name, or a name copied from it).
  // The shared code and what stays in Electron's data folder (data-process, sync-worker).
  for (const dir of [fileURLToPath(new URL('../src/', import.meta.url)), fileURLToPath(new URL('../../electron/src/data/', import.meta.url))]) {
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts'))) {
      assert.doesNotMatch(readFileSync(path.join(dir, f), 'utf8'), /\b(?:log\(|message:)[^\n]*(?:\.name\b|\$\{name\})/, f);
    }
  }
});

test('syncEpisodes keeps a stored list when the provider sends none, leaves it unstamped, and says so', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec("insert into vod_series(series_id, source_id, name, episodes_fetched) values ('s1_sr', 's1', 'Lost', 5)");
  db.exec("insert into vod_episodes(id, series_id, season_num, episode_num, title, direct_url) values ('s1_e1', 's1_sr', 1, 1, 'Pilot', 'u')");
  const { c, changed, progress } = ctx(db);
  const vod: Pick<VodClient, 'getSeriesInfo'> = { async getSeriesInfo() { return []; } };
  assert.equal(await syncEpisodes(c, source, vod, 's1_sr'), 0);
  assert.equal((db.prepare("select count(*) c from vod_episodes where series_id='s1_sr'").get() as { c: number }).c, 1, 'stored list kept');
  assert.equal((db.prepare("select episodes_fetched t from vod_series").get() as { t: number }).t, 5, 'not stamped fresh');
  assert.deepEqual(changed, []);
  assert.deepEqual(progress.at(-1), { sourceId: 's1', stage: 'episodes', state: 'finished', seriesId: 's1_sr', counts: { episodes: 0 } });
});

// The TMDB tests never reach the network: a download means the cache logic slipped, and fails loudly here.
const offline = { async downloadToFile(): Promise<never> { throw new Error('offline'); }, async fetchToFile(): Promise<never> { throw new Error('offline'); } };
function titlesCache(c: StageContext, loadedAt: number, origin = 'enriched') {
  c.tmdbPath = path.join(mkdtempSync(path.join(tmpdir(), 'tmdb-')), 'tmdb-titles.sqlite');
  c.tempDir = mkdtempSync(path.join(tmpdir(), 'tmdb-tmp-'));
  c.platform = { ...c.platform, net: offline };
  const t = openTitles(c.platform, c.tmdbPath, () => {});
  t.exec(`create table movie_titles(norm text not null, id integer not null, year integer, popularity real not null);
    insert into movie_titles values ('heat', 1, 1986, 99), ('heat', 949, 1995, 50);
    create table series_titles(norm text not null, id integer not null, year integer, popularity real not null);
    insert into series_titles values ('lost', 4607, 2004, 30);
    insert into meta(kind, loaded_at, origin, norm_version) values ('movie', ${loadedAt}, '${origin}', ${TITLE_NORM_VERSION}), ('series', ${loadedAt}, '${origin}', ${TITLE_NORM_VERSION})`);
  t.close();
}

test('matchTmdb matches new movie and series rows from the titles cache, stamps every attempt, and leaves rows already tried alone', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec(`insert into vod_movies(stream_id, source_id, name, title, year, direct_url, match_attempted) values
    ('s1_m1', 's1', 'Heat (1995)', 'Heat', '1995', 'u', null), ('s1_m2', 's1', 'Nothing Like It', null, null, 'u', null),
    ('s1_m3', 's1', 'Heat', 'Heat', null, 'u', 5)`);
  db.exec("insert into vod_series(series_id, source_id, name) values ('s1_sr1', 's1', 'Lost')");
  const { c, progress } = ctx(db);
  titlesCache(c, Date.now());
  // Rows already tried against this very table stay alone (a new table or matcher retries them: see the retry tests).
  { const t = openTitles(c.platform, c.tmdbPath, () => {}); saveMatchBasis(db, 's1', 'movie', matchBasis(titlesMeta(t, 'movie')!)); t.close(); }
  await matchTmdb(c, source);
  const got = db.prepare('select stream_id, tmdb_id, popularity, match_attempted from vod_movies order by stream_id').all().map((r) => ({ ...(r as object) })) as { match_attempted: number | null }[];
  assert.deepEqual(got.map((r) => ({ ...r, match_attempted: r.match_attempted === 5 ? 5 : r.match_attempted !== null })),
    [{ stream_id: 's1_m1', tmdb_id: 949, popularity: 50, match_attempted: true }, { stream_id: 's1_m2', tmdb_id: null, popularity: null, match_attempted: true },
     { stream_id: 's1_m3', tmdb_id: null, popularity: null, match_attempted: 5 }]);
  assert.equal((db.prepare("select tmdb_id from vod_series where series_id = 's1_sr1'").get() as { tmdb_id: number }).tmdb_id, 4607);
  assert.deepEqual(progress.map((p) => p.state), ['started', 'finished']);
});

test('matchTmdb matches from a stale table while the cache repo is unreachable', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec("insert into vod_movies(stream_id, source_id, name, title, year, direct_url) values ('s1_m1', 's1', 'Heat (1995)', 'Heat', '1995', 'u')");
  const { c, progress } = ctx(db);
  const logs: string[] = []; c.log = (_cat, m) => logs.push(m);
  titlesCache(c, Date.now() - 3 * 24 * 60 * 60 * 1000);
  await matchTmdb(c, source);
  assert.equal((db.prepare("select tmdb_id from vod_movies").get() as { tmdb_id: number }).tmdb_id, 949);
  assert.ok(logs.some((m) => m.startsWith('TMDB match: using cached movie titles')));
  assert.equal(progress.at(-1)?.state, 'finished');
});

test('matchTmdb with prebuiltTitles tries the prebuilt file before opening the cache, then keeps a table within 7 days instead of building locally', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec("insert into vod_movies(stream_id, source_id, name, title, year, direct_url) values ('s1_m1', 's1', 'Heat (1995)', 'Heat', '1995', 'u')");
  db.exec("insert into vod_series(series_id, source_id, name) values ('s1_sr1', 's1', 'Lost')");
  const { c, progress } = ctx(db);
  const logs: string[] = []; c.log = (_cat, m) => logs.push(m);
  titlesCache(c, Date.now() - 3 * 24 * 60 * 60 * 1000);
  c.prebuiltTitles = { releasesUrl: 'https://example.invalid/r' }; // the offline platform fails the manifest fetch
  await matchTmdb(c, source);
  assert.equal(logs.filter((m) => m === 'TMDB match: prebuilt titles unavailable: offline').length, 1, 'one prebuilt attempt per match');
  assert.ok(logs.indexOf('TMDB match: prebuilt titles unavailable: offline') < logs.findIndex((m) => m.startsWith('TMDB match: using cached movie titles')));
  assert.ok(logs.some((m) => m.startsWith('TMDB match: using cached series titles')));
  assert.ok(!logs.some((m) => m.includes('titles load failed')), 'no local build attempted');
  assert.equal((db.prepare("select tmdb_id from vod_movies").get() as { tmdb_id: number }).tmdb_id, 949);
  assert.equal((db.prepare("select tmdb_id from vod_series").get() as { tmdb_id: number }).tmdb_id, 4607);
  assert.equal(progress.at(-1)?.state, 'finished');
});

test('matchTmdb with prebuiltTitles installs before ANY kind opens the cache (movie retries first, series new rows)', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  // Movies: nothing new, one unmatched row tried against an older table -> the movie pass retries it (opens the cache).
  db.exec("insert into vod_movies(stream_id, source_id, name, title, year, direct_url, match_attempted) values ('s1_m1', 's1', 'Heat (1995)', 'Heat', '1995', 'u', 5)");
  saveMatchBasis(db, 's1', 'movie', '1|1|2');
  // Series: a new row -> the TV must try the newer prebuilt release before anything opened the cache.
  db.exec("insert into vod_series(series_id, source_id, name) values ('s1_sr1', 's1', 'Lost')");
  const { c } = ctx(db);
  const logs: string[] = []; c.log = (_cat, m) => logs.push(m);
  titlesCache(c, Date.now() - 3 * 24 * 60 * 60 * 1000);
  c.prebuiltTitles = { releasesUrl: 'https://example.invalid/r' };
  await matchTmdb(c, source);
  const tried = logs.indexOf('TMDB match: prebuilt titles unavailable: offline');
  assert.ok(tried >= 0, 'the prebuilt release was tried');
  assert.ok(tried < logs.findIndex((m) => m.startsWith('TMDB match: retrying')), 'before the movie retry opened the cache');
  assert.equal(logs.filter((m) => m.includes('prebuilt')).length, 1, 'once per match');
});

test('matchTmdb without prebuiltTitles never asks for the prebuilt file (desktop)', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec("insert into vod_movies(stream_id, source_id, name, title, year, direct_url) values ('s1_m1', 's1', 'Heat (1995)', 'Heat', '1995', 'u')");
  const { c } = ctx(db);
  const logs: string[] = []; c.log = (_cat, m) => logs.push(m);
  titlesCache(c, Date.now() - 3 * 24 * 60 * 60 * 1000);
  await matchTmdb(c, source);
  assert.ok(!logs.some((m) => m.includes('prebuilt')));
  assert.ok(logs.some((m) => m === 'TMDB match: movie titles load failed: offline'), 'desktop still tries its local build');
});

test('matchTmdb with prebuiltTitles and nothing new to match never asks for the prebuilt file', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  const { c } = ctx(db);
  const logs: string[] = []; c.log = (_cat, m) => logs.push(m);
  c.prebuiltTitles = { releasesUrl: 'https://example.invalid/r' };
  c.platform = { ...c.platform, net: offline };
  await matchTmdb(c, source);
  assert.ok(!logs.some((m) => m.includes('prebuilt')));
});

test('matchTmdb with nothing new to match never opens the titles cache', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  const { c, progress } = ctx(db);
  c.tmdbPath = path.join(mkdtempSync(path.join(tmpdir(), 'tmdb-')), 'tmdb-titles.sqlite');
  await matchTmdb(c, source);
  assert.equal(readdirSync(path.dirname(c.tmdbPath)).length, 0);
  assert.equal(progress.at(-1)?.state, 'finished');
});

test('matchTmdb fails the stage cleanly when no titles can be had', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec("insert into vod_movies(stream_id, source_id, name, direct_url) values ('s1_m1', 's1', 'Heat', 'u')");
  const { c, progress } = ctx(db);
  c.tmdbPath = path.join(mkdtempSync(path.join(tmpdir(), 'tmdb-')), 'tmdb-titles.sqlite');
  c.tempDir = mkdtempSync(path.join(tmpdir(), 'tmdb-tmp-'));
  // Both sources fail (no network), and there is no cached table: the stage fails with a clear message.
  c.platform = { ...c.platform, net: { async fetchToFile() { throw new Error('not used'); }, async downloadToFile() { throw new Error('offline'); } } };
  await matchTmdb(c, source);
  assert.equal(progress.at(-1)?.state, 'failed');
  assert.match(progress.at(-1)?.message ?? '', /TMDB movie titles unavailable/);
  // Not stamped: the row is matched on the next run, once titles can be had
  assert.equal((db.prepare('select match_attempted from vod_movies').get() as { match_attempted: number | null }).match_attempted, null);
});

test('syncEpg writes programmes to staging while the guide file is still being read, and stores them all', { timeout: 20_000 }, async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  const { c, progress } = ctx(db);
  c.tempDir = mkdtempSync(path.join(tmpdir(), 'epg-stage-')); c.allowLanSources = true;
  const n = 12_000;
  const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';
  const base = Date.UTC(2026, 8, 21);
  const progs = Array.from({ length: n }, (_, i) => `<programme start="${stamp(base + i * 60_000)}" stop="${stamp(base + i * 60_000 + 59_000)}" channel="cbs.us"><title>P${i}</title></programme>`).join('\n');
  const big = `<?xml version="1.0"?><tv><channel id="cbs.us"><display-name>CBS</display-name></channel>\n${progs}\n</tv>`;
  const { url, close } = await serve((_req, res) => { res.writeHead(200); res.end(big); });
  const seen: number[] = [];
  c.platform = { ...c.platform, files: { ...c.platform.files, readText: async function* (p, size) {
    for await (const chunk of nodePlatform().files.readText(p, size)) {
      const att = (db.prepare('pragma database_list').all() as { name: string }[]).find((r) => r.name.startsWith('stage_'));
      seen.push(att ? (db.prepare(`select count(*) c from ${att.name}.epg_staging`).get() as { c: number }).c : 0);
      yield chunk;
    }
  } } };
  try {
    const stored = await syncEpg(c, source, [cbs], `${url}/guide.xml`, 'override');
    assert.equal(stored, n);
    assert.ok(seen.at(-1)! > 0, `staged before the read finished: ${seen.join(',')}`);
    assert.equal((db.prepare('select count(*) c from epg_programs').get() as { c: number }).c, n);
    assert.equal(progress.at(-1)?.state, 'finished');
  } finally { close(); }
});

test('staging is discarded on every exit: a later failing URL after a good one leaves nothing staged', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  const { c } = ctx(db);
  c.tempDir = mkdtempSync(path.join(tmpdir(), 'epg-stage-')); c.allowLanSources = true;
  const { url, close } = await serve((req, res) => { res.writeHead(200); res.end(GUIDE); });
  const exists = () => readdirSync(c.stagingDir).filter((f) => f.startsWith('guide-staging-')).length
    + (db.prepare('pragma database_list').all() as { name: string }[]).filter((r) => r.name !== 'main' && r.name !== 'temp').length;
  try {
    const unrelated = { ...cbs, name: 'Zzz', epg_channel_id: 'nothing.here' };
    await syncEpg(c, source, [unrelated], `${url}/g.xml`, 'override');   // nothing links -> old guide kept
    assert.equal(exists(), 0);
    await syncEpg(c, source, [cbs], `${url}/g.xml`, 'override');         // success
    assert.equal(exists(), 0);
    await syncEpg(c, source, [cbs], 'http://127.0.0.1:1/down', 'override'); // every URL fails
    assert.equal(exists(), 0);
  } finally { close(); }
});

test('a guide whose channels match but that has no programmes keeps the old guide (and leaves no scratch file)', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec("insert into epg_programs values ('s1::old::cbs.us::1', 's1', 'old', 'cbs.us', 1, 2, 'Old', ''); insert into epg_links values ('s1_10', 'old', 'cbs.us', 's1', 'exact', 'exact_id')");
  const { c, progress } = ctx(db);
  c.tempDir = mkdtempSync(path.join(tmpdir(), 'epg-stage-')); c.allowLanSources = true;
  const empty = '<?xml version="1.0"?><tv><channel id="cbs.us"><display-name>CBS</display-name></channel></tv>';
  const { url, close } = await serve((_req, res) => { res.writeHead(200); res.end(empty); });
  try {
    assert.equal(await syncEpg(c, source, [cbs], `${url}/g.xml`, 'override'), 0);
    assert.equal((db.prepare("select title from epg_programs").get() as { title: string }).title, 'Old');
    assert.equal(progress.at(-1)?.state, 'finished');
    assert.deepEqual(readdirSync(c.stagingDir).filter((f) => f.startsWith('guide-staging-')), []);
  } finally { close(); }
});

test('a list that fails part-way applies nothing of that half', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec("insert into vod_movies(stream_id, source_id, name, direct_url) values ('s1_old', 's1', 'Old', 'u')");
  const { c } = ctx(db);
  const movies = [1, 2, 3].map((i) => ({ stream_id: `s1_m${i}`, name: `M${i}`, stream_icon: '', category_ids: [], direct_url: 'u', source_id: 's1' })) as Movie[];
  await syncVod(c, source, vodFake({ movies, movieCats: [], series: [], seriesCats: [], failAfter: 2 }));
  assert.deepEqual(db.prepare("select stream_id from vod_movies order by 1").all().map((r: any) => r.stream_id), ['s1_old']);
});

test('an empty list while data exists keeps the data (both halves)', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec("insert into vod_movies(stream_id, source_id, name, direct_url) values ('s1_old', 's1', 'Old', 'u'); insert into vod_series(series_id, source_id, name) values ('s1_s', 's1', 'S')");
  const { c } = ctx(db);
  assert.deepEqual(await syncVod(c, source, vodFake({ movies: [], movieCats: [], series: [], seriesCats: [] })), { movies: 1, series: 1 });
  assert.equal((db.prepare('select count(*) c from vod_movies').get() as { c: number }).c, 1);
});

test('a list whose category fetch failed is not used', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec("insert into vod_movies(stream_id, source_id, name, direct_url) values ('s1_old', 's1', 'Old', 'u')");
  const { c } = ctx(db);
  const movies = [{ stream_id: 's1_new', name: 'New', stream_icon: '', category_ids: [], direct_url: 'u', source_id: 's1' }] as Movie[];
  await syncVod(c, source, vodFake({ movies, movieCats: new Error('cats down'), series: [], seriesCats: [] }));
  assert.deepEqual(db.prepare("select stream_id from vod_movies").all().map((r: any) => r.stream_id), ['s1_old']);
});

test('the staging file is gone after a sync, also after a failed one', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  const { c } = ctx(db);
  await syncVod(c, source, vodFake({ movies: [], movieCats: [], series: [], seriesCats: [] }));
  await syncVod(c, source, vodFake({ movies: new Error('x'), movieCats: [], series: new Error('y'), seriesCats: [] }));
  assert.deepEqual(nodePlatform().files.list(c.stagingDir).filter((f) => f.startsWith('vod-staging-')), []);
});

test('the VOD client downloads its lists into the staging folder with the source LAN setting', async () => {
  for (const allowLan of [false, true]) {
    const db = new DatabaseSync(':memory:'); createSchema(db);
    const { c } = ctx(db);
    const seen: { dir: string; allowLan: boolean; action: string | null }[] = [];
    const base = nodePlatform();
    c.platform = { ...base, net: { ...base.net, async fetchToFile(url, dest, opts) {
      seen.push({ dir: path.dirname(dest), allowLan: opts.allowLan, action: new URL(url).searchParams.get('action') });
      writeFileSync(dest, url.includes('get_series') ? '[{"series_id":3,"name":"Lost"}]' : '[{"stream_id":9,"name":"Heat","container_extension":"mkv"}]');
      return { status: 200, statusText: 'OK', bytes: 10 };
    } } };
    c.allowLanSources = allowLan;
    const vod = xtreamVodClient(makeXtreamClient(source)!, c);
    const movies: Movie[] = []; const series: Series[] = [];
    await vod.streamMovies((m) => movies.push(m)); await vod.streamSeries((s) => series.push(s));
    assert.deepEqual(seen, [{ dir: c.stagingDir, allowLan, action: 'get_vod_streams' }, { dir: c.stagingDir, allowLan, action: 'get_series' }]);
    assert.deepEqual([movies[0].stream_id, movies[0].direct_url, series[0].series_id], ['s1_9', 'http://x/movie/u/p/9.mkv', 's1_3']);
  }
});

test('one half whose categories failed is skipped while the other half is applied (not a crashed sync)', async () => {
  for (const failing of ['movies', 'series'] as const) {
    const db = new DatabaseSync(':memory:'); createSchema(db);
    db.exec("insert into vod_movies(stream_id, source_id, name, direct_url) values ('s1_old', 's1', 'Old', 'u'); insert into vod_series(series_id, source_id, name) values ('s1_olds', 's1', 'OldS')");
    const { c, progress } = ctx(db);
    const movies = [{ stream_id: 's1_new', name: 'New', stream_icon: '', category_ids: [], direct_url: 'u', source_id: 's1' }] as Movie[];
    const series = [{ series_id: 's1_news', name: 'NewS', cover: '', category_ids: [], source_id: 's1' }] as Series[];
    const out = await syncVod(c, source, vodFake({ movies, series, movieCats: failing === 'movies' ? new Error('cats down') : [], seriesCats: failing === 'series' ? new Error('cats down') : [] }));
    assert.equal(progress.at(-1)?.state, 'finished', failing);
    assert.deepEqual(out, { movies: 1, series: 1 });
    const ids = (t: string, k: string) => db.prepare(`select ${k} id from ${t} order by 1`).all().map((r: any) => r.id);
    assert.deepEqual(ids('vod_movies', 'stream_id'), failing === 'movies' ? ['s1_old'] : ['s1_new'], failing);
    assert.deepEqual(ids('vod_series', 'series_id'), failing === 'series' ? ['s1_olds'] : ['s1_news'], failing);
  }
});

// Match retries: a source's unmatched rows get one more try when the titles table or the matcher changed since they
// were tried (the match basis); renamed rows (stamp 0) are matched again; matched rows are otherwise never touched.
function retryDb() {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec(`insert into vod_movies(stream_id, source_id, name, title, year, direct_url, tmdb_id, match_attempted) values
    ('s1_un', 's1', 'Heat (1995)', 'Heat', '1995', 'u', null, 5),
    ('s1_ours', 's1', 'Heat (1995)', 'Heat', '1995', 'u', 777, 5)`);
  return db;
}
const ids = (db: DatabaseSync) => Object.fromEntries((db.prepare('select stream_id, tmdb_id from vod_movies order by stream_id').all() as { stream_id: string; tmdb_id: number | null }[]).map((r) => [r.stream_id, r.tmdb_id]));
const setTitlesLoadedAt = (c: StageContext, loadedAt: number) => { const t = openTitles(c.platform, c.tmdbPath, () => {}); t.prepare('update meta set loaded_at = ?').run(loadedAt); t.close(); };

test('first run after the update: unmatched rows are retried once against the current table; matched rows are not touched', async () => {
  const db = retryDb();
  const { c, changed } = ctx(db);
  const logs: string[] = []; c.log = (_cat, m) => logs.push(m);
  titlesCache(c, Date.now());
  await matchTmdb(c, source);
  expect(ids(db)).toEqual({ s1_ours: 777, s1_un: 949 });
  expect(logs.some((m) => m.startsWith('TMDB match: retrying 1 unmatched movie rows'))).toBe(true);
  expect(changed.length).toBeGreaterThan(0);
});

test('the same table and matcher again: nothing is selected, nothing reported changed', async () => {
  const db = retryDb();
  const { c, changed } = ctx(db);
  titlesCache(c, Date.now());
  await matchTmdb(c, source);
  db.exec("update vod_movies set tmdb_id = null where stream_id = 's1_un'");   // as if it had not matched
  changed.length = 0;
  const logs: string[] = []; c.log = (_cat, m) => logs.push(m);
  await matchTmdb(c, source);
  expect(ids(db).s1_un).toBeNull();
  expect(changed).toEqual([]);
  expect(logs).toContain('TMDB match: no new movie rows to match');
});

test('a newer titles table on disk: unmatched rows are retried without loading anything', async () => {
  const db = retryDb();
  const { c } = ctx(db);
  const t0 = Date.now() - 3 * 24 * 60 * 60 * 1000;
  titlesCache(c, t0);
  db.exec("update vod_movies set name = 'Nothing Like It', title = null, year = null where stream_id = 's1_un'");
  await matchTmdb(c, source);                       // basis stored, still unmatched
  db.exec("update vod_movies set name = 'Heat (1995)', title = 'Heat', year = '1995', match_attempted = 9 where stream_id = 's1_un'");
  setTitlesLoadedAt(c, t0 + 1000);                  // another source's sync (or the TV's prebuilt) replaced the table
  await matchTmdb(c, source);                       // offline platform: any load would throw
  expect(ids(db).s1_un).toBe(949);
});

test('a matcher rules change retries unmatched rows once', async () => {
  const db = retryDb();
  const { c } = ctx(db);
  titlesCache(c, Date.now());
  const t = openTitles(c.platform, c.tmdbPath, () => {}); const meta = titlesMeta(t, 'movie')!; t.close();
  saveMatchBasis(db, 's1', 'movie', `${meta.loadedAt}|${meta.normVersion}|${MATCH_RULES_VERSION + 1}`);
  await matchTmdb(c, source);
  expect(ids(db).s1_un).toBe(949);
  expect(readMatchBasis(db, 's1', 'movie')).toBe(matchBasis(meta));
});

test('a renamed row we matched gets the new match, or keeps its id when nothing matches', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec(`insert into vod_movies(stream_id, source_id, name, title, year, direct_url, tmdb_id, match_attempted) values
    ('s1_hit', 's1', 'Heat (1995)', 'Heat', '1995', 'u', 777, 0),
    ('s1_miss', 's1', 'Nothing Like It', null, null, 'u', 778, 0)`);
  const { c } = ctx(db);
  titlesCache(c, Date.now());
  await matchTmdb(c, source);
  expect(ids(db)).toEqual({ s1_hit: 949, s1_miss: 778 });
  const stamps = (db.prepare('select match_attempted m from vod_movies').all() as { m: number }[]).map((r) => r.m);
  expect(stamps.every((m) => m > 0)).toBe(true);
});

test('no titles file and only stamped unmatched rows: nothing is opened or created', async () => {
  const db = retryDb();
  const { c } = ctx(db);
  c.tmdbPath = path.join(mkdtempSync(path.join(tmpdir(), 'tmdb-')), 'tmdb-titles.sqlite');
  c.platform = { ...c.platform, net: offline };
  await matchTmdb(c, source);
  expect(readdirSync(path.dirname(c.tmdbPath))).toEqual([]);
  expect(readMatchBasis(db, 's1', 'movie')).toBeNull();
});

test('a retry that finds nothing reports no change', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec("insert into vod_movies(stream_id, source_id, name, direct_url, match_attempted) values ('s1_x', 's1', 'Nothing Like It', 'u', 5)");
  const { c, changed } = ctx(db);
  titlesCache(c, Date.now());
  await matchTmdb(c, source);
  expect(changed).toEqual([]);
  expect((db.prepare("select match_attempted m from vod_movies").get() as { m: number }).m).toBeGreaterThan(5);
});

test('a fallback to a table without years (or of another version) matches the new rows but retries nothing and keeps the old basis', async () => {
  const db = retryDb();
  db.exec("insert into vod_movies(stream_id, source_id, name, direct_url) values ('s1_new', 's1', 'Lost', 'u')");
  const { c } = ctx(db);
  const logs: string[] = []; c.log = (_cat, m) => logs.push(m);
  titlesCache(c, Date.now() - 3600_000, 'tmdb');          // year-less TMDB export, under a day old: kept as is
  await matchTmdb(c, source);
  expect(ids(db).s1_un).toBeNull();                         // not retried against the weaker table
  expect(logs.some((m) => m.startsWith('TMDB match: retrying'))).toBe(false);
  expect(readMatchBasis(db, 's1', 'movie')).toBeNull();     // the next current table still retries
});


test('a retry that fails part-way keeps the old basis, so it runs again next time', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  const ins = db.prepare("insert into vod_movies(stream_id, source_id, name, direct_url, match_attempted) values (?, 's1', 'Heat', 'u', 5)");
  for (let i = 0; i < 600; i++) ins.run(`s1_${String(i).padStart(3, '0')}`);
  db.exec("create trigger boom before update on vod_movies when new.stream_id = 's1_550' begin select raise(abort, 'boom'); end");
  const { c, progress } = ctx(db);
  titlesCache(c, Date.now());
  await matchTmdb(c, source);
  expect(progress.at(-1)?.state).toBe('failed');
  expect(readMatchBasis(db, 's1', 'movie')).toBeNull();
});

test('without new rows, a table on disk that is not fresh is used as it is (no load), and only when it is current', async () => {
  const db = retryDb();
  const { c } = ctx(db);
  const logs: string[] = []; c.log = (_cat, m) => logs.push(m);
  titlesCache(c, Date.now() - 2 * 24 * 60 * 60 * 1000);   // current, but not fresh: a load would be tried (and fail offline)
  await matchTmdb(c, source);
  expect(ids(db).s1_un).toBe(949);
  expect(logs.some((m) => m.includes('titles load failed'))).toBe(false);
  // Another normalisation version on disk: no retry until a current table is there.
  const db2 = retryDb();
  const c2 = ctx(db2).c;
  titlesCache(c2, Date.now());
  const t = openTitles(c2.platform, c2.tmdbPath, () => {}); t.prepare('update meta set norm_version = ?').run(TITLE_NORM_VERSION + 1); t.close();
  await matchTmdb(c2, source);
  expect(ids(db2).s1_un).toBeNull();
  expect(readMatchBasis(db2, 's1', 'movie')).toBeNull();
});

// Rules 2 (closest year) ships with a one-time re-check of existing matches (owner's call): a match moves only when it is
// exactly what rules 1 answered and rules 2 answers differently. Drifted matches, provider ids and undated rows stay.
function recheckDb() {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec(`insert into vod_movies(stream_id, source_id, name, title, year, direct_url, tmdb_id, match_attempted) values
    ('s1_moves', 's1', 'Heat (1996)', 'Heat', '1996', 'u', 1, 5),
    ('s1_drifted', 's1', 'Heat (1996)', 'Heat', '1996', 'u', 777, 5),
    ('s1_provider', 's1', 'Heat (1996)', 'Heat', '1996', 'u', 1, null),
    ('s1_undated', 's1', 'Heat', 'Heat', null, 'u', 1, 5),
    ('s1_exact', 's1', 'Heat (1995)', 'Heat', '1995', 'u', 949, 5)`);
  return db;
}
const rulesOneBasis = (db: DatabaseSync, c: StageContext) => { const t = openTitles(c.platform, c.tmdbPath, () => {}); const m = titlesMeta(t, 'movie')!; t.close(); saveMatchBasis(db, 's1', 'movie', `${m.loadedAt}|${m.normVersion}|1`); };

test('the rule update moves only the matches rules 1 made that rules 2 answers differently', async () => {
  const db = recheckDb();
  const { c } = ctx(db);
  const logs: string[] = []; c.log = (_cat, m) => logs.push(m);
  titlesCache(c, Date.now());
  rulesOneBasis(db, c);
  await matchTmdb(c, source);
  expect(ids(db)).toEqual({ s1_drifted: 777, s1_exact: 949, s1_moves: 949, s1_provider: 1, s1_undated: 1 });
  expect(logs.some((m) => m === 'TMDB match: rule update moved 1 of 3 movie matches')).toBe(true);
  expect(readMatchBasis(db, 's1', 'movie')?.endsWith(`|${MATCH_RULES_VERSION}`)).toBe(true);
});

test('a source with no basis yet (from before match retries) is re-checked as rules 1, and only once', async () => {
  const db = recheckDb();
  const { c } = ctx(db);
  titlesCache(c, Date.now());
  await matchTmdb(c, source);
  expect(ids(db).s1_moves).toBe(949);
  db.exec("update vod_movies set tmdb_id = 1 where stream_id = 's1_moves'");   // as if rules 1 had answered again
  await matchTmdb(c, source);
  expect(ids(db).s1_moves).toBe(1);                                            // the re-check does not run twice
});

test('a rule update that fails part-way keeps the old basis, so it runs again', async () => {
  const db = recheckDb();
  db.exec("create trigger boom before update of tmdb_id on vod_movies when new.stream_id = 's1_moves' begin select raise(abort, 'boom'); end");
  const { c, progress } = ctx(db);
  titlesCache(c, Date.now());
  rulesOneBasis(db, c);
  await matchTmdb(c, source);
  expect(progress.at(-1)?.state).toBe('failed');
  expect(readMatchBasis(db, 's1', 'movie')?.endsWith('|1')).toBe(true);
});

test('matchTmdb with prebuiltTitles tries the newer release when only movies have new rows', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.exec("insert into vod_movies(stream_id, source_id, name, title, year, direct_url) values ('s1_m1', 's1', 'Heat (1995)', 'Heat', '1995', 'u')");
  const { c } = ctx(db);
  const logs: string[] = []; c.log = (_cat, m) => logs.push(m);
  titlesCache(c, Date.now() - 3 * 24 * 60 * 60 * 1000);
  c.prebuiltTitles = { releasesUrl: 'https://example.invalid/r' };
  await matchTmdb(c, source);
  assert.equal(logs.filter((m) => m === 'TMDB match: prebuilt titles unavailable: offline').length, 1);
});
