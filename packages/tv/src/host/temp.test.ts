import { expect, test } from 'vitest';
import { clearTempDir } from './temp';

test('every file in the TV temp folder goes (a crash left them; nothing is running at start)', () => {
  const left = ['tmdb-prebuilt-1.tmp', 'epg-xml-2.tmp', 'tmdb-manifest-3.tmp'];
  const removed: string[] = [];
  const files = { list: () => left, join: (...p: string[]) => p.join('/'), remove: (p: string) => { removed.push(p); } };
  expect(clearTempDir(files, '/cache/sbtl-tmp')).toBe(3);
  expect(removed).toEqual(left.map((n) => `/cache/sbtl-tmp/${n}`));
});
test('an empty folder is fine', () => {
  expect(clearTempDir({ list: () => [], join: (...p: string[]) => p.join('/'), remove: () => { throw new Error('no'); } }, '/t')).toBe(0);
});
