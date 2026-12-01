/**
 * The prebuilt TMDB titles file: tmdb-titles.sqlite built nightly by the sbtlTV-tmdb-cache repo with this package's
 * own loader (scripts/build-titles.ts), published as a GitHub Release asset with a manifest. The TV installs it whole
 * instead of building the tables itself (minutes on a stick); desktop never uses it. How it fits together and how to
 * bump the version: packages/data/PREBUILT-TITLES.md.
 */
import { TITLE_NORM_VERSION } from '@sbtltv/core';
import type { Log, Platform } from './platform.js';
import { downloadToTempFile } from './epg.js';
import { isCurrent, isFresh, loadTitlesFile, openTitles, peekTitlesMeta, removeTitlesFile, titlesMeta, titleTable, TITLES_SIDECARS, TMDB_STALE_MAX_MS } from './tmdb-store.js';

export const PREBUILT_FORMAT = 1 as const;
export const PREBUILT_RELEASES_URL = 'https://github.com/thesubtleties/sbtlTV-tmdb-cache/releases';
// Caps from the manifest are checked against these first (today: ~103 MB unpacked, ~54 MB gzipped).
export const PREBUILT_MAX_BYTES = 512 * 1024 * 1024;
export const PREBUILT_MAX_GZ_BYTES = 256 * 1024 * 1024;

export interface PrebuiltManifest {
  format: typeof PREBUILT_FORMAT; normVersion: number; builtAt: number; tag: string; asset: string;
  /** SHA-256 (lowercase hex) of the unpacked .sqlite file. */
  sha256: string;
  /** Size of the unpacked file and of the .gz asset. */
  bytes: number; gzBytes: number;
  rows: { movie: number; series: number };
}

export const prebuiltAssetName = (v = TITLE_NORM_VERSION) => `tmdb-titles-v${v}.sqlite.gz`;
export const prebuiltManifestName = (v = TITLE_NORM_VERSION) => `tmdb-titles-v${v}.json`;

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const posInt = (v: unknown, max = Number.MAX_SAFE_INTEGER): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= max;

function bad(why: string): never {
  throw new Error(`prebuilt manifest: ${why}`);
}

// Strict: the tag and asset become URL path segments, the sizes become download caps.
export function parseManifest(text: string): PrebuiltManifest {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { bad('not JSON'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) bad('not an object');
  const m = parsed as Record<string, unknown>;
  const { format, normVersion, builtAt, tag, asset, sha256, bytes, gzBytes } = m;
  const rows = m.rows as Record<string, unknown> | null | undefined;
  if (format !== PREBUILT_FORMAT) bad(`format ${String(format)}`);
  if (!posInt(normVersion)) bad('normVersion');
  if (!posInt(builtAt)) bad('builtAt');
  if (typeof tag !== 'string' || !NAME.test(tag) || tag.includes('..')) bad('tag');
  if (typeof asset !== 'string' || !NAME.test(asset) || asset.includes('..')) bad('asset');
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) bad('sha256');
  if (!posInt(bytes, PREBUILT_MAX_BYTES)) bad('bytes');
  if (!posInt(gzBytes, PREBUILT_MAX_GZ_BYTES)) bad('gzBytes');
  if (!rows || typeof rows !== 'object' || !posInt(rows.movie) || !posInt(rows.series)) bad('rows');
  return { format, normVersion, builtAt, tag, asset, sha256, bytes, gzBytes, rows: { movie: rows.movie, series: rows.series } };
}

// Builds the file the TV installs: both kinds through the app's own loader (the rows a desktop build gets), stamped
// `nowMs`, vacuumed, rollback journal (one self-contained file). `movies`/`series` are consumed. On failure no file is left.
export async function buildPrebuiltTitles(platform: Platform, o: { outPath: string; movies: string; series: string; tempDir: string; nowMs: number; log: Log }): Promise<{ movie: number; series: number }> {
  removeTitlesFile(platform, o.outPath);
  const db = openTitles(platform, o.outPath, o.log);
  let open = true;
  try {
    const opts = { tempDir: o.tempDir, allowLan: false, log: o.log, nowMs: o.nowMs };
    const movie = await loadTitlesFile(platform, db, 'movie', o.movies, 'enriched', opts);
    const series = await loadTitlesFile(platform, db, 'series', o.series, 'enriched', opts);
    db.exec('pragma journal_mode = delete');
    db.exec('vacuum');
    if ((db.prepare('pragma quick_check').get() as { quick_check: string }).quick_check !== 'ok') throw new Error('built titles failed quick_check');
    db.close(); open = false;
    return { movie, series };
  } catch (e) {
    if (open) try { db.close(); } catch { /* already unusable */ }
    removeTitlesFile(platform, o.outPath);
    throw e;
  } finally {
    for (const f of [o.movies, o.series]) platform.files.remove(f);
  }
}

export interface PrebuiltOptions { releasesUrl: string; tempDir: string; nowMs: number; log: Log }
export type PrebuiltResult = 'current' | 'installed' | 'unavailable';
const MAX_MANIFEST_BYTES = 64 * 1024;
const PREBUILT_SCHEMA = ['table meta', 'table movie_titles', 'index movie_titles_norm', 'table series_titles', 'index series_titles_norm', 'index sqlite_autoindex_meta_1'].join(',');

// The local file's build time when both kinds are current, else null (missing, damaged, old version, year-less).
// Meta only (peekTitlesMeta): no quick_check of the whole 103 MB file just to decide. Damage that breaks the meta read
// reads as null and is replaced here; other damage is found by matchTmdb's open (quick_check), which then empties the
// file and installs the release. A hot journal left by a crashed local build can't be rolled back by this read-only
// peek either: it reads as null and the same release is downloaded again (rare, safe; accepted).
function localBuiltAt(platform: Platform, path: string): number | null {
  const m = peekTitlesMeta(platform, path, 'movie'); const s = peekTitlesMeta(platform, path, 'series');
  return m && s && isCurrent(m) && isCurrent(s) ? Math.min(m.loadedAt, s.loadedAt) : null;
}

async function readSmallText(platform: Platform, p: string): Promise<string> {
  let text = '';
  for await (const chunk of platform.files.readText(p, MAX_MANIFEST_BYTES)) text += chunk;
  return text;
}

// The unpacked file must be exactly what the manifest describes before it replaces anything.
async function verify(platform: Platform, part: string, m: PrebuiltManifest): Promise<void> {
  const size = platform.files.size(part);
  if (size !== m.bytes) throw new Error(`size ${size} != ${m.bytes}`);
  if (await platform.files.sha256(part) !== m.sha256) throw new Error('checksum mismatch');
  const db = platform.openDb(part, { readOnly: true, busyTimeoutMs: 5000 });
  try {
    // Exactly what buildPrebuiltTitles makes, nothing else (no triggers, views or extra objects run on our queries).
    db.exec('pragma trusted_schema = off');
    const schema = (db.prepare('select type, name from sqlite_schema order by name').all() as { type: string; name: string }[]).map((r) => `${r.type} ${r.name}`);
    if (schema.join(',') !== PREBUILT_SCHEMA) throw new Error('unexpected schema');
    if ((db.prepare('pragma quick_check').get() as { quick_check: string }).quick_check !== 'ok') throw new Error('quick_check failed');
    for (const kind of ['movie', 'series'] as const) {
      const meta = titlesMeta(db, kind);
      if (!meta || !isCurrent(meta) || meta.loadedAt !== m.builtAt) throw new Error(`${kind} meta does not match the manifest`);
      const n = (db.prepare(`select count(*) n from ${titleTable(kind)}`).get() as { n: number }).n;
      if (n !== m.rows[kind]) throw new Error(`${kind} rows ${n} != ${m.rows[kind]}`);
    }
  } finally { db.close(); }
}

// TV only. When the local tables are older than a day, installs the release "latest" points at unless the local
// tables are that very build. "Different", not "newer": a withdrawn release is replaced by the one latest points at
// again, and a file stamped by a bad clock (the build's or the TV's) is replaced by the next build, so no clock can pin
// a TV to a file. A release more than 7 days old by the TV clock is skipped (the fallbacks would throw it away).
// The file comes from the release the manifest names (never "latest" twice: the release can change in between).
// Never throws; on any failure the tables stay as they were and ensureTitles' fallbacks take over. Must run while the
// titles file is closed (matchTmdb, before openTitles).
export async function ensurePrebuiltTitles(platform: Platform, path: string, o: PrebuiltOptions): Promise<PrebuiltResult> {
  const { files } = platform;
  const part = `${path}.part`;
  const temps: string[] = [];
  try {
    const local = localBuiltAt(platform, path);
    if (local !== null && isFresh(local, o.nowMs)) return 'current';
    files.remove(part);
    const manifestFile = await downloadToTempFile(platform, `${o.releasesUrl}/latest/download/${prebuiltManifestName()}`, o.tempDir, o.log, false, { prefix: 'tmdb-manifest', maxBytes: MAX_MANIFEST_BYTES, label: 'TMDB manifest' });
    temps.push(manifestFile);
    const m = parseManifest(await readSmallText(platform, manifestFile));
    if (m.normVersion !== TITLE_NORM_VERSION) { o.log(`TMDB match: prebuilt titles are version ${m.normVersion}, this app uses ${TITLE_NORM_VERSION}`); return 'unavailable'; }
    if (local !== null && m.builtAt === local) { o.log('TMDB match: prebuilt titles are the latest release'); return 'current'; }
    if (o.nowMs - m.builtAt >= TMDB_STALE_MAX_MS) { o.log('TMDB match: prebuilt titles are older than 7 days'); return 'unavailable'; }
    const gz = await downloadToTempFile(platform, `${o.releasesUrl}/download/${m.tag}/${m.asset}`, o.tempDir, o.log, false, { prefix: 'tmdb-prebuilt', maxBytes: m.gzBytes, label: 'TMDB prebuilt download' });
    temps.push(gz, part);
    await platform.gunzip.gunzipFile(gz, part, { maxBytes: m.bytes, label: 'TMDB prebuilt decompression' });
    // The archive goes before the check and the swap: on a stick, disk is tight.
    files.remove(gz);
    await verify(platform, part, m);
    // A stale -wal or -journal must never be replayed onto the new file.
    for (const s of TITLES_SIDECARS) files.remove(path + s);
    await files.rename(part, path);
    o.log(`TMDB match: installed prebuilt titles from ${new Date(m.builtAt).toISOString().slice(0, 10)} (${m.rows.movie} movies, ${m.rows.series} series)`);
    return 'installed';
  } catch (e) {
    o.log(`TMDB match: prebuilt titles unavailable: ${e instanceof Error ? e.message : String(e)}`);
    return 'unavailable';
  } finally {
    for (const t of temps) files.remove(t);
  }
}
