import type { Files } from '@sbtltv/data';

// The TV's own temp folder holds only the data layer's downloads and unpacks (epg-*, tmdb-*, tmdb-prebuilt-*,
// tmdb-manifest-*). Nothing is running when the host starts, so whatever a crash left behind goes (up to ~300 MB).
export function clearTempDir(files: Pick<Files, 'list' | 'join' | 'remove'>, dir: string): number {
  const names = files.list(dir);
  for (const n of names) files.remove(files.join(dir, n));
  return names.length;
}
