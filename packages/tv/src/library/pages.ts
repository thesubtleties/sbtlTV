// The library's data window (spec section 2): one contiguous run of rows around the focus, the page holding it plus
// a page before and after, filled by vodPage (after / before its edges, or a letter page after a jump) and trimmed
// beyond two pages. Pure: the controller asks what to load next and hands the rows back.
import type { VodLetterCount, VodPagePosition, VodPageRow } from '@sbtltv/core';
import { AFTER_Z, afterZStart, isAfterZ, letterAt, letterStart } from './letters';

export const PAGE = 60;
export interface Run { start: number; rows: VodPageRow[]; atStart: boolean; atEnd: boolean }
export type Need = { at: VodPagePosition; anchor: number } | null;

const keyOf = (r: VodPageRow) => ({ name: r.name, id: r.id });

// Where a fresh run for this focus starts: its letter's first page, or for the # titles after Z the first of them.
function freshNeed(focus: number, letters: VodLetterCount[]): NonNullable<Need> {
  const z = afterZStart(letters);
  if (z !== null && isAfterZ(focus, letters)) return { at: { kind: 'after', key: AFTER_Z }, anchor: z };
  const letter = letterAt(focus, letters);
  return { at: { kind: 'letter', letter }, anchor: letterStart(letter, letters) ?? 0 };
}

// Outside the run: a focus a little past either edge (scrolling, a held key) or still in the letter region the run
// started in extends the run toward it; only a jump elsewhere starts a new run there.
export function nextNeed(run: Run | null, focus: number, total: number, letters: VodLetterCount[]): Need {
  const fresh = freshNeed(focus, letters);
  const letterStart = fresh.anchor;
  if (!run || run.rows.length === 0) return fresh;
  const end = run.start + run.rows.length;
  if (focus >= end) {
    const near = focus - end < 2 * PAGE || (letterStart >= run.start && letterStart <= end);
    if (!near) return fresh;
    return run.atEnd || end >= total ? null : { at: { kind: 'after', key: keyOf(run.rows[run.rows.length - 1]) }, anchor: end };
  }
  if (focus < run.start) {
    if (run.start - focus > 2 * PAGE) return fresh;
    return run.atStart ? null : { at: { kind: 'before', key: keyOf(run.rows[0]) }, anchor: run.start };
  }
  if (!run.atEnd && end < total && focus + PAGE >= end) return { at: { kind: 'after', key: keyOf(run.rows[run.rows.length - 1]) }, anchor: end };
  if (!run.atStart && run.start > 0 && focus - PAGE < run.start) return { at: { kind: 'before', key: keyOf(run.rows[0]) }, anchor: run.start };
  return null;
}

// A need that does not continue the run from its edge (a letter page, the first page after Z) starts a new run.
export function addPage(run: Run | null, need: NonNullable<Need>, rows: VodPageRow[]): Run {
  const continues = run !== null && (need.at.kind === 'after' ? need.anchor === run.start + run.rows.length : need.at.kind === 'before' && need.anchor === run.start);
  if (!continues || !run) return { start: need.anchor, rows, atStart: need.anchor === 0, atEnd: rows.length < PAGE };
  const have = new Set(run.rows.map((r) => r.id));
  const fresh = rows.filter((r) => !have.has(r.id));
  // A page with nothing new (empty, or only titles renamed into the run) closes that direction: asking again from the
  // same edge would return the same page forever.
  if (need.at.kind === 'after') return { ...run, rows: [...run.rows, ...fresh], atEnd: fresh.length === 0 };
  return { ...run, start: run.start - fresh.length, rows: [...fresh, ...run.rows], atStart: fresh.length === 0 || run.start - fresh.length <= 0 };
}

export function trimRun(run: Run, focus: number): Run {
  if (focus < run.start || focus >= run.start + run.rows.length) return run;   // the focus is on its way: keep what we have
  const from = Math.max(run.start, focus - 2 * PAGE);
  const to = Math.min(run.start + run.rows.length, focus + 2 * PAGE + 1);
  if (from === run.start && to === run.start + run.rows.length) return run;
  return { start: from, rows: run.rows.slice(from - run.start, to - run.start), atStart: run.atStart && from === run.start, atEnd: run.atEnd && to === run.start + run.rows.length };
}

export function rowAt(run: Run | null, index: number): VodPageRow | null {
  if (!run || index < run.start || index >= run.start + run.rows.length) return null;
  return run.rows[index - run.start];
}
