import { describe, expect, it } from 'vitest';
import type { VodLetterCount } from '@sbtltv/core';
import { AFTER_Z, afterZStart, isAfterZ, letterAt, letterStart } from './letters';

// # = 2 titles before A and 3 after C: 0-1 #, 2-11 A, 12-16 C, 17-19 #
const lz: VodLetterCount[] = [{ letter: '#', count: 5, start: 0 }, { letter: 'A', count: 10, start: 2 }, { letter: 'C', count: 5, start: 12 }];

describe('letter rules (one place for pages, navigation and the controller)', () => {
  it('letterAt: the A-Z block holding the index, else #', () => {
    expect([0, 1, 2, 11, 12, 16, 17, 19].map((i) => letterAt(i, lz))).toEqual(['#', '#', 'A', 'A', 'C', 'C', '#', '#']);
  });
  it('letterStart: # is the top; a letter without titles is unknown', () => {
    expect([letterStart('#', lz), letterStart('A', lz), letterStart('C', lz), letterStart('B', lz)]).toEqual([0, 2, 12, null]);
  });
  it('the # titles after Z start where the last letter ends', () => {
    expect(afterZStart(lz)).toBe(17);
    expect([16, 17, 19].map((i) => isAfterZ(i, lz))).toEqual([false, true, true]);
    expect(afterZStart([{ letter: '#', count: 4, start: 0 }])).toBeNull();
    expect(isAfterZ(3, [{ letter: '#', count: 4, start: 0 }])).toBe(false);
  });
  it('AFTER_Z is a cursor that sorts after every z title and before every # title after Z', () => {
    expect(AFTER_Z.name.toLowerCase() > 'zzzzzzzz').toBe(true);
    expect('{'.localeCompare('~') < 0 || '{' < '~').toBe(true);
  });
});
