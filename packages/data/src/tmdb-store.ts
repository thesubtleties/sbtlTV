/**
 * TMDB titles cache for VOD matching: tmdb-titles.sqlite next to the data file. One table per kind, loaded from the
 * gzipped NDJSON exports in batches through a staging table and swapped in by rename, so memory stays at one read
 * chunk plus one batch. A cache only: a damaged file is deleted and rebuilt.
 */
import { normalizeTitle, TITLE_NORM_VERSION } from '@sbtltv/core';
import { rollbackQuietly } from './sql.js';
import type { Db, Log, Platform, Statement } from './platform.js';
import { decompressToFile, downloadToTempFile, type TempFileOptions } from './epg.js';
import { readLines } from './lines.js';

export type TitleKind = 'movie' | 'series';
export type TitleOrigin = 'enriched' | 'tmdb';
export interface TitleSource { url: string; origin: TitleOrigin }
export interface TitleSources { enriched: TitleSource; tmdb: TitleSource }
export interface LoadOptions { tempDir: string; allowLan: boolean; log: Log; nowMs: number }

export const TMDB_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// How long a table with years is kept while the cache repo can't be reached, before TMDB's own (year-less) export is
// used: stale good matches beat wrong ones on common titles. If the repo is ever gone for this long, it gets rehosted.
export const TMDB_STALE_MAX_MS = 7 * TMDB_MAX_AGE_MS;
// Real export lines are under 200 characters. Longer is junk: skipped below 64 KiB, a failed load above.
const MAX_TITLE_LINE = 4096;
const MAX_LINE = 64 * 1024;
const BATCH_ROWS = 5000;
const CHUNK_BYTES = 256 * 1024;
const DOWNLOAD: TempFileOptions = { prefix: 'tmdb', maxBytes: 256 * 1024 * 1024, label: 'TMDB download' };
const DECOMPRESS: TempFileOptions = { prefix: 'tmdb-ndjson', maxBytes: 1024 * 1024 * 1024, label: 'TMDB decompression' };
const CACHE_REPO = 'https://raw.githubusercontent.com/thesubtleties/sbtlTV-tmdb-cache/main/data';

export function titleTable(kind: TitleKind): 'movie_titles' | 'series_titles' {
  return kind === 'movie' ? 'movie_titles' : 'series_titles';
}

// TMDB's own export is named by date; yesterday's is the newest one sure to exist (as the old code did).
export function titleSources(kind: TitleKind, nowMs: number): TitleSources {
  const d = new Date(nowMs); d.setDate(d.getDate() - 1);
  const date = `${String(d.getMonth() + 1).padStart(2, '0')}_${String(d.getDate()).padStart(2, '0')}_${d.getFullYear()}`;
  return {
    enriched: { url: `${CACHE_REPO}/tmdb-${kind === 'movie' ? 'movies' : 'tvs'}-enriched.ndjson.gz`, origin: 'enriched' },
    tmdb: { url: `https://files.tmdb.org/p/exports/${kind === 'movie' ? 'movie_ids' : 'tv_series_ids'}_${date}.json.gz`, origin: 'tmdb' },
  };
}

// SQLite's files beside a database; a stale one must never meet another file of the same name.
export const TITLES_SIDECARS = ['-wal', '-shm', '-journal'] as const;

export function removeTitlesFile(platform: Platform, path: string): void {
  for (const suffix of ['', ...TITLES_SIDECARS]) platform.files.remove(path + suffix);
}

function tryOpen(platform: Platform, path: string): Db {
  const db = platform.openDb(path, { readOnly: false, busyTimeoutMs: 5000 });
  try {
    if ((db.prepare('pragma quick_check').get() as { quick_check: string }).quick_check !== 'ok') throw new Error('quick_check failed');
    // Set before the first table exists (it only applies to a new file): the space a daily reload frees is given back
    // after each swap, so the file stays at one copy of the titles instead of two.
    db.exec('pragma auto_vacuum = incremental');
    db.exec('create table if not exists meta(kind text primary key, loaded_at integer not null, origin text not null)');
    // Files from before the normalisation version have no column for it: their rows read as null (not current).
    const cols = (db.prepare('pragma table_info(meta)').all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes('norm_version')) db.exec('alter table meta add column norm_version integer');
    return db;
  } catch (e) {
    try { db.close(); } catch { /* already unusable */ }
    throw e;
  }
}

// onRepaired: told when the file was damaged and replaced by an empty one (the TV then installs the prebuilt release
// instead of building locally: matchTmdb).
export function openTitles(platform: Platform, path: string, log: Log, onRepaired?: () => void): Db {
  try {
    return tryOpen(platform, path);
  } catch {
    removeTitlesFile(platform, path);
    log('TMDB titles cache was unreadable; removed it, it is rebuilt on the next match');
    onRepaired?.();
    return tryOpen(platform, path);
  }
}

export interface TitlesMeta { loadedAt: number; origin: TitleOrigin; normVersion: number | null }
export function titlesMeta(db: Db, kind: TitleKind): TitlesMeta | null {
  const row = db.prepare('select loaded_at, origin, norm_version from meta where kind = ?').get(kind) as { loaded_at: number; origin: TitleOrigin; norm_version: number | null } | undefined | null;
  return row ? { loadedAt: row.loaded_at, origin: row.origin, normVersion: row.norm_version } : null;
}

// The kind's meta without opening the file for writing: no quick_check, no column added, never created. For deciding
// whether rows need another try without loading anything; any problem reads as "no table" (the next real load repairs).
export function peekTitlesMeta(platform: Platform, path: string, kind: TitleKind): TitlesMeta | null {
  if (!platform.files.exists(path)) return null;
  let db: Db | null = null;
  try {
    db = platform.openDb(path, { readOnly: true, busyTimeoutMs: 1000 });
    let row: { loaded_at: number; origin: TitleOrigin; norm_version?: number | null } | undefined | null;
    try {
      row = db.prepare('select loaded_at, origin, norm_version from meta where kind = ?').get(kind) as typeof row;
    } catch {
      // A file from before the normalisation version.
      row = db.prepare('select loaded_at, origin from meta where kind = ?').get(kind) as typeof row;
    }
    return row ? { loadedAt: row.loaded_at, origin: row.origin, normVersion: row.norm_version ?? null } : null;
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch { /* read-only */ }
  }
}

// Titles with years, normalised by this build's rules.
export function isCurrent(meta: TitlesMeta): boolean {
  return meta.origin === 'enriched' && meta.normVersion === TITLE_NORM_VERSION;
}

// A loaded_at in the future means the clock moved back: reload rather than trust it for days.
export function isFresh(loadedAt: number, nowMs: number): boolean {
  return loadedAt <= nowMs && nowMs - loadedAt < TMDB_MAX_AGE_MS;
}

interface TitleRow { norm: string; id: number; year: number | null; popularity: number }

function parseLine(line: string, kind: TitleKind, origin: TitleOrigin): TitleRow | null {
  if (!line || line.length > MAX_TITLE_LINE) return null;
  let e: Record<string, unknown>;
  try { e = JSON.parse(line) as Record<string, unknown>; } catch { return null; }
  if (!e || typeof e !== 'object') return null;
  let id: unknown; let title: unknown; let year: number | null = null; let popularity: unknown;
  if (origin === 'enriched') {
    id = e.i; title = e.t; popularity = e.p;
    year = typeof e.y === 'number' ? e.y : null;
  } else {
    if (e.adult) return null;
    id = e.id; title = kind === 'movie' ? e.original_title : e.original_name; popularity = e.popularity;
  }
  if (typeof id !== 'number' || typeof title !== 'string') return null;
  const norm = normalizeTitle(title);
  if (!norm) return null;
  return { norm, id, year, popularity: typeof popularity === 'number' ? popularity : 0 };
}

// Writes one batch in its own synchronous transaction (never an await inside a transaction).
function writeBatch(db: Db, ins: Statement, batch: TitleRow[]): void {
  db.exec('begin immediate');
  try {
    for (const r of batch) ins.run(r.norm, r.id, r.year, r.popularity);
    db.exec('commit');
  } catch (e) {
    rollbackQuietly(db);
    throw e;
  }
}

// Downloads one kind's export and loads it (loadTitlesFile). Throws on any failure, leaving the old table and meta as
// they were.
export async function loadTitles(platform: Platform, db: Db, kind: TitleKind, src: TitleSource, opts: LoadOptions): Promise<number> {
  const gz = await downloadToTempFile(platform, src.url, opts.tempDir, opts.log, opts.allowLan, DOWNLOAD);
  return loadTitlesFile(platform, db, kind, gz, src.origin, opts);
}

// Loads one kind from a local export (gzip or plain NDJSON; `file` is consumed: always deleted) and swaps it in.
// Throws on any failure, leaving the old table and meta as they were.
export async function loadTitlesFile(platform: Platform, db: Db, kind: TitleKind, file: string, origin: TitleOrigin, opts: LoadOptions): Promise<number> {
  const table = titleTable(kind);
  const next = `${table}_next`;
  const temps: string[] = [file];
  try {
    const { xmlPath } = await decompressToFile(platform, file, opts.log, DECOMPRESS);
    if (xmlPath !== file) temps.push(xmlPath);
    db.exec(`drop table if exists ${next}`);
    db.exec(`create table ${next}(norm text not null, id integer not null, year integer, popularity real not null)`);
    const ins = db.prepare(`insert into ${next}(norm, id, year, popularity) values (?, ?, ?, ?)`);
    let count = 0;
    let batch: TitleRow[] = [];
    for await (const line of readLines(platform, xmlPath, CHUNK_BYTES, MAX_LINE)) {
      const row = parseLine(line, kind, origin);
      if (!row) continue;
      batch.push(row);
      if (batch.length >= BATCH_ROWS) { writeBatch(db, ins, batch); count += batch.length; batch = []; }
    }
    if (batch.length) { writeBatch(db, ins, batch); count += batch.length; }
    // The unpacked export (~70 MB) goes before the swap: the swap and vacuum need room of their own.
    await platform.files.removeAsync(xmlPath).catch(() => {});
    if (count === 0) throw new Error(`TMDB ${kind} export had no usable rows`);
    db.exec('begin immediate');
    try {
      db.exec(`drop table if exists ${table}`);
      db.exec(`alter table ${next} rename to ${table}`);
      db.exec(`create index ${table}_norm on ${table}(norm)`);
      db.prepare('insert into meta(kind, loaded_at, origin, norm_version) values (?, ?, ?, ?) on conflict(kind) do update set loaded_at = excluded.loaded_at, origin = excluded.origin, norm_version = excluded.norm_version').run(kind, opts.nowMs, origin, TITLE_NORM_VERSION);
      db.exec('commit');
    } catch (e) {
      rollbackQuietly(db);
      throw e;
    }
    db.exec('pragma incremental_vacuum');
    opts.log(`TMDB match: loaded ${count} ${kind} titles (${origin})`);
    return count;
  } catch (e) {
    try { db.exec(`drop table if exists ${next}`); db.exec('pragma incremental_vacuum'); } catch { /* the next load drops it */ }
    throw e;
  } finally {
    for (const t of temps) await platform.files.removeAsync(t).catch(() => {});
  }
}

export interface EnsureOptions extends LoadOptions {
  /** TV: an enriched table within 7 days is kept rather than built locally (the prebuilt file is retried next sync). */
  preferCached?: boolean;
}

// Makes the kind's titles usable. Fresh enriched titles of this build's normalisation version are used as they are;
// otherwise the cache repo is tried. When it can't be reached, a table with years is kept for up to 7 days (of any
// version: stale good matches beat year-less ones), and a year-less table for a day. Only past that, or with no table
// at all, is TMDB's own (year-less) export loaded; failing that too, whatever table there is still serves. With
// preferCached (TV, after the prebuilt file failed or had nothing new) a table with years of this build's normalisation
// version within 7 days is kept without trying the local build.
export async function ensureTitles(platform: Platform, db: Db, kind: TitleKind, sources: TitleSources, opts: EnsureOptions): Promise<'fresh' | 'loaded' | 'stale' | 'none'> {
  const meta = titlesMeta(db, kind);
  if (meta && isCurrent(meta) && isFresh(meta.loadedAt, opts.nowMs)) return 'fresh';
  const useCached = () => { opts.log(`TMDB match: using cached ${kind} titles from ${new Date(meta!.loadedAt).toISOString().slice(0, 10)}`); return 'stale' as const; };
  const keep = (m: TitlesMeta) => m.loadedAt > opts.nowMs || opts.nowMs - m.loadedAt < (m.origin === 'enriched' ? TMDB_STALE_MAX_MS : TMDB_MAX_AGE_MS);
  if (opts.preferCached && meta && isCurrent(meta) && keep(meta)) return useCached();
  const fail = (e: unknown) => opts.log(`TMDB match: ${kind} titles load failed: ${e instanceof Error ? e.message : String(e)}`);
  try { await loadTitles(platform, db, kind, sources.enriched, opts); return 'loaded'; } catch (e) { fail(e); }
  if (meta && keep(meta)) return useCached();
  try { await loadTitles(platform, db, kind, sources.tmdb, opts); return 'loaded'; } catch (e) { fail(e); }
  return meta ? useCached() : 'none';
}
