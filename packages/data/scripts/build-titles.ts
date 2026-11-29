// Builds the prebuilt TMDB titles file for the sbtlTV-tmdb-cache release (see src/tmdb-prebuilt.ts):
//   pnpm --filter @sbtltv/data build:titles
//   node dist/build-titles.mjs --movies tmdb-movies-enriched.ndjson.gz --series tmdb-tvs-enriched.ndjson.gz --out out --tag titles-YYYY-MM-DD-HHMM
// Writes <out>/tmdb-titles-v<N>.sqlite.gz and <out>/tmdb-titles-v<N>.json (N = TITLE_NORM_VERSION).
import { copyFileSync, createReadStream, createWriteStream, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createGzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { TITLE_NORM_VERSION } from '@sbtltv/core';
import { nodePlatform } from '../src/node/index.js';
import { buildPrebuiltTitles, parseManifest, PREBUILT_FORMAT, prebuiltAssetName, prebuiltManifestName, type PrebuiltManifest } from '../src/tmdb-prebuilt.js';

const { values } = parseArgs({ options: { movies: { type: 'string' }, series: { type: 'string' }, out: { type: 'string' }, tag: { type: 'string' } } });
const { movies, series, out, tag } = values;
if (!movies || !series || !out || !tag) {
  console.error('usage: build-titles --movies <gz> --series <gz> --out <dir> --tag <tag>');
  process.exit(2);
}

const platform = nodePlatform();
const work = mkdtempSync(path.join(tmpdir(), 'build-titles-'));
try {
  // buildPrebuiltTitles consumes its inputs; the repo's exports stay as they are.
  const m = path.join(work, 'movies.gz'); const s = path.join(work, 'series.gz');
  copyFileSync(movies, m); copyFileSync(series, s);
  const db = path.join(work, 'tmdb-titles.sqlite');
  const builtAt = Date.now();
  const rows = await buildPrebuiltTitles(platform, { outPath: db, movies: m, series: s, tempDir: work, nowMs: builtAt, log: (l) => console.log(l) });
  mkdirSync(out, { recursive: true });
  const asset = prebuiltAssetName();
  const gzPath = path.join(out, asset);
  await pipeline(createReadStream(db), createGzip({ level: 9 }), createWriteStream(gzPath));
  // The same digest the TV computes before installing (Platform.files.sha256).
  const sha256 = await platform.files.sha256(db);
  const manifest: PrebuiltManifest = { format: PREBUILT_FORMAT, normVersion: TITLE_NORM_VERSION, builtAt, tag, asset, sha256, bytes: statSync(db).size, gzBytes: statSync(gzPath).size, rows };
  parseManifest(JSON.stringify(manifest)); // the app's own check, before anything is published
  writeFileSync(path.join(out, prebuiltManifestName()), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`built ${asset}: ${rows.movie} movies, ${rows.series} series, ${manifest.bytes} bytes, ${manifest.gzBytes} gzipped`);
} catch (e) {
  console.error(e instanceof Error ? e.stack ?? e.message : String(e));
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
