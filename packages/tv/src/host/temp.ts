import type { Files } from '@sbtltv/data';

// The TV's own temp folder holds only the data layer's downloads and unpacks (epg-*, tmdb-*, tmdb-prebuilt-*,
// tmdb-manifest-*). Nothing is running when the host starts, so whatever a crash left behind goes (up to ~300 MB).
export function clearTempDir(files: Pick<Files, 'list' | 'join' | 'remove'>, dir: string): number {
  const names = files.list(dir);
  for (const n of names) files.remove(files.join(dir, n));
  return names.length;
}

// The temp folder lives in the cache, which Android (storage pressure) or the user (Clear cache) may empty while the
// app runs: checked before every job, not only at start, or every later download fails until a restart.
export function ensureDir(dir: { exists: boolean; create(o: { intermediates: true }): void }): void {
  if (!dir.exists) dir.create({ intermediates: true });
}
