// DEBUG (stick profiling): guide search split into its parts, timed inside the data worker. The parts mirror
// packages/data/src/queries.ts guideSearch (keep them in step); the total runs the real runQuery.
import { channelNameWords, groupAirings, guideSearchMatch, isAdultCategoryName, sortChannels, type GuideSearchRow } from '@sbtltv/core';
import { runQuery, type Db } from '@sbtltv/data';

export interface SearchProfileRequest { query: string; sourceIds: string[]; nowMs: number; hideAdult: boolean }
export interface ProfilePart { name: string; ms: number; rows: number }
export interface SearchProfile { query: string; runs: { parts: ProfilePart[]; totalMs: number; replyChars: number; stringifyMs: number }[] }

const clock = () => (globalThis as { performance?: { now(): number } }).performance?.now() ?? Date.now();
const round = (ms: number) => Math.round(ms * 10) / 10;

const CH_SRC = `(json_array_length($sources) = 0 or ch.source_id in (select value from json_each($sources)))`;
const NOT_HIDDEN = `($hide = 0 or (ch.is_adult = 0 and not exists (
  select 1 from channel_categories cc where cc.stream_id = ch.stream_id and cc.category_id in (select value from json_each($adult)))))`;
const airings = (rank: string) => `
    select p.id, p.title, substr(p.description, 1, $maxDescription) as description, p.start, p.end, l.stream_id, ch.name as channel_name, ch.stream_icon, ${rank} as rank
    from epg_programs_fts
    join epg_programs p on p.rowid = epg_programs_fts.rowid
    join epg_links l on l.source_id = p.source_id and l.epg_source = p.epg_source and l.epg_channel_id = p.epg_channel_id
    join channels ch on ch.stream_id = l.stream_id
    where epg_programs_fts match $match and ${CH_SRC} and ${NOT_HIDDEN}`;

function once(db: Db, r: SearchProfileRequest): SearchProfile['runs'][number] {
  const parts: ProfilePart[] = [];
  const time = <T>(name: string, fn: () => T, rows: (v: T) => number): T => {
    const t0 = clock(); const v = fn(); parts.push({ name, ms: round(clock() - t0), rows: rows(v) }); return v;
  };
  const len = (v: unknown[]) => v.length;
  const adult = r.hideAdult
    ? time('adult categories', () => (db.prepare(`select category_id, name from categories`).all() as { category_id: string; name: string }[]).filter((c) => isAdultCategoryName(c.name)).map((c) => c.category_id), len)
    : [];
  const shared = { $sources: JSON.stringify(r.sourceIds), $hide: r.hideAdult ? 1 : 0, $adult: JSON.stringify(adult) };
  const words = channelNameWords(r.query);
  const matched = time('channels: match folded names (SQL)', () => words.length === 0 ? [] : db.prepare(`select ch.stream_id, ch.name, ch.stream_icon,
      exists(select 1 from epg_links l where l.stream_id = ch.stream_id) as has_guide, ch.name_folded
    from channels ch where ${CH_SRC} and ${NOT_HIDDEN}
      and not exists (select 1 from json_each($words) w where instr(coalesce(ch.name_folded, ''), w.value) = 0)
    order by ch.name collate nocase`).all({ ...shared, $words: JSON.stringify(words) }) as { stream_id: string; name: string; stream_icon: string; has_guide: number; name_folded: string }[], len);
  time('channels: sort matches (JS)', () => sortChannels(matched, r.query), len);
  const match = guideSearchMatch(r.query);
  if (match) {
    const params = (fts: string, limit: number) => ({ ...shared, $match: fts, $now: r.nowMs, $limit: limit, $maxDescription: 600 });
    const live = time('programmes: on now (FTS)', () => db.prepare(`${airings('bm25(epg_programs_fts, 12.0, 1.0)')} and p.start <= $now and p.end > $now order by rank limit $limit`).all(params(match.live, 2000)) as GuideSearchRow[], len);
    const later = (fts: string) => db.prepare(`${airings('0')} and p.start > $now order by p.start limit $limit`).all(params(fts, 5000)) as GuideSearchRow[];
    const title = time('programmes: later, title (FTS)', () => later(match.title), len);
    const mentions = match.mentions ? time('programmes: later, mentions (FTS)', () => later(match.mentions!), len) : [];
    time('programmes: group airings (JS)', () => groupAirings([...live, ...title, ...mentions], r.query, r.nowMs), (g) => g.onNow.length + g.later.length + g.mentions.length);
  }
  const t0 = clock();
  const reply = runQuery(db, { id: 0, type: 'guideSearch', query: r.query, sourceIds: r.sourceIds, nowMs: r.nowMs, hideAdult: r.hideAdult });
  const totalMs = round(clock() - t0);
  const s0 = clock(); const text = JSON.stringify(reply); const stringifyMs = round(clock() - s0);
  return { parts, totalMs, replyChars: text.length, stringifyMs };
}

// Three runs: the first is cold (statements prepared, pages read), the others warm.
export function profileGuideSearch(db: Db, r: SearchProfileRequest): SearchProfile {
  return { query: r.query, runs: [once(db, r), once(db, r), once(db, r)] };
}
