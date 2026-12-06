// The rail's letter rules, one place for the page window, navigation and the controller. `letters` comes from
// vodLetters: letters without titles are absent; # starts at 0 and holds two blocks, before A and after the last letter.
import type { VodLetter, VodLetterCount } from '@sbtltv/core';

/** The rail letter of an absolute index: the A-Z block holding it, else # (before A or after the last letter). */
export function letterAt(index: number, letters: VodLetterCount[]): VodLetter {
  for (const l of letters) if (l.letter !== '#' && index >= l.start && index < l.start + l.count) return l.letter;
  return '#';
}
/** Where a letter's titles start (# = the top), or null when it has none. */
export function letterStart(letter: VodLetter, letters: VodLetterCount[]): number | null {
  if (letter === '#') return 0;
  return letters.find((l) => l.letter === letter)?.start ?? null;
}
/** Where the # titles after the last letter start, or null when there is no A-Z letter. */
export function afterZStart(letters: VodLetterCount[]): number | null {
  const last = letters.filter((l) => l.letter !== '#').at(-1);
  return last ? last.start + last.count : null;
}
export function isAfterZ(index: number, letters: VodLetterCount[]): boolean {
  const at = afterZStart(letters);
  return at !== null && index >= at;
}
/** A page cursor that sorts after every title starting with z and before every # title after Z ('{' follows 'z' in
 * SQLite's NOCASE order; symbols above it and every non-ASCII start come later): vodPage after it = the first # title
 * after Z. */
export const AFTER_Z = { name: '{', id: '' } as const;
