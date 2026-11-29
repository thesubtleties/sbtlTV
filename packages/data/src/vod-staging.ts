/**
 * A VOD sync's movies and series, staged on disk as they stream in (like the guide's guide-staging.ts), so a
 * provider's list is never held in memory. Values are stored as they go into the real tables (name falls back to the
 * title, missing fields as null, empty icon/cover as ''); commitStagedVod (writes.ts) copies them over with set-based
 * upserts. Files use the vod-staging- prefix, so the data process's start-up sweep removes any a crash left behind. Columns have no declared type, so each value keeps the type it was bound with until the real table's
 * affinity applies, as with a direct insert.
 */
import type { Movie, Series } from '@sbtltv/core';
import type { Db, Platform } from './platform.js';
import { named, rollbackQuietly } from './sql.js';

export const VOD_STAGING_PREFIX = 'vod-staging-';
const BATCH = 2000;

export interface VodStaging {
  readonly alias: string;
  addMovie(m: Movie): void;
  addSeries(s: Series): void;
  flush(): void;
  readonly movies: number;
  readonly series: number;
  discard(): void;
}

// `dir` null: a private scratch database SQLite manages itself (tests only; on Android that could sit in RAM).
export function openVodStaging(db: Db, platform: Platform, dir: string | null): VodStaging {
  const id = platform.uuid().replace(/-/g, '');
  const alias = `vod_${id.slice(0, 12)}`;
  const file = dir === null ? null : platform.files.join(dir, `${VOD_STAGING_PREFIX}${id}.sqlite`);
  db.prepare(`attach database ? as ${alias}`).run(file ?? '');
  db.exec(`pragma ${alias}.journal_mode = off`);
  db.exec(`pragma ${alias}.synchronous = off`);
  db.exec(`create table ${alias}.movies(seq integer primary key, stream_id, name, title, year, stream_icon, direct_url, plot, "cast", director, genre, release_date, duration, rating, tmdb_id)`);
  db.exec(`create table ${alias}.series(seq integer primary key, series_id, name, title, year, cover, plot, "cast", genre, release_date, rating, tmdb_id)`);
  db.exec(`create table ${alias}.links(item_id, item_type, category_id)`);
  const insM = db.prepare(`insert into ${alias}.movies(stream_id, name, title, year, stream_icon, direct_url, plot, "cast", director, genre, release_date, duration, rating, tmdb_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insS = db.prepare(`insert into ${alias}.series(series_id, name, title, year, cover, plot, "cast", genre, release_date, rating, tmdb_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insL = db.prepare(`insert into ${alias}.links(item_id, item_type, category_id) values (?, ?, ?)`);
  let bufM: Movie[] = []; let bufS: Series[] = []; let movies = 0; let series = 0; let open = true;
  const flush = () => {
    if (bufM.length === 0 && bufS.length === 0) return;
    db.exec('begin');
    try {
      for (const m of bufM) {
        insM.run(m.stream_id, named(m.name, m.title), m.title ?? null, m.year ?? null, m.stream_icon ?? '', m.direct_url, m.plot ?? null, m.cast ?? null, m.director ?? null, m.genre ?? null, m.release_date ?? null, m.duration ?? null, m.rating ?? null, m.tmdb_id ?? null);
        for (const c of m.category_ids) insL.run(m.stream_id, 'movie', c);
      }
      for (const s of bufS) {
        insS.run(s.series_id, named(s.name, s.title), s.title ?? null, s.year ?? null, s.cover ?? '', s.plot ?? null, s.cast ?? null, s.genre ?? null, s.release_date ?? null, s.rating ?? null, s.tmdb_id ?? null);
        for (const c of s.category_ids) insL.run(s.series_id, 'series', c);
      }
      db.exec('commit');
    } catch (e) { rollbackQuietly(db); throw e; }
    bufM = []; bufS = [];
  };
  return {
    alias,
    addMovie(m) { movies++; bufM.push(m); if (bufM.length + bufS.length >= BATCH) flush(); },
    addSeries(s) { series++; bufS.push(s); if (bufM.length + bufS.length >= BATCH) flush(); },
    flush,
    get movies() { return movies; },
    get series() { return series; },
    discard() {
      bufM = []; bufS = [];
      if (!open) return;
      open = false;
      db.exec(`detach database ${alias}`);
      if (file) platform.files.remove(file);
    },
  };
}
