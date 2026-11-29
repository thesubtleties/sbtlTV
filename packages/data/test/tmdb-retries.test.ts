import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { TITLE_NORM_VERSION } from '@sbtltv/core';
import { createSchema } from '../src/schema.js';
import { matchBasis, readMatchBasis, saveMatchBasis, rulesOf, needsRulesRecheck, RULES_RECHECK, MATCH_RULES_VERSION } from '../src/tmdb-retries.js';
import { deleteSource, clearAll } from '../src/writes.js';

const meta = (loadedAt: number, normVersion: number | null = TITLE_NORM_VERSION) => ({ loadedAt, origin: 'enriched' as const, normVersion });

test('the match basis names the titles table, the normalisation version and the matcher rules', () => {
  expect(matchBasis(meta(5))).toBe(`5|${TITLE_NORM_VERSION}|${MATCH_RULES_VERSION}`);
  expect(matchBasis(meta(5))).not.toBe(matchBasis(meta(6)));
  expect(matchBasis(meta(5))).not.toBe(matchBasis(meta(5, TITLE_NORM_VERSION + 1)));
  expect(matchBasis(meta(5, null))).toBe(`5|0|${MATCH_RULES_VERSION}`);
});

test('a basis is stored per source and kind', () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  expect(readMatchBasis(db, 's1', 'movie')).toBeNull();
  saveMatchBasis(db, 's1', 'movie', 'a'); saveMatchBasis(db, 's1', 'series', 'b'); saveMatchBasis(db, 's2', 'movie', 'c');
  saveMatchBasis(db, 's1', 'movie', 'a2');
  expect([readMatchBasis(db, 's1', 'movie'), readMatchBasis(db, 's1', 'series'), readMatchBasis(db, 's2', 'movie'), readMatchBasis(db, 's2', 'series')]).toEqual(['a2', 'b', 'c', null]);
});

test('removing a source drops its basis (a re-added source starts clean); clear all drops every basis', () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  saveMatchBasis(db, 's1', 'movie', 'a'); saveMatchBasis(db, 's1', 'series', 'b'); saveMatchBasis(db, 's2', 'movie', 'c');
  deleteSource(db, 's1');
  expect([readMatchBasis(db, 's1', 'movie'), readMatchBasis(db, 's1', 'series'), readMatchBasis(db, 's2', 'movie')]).toEqual([null, null, 'c']);
  clearAll(db);
  expect(readMatchBasis(db, 's2', 'movie')).toBeNull();
  expect((db.prepare("select value from meta where key = 'schema_version'").get() as { value: string } | undefined)?.value).toBeTruthy();
});

test('rulesOf reads the matcher rules out of a stored basis; no basis (or junk) is rules 1', () => {
  expect(rulesOf(`5|1|${MATCH_RULES_VERSION}`)).toBe(MATCH_RULES_VERSION);
  expect(rulesOf('5|1|1')).toBe(1);
  expect(rulesOf(null)).toBe(1);
  expect(rulesOf('junk')).toBe(1);
});

test('existing matches are re-checked only for the rule change the owner chose (rules 1 -> 2), never for a later bump by itself', () => {
  expect(RULES_RECHECK).toEqual({ before: 1, after: 2 });
  expect(needsRulesRecheck(null)).toBe(true);
  expect(needsRulesRecheck('5|1|1')).toBe(true);
  expect(needsRulesRecheck('5|1|2')).toBe(false);
  expect(needsRulesRecheck('5|1|3')).toBe(false);
});
