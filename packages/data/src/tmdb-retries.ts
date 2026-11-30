/**
 * What each source's VOD rows were last matched against: the titles table (its loaded_at), the normalisation version
 * and the matcher's rules. When that changes, the source's unmatched rows get one more try (sync-vod.ts matchTmdb), and
 * for the one rule change in RULES_RECHECK its existing matches are re-checked once.
 * Compared for equality only: a prebuilt table's loaded_at is the build's clock, a row's stamp the device's.
 */
import type { Db } from './platform.js';
import type { TitleKind, TitlesMeta } from './tmdb-store.js';

import { MATCH_RULES_VERSION } from './tmdb-match.js';
export { MATCH_RULES_VERSION };
export const MATCH_BASIS_PREFIX = 'tmdb_match_basis:';

export function matchBasis(meta: TitlesMeta): string {
  return `${meta.loadedAt}|${meta.normVersion ?? 0}|${MATCH_RULES_VERSION}`;
}

const key = (sourceId: string, kind: TitleKind) => `${MATCH_BASIS_PREFIX}${sourceId}:${kind}`;

export function readMatchBasis(db: Db, sourceId: string, kind: TitleKind): string | null {
  const row = db.prepare('select value from meta where key = ?').get(key(sourceId, kind)) as { value: string } | undefined | null;
  return row ? row.value : null;
}

export function saveMatchBasis(db: Db, sourceId: string, kind: TitleKind, basis: string): void {
  db.prepare('insert into meta(key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(key(sourceId, kind), basis);
}

// The rule change whose existing matches get a one-time re-check (sync-vod.ts recheckMatches). The owner decides this
// per rule change (spec: existing matches move only when the owner says so): a later MATCH_RULES_VERSION bump retries
// unmatched rows but moves nothing unless this is changed to name it, after a parity list the owner has skimmed.
export const RULES_RECHECK = { before: 1, after: 2 } as const;

export function needsRulesRecheck(storedBasis: string | null): boolean {
  return rulesOf(storedBasis) <= RULES_RECHECK.before;
}

// The matcher rules a stored basis was made with. No basis means matches made before bases were stored: rules 1.
export function rulesOf(basis: string | null): number {
  const n = Number(basis?.split('|')[2]);
  return Number.isInteger(n) && n > 0 ? n : 1;
}

export function matchBasisKeys(sourceId: string): string[] {
  return [key(sourceId, 'movie'), key(sourceId, 'series')];
}
