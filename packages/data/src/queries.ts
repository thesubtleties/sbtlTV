import type { Db, Statement, SqlNamed } from './platform.js';
import { readTmdbMoves } from './tmdb-moves.js';
import { channelNameWords, GUIDE_SEARCH_MIN_CHARS, groupAirings, guideSearchMatch, isAdultCategoryName, sortChannels, type ChannelSortOrder, type DataRequest, type GuideSearchChannel, type GuideSearchResult, type GuideSearchRow, VOD_LETTERS, vodLetter, type VodBrowseSelector, type VodKind, type VodLetter, type VodLetters, type VodPagePosition, type VodPageRow } from '@sbtltv/core';

// Every request compiles to a fixed statement. Lists travel as JSON text and
// are expanded with json_each, so a 10-id and a 10,000-id request are the
// same statement. An empty sourceIds list means "all sources".
const cache = new WeakMap<Db, Map<string, Statement>>();
function stmt(db: Db, sql: string): Statement {
  let m = cache.get(db);
  if (!m) { m = new Map(); cache.set(db, m); }
  let s = m.get(sql);
  if (!s) { s = db.prepare(sql); m.set(sql, s); }
  return s;
}
const j = (ids: readonly (string | number)[]) => JSON.stringify(ids);
const SRC = `(json_array_length($sources) = 0 or source_id in (select value from json_each($sources)))`;

function withCategoryIds<T extends { stream_id?: string; series_id?: string }>(db: Db, rows: T[], itemType: 'channel' | 'movie' | 'series'): (T & { category_ids: string[] })[] {
  if (rows.length === 0) return [];
  const idOf = (r: T) => (itemType === 'series' ? r.series_id : r.stream_id) as string;
  const links = itemType === 'channel'
    ? stmt(db, `select stream_id as item_id, category_id from channel_categories where stream_id in (select value from json_each(?)) order by category_id`).all(j(rows.map(idOf)))
    : stmt(db, `select item_id, category_id from vod_item_categories where item_type = ? and item_id in (select value from json_each(?)) order by category_id`).all(itemType, j(rows.map(idOf)));
  const by = new Map<string, string[]>();
  for (const l of links as { item_id: string; category_id: string }[]) {
    (by.get(l.item_id) ?? by.set(l.item_id, []).get(l.item_id)!).push(l.category_id);
  }
  return rows.map((r) => ({ ...r, category_ids: by.get(idOf(r)) ?? [] }));
}

const CHANNEL_COLS = `stream_id, source_id, name, channel_num, stream_icon, epg_channel_id, direct_url, tv_archive, tv_archive_days, is_adult`;
const PROGRAM_COLS = `p.id, l.stream_id, p.title, p.description, p.start, p.end, p.source_id`;
const MOVIE_COLS = `stream_id, source_id, name, title, year, stream_icon, direct_url, plot, "cast", director, genre, release_date, duration, rating, tmdb_id, imdb_id, added, backdrop_path, popularity, match_attempted`;
const SERIES_COLS = `series_id, source_id, name, title, year, cover, plot, "cast", genre, release_date, rating, tmdb_id, imdb_id, added, backdrop_path, popularity, match_attempted`;
const LOOKBACK_MS = 24 * 60 * 60 * 1000;

// The TV's paged library (vodPage / vodLetters): one table per kind, the order (name collate nocase, id).
const VOD_TABLES = {
  movie: { table: 'vod_movies', id: 'stream_id', poster: 'stream_icon' },
  series: { table: 'vod_series', id: 'series_id', poster: 'cover' },
} as const;
function vodWhere(kind: VodKind, by: VodBrowseSelector, sourceIds: string[]): { where: string; params: SqlNamed } {
  const params: SqlNamed = { $sources: j(sourceIds) };
  if (by.kind === 'all') return { where: SRC, params };
  return { where: `${VOD_TABLES[kind].id} in (select item_id from vod_item_categories where item_type = '${kind}' and category_id in (select value from json_each($cats))) and ${SRC}`, params: { ...params, $cats: j(by.categoryIds) } };
}
// One count per first character. In the order, '#' titles sit in two runs: those whose first character sorts below
// 'a' (NOCASE folds ASCII only: digits, punctuation, empty names) come before A, everything else (symbols above 'z',
// any non-ASCII start) after Z. So A starts after the first run.
function vodLetters(db: Db, kind: VodKind, by: VodBrowseSelector, sourceIds: string[]): VodLetters {
  const { where, params } = vodWhere(kind, by, sourceIds);
  const rows = stmt(db, `select substr(name, 1, 1) as c, count(*) as n from ${VOD_TABLES[kind].table} where ${where} group by c`).all(params) as { c: string; n: number }[];
  const count = new Map<VodLetter, number>();
  let total = 0; let beforeA = 0;
  for (const { c, n } of rows) {
    const letter = vodLetter(c);
    count.set(letter, (count.get(letter) ?? 0) + n);
    total += n;
    if (letter === '#' && c < 'a') beforeA += n;
  }
  let at = beforeA;
  const letters: VodLetters['letters'] = [];
  for (const letter of VOD_LETTERS) {
    const n = count.get(letter);
    if (n === undefined) continue;
    if (letter === '#') { letters.push({ letter, count: n, start: 0 }); continue; }
    letters.push({ letter, count: n, start: at });
    at += n;
  }
  return { total, letters };
}
const VOD_PAGE_SIZE = 60;
// One page of the order (name collate nocase, id). after/before continue from a row whether or not it still exists
// (keyset); a letter starts at its first title (# = the top). The bound is on name alone so SQLite seeks in the
// index (a (name, id) row value scans it from the start); ties on name are split by id.
export function vodPageQuery(kind: VodKind, by: VodBrowseSelector, sourceIds: string[], at: VodPagePosition, limit = VOD_PAGE_SIZE): { sql: string; params: SqlNamed } {
  const t = VOD_TABLES[kind];
  const { where, params } = vodWhere(kind, by, sourceIds);
  const select = `select ${t.id} as id, name, nullif(${t.poster}, '') as poster, year, rating from ${t.table} where ${where}`;
  const asc = `order by name collate nocase, ${t.id} limit $limit`;
  const p: SqlNamed = { ...params, $limit: limit };
  switch (at.kind) {
    case 'after':
      return { sql: `${select} and name collate nocase >= $n and (name collate nocase > $n or ${t.id} > $i) ${asc}`, params: { ...p, $n: at.key.name, $i: at.key.id } };
    case 'before':
      return { sql: `${select} and name collate nocase <= $n and (name collate nocase < $n or ${t.id} < $i) order by name collate nocase desc, ${t.id} desc limit $limit`, params: { ...p, $n: at.key.name, $i: at.key.id } };
    case 'letter':
      return at.letter === '#' ? { sql: `${select} ${asc}`, params: p } : { sql: `${select} and name collate nocase >= $l ${asc}`, params: { ...p, $l: at.letter } };
  }
}
// before reads backwards from its row; the page goes back in ascending order.
function vodPage(db: Db, kind: VodKind, by: VodBrowseSelector, sourceIds: string[], at: VodPagePosition, limit?: number): VodPageRow[] {
  const { sql, params } = vodPageQuery(kind, by, sourceIds, at, limit);
  const rows = stmt(db, sql).all(params) as VodPageRow[];
  return at.kind === 'before' ? rows.reverse() : rows;
}

// rowid is the provider's order within a source: a sync deletes a source's channels and inserts them in the order the
// provider lists them (an M3U playlist top to bottom). Sources go by the live source priority ($order; unlisted ones
// after, by id), so a source never moves because it synced last. Numbered channels keep 0.18.0's order (number, then
// name); channels without a number (most M3U, no tvg-chno) follow in provider order.
const SOURCE_RANK = `coalesce((select cast(o.key as integer) from json_each($order) o where o.value = channels.source_id), 1000000), source_id`;
function channelSort(sort: ChannelSortOrder): string {
  if (sort === 'number') return `order by channel_num is null, channel_num, case when channel_num is not null then name end collate nocase, ${SOURCE_RANK}, rowid`;
  if (sort === 'provider') return `order by ${SOURCE_RANK}, rowid`;
  return `order by name collate nocase`;
}

type ChannelWire = { stream_id: string; tv_archive: number; is_adult: number };
function fixChannel<T extends { tv_archive: number; is_adult: number }>(r: T) {
  return { ...r, tv_archive: r.tv_archive === 1, is_adult: r.is_adult === 1 };
}

// Bounded per section, so a word on thousands of airings can't push what's on now,
// or a title match, out of the results. On now is bounded by the number of channels.
const GUIDE_SEARCH_LIVE_ROWS = 2000;
const GUIDE_SEARCH_LATER_ROWS = 5000;
const GUIDE_SEARCH_DESCRIPTION = 600;  // Enough for a snippet; EPG text has no size limit
const GUIDE_SEARCH_CHANNELS = 200;
const CH_SRC = `(json_array_length($sources) = 0 or ch.source_id in (select value from json_each($sources)))`;
const NOT_HIDDEN = `($hide = 0 or (ch.is_adult = 0 and not exists (
  select 1 from channel_categories cc where cc.stream_id = ch.stream_id and cc.category_id in (select value from json_each($adult)))))`;

function guideSearch(db: Db, req: Extract<DataRequest, { type: 'guideSearch' }>): GuideSearchResult {
  const empty: GuideSearchResult = { channels: [], channelTotal: 0, onNow: [], later: [], mentions: [] };
  if (req.query.trim().length < GUIDE_SEARCH_MIN_CHARS) return empty;
  const adult = req.hideAdult
    ? (stmt(db, `select category_id, name from categories`).all() as { category_id: string; name: string }[])
        .filter((c) => isAdultCategoryName(c.name)).map((c) => c.category_id)
    : [];
  const shared = { $sources: j(req.sourceIds), $hide: req.hideAdult ? 1 : 0, $adult: j(adult) };
  // Channel names match in SQL on the stored folded names: every word inside (matchesChannelName's rule), so only
  // the matches reach JS. Folding every name per search cost 1-2 s on a Fire TV stick. One instr per distinct word,
  // inline and checked first: a json_each of the words per channel row cost ~6x more. A name not folded yet matches
  // nothing (instr on NULL is NULL, never > 0).
  const words = [...new Set(channelNameWords(req.query))];
  const hasWords = words.map((_, i) => `instr(ch.name_folded, $w${i}) > 0`).join(' and ');
  const matched = words.length === 0 ? [] : stmt(db, `select ch.stream_id, ch.name, ch.stream_icon,
      exists(select 1 from epg_links l where l.stream_id = ch.stream_id) as has_guide, ch.name_folded
    from channels ch where ${hasWords} and ${CH_SRC} and ${NOT_HIDDEN}
    order by ch.name collate nocase`).all({ ...shared, ...Object.fromEntries(words.map((w, i) => [`$w${i}`, w])) }) as (GuideSearchChannel & { name_folded: string })[];
  const named = sortChannels(matched, req.query);
  const channels = { channels: named.slice(0, GUIDE_SEARCH_CHANNELS).map(({ name_folded: _, ...c }) => c), channelTotal: named.length };
  const match = guideSearchMatch(req.query);
  if (!match) return { ...empty, ...channels };
  const airings = (rank: string) => `
    select p.id, p.title, substr(p.description, 1, $maxDescription) as description, p.start, p.end, l.stream_id, ch.name as channel_name, ch.stream_icon, ${rank} as rank
    from epg_programs_fts
    join epg_programs p on p.rowid = epg_programs_fts.rowid
    join epg_links l on l.source_id = p.source_id and l.epg_source = p.epg_source and l.epg_channel_id = p.epg_channel_id
    join channels ch on ch.stream_id = l.stream_id
    where epg_programs_fts match $match and ${CH_SRC} and ${NOT_HIDDEN}`;
  const params = (ftsMatch: string, limit: number) => ({ ...shared, $match: ftsMatch, $now: req.nowMs, $limit: limit, $maxDescription: GUIDE_SEARCH_DESCRIPTION });
  const later = (ftsMatch: string) => stmt(db, `${airings('0')} and p.start > $now order by p.start limit $limit`)
    .all(params(ftsMatch, GUIDE_SEARCH_LATER_ROWS)) as GuideSearchRow[];
  const live = stmt(db, `${airings('bm25(epg_programs_fts, 12.0, 1.0)')} and p.start <= $now and p.end > $now order by rank limit $limit`)
    .all(params(match.live, GUIDE_SEARCH_LIVE_ROWS)) as GuideSearchRow[];
  const rows = [...live, ...later(match.title), ...(match.mentions ? later(match.mentions) : [])];
  return { ...channels, ...groupAirings(rows, req.query, req.nowMs) };
}

export function runQuery(db: Db, req: DataRequest): unknown {
  switch (req.type) {
    case 'categories': {
      const rows = stmt(db, `
        select c.category_id, c.source_id, c.name as category_name, c.position,
               (select count(*) from channel_categories cc join channels ch on ch.stream_id = cc.stream_id
                 where cc.category_id = c.category_id
                   and (json_array_length($sources) = 0 or ch.source_id in (select value from json_each($sources)))) as channel_count
        from categories c
        where (json_array_length($sources) = 0 or c.source_id in (select value from json_each($sources)))
        order by c.name collate nocase, c.source_id`).all({ $sources: j(req.sourceIds) });
      return rows;
    }
    case 'channels': {
      // $order only where the sort uses it (an unused named parameter is an error)
      const order: Record<string, string> = req.sort === 'alphabetical' ? {} : { $order: j(req.sourceOrder ?? []) };
      const base = req.categoryId === null
        ? stmt(db, `select ${CHANNEL_COLS} from channels where ${SRC} ${channelSort(req.sort)}`).all({ $sources: j(req.sourceIds), ...order })
        : stmt(db, `select ${CHANNEL_COLS} from channels where stream_id in (select stream_id from channel_categories where category_id = $cat) and ${SRC} ${channelSort(req.sort)}`).all({ $cat: req.categoryId, $sources: j(req.sourceIds), ...order });
      return withCategoryIds(db, (base as ChannelWire[]).map(fixChannel), 'channel');
    }
    case 'playlistRows': {
      return stmt(db, `
        select ch.name, ch.stream_icon, ch.epg_channel_id, ch.channel_num, ch.direct_url, c.name as group_name
        from channels ch
        left join channel_categories cc on cc.stream_id = ch.stream_id
        left join categories c on c.category_id = cc.category_id
        where ch.source_id = $source and ch.direct_url is not null and ch.direct_url != ''
        order by c.position is null, c.position, ch.rowid`).all({ $source: req.sourceId });   // the playlist as listed
    }
    case 'channelsByIds': {
      const rows = stmt(db, `select ${CHANNEL_COLS} from channels where stream_id in (select value from json_each(?)) order by name collate nocase`).all(j(req.streamIds));
      return withCategoryIds(db, (rows as ChannelWire[]).map(fixChannel), 'channel');
    }
    case 'channelsByGuideIds': {
      // Synced favorites from another computer: this computer's channels with that guide id, either the
      // channel the guide matched (epg_links: XMLTV, EPGenius) or the provider's own tvg-id
      const rows = stmt(db, `select ${CHANNEL_COLS}, (select json_group_array(l.epg_channel_id) from epg_links l where l.stream_id = channels.stream_id) as guide_links
        from channels where ${SRC} and (
          (epg_channel_id != '' and epg_channel_id in (select value from json_each($guides)))
          or stream_id in (select stream_id from epg_links where epg_channel_id in (select value from json_each($guides))))
        order by channel_num is null, channel_num, name collate nocase`).all({ $sources: j(req.sourceIds), $guides: j(req.guideIds) }) as (ChannelWire & { guide_links: string })[];
      const links = new Map(rows.map((r) => [r.stream_id, JSON.parse(r.guide_links) as string[]]));
      const plain = rows.map(({ guide_links: _, ...r }) => r) as ChannelWire[];
      const channels = withCategoryIds(db, plain.map(fixChannel), 'channel') as { stream_id: string }[];
      return channels.map((c) => Object.assign(c, { guide_ids: links.get(c.stream_id) ?? [] }));
    }
    case 'favoriteGuides': {
      // The guide id a favorite is sent with: the guide's match when there is one (most confident first), else the tvg-id
      const rows = stmt(db, `select stream_id, coalesce(
          (select l.epg_channel_id from epg_links l where l.stream_id = channels.stream_id
            order by case l.confidence when 'high' then 0 when 'medium' then 1 else 2 end, l.epg_source, l.epg_channel_id limit 1),
          nullif(epg_channel_id, ''), '') as guide
        from channels where stream_id in (select value from json_each(?))`).all(j(req.streamIds));
      return rows;
    }
    case 'channelCount':
      return (stmt(db, `select count(*) as c from channels where ${SRC}`).get({ $sources: j(req.sourceIds) }) as { c: number }).c;
    case 'channelSearch': {
      const rows = stmt(db, `select ${CHANNEL_COLS} from channels where ${SRC} and name like $q escape '\\' order by name collate nocase limit $limit`)
        .all({ $sources: j(req.sourceIds), $q: `%${req.query.replace(/[%_\\]/g, (m) => `\\${m}`)}%`, $limit: req.limit });
      return withCategoryIds(db, (rows as ChannelWire[]).map(fixChannel), 'channel');
    }
    case 'guideSearch': return guideSearch(db, req);
    case 'programsInRange':
      return stmt(db, `
        select ${PROGRAM_COLS}
        from epg_links l
        join epg_programs p on p.source_id = l.source_id and p.epg_source = l.epg_source and p.epg_channel_id = l.epg_channel_id
        where l.stream_id in (select value from json_each($ids))
          and p.start >= $lower and p.start < $upper and p.end > $winStart
        order by l.stream_id, p.start`).all({ $ids: j(req.streamIds), $lower: req.windowStartMs - LOOKBACK_MS, $upper: req.windowEndMs, $winStart: req.windowStartMs });
    case 'currentProgram': {
      const row = stmt(db, `
        select ${PROGRAM_COLS}
        from epg_links l
        join epg_programs p on p.source_id = l.source_id and p.epg_source = l.epg_source and p.epg_channel_id = l.epg_channel_id
        where l.stream_id = $id and p.start >= $lower and p.start <= $now and p.end > $now
        order by p.start desc limit 1`).get({ $id: req.streamId, $lower: req.nowMs - LOOKBACK_MS, $now: req.nowMs });
      return row ?? null;
    }
    case 'syncStatus':
      return stmt(db, `select source_id, epg_url, last_channel_sync, last_epg_sync, last_vod_sync, channel_count, category_count, movie_count, series_count, error from sources_meta`).all();
    case 'movies': {
      const b = req.by; const p: SqlNamed = { $sources: j(req.sourceIds) }; const limit = req.limit ?? 1000;
      let rows: unknown[];
      if (b.kind === 'categories') rows = stmt(db, `select ${MOVIE_COLS} from vod_movies where stream_id in (select item_id from vod_item_categories where item_type='movie' and category_id in (select value from json_each($cats))) and ${SRC} order by name collate nocase`).all({ ...p, $cats: j(b.categoryIds) });
      else if (b.kind === 'all') rows = stmt(db, `select ${MOVIE_COLS} from vod_movies where ${SRC} order by name collate nocase`).all(p);
      else if (b.kind === 'tmdbIds') rows = stmt(db, `select ${MOVIE_COLS} from vod_movies where tmdb_id in (select value from json_each($ids)) and ${SRC}`).all({ ...p, $ids: j(b.tmdbIds) });
      else if (b.kind === 'ids') rows = stmt(db, `select ${MOVIE_COLS} from vod_movies where stream_id in (select value from json_each($ids)) and ${SRC}`).all({ ...p, $ids: j(b.streamIds) });
      else if (b.kind === 'search') rows = stmt(db, `select ${MOVIE_COLS} from vod_movies where ${SRC} and name like $q escape '\\' order by name collate nocase limit $limit`).all({ ...p, $limit: limit, $q: `%${b.text.replace(/[%_\\]/g, (m) => `\\${m}`)}%` });
      else rows = stmt(db, `select ${MOVIE_COLS} from vod_movies where ${SRC} and popularity > 0 order by popularity desc limit $limit`).all({ ...p, $limit: limit });
      return withCategoryIds(db, rows as { stream_id: string }[], 'movie');
    }
    case 'series': {
      const b = req.by; const p: SqlNamed = { $sources: j(req.sourceIds) }; const limit = req.limit ?? 1000;
      let rows: unknown[];
      if (b.kind === 'categories') rows = stmt(db, `select ${SERIES_COLS} from vod_series where series_id in (select item_id from vod_item_categories where item_type='series' and category_id in (select value from json_each($cats))) and ${SRC} order by name collate nocase`).all({ ...p, $cats: j(b.categoryIds) });
      else if (b.kind === 'all') rows = stmt(db, `select ${SERIES_COLS} from vod_series where ${SRC} order by name collate nocase`).all(p);
      else if (b.kind === 'tmdbIds') rows = stmt(db, `select ${SERIES_COLS} from vod_series where tmdb_id in (select value from json_each($ids)) and ${SRC}`).all({ ...p, $ids: j(b.tmdbIds) });
      else if (b.kind === 'ids') rows = stmt(db, `select ${SERIES_COLS} from vod_series where series_id in (select value from json_each($ids)) and ${SRC}`).all({ ...p, $ids: j(b.seriesIds) });
      else if (b.kind === 'search') rows = stmt(db, `select ${SERIES_COLS} from vod_series where ${SRC} and name like $q escape '\\' order by name collate nocase limit $limit`).all({ ...p, $limit: limit, $q: `%${b.text.replace(/[%_\\]/g, (m) => `\\${m}`)}%` });
      else rows = stmt(db, `select ${SERIES_COLS} from vod_series where ${SRC} and popularity > 0 order by popularity desc limit $limit`).all({ ...p, $limit: limit });
      return withCategoryIds(db, rows as { series_id: string }[], 'series');
    }
    case 'episodes':
      return stmt(db, `
        select e.id, e.series_id, e.season_num, e.episode_num, e.title, e.direct_url, e.plot, e.duration, e.info, e.tmdb_id, s.source_id
        from vod_episodes e join vod_series s on s.series_id = e.series_id
        where e.series_id in (select value from json_each(?))
        order by e.series_id, e.season_num, e.episode_num`).all(j(req.seriesIds));
    case 'vodCategories':
      return stmt(db, `
        select vc.category_id, vc.source_id, vc.name, vc.type
        from vod_categories vc
        where vc.type = $kind and ${SRC.replaceAll('source_id', 'vc.source_id')}
          and exists (select 1 from vod_item_categories ic where ic.category_id = vc.category_id and ic.item_type = $kind)
        order by vc.name collate nocase, vc.source_id`).all({ $kind: req.kind, $sources: j(req.sourceIds) });
    case 'vodCounts':
      return {
        movies: (stmt(db, `select count(*) as c from vod_movies where ${SRC}`).get({ $sources: j(req.sourceIds) }) as { c: number }).c,
        series: (stmt(db, `select count(*) as c from vod_series where ${SRC}`).get({ $sources: j(req.sourceIds) }) as { c: number }).c,
      };
    case 'vodLetters': return vodLetters(db, req.kind, req.by, req.sourceIds);
    case 'vodPage': return vodPage(db, req.kind, req.by, req.sourceIds, req.at, req.limit);
    case 'tmdbMoves':
      return readTmdbMoves(db);
    case 'syncNow': case 'syncEpisodes': case 'rematchEpg': case 'updateVodDetails': case 'importPlaylist': case 'clearAll': case 'ackTmdbMoves':
      throw new Error(`unsupported on the read connection: ${req.type}`);
    default:
      throw new Error(`unknown request type: ${String((req as { type: unknown }).type)}`);
  }
}
