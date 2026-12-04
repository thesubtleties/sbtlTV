import { foldForSearch } from '@sbtltv/core';
import type { Db, Platform } from './platform.js';
import type { Category, Channel, Episode, DataTable, VodDetailFields } from '@sbtltv/core';
import { redact } from './redact.js';
import { reindexGuide } from './schema.js';
import { openStaging, type GuideStaging } from './guide-staging.js';
import { named, rollbackQuietly } from './sql.js';
import { MATCH_BASIS_PREFIX, matchBasisKeys } from './tmdb-retries.js';
import { clearTmdbMoves, recordTmdbMoves, type TmdbMove } from './tmdb-moves.js';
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
    const insCh = db.prepare(`insert into channels(stream_id, source_id, name, name_folded, channel_num, stream_icon, epg_channel_id, direct_url, tv_archive, tv_archive_days, is_adult) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insLink = db.prepare(`insert or ignore into channel_categories(stream_id, category_id) values (?, ?)`);
    for (const ch of input.channels) {
      const name = named(ch.name);
      insCh.run(ch.stream_id, sourceId, name, foldForSearch(name), ch.channel_num ?? null, ch.stream_icon ?? '', ch.epg_channel_id ?? '', ch.direct_url, b(ch.tv_archive), (ch as { tv_archive_days?: number }).tv_archive_days ?? null, b(ch.is_adult));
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

// A VOD sync's staged lists (vod-staging.ts) applied in one transaction, set-based: the provider's fields are upserted,
// rows it no longer lists are deleted (with a vanished series' episodes), and category links are rebuilt. A half that is
// not used (its fetch failed, or it came back empty while data exists) is not touched at all.
// A renamed or re-dated row (name, title or year changed) gets another TMDB match: an unmatched row is new again
// (match_attempted null); a row our matcher matched keeps its id and is marked 0 ("retry, keep the id until a new
// match"); a provider-supplied id (never stamped) is left alone. Compared with the id's LAST listing (what is stored),
// not entry by entry: a provider listing one id twice under two names is not renamed on every sync.
// Enrichment columns (imdb_id, backdrop_path, popularity, added) are never overwritten; a
// provider-supplied tmdb_id is stored on insert and never replaces one already on the row; descriptive fields the
// provider leaves empty keep what is stored (the lazily fetched TMDB plot, cast, genre).
// `where true` lets SQLite parse an upsert after a SELECT; `order by seq` applies duplicates in list order (the last
// one wins, as one upsert per item did).
export function commitStagedVod(db: Db, sourceId: string, staging: VodStaging, opts: { useMovies: boolean; useSeries: boolean; categories: VodCategoryInput[]; nowMs: number }): { tables: DataTable[]; removedMovies: number } {
  const S = staging.alias;
  staging.flush();   // an item still buffered would otherwise count as gone (and its row be deleted)
  return tx(db, () => {
    let removedMovies = 0;
    if (opts.useMovies) {
      // item_type matters: a provider's movie and series ids can be equal (s1_1234 for both).
      db.prepare(`delete from vod_item_categories where item_type = 'movie' and item_id in (select stream_id from vod_movies where source_id = ?)`).run(sourceId);
      // Before the upsert: a row whose last listing (the one that ends up stored) has another name, title or year.
      db.prepare(`
        update vod_movies set match_attempted = case when vod_movies.tmdb_id is not null then 0 else null end
        from (select stream_id as id, name, title, year from ${S}.movies where seq in (select max(seq) from ${S}.movies group by stream_id)) f
        where vod_movies.source_id = ? and vod_movies.stream_id = f.id and vod_movies.match_attempted is not null
          and (cast(f.name as text) is not vod_movies.name or cast(f.title as text) is not vod_movies.title or cast(f.year as text) is not vod_movies.year)`).run(sourceId);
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
      removedMovies = Number(db.prepare(`delete from vod_movies where source_id = ? and stream_id not in (select stream_id from ${S}.movies)`).run(sourceId).changes);
      db.exec(`insert or ignore into vod_item_categories(item_id, item_type, category_id) select item_id, item_type, category_id from ${S}.links where item_type = 'movie'`);
    }
    if (opts.useSeries) {
      db.prepare(`delete from vod_item_categories where item_type = 'series' and item_id in (select series_id from vod_series where source_id = ?)`).run(sourceId);
      // Before the upsert: a row whose last listing (the one that ends up stored) has another name, title or year.
      db.prepare(`
        update vod_series set match_attempted = case when vod_series.tmdb_id is not null then 0 else null end
        from (select series_id as id, name, title, year from ${S}.series where seq in (select max(seq) from ${S}.series group by series_id)) f
        where vod_series.source_id = ? and vod_series.series_id = f.id and vod_series.match_attempted is not null
          and (cast(f.name as text) is not vod_series.name or cast(f.title as text) is not vod_series.title or cast(f.year as text) is not vod_series.year)`).run(sourceId);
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
    return { tables: ['vod_movies', 'vod_series', 'vod_episodes', 'vod_categories', 'sources_meta'], removedMovies };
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

// A row matched to a different TMDB id (a re-match after a rename) drops the old match's details: plot, cast, genre,
// director, backdrop and imdb_id, whether TMDB or the provider supplied them. They are fetched again for the new id when the item is shown, and
// the next VOD sync writes back whatever the provider itself supplies (its non-empty fields always win).
export function applyTmdbMatches(db: Db, kind: 'movie' | 'series', matches: { id: string; tmdb_id?: number; popularity?: number; matchAttemptedMs: number }[]): DataTable[] {
  const table = kind === 'movie' ? 'vod_movies' : 'vod_series';
  const key = kind === 'movie' ? 'stream_id' : 'series_id';
  const details = ['plot', '"cast"', 'genre', 'backdrop_path', 'imdb_id', ...(kind === 'movie' ? ['director'] : [])];
  const moved = '$id is not null and tmdb_id is not null and tmdb_id != $id';
  return tx(db, () => {
    // A row matched to a different id is recorded, so the app moves what it keyed by the old id (tmdb-moves.ts).
    const current = db.prepare(`select tmdb_id from ${table} where ${key} = ?`);
    const moves: Omit<TmdbMove, 'seq'>[] = [];
    for (const m of matches) {
      if (m.tmdb_id == null) continue;
      const from = (current.get(m.id) as { tmdb_id: number | null } | undefined)?.tmdb_id;
      if (from != null && from !== m.tmdb_id) moves.push({ kind, itemId: m.id, from, to: m.tmdb_id });
    }
    recordTmdbMoves(db, moves);
    const up = db.prepare(`update ${table} set ${details.map((c) => `${c} = case when ${moved} then null else ${c} end`).join(', ')},
      tmdb_id = coalesce($id, tmdb_id), popularity = coalesce($popularity, popularity), match_attempted = $stamp where ${key} = $key`);
    for (const m of matches) up.run({ $id: m.tmdb_id ?? null, $popularity: m.popularity ?? null, $stamp: m.matchAttemptedMs, $key: m.id });
    return [table];
  });
}

// Details fetched lazily from TMDB (plot, genre, cast, backdrop_path, and director for movies) fill empty columns only.
// With tmdbId (the id they were fetched for) they are dropped when the row has since moved to another match: they
// would otherwise stay on the new match for good (fill-empty never replaces them).
export function updateVodDetails(db: Db, kind: 'movie' | 'series', itemId: string, fields: VodDetailFields, tmdbId?: number): DataTable[] {
  const table = kind === 'movie' ? 'vod_movies' : 'vod_series';
  const key = kind === 'movie' ? 'stream_id' : 'series_id';
  const director = kind === 'movie' ? `, director = coalesce(nullif(director, ''), ?)` : '';
  const params = [fields.plot ?? null, fields.genre ?? null, fields.cast ?? null, fields.backdrop_path ?? null, ...(kind === 'movie' ? [fields.director ?? null] : []), itemId, ...(tmdbId !== undefined ? [tmdbId] : [])];
  db.prepare(`update ${table} set plot = coalesce(nullif(plot, ''), ?), genre = coalesce(nullif(genre, ''), ?), "cast" = coalesce(nullif("cast", ''), ?), backdrop_path = coalesce(nullif(backdrop_path, ''), ?)${director} where ${key} = ?${tmdbId !== undefined ? ' and tmdb_id = ?' : ''}`).run(...params);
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
    // A source added again later starts its TMDB matching clean.
    for (const k of matchBasisKeys(sourceId)) db.prepare('delete from meta where key = ?').run(k);
    reindexGuide(db);
    return ['vod_movies', 'vod_series', 'vod_episodes', 'vod_categories', 'epg_programs', 'epg_links', 'channels', 'categories', 'sources_meta'];
  });
}

export function clearAll(db: Db): DataTable[] {
  return tx(db, () => {
    for (const t of ['vod_episodes', 'vod_item_categories', 'vod_movies', 'vod_series', 'vod_categories', 'epg_programs', 'epg_links', 'channel_categories', 'channels', 'categories', 'sources_meta']) db.exec(`delete from ${t}`);
    db.prepare("delete from meta where key like ? escape '\\'").run(`${MATCH_BASIS_PREFIX.replace(/_/g, '\\_')}%`);
    clearTmdbMoves(db);
    reindexGuide(db);
    return ['vod_movies', 'vod_series', 'vod_episodes', 'vod_categories', 'epg_programs', 'epg_links', 'channels', 'categories', 'sources_meta'];
  });
}
