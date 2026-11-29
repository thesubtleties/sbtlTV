import { expect, test } from 'vitest';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TITLE_NORM_VERSION } from '@sbtltv/core';
import { nodePlatform } from '../src/node/index.js';
import { buildPrebuiltTitles, parseManifest, prebuiltAssetName, prebuiltManifestName, type PrebuiltManifest } from '../src/tmdb-prebuilt.js';
import { openTitles, titlesMeta } from '../src/tmdb-store.js';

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
  for (const s of ['-wal', '-shm', '-journal']) expect(existsSync(outPath + s)).toBe(false);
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
