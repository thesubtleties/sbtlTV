import type { Db, Platform } from './platform.js';
import type { Category, Channel, Movie, Series, Episode, DataTable, VodDetailFields } from '@sbtltv/core';
import { redact } from './redact.js';
import { reindexGuide } from './schema.js';
import { openStaging, type GuideStaging } from './guide-staging.js';
import { rollbackQuietly } from './sql.js';
import type { VodStaging } from './vod-staging.js';

export interface EpgProgramInput { epg_channel_id: string; startMs: number; endMs: number; title: string; description: string }
export interface EpgLinkInput { stream_id: string; epg_channel_id: string; confidence: string; strategy: string }
export interface VodCategoryInput { category_id: string; name: string; type: 'movie' | 'series' }

// `begin immediate` takes the write lock up front: with two writer lanes and a
// long-lived reader under WAL, a deferred transaction could fail to upgrade
// its lock halfway through.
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
const b = (v: boolean | undefined) => (v ? 1 : 0);

// Providers occasionally send an entry without a name (Xtream returns null).
// Every name column is NOT NULL, so one such row used to abort the whole sync,
// retried and failed every few minutes; store it with an empty name instead.
// Any value the provider did send is kept as text (some panels send numeric
// names such as 24, which SQLite used to store as '24').
const named = (...candidates: Array<string | number | null | undefined>): string => {
  const value = candidates.find((candidate) => candidate !== null && candidate !== undefined);
  return value === undefined ? '' : String(value);
};

/**
 * Some providers list a stream once per category it is in, and a category more than
 * once (#133). Keep one of each: the first listing, with every category it was listed in.
 */
function uniqueListings(input: { categories: Category[]; channels: Channel[] }): { categories: Category[]; channels: Channel[] } {
  const categories = new Map<string, Category>();
  for (const c of input.categories) if (!categories.has(c.category_id)) categories.set(c.category_id, c);
  const channels = new Map<string, Channel>();
  for (const ch of input.channels) {
    const first = channels.get(ch.stream_id);
    if (first) first.category_ids = [...new Set([...first.category_ids, ...ch.category_ids])];
    else channels.set(ch.stream_id, { ...ch, category_ids: [...ch.category_ids] });
  }
  return { categories: [...categories.values()], channels: [...channels.values()] };
}

export function replaceChannels(db: Db, sourceId: string, listed: { categories: Category[]; channels: Channel[]; epgUrl?: string }): DataTable[] {
  const input = { ...listed, ...uniqueListings(listed) };
  return tx(db, () => {
    db.prepare(`delete from channel_categories where stream_id in (select stream_id from channels where source_id = ?)`).run(sourceId);
    // Links of channels that are still there stay until the next guide sync replaces
    // them: if that guide fetch fails, those channels keep showing their guide.
    db.prepare(`delete from epg_links where source_id = ? and stream_id not in (select value from json_each(?))`).run(sourceId, j(input.channels.map((ch) => ch.stream_id)));
    db.prepare(`delete from channels where source_id = ?`).run(sourceId);
    db.prepare(`delete from categories where source_id = ?`).run(sourceId);
    const insCat = db.prepare(`insert into categories(category_id, source_id, name, position) values (?, ?, ?, ?)`);
    for (const c of input.categories) insCat.run(c.category_id, sourceId, named(c.category_name), c.position ?? null);
    const insCh = db.prepare(`insert into channels(stream_id, source_id, name, channel_num, stream_icon, epg_channel_id, direct_url, tv_archive, tv_archive_days, is_adult) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insLink = db.prepare(`insert or ignore into channel_categories(stream_id, category_id) values (?, ?)`);
    for (const ch of input.channels) {
      insCh.run(ch.stream_id, sourceId, named(ch.name), ch.channel_num ?? null, ch.stream_icon ?? '', ch.epg_channel_id ?? '', ch.direct_url, b(ch.tv_archive), (ch as { tv_archive_days?: number }).tv_archive_days ?? null, b(ch.is_adult));
      for (const cat of ch.category_ids) insLink.run(ch.stream_id, cat);
    }
    db.prepare(`
      insert into sources_meta(source_id, epg_url, last_channel_sync, channel_count, category_count, error)
      values (?, ?, ?, ?, ?, null)
      on conflict(source_id) do update set epg_url = excluded.epg_url, last_channel_sync = excluded.last_channel_sync,
        channel_count = excluded.channel_count, category_count = excluded.category_count, error = null`)
      .run(sourceId, input.epgUrl ?? null, Date.now(), input.channels.length, input.categories.length);
    return ['categories', 'channels', 'epg_links', 'sources_meta'];
  });
}

// A source has one guide at a time (several URLs are merged into one guide named
// `epgSource`), so the whole source's programmes and links are replaced. This keeps
// a guide switch (built-in to override, or back) from leaving stale links behind.
// Programme ids carry the source id: two sources pointing at the same guide each
// keep their own copy, so deleting or resyncing one never touches the other.
// The programmes come from the staging file (guide-staging.ts), in the order they were staged (the first of a
// duplicate id wins, as before); the source and guide names come from the staging, so they can't disagree with its
// ids. Callers discard the staging.
export function commitStagedEpg(db: Db, staging: GuideStaging, links: EpgLinkInput[]): DataTable[] {
  const { sourceId, epgSource } = staging;
  staging.flush();
  return tx(db, () => {
    db.prepare(`delete from epg_programs where source_id = ?`).run(sourceId);
    db.prepare(`delete from epg_links where source_id = ?`).run(sourceId);
    db.prepare(`insert or ignore into epg_programs(id, source_id, epg_source, epg_channel_id, start, end, title, description)
      select id, ?, ?, epg_channel_id, start, end, title, description from ${staging.table} order by rowid`).run(sourceId, epgSource);
    const insL = db.prepare(`insert or replace into epg_links(stream_id, epg_source, epg_channel_id, source_id, confidence, strategy) values (?, ?, ?, ?, ?, ?)`);
    for (const l of links) insL.run(l.stream_id, epgSource, l.epg_channel_id, sourceId, l.confidence, l.strategy);
    db.prepare(`insert into sources_meta(source_id, last_epg_sync) values (?, ?) on conflict(source_id) do update set last_epg_sync = excluded.last_epg_sync`).run(sourceId, Date.now());
    reindexGuide(db);
    return ['epg_programs', 'epg_links', 'sources_meta'];
  });
}

// replaceEpg's staging needs no files of its own (a private scratch database), only a unique name.
let anon = 0;
const NO_FILES = { uuid: () => `anon${(++anon).toString(16).padStart(12, '0')}` } as unknown as Platform;

// The whole guide given at once (tests and small callers); the guide sync stages as it parses instead.
export function replaceEpg(db: Db, sourceId: string, epgSource: string, input: { programs: EpgProgramInput[]; links: EpgLinkInput[] }): DataTable[] {
  const staging = openStaging(db, NO_FILES, null, sourceId, epgSource);
  try {
    for (const p of input.programs) staging.add(p);
    return commitStagedEpg(db, staging, input.links);
  } finally {
    staging.discard();
  }
}

export function replaceVod(db: Db, sourceId: string, input: { movies: Movie[]; series: Series[]; categories: VodCategoryInput[] }): DataTable[] {
  return tx(db, () => {
    // Category links go first, while the source's current items are still known:
    // a link left behind by a vanished movie would keep an emptied category visible.
    db.prepare(`delete from vod_item_categories where item_id in (select stream_id from vod_movies where source_id = ?) or item_id in (select series_id from vod_series where source_id = ?)`).run(sourceId, sourceId);
    // Enrichment columns (imdb_id, backdrop_path, popularity, match_attempted, added) are never
    // overwritten here; the upsert only touches provider fields. A provider-supplied tmdb_id is
    // stored on insert and never replaces one already on the row. Descriptive fields the
    // provider leaves empty keep whatever is stored (the lazily fetched TMDB plot, cast, genre).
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
    const now = Date.now();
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

// replaceVod over a staging file (vod-staging.ts): the same upserts, deletes and links, in one transaction, set-based.
// A half that is not used (its fetch failed, or it came back empty while data exists) is not touched at all, which is
// what re-applying its stored rows did.
export function commitStagedVod(db: Db, sourceId: string, staging: VodStaging, opts: { useMovies: boolean; useSeries: boolean; categories: VodCategoryInput[]; nowMs: number }): DataTable[] {
  const S = staging.alias;
  return tx(db, () => {
    if (opts.useMovies) {
      db.prepare(`delete from vod_item_categories where item_id in (select stream_id from vod_movies where source_id = ?)`).run(sourceId);
      db.prepare(`
        insert into vod_movies(stream_id, source_id, name, title, year, stream_icon, direct_url, plot, "cast", director, genre, release_date, duration, rating, tmdb_id, added)
        select stream_id, ?, name, title, year, stream_icon, direct_url, plot, "cast", director, genre, release_date, duration, rating, tmdb_id, ? from ${S}.movies where true order by seq
        on conflict(stream_id) do update set name = excluded.name, title = excluded.title, year = excluded.year, stream_icon = excluded.stream_icon,
          direct_url = excluded.direct_url,
          plot = coalesce(nullif(excluded.plot, ''), vod_movies.plot), "cast" = coalesce(nullif(excluded."cast", ''), vod_movies."cast"),
          director = coalesce(nullif(excluded.director, ''), vod_movies.director), genre = coalesce(nullif(excluded.genre, ''), vod_movies.genre),
          release_date = coalesce(nullif(excluded.release_date, ''), vod_movies.release_date), duration = coalesce(excluded.duration, vod_movies.duration),
          rating = coalesce(nullif(excluded.rating, ''), vod_movies.rating),
          tmdb_id = coalesce(vod_movies.tmdb_id, excluded.tmdb_id)`).run(sourceId, opts.nowMs);
      db.prepare(`delete from vod_movies where source_id = ? and stream_id not in (select stream_id from ${S}.movies)`).run(sourceId);
      db.exec(`insert or ignore into vod_item_categories(item_id, item_type, category_id) select item_id, item_type, category_id from ${S}.links where item_type = 'movie'`);
    }
    if (opts.useSeries) {
      db.prepare(`delete from vod_item_categories where item_id in (select series_id from vod_series where source_id = ?)`).run(sourceId);
      db.prepare(`
        insert into vod_series(series_id, source_id, name, title, year, cover, plot, "cast", genre, release_date, rating, tmdb_id, added)
        select series_id, ?, name, title, year, cover, plot, "cast", genre, release_date, rating, tmdb_id, ? from ${S}.series where true order by seq
        on conflict(series_id) do update set name = excluded.name, title = excluded.title, year = excluded.year, cover = excluded.cover,
          plot = coalesce(nullif(excluded.plot, ''), vod_series.plot), "cast" = coalesce(nullif(excluded."cast", ''), vod_series."cast"),
          genre = coalesce(nullif(excluded.genre, ''), vod_series.genre), release_date = coalesce(nullif(excluded.release_date, ''), vod_series.release_date),
          rating = coalesce(nullif(excluded.rating, ''), vod_series.rating),
          tmdb_id = coalesce(vod_series.tmdb_id, excluded.tmdb_id)`).run(sourceId, opts.nowMs);
      db.prepare(`delete from vod_episodes where series_id in (select series_id from vod_series where source_id = ? and series_id not in (select series_id from ${S}.series))`).run(sourceId);
      db.prepare(`delete from vod_series where source_id = ? and series_id not in (select series_id from ${S}.series)`).run(sourceId);
      db.exec(`insert or ignore into vod_item_categories(item_id, item_type, category_id) select item_id, item_type, category_id from ${S}.links where item_type = 'series'`);
    }
    db.prepare(`delete from vod_categories where source_id = ?`).run(sourceId);
    const insC = db.prepare(`insert into vod_categories(source_id, category_id, name, type) values (?, ?, ?, ?)`);
    for (const c of opts.categories) insC.run(sourceId, c.category_id, named(c.name), c.type);
    const count = (sql: string) => (db.prepare(sql).get(sourceId) as { c: number }).c;
    const movies = opts.useMovies ? staging.movies : count('select count(*) c from vod_movies where source_id = ?');
    const series = opts.useSeries ? staging.series : count('select count(*) c from vod_series where source_id = ?');
    db.prepare(`
      insert into sources_meta(source_id, last_vod_sync, movie_count, series_count) values (?, ?, ?, ?)
      on conflict(source_id) do update set last_vod_sync = excluded.last_vod_sync, movie_count = excluded.movie_count, series_count = excluded.series_count`)
      .run(sourceId, opts.nowMs, movies, series);
    return ['vod_movies', 'vod_series', 'vod_episodes', 'vod_categories', 'sources_meta'];
  });
}
// Also stamps the series with when its list was fetched. Only the router reads that
// column, so vod_series is not reported changed (that would re-query every series row).
export function replaceEpisodes(db: Db, seriesId: string, episodes: Episode[], fetchedMs: number = Date.now()): DataTable[] {
  return tx(db, () => {
    db.prepare(`delete from vod_episodes where series_id = ?`).run(seriesId);
    const ins = db.prepare(`insert or replace into vod_episodes(id, series_id, season_num, episode_num, title, direct_url, plot, duration, info, tmdb_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const e of episodes) ins.run(e.id, seriesId, e.season_num, e.episode_num, e.title, e.direct_url, e.plot ?? null, e.duration ?? null, e.info ? JSON.stringify(e.info) : null, e.tmdb_id ?? null);
    db.prepare(`update vod_series set episodes_fetched = ? where series_id = ?`).run(fetchedMs, seriesId);
    return ['vod_episodes'];
  });
}

export function applyTmdbMatches(db: Db, kind: 'movie' | 'series', matches: { id: string; tmdb_id?: number; popularity?: number; matchAttemptedMs: number }[]): DataTable[] {
  const table = kind === 'movie' ? 'vod_movies' : 'vod_series';
  const key = kind === 'movie' ? 'stream_id' : 'series_id';
  return tx(db, () => {
    const up = db.prepare(`update ${table} set tmdb_id = coalesce(?, tmdb_id), popularity = coalesce(?, popularity), match_attempted = ? where ${key} = ?`);
    for (const m of matches) up.run(m.tmdb_id ?? null, m.popularity ?? null, m.matchAttemptedMs, m.id);
    return [table];
  });
}

// Details fetched lazily from TMDB (plot, genre, cast, backdrop_path, and director for movies) fill empty columns only.
export function updateVodDetails(db: Db, kind: 'movie' | 'series', itemId: string, fields: VodDetailFields): DataTable[] {
  const table = kind === 'movie' ? 'vod_movies' : 'vod_series';
  const key = kind === 'movie' ? 'stream_id' : 'series_id';
  const director = kind === 'movie' ? `, director = coalesce(nullif(director, ''), ?)` : '';
  const params = [fields.plot ?? null, fields.genre ?? null, fields.cast ?? null, fields.backdrop_path ?? null, ...(kind === 'movie' ? [fields.director ?? null] : []), itemId];
  db.prepare(`update ${table} set plot = coalesce(nullif(plot, ''), ?), genre = coalesce(nullif(genre, ''), ?), "cast" = coalesce(nullif("cast", ''), ?), backdrop_path = coalesce(nullif(backdrop_path, ''), ?)${director} where ${key} = ?`).run(...params);
  return [table];
}

// A sync error is shown in Settings > Sources: where it failed (the host) stays,
// logins never do. A bug report labels the host again when it is built.

export function setSourceError(db: Db, sourceId: string, error: string | null): DataTable[] {
  const clean = error === null ? null : redact(error);
  db.prepare(`insert into sources_meta(source_id, error) values (?, ?) on conflict(source_id) do update set error = excluded.error`).run(sourceId, clean);
  return ['sources_meta'];
}

export function deleteSource(db: Db, sourceId: string): DataTable[] {
  return tx(db, () => {
    db.prepare(`delete from vod_episodes where series_id in (select series_id from vod_series where source_id = ?)`).run(sourceId);
    db.prepare(`delete from vod_item_categories where item_id in (select stream_id from vod_movies where source_id = ?) or item_id in (select series_id from vod_series where source_id = ?)`).run(sourceId, sourceId);
    db.prepare(`delete from channel_categories where stream_id in (select stream_id from channels where source_id = ?)`).run(sourceId);
    for (const t of ['vod_movies', 'vod_series', 'vod_categories', 'epg_programs', 'epg_links', 'channels', 'categories', 'sources_meta']) {
      db.prepare(`delete from ${t} where source_id = ?`).run(sourceId);
    }
    reindexGuide(db);
    return ['vod_movies', 'vod_series', 'vod_episodes', 'vod_categories', 'epg_programs', 'epg_links', 'channels', 'categories', 'sources_meta'];
  });
}

export function clearAll(db: Db): DataTable[] {
  return tx(db, () => {
    for (const t of ['vod_episodes', 'vod_item_categories', 'vod_movies', 'vod_series', 'vod_categories', 'epg_programs', 'epg_links', 'channel_categories', 'channels', 'categories', 'sources_meta']) db.exec(`delete from ${t}`);
    reindexGuide(db);
    return ['vod_movies', 'vod_series', 'vod_episodes', 'vod_categories', 'epg_programs', 'epg_links', 'channels', 'categories', 'sources_meta'];
  });
}
