import { normalizeTitle } from '@sbtltv/core';
import type { Db } from './platform.js';
import { titleTable, type TitleKind } from './tmdb-store.js';

export interface TitleHit { id: number; popularity: number }

// The matcher's rules, pinned by test/tmdb-match-rules.test.ts: bump on any change to what titleMatcher answers (every
// source's unmatched rows then get one more try, tmdb-retries.ts). Existing matches move only for the change named in
// RULES_RECHECK (an owner decision per change). Not normalizeTitle: that is TITLE_NORM_VERSION.
export const MATCH_RULES_VERSION = 2;
// Rules 2: how far from the provider's year a title may be when none has that exact year.
const CLOSEST_YEARS = 2;

// Indexed lookups. With a year: the first title of that year in file order; failing that (rules 2) the closest year
// within 2, the more popular on a tie, then the earlier line; failing that the most popular of any year. Without a year:
// the most popular, the earlier line on a tie. A leading "the " is retried only when the full title found nothing.
// Rules 1 (before closest year) is kept for the one-time re-check of matches it made (sync-vod.ts).
export function titleMatcher(db: Db, kind: TitleKind, rules: number = MATCH_RULES_VERSION): (title: string, year?: number) => TitleHit | null {
  const table = titleTable(kind);
  const byYear = db.prepare(`select id, popularity from ${table} where norm = ? and year = ? order by rowid limit 1`);
  const near = db.prepare(`select id, popularity from ${table} where norm = ? and year between ? and ? order by abs(year - ?), popularity desc, rowid asc limit 1`);
  const best = db.prepare(`select id, popularity from ${table} where norm = ? order by popularity desc, rowid asc limit 1`);
  const hit = (row: unknown): TitleHit | null => (row ? { id: (row as TitleHit).id, popularity: (row as TitleHit).popularity } : null);
  const dated = (norm: string, year: number): TitleHit | null =>
    hit(byYear.get(norm, year)) ?? (rules >= 2 ? hit(near.get(norm, year - CLOSEST_YEARS, year + CLOSEST_YEARS, year)) : null);
  const look = (norm: string, year?: number): TitleHit | null => (year ? dated(norm, year) : null) ?? hit(best.get(norm));
  return (title, year) => {
    const norm = normalizeTitle(title);
    if (!norm) return null;
    const found = look(norm, year);
    if (found) return found;
    const withoutThe = norm.replace(/^the\s+/, '');
    return withoutThe !== norm ? look(withoutThe, year) : null;
  };
}
