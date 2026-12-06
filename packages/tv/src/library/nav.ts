// Focus in the library (spec section 2): grid, rail, Movies/Series tabs. Pure: remote key + what the library holds
// -> the next focus. Letters without titles are not in `letters`, so the rail and next/prev skip them.
import type { VodKind, VodLetter, VodLetterCount } from '@sbtltv/core';
import type { RemoteKey } from './keys';
import { letterAt } from './pages';

export const COLS = 5;
export interface Nav { kind: VodKind; area: 'tabs' | 'grid' | 'rail'; index: number; railLetter: VodLetter; exit: boolean }
export const startNav: Nav = { kind: 'movie', area: 'grid', index: 0, railLetter: '#', exit: false };

const startOf = (letter: VodLetter, letters: VodLetterCount[]) => (letter === '#' ? 0 : letters.find((l) => l.letter === letter)?.start ?? 0);
// Past the last A-Z letter: the # titles after Z (their letter is #, but they sit at the end, not the top).
function afterZ(index: number, letters: VodLetterCount[]): boolean {
  const last = letters.filter((l) => l.letter !== '#').at(-1);
  return last !== undefined && index >= last.start + last.count;
}
function stepLetter(letter: VodLetter, letters: VodLetterCount[], dir: 1 | -1): VodLetter {
  const order = letters.map((l) => l.letter);
  const i = order.indexOf(letter);
  return order[Math.max(0, Math.min(order.length - 1, (i < 0 ? 0 : i) + dir))] ?? letter;
}

export function navigate(s: Nav, key: RemoteKey, ctx: { total: number; letters: VodLetterCount[] }): Nav {
  const { total, letters } = ctx;
  if (s.area === 'tabs') {
    if (key === 'left' || key === 'right') {
      const kind: VodKind = key === 'left' ? 'movie' : 'series';
      return kind === s.kind ? s : { ...s, kind, index: 0, railLetter: '#' };
    }
    if (key === 'down' || key === 'ok' || key === 'back') return total ? { ...s, area: 'grid' } : key === 'back' ? { ...s, exit: true } : s;
    return s;
  }
  if (s.area === 'rail') {
    if (key === 'up' || key === 'down') {
      const railLetter = stepLetter(s.railLetter, letters, key === 'down' ? 1 : -1);
      return railLetter === s.railLetter ? s : { ...s, railLetter, index: startOf(railLetter, letters) };   // at an end: stay
    }
    if (key === 'ok' || key === 'left' || key === 'back') return { ...s, area: 'grid' };
    if (key === 'next' || key === 'prev') {
      const railLetter = stepLetter(s.railLetter, letters, key === 'next' ? 1 : -1);
      return railLetter === s.railLetter ? s : { ...s, railLetter, index: startOf(railLetter, letters) };
    }
    return s;
  }
  if (key === 'back') return { ...s, exit: true };
  if (total === 0) return key === 'up' ? { ...s, area: 'tabs' } : s;
  const col = s.index % COLS;
  switch (key) {
    case 'up': return s.index < COLS ? { ...s, area: 'tabs' } : { ...s, index: s.index - COLS };
    case 'down': {
      const rowStart = s.index - col;
      if (rowStart + COLS >= total) return s;   // no row below
      return { ...s, index: Math.min(s.index + COLS, total - 1) };
    }
    case 'left': return col === 0 ? s : { ...s, index: s.index - 1 };
    case 'right': return col === COLS - 1 || s.index === total - 1 ? { ...s, area: 'rail', railLetter: letterAt(s.index, letters) } : { ...s, index: s.index + 1 };
    case 'next': case 'prev': {
      if (afterZ(s.index, letters)) {   // Rewind: back to the last letter; Fast-forward: nothing further
        const last = letters.filter((l) => l.letter !== '#').at(-1)!;
        return key === 'prev' ? { ...s, railLetter: last.letter, index: last.start } : s;
      }
      const from = letterAt(s.index, letters);
      const railLetter = stepLetter(from, letters, key === 'next' ? 1 : -1);
      return railLetter === from ? s : { ...s, railLetter, index: startOf(railLetter, letters) };
    }
    default: return s;
  }
}
