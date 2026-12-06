// The library's data window (spec section 2): one contiguous run of rows around the focus, the page holding it plus
// a page before and after, filled by vodPage (after / before its edges, or a letter page after a jump) and trimmed
// beyond two pages. Pure: the controller asks what to load next and hands the rows back.
import type { VodLetter, VodLetterCount, VodPagePosition, VodPageRow } from '@sbtltv/core';

export const PAGE = 60;
export interface Run { start: number; rows: VodPageRow[]; atStart: boolean; atEnd: boolean }
export type Need = { at: VodPagePosition; anchor: number } | null;

/** The rail letter of an absolute index: the A-Z block holding it, else # (before A or after the last letter). */
export function letterAt(index: number, letters: VodLetterCount[]): VodLetter {
  for (const l of letters) if (l.letter !== '#' && index >= l.start && index < l.start + l.count) return l.letter;
  return '#';
}
const keyOf = (r: VodPageRow) => ({ name: r.name, id: r.id });

// Outside the run: a focus a little past either edge (scrolling, a held key) or still in the letter region the run
// started in extends the run toward it; only a jump elsewhere starts a new run at the focus's letter.
export function nextNeed(run: Run | null, focus: number, total: number, letters: VodLetterCount[]): Need {
  const letter = letterAt(focus, letters);
  const letterStart = letter === '#' ? 0 : letters.find((l) => l.letter === letter)?.start ?? 0;
  const fresh: Need = { at: { kind: 'letter', letter }, anchor: letterStart };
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
  if (!run.atEnd && end < total && focus + PAGE >= end && run.rows.length) return { at: { kind: 'after', key: keyOf(run.rows[run.rows.length - 1]) }, anchor: end };
  if (!run.atStart && run.start > 0 && focus - PAGE < run.start && run.rows.length) return { at: { kind: 'before', key: keyOf(run.rows[0]) }, anchor: run.start };
  return null;
}

export function addPage(run: Run | null, need: NonNullable<Need>, rows: VodPageRow[]): Run {
  if (need.at.kind === 'letter' || !run) return { start: need.anchor, rows, atStart: need.anchor === 0, atEnd: rows.length < PAGE };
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
