import { describe, expect, it } from 'vitest';
import type { VodLetterCount } from '@sbtltv/core';
import { COLS, navigate, startNav, type Nav } from './nav';

const letters: VodLetterCount[] = [{ letter: '#', count: 3, start: 0 }, { letter: 'A', count: 12, start: 3 }, { letter: 'C', count: 8, start: 15 }];
const ctx = { total: 23, letters };
const go = (s: Nav, ...keys: Parameters<typeof navigate>[1][]) => keys.reduce((n, k) => navigate(n, k, ctx), s);

describe('grid', () => {
  it('moves by rows and columns; Left at the first column is a nudge', () => {
    expect(go(startNav, 'down').index).toBe(COLS);
    expect(go(startNav, 'right', 'right').index).toBe(2);
    expect(go(startNav, 'left')).toEqual(startNav);
  });
  it('Up from the first row reaches the tabs; Down comes back', () => {
    const t = go(startNav, 'up');
    expect(t.area).toBe('tabs');
    expect(go(t, 'down').area).toBe('grid');
  });
  it('the last partial row is reachable and Down stops there', () => {
    const last = go(startNav, 'down', 'down', 'down', 'down', 'down');
    expect(last.index).toBe(20);
    expect(go(last, 'right', 'right').index).toBe(22);
    expect(go({ ...last, index: 17 }, 'down').index).toBe(22);   // the row below is partial: its last title
  });
  it('Back in the grid exits', () => expect(go(startNav, 'back').exit).toBe(true));
});

describe('rail and letters', () => {
  it('Right at the last column enters the rail at the focused letter', () => {
    const r = go({ ...startNav, index: 4 }, 'right');
    expect([r.area, r.railLetter]).toEqual(['rail', 'A']);
  });
  it('Up/Down in the rail skip letters without titles and the grid follows at once', () => {
    const r = go({ ...startNav, index: 4 }, 'right', 'down');
    expect([r.railLetter, r.index]).toEqual(['C', 15]);
    expect(go(r, 'up').railLetter).toBe('A');
    expect(go(r, 'down').railLetter).toBe('C');   // the last letter: stays
  });
  it('OK, Left and Back leave the rail at that letter', () => {
    const r = go({ ...startNav, index: 4 }, 'right', 'down');
    for (const k of ['ok', 'left', 'back'] as const) expect([go(r, k).area, go(r, k).index]).toEqual(['grid', 15]);
  });
  it('next/prev jump letters from the grid; # is the first letter', () => {
    expect(go(startNav, 'next').index).toBe(3);
    expect(go(startNav, 'next', 'next').index).toBe(15);
    expect(go({ ...startNav, index: 18 }, 'prev').index).toBe(3);
    expect(go(startNav, 'prev')).toEqual(startNav);
  });
});

describe('tabs', () => {
  it('Left/Right switch Movies/Series and start at the top', () => {
    const t = go({ ...startNav, index: 9 }, 'up', 'up', 'up');
    const s = go(t, 'right');
    expect([s.kind, s.index, s.area]).toEqual(['series', 0, 'tabs']);
    expect(go(s, 'left').kind).toBe('movie');
  });
});

describe('an empty library', () => {
  it('only tabs and Back work', () => {
    const e = (s: Nav, k: Parameters<typeof navigate>[1]) => navigate(s, k, { total: 0, letters: [] });
    expect(e(startNav, 'down')).toEqual(startNav);
    expect(e(startNav, 'right')).toEqual(startNav);
    expect(e(startNav, 'back').exit).toBe(true);
  });
});

describe('# titles after Z, and the rail at its ends', () => {
  // # = 2 titles before A and 3 after C: 0-1 #, 2-11 A, 12-16 C, 17-19 #
  const lz: VodLetterCount[] = [{ letter: '#', count: 5, start: 0 }, { letter: 'A', count: 10, start: 2 }, { letter: 'C', count: 5, start: 12 }];
  const z = { total: 20, letters: lz };
  it('after Z, Rewind goes back to the last letter and Fast-forward stays', () => {
    const s = { ...startNav, index: 18 };
    expect(navigate(s, 'prev', z).index).toBe(12);
    expect(navigate(s, 'next', z)).toEqual(s);
  });
  it('the rail does not move the focus at its first or last letter', () => {
    const top = { ...startNav, area: 'rail' as const, railLetter: '#' as const, index: 18 };
    expect(navigate(top, 'up', z)).toEqual(top);
    const bottom = { ...startNav, area: 'rail' as const, railLetter: 'C' as const, index: 14 };
    expect(navigate(bottom, 'down', z)).toEqual(bottom);
  });
});
