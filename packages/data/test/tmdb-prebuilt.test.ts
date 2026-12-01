import { expect, test } from 'vitest';
import { mkdtempSync, writeFileSync, existsSync, readFileSync, readdirSync, openSync, writeSync, closeSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TITLE_NORM_VERSION } from '@sbtltv/core';
import { nodePlatform } from '../src/node/index.js';
import { buildPrebuiltTitles, ensurePrebuiltTitles, parseManifest, prebuiltAssetName, prebuiltManifestName, type PrebuiltManifest } from '../src/tmdb-prebuilt.js';
import { openTitles, titlesMeta, TITLES_SIDECARS } from '../src/tmdb-store.js';
import type { Db } from '../src/platform.js';
import { createSchema } from '../src/schema.js';
import { matchTmdb } from '../src/sync-vod.js';
import type { StageContext } from '../src/sync-channels.js';

const P = nodePlatform();
const lines = (rows: { i: number; t: string; y?: number; p: number }[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const dir = () => mkdtempSync(path.join(tmpdir(), 'prebuilt-'));

async function buildFixture(d: string, nowMs: number) {
  const movies = path.join(d, 'm.gz'); const series = path.join(d, 's.gz');
  writeFileSync(movies, gzipSync(lines([{ i: 1, t: 'Heat', y: 1995, p: 50 }, { i: 2, t: 'The Matrix (1999)', y: 1999, p: 80 }])));
  writeFileSync(series, gzipSync(lines([{ i: 9, t: 'Lost', y: 2004, p: 30 }])));
  const outPath = path.join(d, 'out.sqlite');
  const rows = await buildPrebuiltTitles(P, { outPath, movies, series, tempDir: d, nowMs, log: () => {} });
  return { outPath, rows, movies, series };
}

test('buildPrebuiltTitles writes both kinds with current meta, rollback journal, inputs consumed', async () => {
  const d = dir();
  const { outPath, rows, movies, series } = await buildFixture(d, 1_700_000_000_000);
  expect(rows).toEqual({ movie: 2, series: 1 });
  expect(existsSync(movies) || existsSync(series)).toBe(false);
  for (const s of TITLES_SIDECARS) expect(existsSync(outPath + s)).toBe(false);
  const db = openTitles(P, outPath, () => {});
  expect(titlesMeta(db, 'movie')).toEqual({ loadedAt: 1_700_000_000_000, origin: 'enriched', normVersion: TITLE_NORM_VERSION });
  expect(titlesMeta(db, 'series')).toEqual({ loadedAt: 1_700_000_000_000, origin: 'enriched', normVersion: TITLE_NORM_VERSION });
  expect((db.prepare('pragma journal_mode').get() as { journal_mode: string }).journal_mode).toBe('delete');
  db.close();
});

test('buildPrebuiltTitles fails on an empty export and leaves no output file', async () => {
  const d = dir();
  const movies = path.join(d, 'm.gz'); const series = path.join(d, 's.gz');
  writeFileSync(movies, gzipSync('')); writeFileSync(series, gzipSync(lines([{ i: 9, t: 'Lost', y: 2004, p: 30 }])));
  const outPath = path.join(d, 'out.sqlite');
  await expect(buildPrebuiltTitles(P, { outPath, movies, series, tempDir: d, nowMs: 1, log: () => {} })).rejects.toThrow(/no usable rows/);
  expect(existsSync(outPath)).toBe(false);
});

test('asset and manifest names carry the normalisation version', () => {
  expect(prebuiltAssetName()).toBe(`tmdb-titles-v${TITLE_NORM_VERSION}.sqlite.gz`);
  expect(prebuiltManifestName(7)).toBe('tmdb-titles-v7.json');
});

const good: PrebuiltManifest = { format: 1, normVersion: TITLE_NORM_VERSION, builtAt: 1_700_000_000_000, tag: 'titles-2026-11-28-1600', asset: prebuiltAssetName(), sha256: 'a'.repeat(64), bytes: 1000, gzBytes: 500, rows: { movie: 2, series: 1 } };

test('parseManifest accepts a good manifest', () => {
  expect(parseManifest(JSON.stringify(good))).toEqual(good);
});

test.each([
  ['not json', 'nope'],
  ['an array', '[]'],
  ['null', 'null'],
  ['other format', JSON.stringify({ ...good, format: 2 })],
  ['asset with a path', JSON.stringify({ ...good, asset: '../x.gz' })],
  ['tag with a slash', JSON.stringify({ ...good, tag: 'a/b' })],
  ['empty tag', JSON.stringify({ ...good, tag: '' })],
  ['sha256 not hex', JSON.stringify({ ...good, sha256: 'Z'.repeat(64) })],
  ['bytes over the cap', JSON.stringify({ ...good, bytes: 600 * 1024 * 1024 })],
  ['gzBytes over the cap', JSON.stringify({ ...good, gzBytes: 300 * 1024 * 1024 })],
  ['zero rows', JSON.stringify({ ...good, rows: { movie: 0, series: 1 } })],
  ['no rows', JSON.stringify({ ...good, rows: undefined })],
  ['fractional bytes', JSON.stringify({ ...good, bytes: 1.5 })],
  ['builtAt a string', JSON.stringify({ ...good, builtAt: '2026' })],
])('parseManifest rejects %s', (_why, text) => {
  expect(() => parseManifest(text)).toThrow(/^prebuilt manifest: /);
});

const DAY = 24 * 60 * 60 * 1000;
const BUILT = 100 * DAY;

// A fake releases host: /r/latest/download/<manifest> and /r/download/<tag>/<asset>, logging every request.
async function release(edit: (m: PrebuiltManifest, gz: Buffer) => { m?: PrebuiltManifest; gz?: Buffer } = () => ({}), builtAt = BUILT, alter?: (db: Db) => void) {
  const { outPath, rows } = await buildFixture(dir(), builtAt);
  if (alter) { const db = P.openDb(outPath, { readOnly: false, busyTimeoutMs: 1000 }); try { alter(db); } finally { db.close(); } }
  const raw = readFileSync(outPath);
  let gz: Buffer = gzipSync(raw);
  let m: PrebuiltManifest = { format: 1, normVersion: TITLE_NORM_VERSION, builtAt, tag: 'titles-x', asset: prebuiltAssetName(), sha256: createHash('sha256').update(raw).digest('hex'), bytes: raw.length, gzBytes: gz.length, rows };
  const served = `/r/download/${m.tag}/${m.asset}`;
  const e = edit(m, gz); m = e.m ?? m; gz = e.gz ?? gz;
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url ?? '');
    if (req.url === `/r/latest/download/${prebuiltManifestName()}`) { res.writeHead(200); res.end(JSON.stringify(m)); return; }
    if (req.url === served) { res.writeHead(200); res.end(gz); return; }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const releasesUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/r`;
  return { releasesUrl, requests, close: () => server.close() };
}
// The real install never allows LAN; tests reach 127.0.0.1, so the guard is lifted for them only.
const lan = { ...P, net: { ...P.net, downloadToFile: (u: string, dest: string, o: { maxBytes: number; allowLan: boolean; label: string }) => P.net.downloadToFile(u, dest, { ...o, allowLan: true }) } };
function target() {
  const d = dir();
  return { d, file: path.join(d, 'tmdb-titles.sqlite'), tempDir: mkdtempSync(path.join(tmpdir(), 'pre-tmp-')), logs: [] as string[] };
}
// What the file holds (opening it read-write bumps SQLite's header change counter, so bytes are not compared).
const dump = (file: string) => { const db = P.openDb(file, { readOnly: true, busyTimeoutMs: 1000 }); try { return ['meta', 'movie_titles', 'series_titles'].map((t) => db.prepare(`select * from ${t} order by rowid`).all().map((r) => ({ ...(r as object) }))); } finally { db.close(); } };
const count = (file: string, table: string) => { const db = P.openDb(file, { readOnly: true, busyTimeoutMs: 1000 }); try { return (db.prepare(`select count(*) n from ${table}`).get() as { n: number }).n; } finally { db.close(); } };

test('installs the prebuilt file over a missing table: pinned tag URL, verified, temp files gone', async () => {
  const t = target(); const r = await release();
  try {
    expect(await ensurePrebuiltTitles(lan, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + 1000, log: (m) => t.logs.push(m) })).toBe('installed');
    expect(r.requests).toEqual([`/r/latest/download/${prebuiltManifestName()}`, `/r/download/titles-x/${prebuiltAssetName()}`]);
    expect(count(t.file, 'movie_titles')).toBe(2);
    expect(count(t.file, 'series_titles')).toBe(1);
    expect(readdirSync(t.tempDir)).toEqual([]);
    expect(readdirSync(t.d)).toEqual(['tmdb-titles.sqlite']);
    expect(t.logs.at(-1)).toMatch(/installed prebuilt titles/);
  } finally { r.close(); }
});

test('a fresh current table never touches the network', async () => {
  const t = target(); const r = await release();
  try {
    await ensurePrebuiltTitles(lan, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + 1000, log: () => {} });
    r.requests.length = 0;
    expect(await ensurePrebuiltTitles(lan, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + DAY - 1, log: () => {} })).toBe('current');
    expect(r.requests).toEqual([]);
  } finally { r.close(); }
});

test('deciding whether to install never runs a full quick_check of the local file (the TV runs it on its JS thread)', async () => {
  const t = target(); const r = await release();
  try {
    await ensurePrebuiltTitles(lan, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + 1000, log: () => {} });
    const sql: string[] = [];
    const spy = { ...lan, openDb: (f: string, o: { readOnly: boolean; busyTimeoutMs: number }) => { const db = lan.openDb(f, o); return { ...db, prepare: (q: string) => { sql.push(q); return db.prepare(q); }, exec: (q: string) => { sql.push(q); db.exec(q); }, close: () => db.close() }; } };
    expect(await ensurePrebuiltTitles(spy, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + DAY - 1, log: () => {} })).toBe('current');
    expect(await ensurePrebuiltTitles(spy, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + 2 * DAY, log: () => {} })).toBe('current');
    expect(sql.filter((q) => /quick_check/i.test(q))).toEqual([]);
  } finally { r.close(); }
});

test('the same release as the local table is not downloaded again (no loop), whatever the clocks say', async () => {
  const t = target(); const r = await release();
  try {
    await ensurePrebuiltTitles(lan, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + 1000, log: () => {} });
    for (const nowMs of [BUILT + 3 * DAY, BUILT - 30 * DAY]) {   // a day+ later; a TV clock far behind the build
      r.requests.length = 0;
      expect(await ensurePrebuiltTitles(lan, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs, log: (m) => t.logs.push(m) })).toBe('current');
      expect(r.requests).toEqual([`/r/latest/download/${prebuiltManifestName()}`]);
    }
    expect(t.logs.at(-1)).toMatch(/prebuilt titles are the latest release/);
    expect(readdirSync(t.tempDir)).toEqual([]);
  } finally { r.close(); }
});

test('a withdrawn release is replaced by the one latest points at again, even though it is older', async () => {
  const t = target();
  const bad = await release(undefined, BUILT + DAY);
  await ensurePrebuiltTitles(lan, t.file, { releasesUrl: bad.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + DAY + 1000, log: () => {} });
  bad.close();
  const previous = await release();
  try {
    expect(await ensurePrebuiltTitles(lan, t.file, { releasesUrl: previous.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + 3 * DAY, log: () => {} })).toBe('installed');
    const db = openTitles(P, t.file, () => {});
    expect(titlesMeta(db, 'movie')?.loadedAt).toBe(BUILT);
    db.close();
  } finally { previous.close(); }
});

test('a release stamped in the future (bad build clock) is replaced by the next build', async () => {
  const t = target();
  const future = await release(undefined, BUILT + 365 * DAY);
  await ensurePrebuiltTitles(lan, t.file, { releasesUrl: future.releasesUrl, tempDir: t.tempDir, nowMs: BUILT, log: () => {} });
  future.close();
  const next = await release(undefined, BUILT + DAY);
  try {
    expect(await ensurePrebuiltTitles(lan, t.file, { releasesUrl: next.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + DAY + 1000, log: () => {} })).toBe('installed');
  } finally { next.close(); }
});

test('a locally built table (the TV clock ahead, or a newer local build) is replaced by the prebuilt file', async () => {
  const t = target();
  const local = await release(undefined, BUILT + 200 * DAY);   // stands in for a table stamped by a TV clock far ahead
  await ensurePrebuiltTitles(lan, t.file, { releasesUrl: local.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + 200 * DAY, log: () => {} });
  local.close();
  const r = await release();
  try {
    expect(await ensurePrebuiltTitles(lan, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + 1000, log: () => {} })).toBe('installed');
  } finally { r.close(); }
});

test('a release more than 7 days old by the TV clock is not installed (the local build is better than a table thrown away)', async () => {
  const t = target(); const r = await release();
  try {
    expect(await ensurePrebuiltTitles(lan, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + 7 * DAY, log: (m) => t.logs.push(m) })).toBe('unavailable');
    expect(t.logs.at(-1)).toMatch(/prebuilt titles are older than 7 days/);
    expect(r.requests).toEqual([`/r/latest/download/${prebuiltManifestName()}`]);
    expect(existsSync(t.file)).toBe(false);
  } finally { r.close(); }
});

test.each([
  ['a checksum mismatch', (m: PrebuiltManifest) => ({ m: { ...m, sha256: 'b'.repeat(64) } }), /checksum mismatch/],
  ['a truncated gzip', (_m: PrebuiltManifest, gz: Buffer) => ({ gz: gz.subarray(0, gz.length >> 1) }), /unexpected end of file/],
  ['another normalisation version', (m: PrebuiltManifest) => ({ m: { ...m, normVersion: TITLE_NORM_VERSION + 1 } }), /prebuilt titles are version/],
  ['rows that disagree with the file', (m: PrebuiltManifest) => ({ m: { ...m, rows: { movie: 99, series: 1 } } }), /movie rows 2 != 99/],
  ['a file bigger than the manifest says', (m: PrebuiltManifest) => ({ m: { ...m, bytes: m.bytes - 1 } }), /decompression exceeds/],
  ['a download bigger than the manifest says', (m: PrebuiltManifest) => ({ m: { ...m, gzBytes: m.gzBytes - 1 } }), /download exceeds/],
  ['a missing asset', (m: PrebuiltManifest) => ({ m: { ...m, asset: 'gone.sqlite.gz' } }), /HTTP 404/],
])('%s leaves the old file untouched and no temp files', async (_why, edit, reason) => {
  const t = target();
  // An old, good table first.
  const good = await release();
  expect(await ensurePrebuiltTitles(lan, t.file, { releasesUrl: good.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + 1000, log: () => {} })).toBe('installed');
  good.close();
  const before = dump(t.file);
  const r = await release(edit, BUILT + DAY);
  try {
    expect(await ensurePrebuiltTitles(lan, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + 2 * DAY, log: (m) => t.logs.push(m) })).toBe('unavailable');
    expect(t.logs.at(-1)).toMatch(reason);
    expect(dump(t.file)).toEqual(before);
    expect(readdirSync(t.tempDir)).toEqual([]);
    expect(readdirSync(t.d)).toEqual(['tmdb-titles.sqlite']);
  } finally { r.close(); }
});

test('an unreachable host or a 404 manifest (an app on another normalisation version) is unavailable, not thrown', async () => {
  const t = target();
  expect(await ensurePrebuiltTitles(lan, t.file, { releasesUrl: 'http://127.0.0.1:1/r', tempDir: t.tempDir, nowMs: BUILT, log: () => {} })).toBe('unavailable');
  const r = await release();
  try {
    expect(await ensurePrebuiltTitles(lan, t.file, { releasesUrl: `${r.releasesUrl}/nothing-here`, tempDir: t.tempDir, nowMs: BUILT, log: (m) => t.logs.push(m) })).toBe('unavailable');
    expect(t.logs.join('\n')).toMatch(/HTTP 404/);
    expect(readdirSync(t.tempDir)).toEqual([]);
  } finally { r.close(); }
});

test('a leftover .part from a killed install is removed by the next attempt', async () => {
  const t = target(); writeFileSync(t.file + '.part', 'junk');
  const r = await release();
  try {
    expect(await ensurePrebuiltTitles(lan, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + 1000, log: () => {} })).toBe('installed');
    expect(existsSync(t.file + '.part')).toBe(false);
  } finally { r.close(); }
});

test('a damaged local file is replaced by the prebuilt one', async () => {
  const t = target(); writeFileSync(t.file, 'not a database');
  const r = await release();
  try {
    expect(await ensurePrebuiltTitles(lan, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + 1000, log: () => {} })).toBe('installed');
    expect(count(t.file, 'movie_titles')).toBe(2);
  } finally { r.close(); }
});

test('the real install refuses LAN hosts (allowLan stays false)', async () => {
  const t = target(); const r = await release();
  try {
    expect(await ensurePrebuiltTitles(P, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs: BUILT, log: (m) => t.logs.push(m) })).toBe('unavailable');
    expect(r.requests).toEqual([]);
  } finally { r.close(); }
});

test('stale sidecars of the old file are removed before the new file goes in (never replayed onto it)', async () => {
  const t = target(); const r = await release();
  for (const s of TITLES_SIDECARS) writeFileSync(t.file + s, 'stale');
  try {
    expect(await ensurePrebuiltTitles(lan, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + 1000, log: () => {} })).toBe('installed');
    expect(readdirSync(t.d)).toEqual(['tmdb-titles.sqlite']);
    expect(count(t.file, 'movie_titles')).toBe(2);
  } finally { r.close(); }
});

test.each([
  ['a trigger', 'create trigger t after insert on meta begin select 1; end'],
  ['a view', 'create view v as select 1'],
  ['an extra table', 'create table extra(x)'],
  ['an extra index', 'create index extra_i on movie_titles(id)'],
  ['a title table swapped for a view', 'drop table series_titles; create view series_titles as select * from movie_titles where 0; create table pad(x)'],
])('a downloaded file with %s is refused before anything reads its tables', async (_why, sql) => {
  const t = target(); const r = await release(undefined, BUILT, (db) => db.exec(sql));
  try {
    expect(await ensurePrebuiltTitles(lan, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + 1000, log: (m) => t.logs.push(m) })).toBe('unavailable');
    expect(t.logs.at(-1)).toMatch(/unexpected schema/);
    expect(existsSync(t.file)).toBe(false);
    expect(readdirSync(t.tempDir)).toEqual([]);
  } finally { r.close(); }
});

const edit = (file: string, sql: string) => { const db = P.openDb(file, { readOnly: false, busyTimeoutMs: 1000 }); try { db.exec(sql); } finally { db.close(); } };
test.each([
  ['series titles year-less (TMDB export)', "update meta set origin = 'tmdb' where kind = 'series'"],
  ['series titles of another normalisation version', `update meta set norm_version = ${TITLE_NORM_VERSION + 1} where kind = 'series'`],
  ['both kinds of another normalisation version', `update meta set norm_version = ${TITLE_NORM_VERSION + 1}`],
  ['no series titles', "delete from meta where kind = 'series'"],
  ['series titles older than a day', `update meta set loaded_at = ${BUILT - 2 * DAY} where kind = 'series'`],
])('a fresh movie table with %s is not "current": the release is installed', async (_why, sql) => {
  const t = target(); const r = await release();
  try {
    await ensurePrebuiltTitles(lan, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + 1000, log: () => {} });
    edit(t.file, sql);
    r.requests.length = 0;
    expect(await ensurePrebuiltTitles(lan, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs: BUILT + 2000, log: () => {} })).toBe('installed');
    expect(r.requests).toEqual([`/r/latest/download/${prebuiltManifestName()}`, `/r/download/titles-x/${prebuiltAssetName()}`]);
  } finally { r.close(); }
});

test('a damaged titles file whose meta still reads is replaced by the prebuilt release, not rebuilt locally', async () => {
  const builtAt = Date.now() - 2 * 60 * 60 * 1000;
  const t = target(); const r = await release(undefined, builtAt);
  // Only 127.0.0.1 (the fake releases host) answers: a local build would need the real cache repo, and fails.
  const net = { ...lan.net, downloadToFile: (u: string, d: string, o: { maxBytes: number; allowLan: boolean; label: string }) => (u.startsWith('http://127.0.0.1') ? lan.net.downloadToFile(u, d, o) : Promise.reject(new Error('offline'))) };
  const platform = { ...lan, net };
  try {
    expect(await ensurePrebuiltTitles(platform, t.file, { releasesUrl: r.releasesUrl, tempDir: t.tempDir, nowMs: Date.now(), log: () => {} })).toBe('installed');
    // Damage the movie table's root page: quick_check fails, the meta row still reads.
    const probe = new DatabaseSync(t.file, { readOnly: true });
    const root = (probe.prepare("select rootpage from sqlite_schema where name = 'movie_titles'").get() as { rootpage: number }).rootpage;
    const pageSize = (probe.prepare('pragma page_size').get() as { page_size: number }).page_size;
    probe.close();
    const fd = openSync(t.file, 'r+'); writeSync(fd, Buffer.alloc(64, 0xff), 0, 64, (root - 1) * pageSize); closeSync(fd);
    const db = new DatabaseSync(':memory:'); createSchema(db);
    db.exec("insert into vod_movies(stream_id, source_id, name, title, year, direct_url) values ('s1_m1', 's1', 'Heat (1995)', 'Heat', '1995', 'u')");
    const logs: string[] = [];
    const c: StageContext = { platform, db, tempDir: t.tempDir, tmdbPath: t.file, prebuiltTitles: { releasesUrl: r.releasesUrl }, stagingDir: t.d, allowLanSources: true,
      log: (_cat, m) => logs.push(m), progress: () => {}, changed: () => {} };
    await matchTmdb(c, { id: 's1', name: 'P', type: 'xtream', url: 'http://x', username: 'u', password: 'p', enabled: true });
    const unreadable = logs.findIndex((m) => m.startsWith('TMDB titles cache was unreadable'));
    const installed = logs.findIndex((m) => m.startsWith('TMDB match: installed prebuilt titles'));
    expect(unreadable).toBeGreaterThanOrEqual(0);
    expect(installed).toBeGreaterThan(unreadable);
    expect(logs.some((m) => m.includes('titles load failed'))).toBe(false);
    expect((db.prepare('select tmdb_id from vod_movies').get() as { tmdb_id: number }).tmdb_id).toBe(1);
  } finally { r.close(); }
});
