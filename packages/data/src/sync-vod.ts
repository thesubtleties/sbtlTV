import type { Source, Category, Movie, Series, Season } from '@sbtltv/core';
import { extractMatchParams } from '@sbtltv/core';
import type { XtreamClient } from '@sbtltv/local-adapter';
import { openTitles, ensureTitles, titleSources } from './tmdb-store.js';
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

// Matches rows that have never been attempted. match_attempted survives resyncs now
// (the VOD commit leaves it alone), so this is incremental for real. Titles come from the on-disk cache
// (tmdb-store.ts), opened only when there is something to match; ensureTitles decides when it reloads. On the TV
// (prebuiltTitles) the nightly prebuilt file is installed first, while the cache is still closed.
export async function matchTmdb(ctx: StageContext, source: Source): Promise<void> {
  ctx.progress({ sourceId: source.id, stage: 'tmdb', state: 'started' });
  let titles: Db | null = null;
  try {
    for (const kind of ['movie', 'series'] as const) {
      const table = kind === 'movie' ? 'vod_movies' : 'vod_series';
      const key = kind === 'movie' ? 'stream_id' : 'series_id';
      const rows = ctx.db.prepare(`select ${key} as id, name, title, year from ${table} where source_id = ? and tmdb_id is null and match_attempted is null`).all(source.id) as { id: string; name: string; title: string | null; year: string | null }[];
      if (rows.length === 0) { ctx.log('vod', `TMDB match: no new ${kind} rows to match`); continue; }
      ctx.log('vod', `TMDB match: ${rows.length} new ${kind} rows`);
      const nowMs = Date.now();
      const log = (m: string) => ctx.log('vod', m);
      if (!titles) {
        // The prebuilt file replaces the whole cache, so it goes in before the cache is opened.
        if (ctx.prebuiltTitles) await ensurePrebuiltTitles(ctx.platform, ctx.tmdbPath, { releasesUrl: ctx.prebuiltTitles.releasesUrl, tempDir: ctx.tempDir, nowMs, log });
        titles = openTitles(ctx.platform, ctx.tmdbPath, log);
      }
      const state = await ensureTitles(ctx.platform, titles, kind, titleSources(kind, nowMs), { tempDir: ctx.tempDir, allowLan: false, log, nowMs, preferCached: !!ctx.prebuiltTitles });
      if (state === 'none') throw new Error(`TMDB ${kind} titles unavailable`);
      const match = titleMatcher(titles, kind);
      let matched = 0;
      for (let i = 0; i < rows.length; i += 500) {
        const batch = rows.slice(i, i + 500).map((r) => {
          const params = extractMatchParams({ name: r.name, title: orUndef(r.title), year: orUndef(r.year) });
          const hit = match(params.title, params.year);
          if (hit) matched++;
          return { id: r.id, tmdb_id: hit?.id, popularity: hit?.popularity, matchAttemptedMs: nowMs };
        });
        ctx.changed(applyTmdbMatches(ctx.db, kind, batch), source.id);
      }
      ctx.log('vod', `TMDB match: ${matched}/${rows.length} ${kind} rows matched`);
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
