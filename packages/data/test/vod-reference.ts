// Today's replaceVod (writes.ts at a162a642), copied verbatim except the clock (nowMs), as the reference the staged
// commit must match row for row (vod-staging.test.ts). Do not edit it to make a test pass. One deliberate change since:
// the match_attempted rename rule (Plan 4, match retries), done here independently: each id's last listing compared
// with the stored row, one statement per id, before the upserts.
import type { Movie, Series, DataTable } from '@sbtltv/core';
import type { Db } from '../src/platform.js';
import type { VodCategoryInput } from '../src/writes.js';
import { rollbackQuietly } from '../src/sql.js';

function tx<T>(db: Db, fn: () => T): T {
  db.exec('begin immediate');
  try {
    const out = fn();
    db.exec('commit');
    return out;
  } catch (e) {
    rollbackQuietly(db);
    throw e;
  }
}
const j = (ids: readonly string[]) => JSON.stringify(ids);
const named = (...candidates: Array<string | number | null | undefined>): string => {
  const value = candidates.find((candidate) => candidate !== null && candidate !== undefined);
  return value === undefined ? '' : String(value);
};

export function referenceReplaceVod(db: Db, sourceId: string, input: { movies: Movie[]; series: Series[]; categories: VodCategoryInput[] }, nowMs: number): DataTable[] {
  return tx(db, () => {
    // Category links go first, while the source's current items are still known:
    // a link left behind by a vanished movie would keep an emptied category visible.
    db.prepare(`delete from vod_item_categories where item_id in (select stream_id from vod_movies where source_id = ?) or item_id in (select series_id from vod_series where source_id = ?)`).run(sourceId, sourceId);
    // Enrichment columns (imdb_id, backdrop_path, popularity, added) are never (match_attempted: see rename above)
    // overwritten here; the upsert only touches provider fields. A provider-supplied tmdb_id is
    // stored on insert and never replaces one already on the row. Descriptive fields the
    // provider leaves empty keep whatever is stored (the lazily fetched TMDB plot, cast, genre).
    const rename = (table: string, key: string, items: { id: string; name: string; title: string | null; year: unknown }[]) => {
      const last = new Map<string, (typeof items)[number]>();
      for (const it of items) last.set(it.id, it);
      const up = db.prepare(`update ${table} set match_attempted = case when tmdb_id is not null then 0 else null end
        where ${key} = ? and source_id = ? and match_attempted is not null
          and (cast(? as text) is not name or cast(? as text) is not title or cast(? as text) is not year)`);
      for (const it of last.values()) up.run(it.id, sourceId, it.name, it.title, (it.year ?? null) as never);
    };
    rename('vod_movies', 'stream_id', input.movies.map((m) => ({ id: m.stream_id, name: named(m.name, m.title), title: m.title ?? null, year: m.year })));
    rename('vod_series', 'series_id', input.series.map((x) => ({ id: x.series_id, name: named(x.name, x.title), title: x.title ?? null, year: x.year })));
    const upM = db.prepare(`
      insert into vod_movies(stream_id, source_id, name, title, year, stream_icon, direct_url, plot, "cast", director, genre, release_date, duration, rating, tmdb_id, added)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      on conflict(stream_id) do update set name = excluded.name, title = excluded.title, year = excluded.year, stream_icon = excluded.stream_icon,
        direct_url = excluded.direct_url,
        plot = coalesce(nullif(excluded.plot, ''), vod_movies.plot), "cast" = coalesce(nullif(excluded."cast", ''), vod_movies."cast"),
        director = coalesce(nullif(excluded.director, ''), vod_movies.director), genre = coalesce(nullif(excluded.genre, ''), vod_movies.genre),
        release_date = coalesce(nullif(excluded.release_date, ''), vod_movies.release_date), duration = coalesce(excluded.duration, vod_movies.duration),
        rating = coalesce(nullif(excluded.rating, ''), vod_movies.rating),
        tmdb_id = coalesce(vod_movies.tmdb_id, excluded.tmdb_id)`);
    const now = nowMs;
    for (const m of input.movies) upM.run(m.stream_id, sourceId, named(m.name, m.title), m.title ?? null, m.year ?? null, m.stream_icon ?? '', m.direct_url, m.plot ?? null, m.cast ?? null, m.director ?? null, m.genre ?? null, m.release_date ?? null, m.duration ?? null, m.rating ?? null, m.tmdb_id ?? null, now);
    db.prepare(`delete from vod_movies where source_id = ? and stream_id not in (select value from json_each(?))`).run(sourceId, j(input.movies.map((m) => m.stream_id)));

    const upS = db.prepare(`
      insert into vod_series(series_id, source_id, name, title, year, cover, plot, "cast", genre, release_date, rating, tmdb_id, added)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      on conflict(series_id) do update set name = excluded.name, title = excluded.title, year = excluded.year, cover = excluded.cover,
        plot = coalesce(nullif(excluded.plot, ''), vod_series.plot), "cast" = coalesce(nullif(excluded."cast", ''), vod_series."cast"),
        genre = coalesce(nullif(excluded.genre, ''), vod_series.genre), release_date = coalesce(nullif(excluded.release_date, ''), vod_series.release_date),
        rating = coalesce(nullif(excluded.rating, ''), vod_series.rating),
        tmdb_id = coalesce(vod_series.tmdb_id, excluded.tmdb_id)`);
    for (const s of input.series) upS.run(s.series_id, sourceId, named(s.name, s.title), s.title ?? null, s.year ?? null, s.cover ?? '', s.plot ?? null, s.cast ?? null, s.genre ?? null, s.release_date ?? null, s.rating ?? null, s.tmdb_id ?? null, now);
    const keepSeries = j(input.series.map((s) => s.series_id));
    db.prepare(`delete from vod_episodes where series_id in (select series_id from vod_series where source_id = ? and series_id not in (select value from json_each(?)))`).run(sourceId, keepSeries);
    db.prepare(`delete from vod_series where source_id = ? and series_id not in (select value from json_each(?))`).run(sourceId, keepSeries);

    const insIC = db.prepare(`insert or ignore into vod_item_categories(item_id, item_type, category_id) values (?, ?, ?)`);
    for (const m of input.movies) for (const c of m.category_ids) insIC.run(m.stream_id, 'movie', c);
    for (const s of input.series) for (const c of s.category_ids) insIC.run(s.series_id, 'series', c);

    db.prepare(`delete from vod_categories where source_id = ?`).run(sourceId);
    const insC = db.prepare(`insert into vod_categories(source_id, category_id, name, type) values (?, ?, ?, ?)`);
    for (const c of input.categories) insC.run(sourceId, c.category_id, named(c.name), c.type);

    db.prepare(`
      insert into sources_meta(source_id, last_vod_sync, movie_count, series_count) values (?, ?, ?, ?)
      on conflict(source_id) do update set last_vod_sync = excluded.last_vod_sync, movie_count = excluded.movie_count, series_count = excluded.series_count`)
      .run(sourceId, now, input.movies.length, input.series.length);
    return ['vod_movies', 'vod_series', 'vod_episodes', 'vod_categories', 'sources_meta'];
  });
}

