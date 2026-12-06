import { describe, expect, it } from 'vitest';
import type { VodLetterCount, VodPageRow } from '@sbtltv/core';
import { PAGE, addPage, nextNeed, rowAt, trimRun, type Run } from './pages';
import { letterAt } from './letters';

const row = (i: number): VodPageRow => ({ id: `m${i}`, name: `t${String(i).padStart(5, '0')}`, poster: null, year: null, rating: null });
const rows = (from: number, n: number) => Array.from({ length: n }, (_, k) => row(from + k));
const letters: VodLetterCount[] = [{ letter: '#', count: 10, start: 0 }, { letter: 'A', count: 300, start: 10 }, { letter: 'B', count: 290, start: 310 }];

describe('letterAt', () => {
  it('is the letter whose block holds the index; # before A and after the last letter', () => {
    expect(letterAt(0, letters)).toBe('#');
    expect(letterAt(10, letters)).toBe('A');
    expect(letterAt(309, letters)).toBe('A');
    expect(letterAt(310, letters)).toBe('B');
    expect(letterAt(650, [...letters.slice(0, 3)])).toBe('#');   // past B: # titles after Z
  });
});

describe('nextNeed / addPage', () => {
  it('starts with the page of the focused letter, anchored at its start', () => {
    expect(nextNeed(null, 0, 600, letters)).toEqual({ at: { kind: 'letter', letter: '#' }, anchor: 0 });
    expect(nextNeed(null, 310, 600, letters)).toEqual({ at: { kind: 'letter', letter: 'B' }, anchor: 310 });
  });
  it('loads the page after when the focus is within a page of the end, then before when within a page of the start', () => {
    const r: Run = { start: 310, rows: rows(310, PAGE), atStart: false, atEnd: false };
    const after = { at: { kind: 'after' as const, key: { name: row(369).name, id: 'm369' } }, anchor: 370 };
    expect(nextNeed(r, 311, 600, letters)).toEqual(after);
    const r2 = addPage(r, after, rows(370, PAGE));
    expect([r2.start, r2.rows.length]).toEqual([310, 2 * PAGE]);
    const before = { at: { kind: 'before' as const, key: { name: row(310).name, id: 'm310' } }, anchor: 310 };
    expect(nextNeed(r2, 311, 600, letters)).toEqual(before);
    const r3 = addPage(r2, before, rows(250, PAGE));
    expect([r3.start, r3.rows.length]).toEqual([250, 3 * PAGE]);
    expect(nextNeed(r3, 311, 600, letters)).toBeNull();
  });
  it('nothing more is needed when the window is loaded or the ends are reached', () => {
    const r: Run = { start: 0, rows: rows(0, 600), atStart: true, atEnd: true };
    expect(nextNeed(r, 300, 600, letters)).toBeNull();
    const short: Run = { start: 0, rows: rows(0, 100), atStart: true, atEnd: false };
    const done = addPage(short, { at: { kind: 'after', key: { name: row(99).name, id: 'm99' } }, anchor: 100 }, []);
    expect(done.atEnd).toBe(true);
    expect(nextNeed(done, 90, 600, letters)).toBeNull();   // the library shrank: no request storm past the real end
  });
  it('a focus outside the run (a letter jump) starts a new run at that letter', () => {
    const r: Run = { start: 0, rows: rows(0, PAGE), atStart: true, atEnd: false };
    expect(nextNeed(r, 310, 600, letters)).toEqual({ at: { kind: 'letter', letter: 'B' }, anchor: 310 });
    expect(addPage(r, { at: { kind: 'letter', letter: 'B' }, anchor: 310 }, rows(310, PAGE)).start).toBe(310);
  });
  it('a row already in the run (renamed between two pages) is not added twice', () => {
    const r: Run = { start: 0, rows: rows(0, 3), atStart: true, atEnd: false };
    const next = addPage(r, { at: { kind: 'after', key: { name: row(2).name, id: 'm2' } }, anchor: 3 }, [row(1), row(3), row(4)]);
    expect(next.rows.map((x) => x.id)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']);
  });
});

describe('trimRun / rowAt', () => {
  it('keeps two pages either side of the focus', () => {
    const r: Run = { start: 0, rows: rows(0, 600), atStart: true, atEnd: true };
    const t = trimRun(r, 300);
    expect([t.start, t.rows.length, t.atStart, t.atEnd]).toEqual([300 - 2 * PAGE, 4 * PAGE + 1, false, false]);
    expect(rowAt(t, 300)?.id).toBe('m300');
    expect(rowAt(t, 10)).toBeNull();
    expect(rowAt(null, 0)).toBeNull();
  });
});

describe('the focus beyond the loaded rows (held Down, deep in a letter, scrolling up past a jump)', () => {
  const big: VodLetterCount[] = [{ letter: 'A', count: 300, start: 0 }, { letter: 'B', count: 300, start: 300 }, { letter: 'C', count: 300, start: 600 }];
  it('inside the same letter region, the run extends toward the focus instead of reloading the letter', () => {
    const r: Run = { start: 300, rows: rows(300, PAGE), atStart: false, atEnd: false };
    expect(nextNeed(r, 395, 900, big)).toEqual({ at: { kind: 'after', key: { name: row(359).name, id: 'm359' } }, anchor: 360 });
    expect(nextNeed(r, 590, 900, big)?.at.kind).toBe('after');   // far into B: still extends (each page closes the gap)
  });
  it('a jump to another letter beyond the run starts a new run there', () => {
    const r: Run = { start: 300, rows: rows(300, PAGE), atStart: false, atEnd: false };
    expect(nextNeed(r, 600, 900, big)).toEqual({ at: { kind: 'letter', letter: 'C' }, anchor: 600 });
  });
  it('scrolling up just above the run reads before it, even into the previous letter', () => {
    const r: Run = { start: 300, rows: rows(300, PAGE), atStart: false, atEnd: false };
    expect(nextNeed(r, 295, 900, big)).toEqual({ at: { kind: 'before', key: { name: row(300).name, id: 'm300' } }, anchor: 300 });
  });
  it('trimming leaves a run alone while the focus is outside it', () => {
    const r: Run = { start: 300, rows: rows(300, PAGE), atStart: false, atEnd: false };
    expect(trimRun(r, 590)).toBe(r);
  });
});

describe('a page that adds nothing new', () => {
  it('closes that direction, so the same request is not asked forever', () => {
    const r: Run = { start: 0, rows: rows(0, 10), atStart: true, atEnd: false };
    const need = { at: { kind: 'after' as const, key: { name: row(9).name, id: 'm9' } }, anchor: 10 };
    const next = addPage(r, need, rows(5, 5));   // only titles already in the run (renamed between two pages)
    expect(next.atEnd).toBe(true);
    expect(nextNeed(next, 8, 100, letters)).toBeNull();
    const back: Run = { start: 50, rows: rows(50, 10), atStart: false, atEnd: true };
    expect(addPage(back, { at: { kind: 'before', key: { name: row(50).name, id: 'm50' } }, anchor: 50 }, rows(52, 3)).atStart).toBe(true);
  });
});

describe('a jump into the # titles after Z', () => {
  const lz: VodLetterCount[] = [{ letter: '#', count: 300, start: 0 }, { letter: 'A', count: 300, start: 100 }, { letter: 'C', count: 300, start: 400 }];
  it('starts a fresh run at the first title after Z, not at the top of the library', () => {
    const r: Run = { start: 0, rows: rows(0, PAGE), atStart: true, atEnd: false };
    expect(nextNeed(r, 850, 900, lz)).toEqual({ at: { kind: 'after', key: { name: '{', id: '' } }, anchor: 700 });
    expect(nextNeed(null, 850, 900, lz)).toEqual({ at: { kind: 'after', key: { name: '{', id: '' } }, anchor: 700 });
  });
});
