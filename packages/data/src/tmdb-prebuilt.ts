/**
 * The prebuilt TMDB titles file: tmdb-titles.sqlite built nightly by the sbtlTV-tmdb-cache repo with this package's
 * own loader (scripts/build-titles.ts), published as a GitHub Release asset with a manifest. The TV installs it whole
 * instead of building the tables itself (minutes on a stick); desktop never uses it.
 */
import { TITLE_NORM_VERSION } from '@sbtltv/core';
import type { Log, Platform } from './platform.js';
import { loadTitlesFile, openTitles, removeTitlesFile } from './tmdb-store.js';

export const PREBUILT_FORMAT = 1;
export const PREBUILT_RELEASES_URL = 'https://github.com/thesubtleties/sbtlTV-tmdb-cache/releases';
// Caps from the manifest are checked against these first (today: ~103 MB unpacked, ~54 MB gzipped).
export const PREBUILT_MAX_BYTES = 512 * 1024 * 1024;
export const PREBUILT_MAX_GZ_BYTES = 256 * 1024 * 1024;

export interface PrebuiltManifest {
  format: 1; normVersion: number; builtAt: number; tag: string; asset: string;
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

// Strict: the tag and asset become URL path segments, the sizes become download caps.
export function parseManifest(text: string): PrebuiltManifest {
  const bad = (why: string): never => { throw new Error(`prebuilt manifest: ${why}`); };
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return bad('not JSON'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return bad('not an object');
  const m = parsed as Record<string, unknown>;
  if (m.format !== PREBUILT_FORMAT) bad(`format ${String(m.format)}`);
  if (!posInt(m.normVersion)) bad('normVersion');
  if (!posInt(m.builtAt)) bad('builtAt');
  if (typeof m.tag !== 'string' || !NAME.test(m.tag) || m.tag.includes('..')) bad('tag');
  if (typeof m.asset !== 'string' || !NAME.test(m.asset) || m.asset.includes('..')) bad('asset');
  if (typeof m.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(m.sha256)) bad('sha256');
  if (!posInt(m.bytes, PREBUILT_MAX_BYTES)) bad('bytes');
  if (!posInt(m.gzBytes, PREBUILT_MAX_GZ_BYTES)) bad('gzBytes');
  const rows = m.rows as Record<string, unknown> | null | undefined;
  if (!rows || typeof rows !== 'object' || !posInt(rows.movie) || !posInt(rows.series)) bad('rows');
  return {
    format: 1, normVersion: m.normVersion as number, builtAt: m.builtAt as number, tag: m.tag as string, asset: m.asset as string,
    sha256: m.sha256 as string, bytes: m.bytes as number, gzBytes: m.gzBytes as number,
    rows: { movie: rows!.movie as number, series: rows!.series as number },
  };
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
