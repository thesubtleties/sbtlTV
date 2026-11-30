import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { titleMatcher, MATCH_RULES_VERSION } from '../src/tmdb-match.js';

// The matcher's answers on a fixed table, pinned to MATCH_RULES_VERSION. If they change, the rules changed: bump the
// version (every source's unmatched rows get one more try, see tmdb-retries.ts) and put the new answers here.
const ROWS: [string, number, number | null, number][] = [
  ['heat', 1, 1986, 99], ['heat', 2, 1995, 10], ['heat', 3, 1997, 30], ['heat', 4, 1993, 30],
  ['the dorm', 10, 2014, 1], ['dorm', 11, 2016, 5],
  ['x', 20, 2001, 5], ['x', 21, 2003, 5],
  ['lost', 30, null, 50], ['lost', 31, 2004, 10],
  ['the ring', 40, 1970, 5], ['ring', 41, 2002, 9],
];
const LOOKUPS: [string, number | undefined][] = [
  ['Heat', 1995], ['Heat', 1996], ['Heat', 1998], ['Heat', 1999], ['Heat', 2000], ['Heat', undefined], ['Heat', 1984], ['Heat', 1991],
  ['The Dorm', 2014], ['The Dorm', 2015], ['Dorm', 2016], ['The X', 2002], ['Lost', 2005], ['Lost', 2010], ['Nothing', 2000],
  ['The Ring', 2002],   // the full title has only a far year: it still wins over the stripped title's exact year
];
function answers(rules?: number) {
  const d = new DatabaseSync(':memory:');
  d.exec('create table movie_titles(norm text not null, id integer not null, year integer, popularity real not null); create index movie_titles_norm on movie_titles(norm)');
  const ins = d.prepare('insert into movie_titles values (?, ?, ?, ?)');
  for (const r of ROWS) ins.run(...r);
  const m = titleMatcher(d as never, 'movie', rules);
  return LOOKUPS.map(([t, y]) => m(t, y)?.id ?? null);
}

// Rules 2 (closest year): no title with the provider's year -> the closest year within 2 (then the more popular, then the
// earlier line); nothing within 2 -> the most popular, as rules 1. "the " is retried only when the full title has nothing.
test('the matcher\'s answers are pinned to MATCH_RULES_VERSION', () => {
  expect({ version: MATCH_RULES_VERSION, answers: answers() }).toEqual({ version: 2, answers: [
    2, 3, 3, 3, 1, 1, 1, 4,
    10, 10, 11, 20, 31, 30, null,
    40,
  ] });
});

// The one-time re-check of existing matches compares with what rules 1 answered: it must stay exactly that.
test('rules 1 still answers as before (most popular of any year when the year has no title)', () => {
  expect(answers(1)).toEqual([
    2, 1, 1, 1, 1, 1, 1, 1,
    10, 10, 11, 20, 30, 30, null,
    40,
  ]);
});
