import type { Source, Category, Movie, Series, Season } from '@sbtltv/core';
import { extractMatchParams } from '@sbtltv/core';
import type { XtreamClient } from '@sbtltv/local-adapter';
import { openTitles, ensureTitles, isCurrent, peekTitlesMeta, titleSources, titlesMeta, type TitlesMeta } from './tmdb-store.js';
import { matchBasis, needsRulesRecheck, readMatchBasis, RULES_RECHECK, saveMatchBasis } from './tmdb-retries.js';
import { ensurePrebuiltTitles } from './tmdb-prebuilt.js';
import { titleMatcher } from './tmdb-match.js';
import type { Db } from './platform.js';
import type { StageContext } from './sync-channels.js';
import { commitStagedVod, replaceEpisodes, applyTmdbMatches } from './writes.js';
import type { VodCategoryInput } from './writes.js';
import { openVodStaging, type VodStaging } from './vod-staging.js';
import { xtreamVodLists } from './vod-lists.js';

export interface VodClient {
  getVodCategories(): Promise<Category[]>;
  getSeriesCategories(): Promise<Category[]>;
  /** The provider's movie list, one item at a time (never held whole). Resolves to the count; throws like a failed fetch. */
  streamMovies(onItem: (m: Movie) => void): Promise<number>;
  streamSeries(onItem: (s: Series) => void): Promise<number>;
  getSeriesInfo(seriesId: string): Promise<Season[]>;
}

export function xtreamVodClient(client: XtreamClient, ctx: StageContext): VodClient {
  const lists = xtreamVodLists(client, { platform: ctx.platform, tempDir: ctx.stagingDir, allowLan: ctx.allowLanSources });
  return {
    getVodCategories: () => client.getVodCategories(),
    getSeriesCategories: () => client.getSeriesCategories(),
    streamMovies: lists.streamMovies,
    streamSeries: lists.streamSeries,
    getSeriesInfo: (id) => client.getSeriesInfo(id),
  };
}

const count = (db: StageContext['db'], sql: string, id: string) => (db.prepare(sql).get(id) as { c: number }).c;
const orUndef = <T>(v: T | null): T | undefined => (v === null ? undefined : v);

export async function syncVod(ctx: StageContext, source: Source, client: VodClient): Promise<{ movies: number; series: number } | null> {
  ctx.progress({ sourceId: source.id, stage: 'vod', state: 'started' });
  let staging: VodStaging | null = null;
  try {
    // Both lists stream into one scratch file next to the data file; nothing reaches the real tables until the commit.
    staging = openVodStaging(ctx.db, ctx.platform, ctx.stagingDir);
    const st = staging;
    const fail = (what: string) => (e: unknown) => { ctx.log('vod', `${what} fetch failed, keeping existing data: ${e instanceof Error ? e.message : String(e)}`); return null; };
    const [movieCats, movies, seriesCats, series] = await Promise.all([
      client.getVodCategories().catch(fail('Movie category')), client.streamMovies((m) => st.addMovie(m)).catch(fail('Movie')),
      client.getSeriesCategories().catch(fail('Series category')), client.streamSeries((s) => st.addSeries(s)).catch(fail('Series')),
    ]);
    st.flush();
    // Same rule as sync.ts: an empty list when data exists is treated as a bad response and skipped.
    const existingMovies = count(ctx.db, 'select count(*) c from vod_movies where source_id = ?', source.id);
    const existingSeries = count(ctx.db, 'select count(*) c from vod_series where source_id = ?', source.id);
    const useMovies = movies !== null && movieCats !== null && !(movies === 0 && existingMovies > 0);
    const useSeries = series !== null && seriesCats !== null && !(series === 0 && existingSeries > 0);
    if (movies !== null && movies === 0 && existingMovies > 0) ctx.log('vod', 'Movie fetch returned empty but we have existing data, keeping it');
    if (series !== null && series === 0 && existingSeries > 0) ctx.log('vod', 'Series fetch returned empty but we have existing data, keeping it');
    if (!useMovies && !useSeries) {
      ctx.log('vod', 'Movie and series fetch failed or came back empty, keeping existing data');
      ctx.progress({ sourceId: source.id, stage: 'vod', state: 'finished', counts: { movies: existingMovies, series: existingSeries } });
      return { movies: existingMovies, series: existingSeries };
    }
    if (useMovies) ctx.log('vod', `Fetched ${movies} movies, ${movieCats!.length} categories`);
    if (useSeries) ctx.log('vod', `Fetched ${series} series, ${seriesCats!.length} categories`);
    const existingCats = ctx.db.prepare('select category_id, name, type from vod_categories where source_id = ?').all(source.id) as VodCategoryInput[];
    const categories: VodCategoryInput[] = [
      ...(useMovies ? movieCats!.map((c) => ({ category_id: c.category_id, name: c.category_name, type: 'movie' as const })) : existingCats.filter((c) => c.type === 'movie')),
      ...(useSeries ? seriesCats!.map((c) => ({ category_id: c.category_id, name: c.category_name, type: 'series' as const })) : existingCats.filter((c) => c.type === 'series')),
    ];
    const t0 = Date.now();
    const { tables, removedMovies } = commitStagedVod(ctx.db, source.id, st, { useMovies, useSeries, categories, nowMs: Date.now() });
    ctx.changed(tables, source.id);
    const movieCount = useMovies ? movies! : existingMovies;
    const seriesCount = useSeries ? series! : existingSeries;
    if (removedMovies > 0) ctx.log('vod', `Removed ${removedMovies} movies no longer in source`);
    ctx.log('vod', `VOD stored: ${movieCount} movies, ${seriesCount} series, ${categories.length} categories in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    ctx.progress({ sourceId: source.id, stage: 'vod', state: 'finished', counts: { movies: movieCount, series: seriesCount } });
    return { movies: movieCount, series: seriesCount };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    ctx.log('vod', `VOD sync failed: ${message}`);
    ctx.progress({ sourceId: source.id, stage: 'vod', state: 'failed', message });
    return null;
  } finally {
    staging?.discard();
  }
}

export async function syncEpisodes(ctx: StageContext, source: Source, client: Pick<VodClient, 'getSeriesInfo'>, seriesId: string): Promise<number> {
  ctx.progress({ sourceId: source.id, stage: 'episodes', state: 'started', seriesId });
  try {
    const seasons = await client.getSeriesInfo(seriesId);
    const episodes = seasons.flatMap((s) => s.episodes.map((e) => ({ ...e, source_id: source.id })));
    // Providers answer a rate limit or a hiccup with an empty list. Keep what is
    // stored and leave the series unstamped so the next open asks again; the page
    // sees counts.episodes 0 and says so.
    if (episodes.length === 0) {
      ctx.log('vod', `Episode fetch for ${seriesId}: provider sent no episodes; stored list kept`);
      ctx.progress({ sourceId: source.id, stage: 'episodes', state: 'finished', seriesId, counts: { episodes: 0 } });
      return 0;
    }
    ctx.changed(replaceEpisodes(ctx.db, seriesId, episodes), source.id);
    ctx.progress({ sourceId: source.id, stage: 'episodes', state: 'finished', seriesId, counts: { episodes: episodes.length } });
    return episodes.length;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    ctx.log('vod', `Episode fetch failed for ${seriesId}: ${message}`);
    ctx.progress({ sourceId: source.id, stage: 'episodes', state: 'failed', seriesId, message });
    return 0;
  }
}

type MatchRow = { id: string; name: string; title: string | null; year: string | null };
type Matcher = (title: string, year?: number) => { id: number; popularity: number } | null;

// Matches rows in batches of 500 (each its own transaction) and stamps every one; returns how many found a title.
function matchRows(ctx: StageContext, source: Source, kind: 'movie' | 'series', match: Matcher, rows: MatchRow[], nowMs: number): number {
  let matched = 0;
  for (let i = 0; i < rows.length; i += 500) {
    let hits = 0;
    const batch = rows.slice(i, i + 500).map((r) => {
      const params = extractMatchParams({ name: r.name, title: orUndef(r.title), year: orUndef(r.year) });
      const hit = match(params.title, params.year);
      if (hit) hits++;
      return { id: r.id, tmdb_id: hit?.id, popularity: hit?.popularity, matchAttemptedMs: nowMs };
    });
    const tables = applyTmdbMatches(ctx.db, kind, batch);
    // Stamps alone change nothing anyone sees: the lists are re-read only when something matched.
    if (hits > 0) ctx.changed(tables, source.id);
    matched += hits;
  }
  return matched;
}

// After the rule change in RULES_RECHECK (owner's call): each match our matcher made before this run (with a provider
// year) moves only when it is exactly what the old rules answer and the new rules answer differently. Matches that drifted for other reasons (a newer titles table,
// another provider's id) stay as they are. Moves go through applyTmdbMatches (the old match's details are cleared).
function recheckMatches(ctx: StageContext, source: Source, kind: 'movie' | 'series', titles: Db, nowMs: number): void {
  const table = kind === 'movie' ? 'vod_movies' : 'vod_series';
  const key = kind === 'movie' ? 'stream_id' : 'series_id';
  const rows = ctx.db.prepare(`select ${key} as id, name, title, year, tmdb_id from ${table} where source_id = ? and tmdb_id is not null and match_attempted is not null and match_attempted != 0 and match_attempted != ?`).all(source.id, nowMs) as (MatchRow & { tmdb_id: number })[];
  const before = titleMatcher(titles, kind, RULES_RECHECK.before);
  const now = titleMatcher(titles, kind, RULES_RECHECK.after);
  let candidates = 0;
  const moves: { id: string; tmdb_id: number; popularity: number; matchAttemptedMs: number }[] = [];
  for (const r of rows) {
    const params = extractMatchParams({ name: r.name, title: orUndef(r.title), year: orUndef(r.year) });
    if (!params.year) continue;
    candidates++;
    if (before(params.title, params.year)?.id !== r.tmdb_id) continue;
    const hit = now(params.title, params.year);
    if (hit && hit.id !== r.tmdb_id) moves.push({ id: r.id, tmdb_id: hit.id, popularity: hit.popularity, matchAttemptedMs: nowMs });
  }
  for (let i = 0; i < moves.length; i += 500) ctx.changed(applyTmdbMatches(ctx.db, kind, moves.slice(i, i + 500)), source.id);
  ctx.log('vod', `TMDB match: rule update moved ${moves.length} of ${candidates} ${kind} matches`);
}

// Matches new rows (never tried) and renamed ones (stamp 0: a provider rename or re-date, see commitStagedVod), and
// gives the source's unmatched rows one more try when the titles table or the matcher changed since they were tried
// (the match basis, tmdb-retries.ts). Rows already matched are not touched otherwise, except once for the rule change
// in RULES_RECHECK (recheckMatches). Titles come from the on-disk
// cache (tmdb-store.ts): loaded (ensureTitles) only when there are new rows; without them a retry uses the table already
// on disk, peeked first so nothing is opened when nothing changed. On the TV (prebuiltTitles) the nightly prebuilt
// file is installed first, while the cache is still closed.
export async function matchTmdb(ctx: StageContext, source: Source): Promise<void> {
  ctx.progress({ sourceId: source.id, stage: 'tmdb', state: 'started' });
  let titles: Db | null = null;
  const log = (m: string) => ctx.log('vod', m);
  try {
    const freshRows = (kind: 'movie' | 'series'): MatchRow[] => {
      const table = kind === 'movie' ? 'vod_movies' : 'vod_series';
      const key = kind === 'movie' ? 'stream_id' : 'series_id';
      return ctx.db.prepare(`select ${key} as id, name, title, year from ${table} where source_id = ? and ((tmdb_id is null and match_attempted is null) or match_attempted = 0)`).all(source.id) as MatchRow[];
    };
    const freshBy = { movie: freshRows('movie'), series: freshRows('series') };
    const installPrebuilt = (releasesUrl: string) => ensurePrebuiltTitles(ctx.platform, ctx.tmdbPath, { releasesUrl, tempDir: ctx.tempDir, nowMs: Date.now(), log });
    // Opens the cache. Deciding to install reads only the meta (no quick_check), so damage the meta doesn't show is found
    // here: openTitles then empties the file, and the TV installs the release rather than building locally.
    const open = async (): Promise<Db> => {
      let repaired = false;
      const db = openTitles(ctx.platform, ctx.tmdbPath, log, () => { repaired = true; });
      if (!repaired || !ctx.prebuiltTitles) return db;
      db.close();
      await installPrebuilt(ctx.prebuiltTitles.releasesUrl);
      return openTitles(ctx.platform, ctx.tmdbPath, log);
    };
    // The prebuilt file replaces the whole cache, so it goes in once, before ANY kind opens the cache: a movie retry
    // opening it first would otherwise leave the series' new rows a sync behind a newer release.
    if (ctx.prebuiltTitles && (freshBy.movie.length > 0 || freshBy.series.length > 0)) {
      await installPrebuilt(ctx.prebuiltTitles.releasesUrl);
    }
    for (const kind of ['movie', 'series'] as const) {
      const table = kind === 'movie' ? 'vod_movies' : 'vod_series';
      const key = kind === 'movie' ? 'stream_id' : 'series_id';
      const fresh = freshBy[kind];
      const nowMs = Date.now();
      let meta: TitlesMeta | null;
      if (fresh.length > 0) {
        titles ??= await open();
        const state = await ensureTitles(ctx.platform, titles, kind, titleSources(kind, nowMs), { tempDir: ctx.tempDir, allowLan: false, log, nowMs, preferCached: !!ctx.prebuiltTitles });
        if (state === 'none') throw new Error(`TMDB ${kind} titles unavailable`);
        meta = titlesMeta(titles, kind);
      } else {
        meta = titles ? titlesMeta(titles, kind) : peekTitlesMeta(ctx.platform, ctx.tmdbPath, kind);
        if (!meta || !isCurrent(meta)) { log(`TMDB match: no new ${kind} rows to match`); continue; }
      }
      // Retries (and the basis they are judged by) need a current table: one without years (TMDB's own export) or of
      // another normalisation version still matches the new rows, but unmatched rows wait for a proper table.
      const basis = meta && isCurrent(meta) ? matchBasis(meta) : null;
      const stored = readMatchBasis(ctx.db, source.id, kind);
      const newBasis = basis !== null && basis !== stored;
      const retry = newBasis
        ? ctx.db.prepare(`select ${key} as id, name, title, year from ${table} where source_id = ? and tmdb_id is null and match_attempted is not null and match_attempted != 0`).all(source.id) as MatchRow[]
        : [];
      if (retry.length > 0) log(`TMDB match: retrying ${retry.length} unmatched ${kind} rows (titles from ${new Date(meta!.loadedAt).toISOString().slice(0, 10)})`);
      // The matcher's rules changed since these rows were matched: matches the old rules made are checked once.
      const recheck = newBasis && needsRulesRecheck(stored);
      const rows = fresh.concat(retry);
      if (rows.length === 0 && !recheck) {
        if (basis !== null) saveMatchBasis(ctx.db, source.id, kind, basis);
        log(`TMDB match: no new ${kind} rows to match`);
        continue;
      }
      if (fresh.length > 0) log(`TMDB match: ${fresh.length} new or renamed ${kind} rows`);
      titles ??= await open();
      if (rows.length > 0) {
        const matched = matchRows(ctx, source, kind, titleMatcher(titles, kind), rows, nowMs);
        log(`TMDB match: ${matched}/${rows.length} ${kind} rows matched (${fresh.length} new or renamed, ${retry.length} retried)`);
      }
      if (recheck) recheckMatches(ctx, source, kind, titles, nowMs);
      // Only after every batch: a failure part-way keeps the old basis, so the retry happens again next time.
      if (basis !== null) saveMatchBasis(ctx.db, source.id, kind, basis);
    }
    ctx.progress({ sourceId: source.id, stage: 'tmdb', state: 'finished' });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    ctx.log('vod', `TMDB match failed: ${message}`);
    ctx.progress({ sourceId: source.id, stage: 'tmdb', state: 'failed', message });
  } finally {
    try { titles?.close(); } catch { /* closing a cache */ }
  }
}
