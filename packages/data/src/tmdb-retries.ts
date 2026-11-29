/**
 * What each source's VOD rows were last matched against: the titles table (its loaded_at), the normalisation version
 * and the matcher's rules. When that changes, the source's unmatched rows get one more try (sync-vod.ts matchTmdb).
 * Compared for equality only: a prebuilt table's loaded_at is the build's clock, a row's stamp the device's.
 */
import type { Db } from './platform.js';
import type { TitleKind, TitlesMeta } from './tmdb-store.js';

// Bump when the matcher's rules change (not normalizeTitle: that is TITLE_NORM_VERSION, already in the basis).
export const MATCH_RULES_VERSION = 1;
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

export function matchBasisKeys(sourceId: string): string[] {
  return [key(sourceId, 'movie'), key(sourceId, 'series')];
}
