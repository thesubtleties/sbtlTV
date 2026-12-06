// The library's data (spec section 2): vodLetters on open and after a sync, vodPage around the focus, all through one
// loader so there is never more than one request in flight. Rows live in one Run (pages.ts); the view is pushed to
// onChange when it changed.
import type { DataRequestBody, ReplyForBody, VodKind, VodLetterCount, VodPageRow } from '@sbtltv/core';
import { isAfterZ, letterAt, letterStart } from './letters';
import { addPage, nextNeed, PAGE, rowAt, trimRun, type Run } from './pages';

export interface Timing { what: string; ms: number }
export interface LibraryView { total: number; letters: VodLetterCount[]; run: Run | null; error: string | null; timings: Timing[] }
/** The data client's query, typed by request (DataClient['query']). */
export type LibraryQuery = <B extends DataRequestBody>(body: B) => Promise<ReplyForBody<B>>;

export class LibraryData {
  private total = 0; private letters: VodLetterCount[] = []; private run: Run | null = null; private error: string | null = null;
  private timings: Timing[] = [];
  private focusAt = 0; private focusMoves = 0; private closed = false;
  private busy = false; private again = false;   // the loader runs one step at a time; `again`: look once more before stopping
  private lettersWanted = false;
  private refreshWanted = 0;   // refreshes asked for; a finished refresh clears what it covered, a failed one keeps it
  private refreshWaiters: ((at: number | null) => void)[] = [];
  // Where a refresh started (the focused title, the letters and total it was in): kept until a refresh succeeds, so a
  // retry after a failure still knows the title and the old letters.
  private before: { focused: VodPageRow | null; letters: VodLetterCount[]; total: number; focus: number; moves: number } | null = null;
  private emitted: LibraryView | null = null;

  constructor(private readonly query: LibraryQuery, readonly kind: VodKind, private readonly sourceIds: string[],
    private readonly onChange: (v: LibraryView) => void, private readonly now: () => number = Date.now) {}

  view(): LibraryView { return { total: this.total, letters: this.letters, run: this.run, error: this.error, timings: this.timings }; }
  close(): void { this.closed = true; for (const w of this.refreshWaiters.splice(0)) w(null); }
  open(): void { this.lettersWanted = true; this.pump(); }

  /** The focus moved: the loader trims and loads around it between requests (never under a page in flight). */
  focus(index: number): void { this.focusAt = index; this.focusMoves++; this.pump(); }

  /** Ask again for what failed (the data worker is ready again): a refresh, letters, then pages. */
  retry(): void { this.pump(); }

  /**
   * A sync changed the table: new letters, then the rows around the focused title, kept on screen until the new ones
   * arrive. Resolves to the focus's new index (the same title if it still exists), or null if it failed (it is asked
   * again on retry) or the focus moved meanwhile. Calls while one is waiting share it. The new index is estimated from
   * the title's offset in its letter (from the end for # titles after Z): off by the titles a sync added or removed
   * before it in that letter.
   */
  refresh(): Promise<number | null> {
    this.refreshWanted++;
    return new Promise((resolve) => { this.refreshWaiters.push(resolve); this.pump(); });
  }

  // Only a view that differs from the last one sent (a step that loaded nothing new renders nothing).
  private emit() {
    if (this.closed) return;
    const v = this.view(); const e = this.emitted;
    if (e && e.total === v.total && e.letters === v.letters && e.run === v.run && e.error === v.error) return;
    this.emitted = v; this.onChange(v);
  }
  private time(what: string, t0: number) { this.timings.push({ what, ms: Math.round(this.now() - t0) }); if (this.timings.length > 200) this.timings.shift(); }

  private pump() {
    this.again = true;
    if (this.busy || this.closed) return;
    void (async () => {
      while (this.again && !this.closed) { this.again = false; while (!this.closed && (await this.step())); }
    })().catch((e: unknown) => { this.error = (e as Error).message; this.emit(); });
  }

  // One step: a refresh first, then letters if they are missing, then the page the window needs. False = nothing done.
  private async step(): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    try {
      if (this.refreshWanted) return await this.doRefresh();
      if (this.lettersWanted) return await this.loadLetters();
      return await this.loadPage();
    } finally { this.busy = false; this.emit(); }
  }

  private async loadLetters(): Promise<boolean> {
    const t0 = this.now();
    try {
      const l = await this.query({ type: 'vodLetters', kind: this.kind, by: { kind: 'all' }, sourceIds: this.sourceIds });
      this.total = l.total; this.letters = l.letters; this.error = null; this.lettersWanted = false;
      this.focusAt = Math.min(this.focusAt, Math.max(0, this.total - 1));
      return true;
    } catch (e) { this.error = (e as Error).message; return false; }
    finally { this.time('letters', t0); }
  }

  private async loadPage(): Promise<boolean> {
    const focus = Math.min(this.focusAt, Math.max(0, this.total - 1));
    if (this.run) this.run = trimRun(this.run, focus);
    const need = nextNeed(this.run, focus, this.total, this.letters);
    if (!need || this.total === 0) return false;
    const t0 = this.now();
    try {
      const rows = await this.query({ type: 'vodPage', kind: this.kind, by: { kind: 'all' }, sourceIds: this.sourceIds, at: need.at });
      this.run = trimRun(addPage(this.run, need, rows), this.focusAt);
      this.error = null;
      this.time(need.at.kind === 'letter' ? `letter ${need.at.letter}` : need.at.kind, t0);
      return true;
    } catch (e) { this.error = (e as Error).message; return false; }
  }

  private async doRefresh(): Promise<boolean> {
    const asked = this.refreshWanted;
    const waiters = this.refreshWaiters.splice(0);
    const finish = (ok: boolean, at: number | null) => { if (ok) { this.refreshWanted -= asked; this.before = null; } for (const w of waiters) w(at); return ok; };
    this.before ??= { focused: rowAt(this.run, this.focusAt), letters: this.letters, total: this.total, focus: this.focusAt, moves: this.focusMoves };
    const { focused, letters: oldLetters, total: oldTotal, focus: oldFocus, moves } = this.before;
    if (!(await this.loadLetters())) return finish(false, null);
    // The old rows' indices belong to the old letters: until the new page lands they are only a picture, and if it
    // fails they are dropped (the loader reloads around the focus).
    if (this.total === 0) { this.run = null; this.focusAt = 0; return finish(true, null); }
    const clamp = (i: number) => Math.max(0, Math.min(this.total - 1, i));
    const letter = letterAt(oldFocus, oldLetters);
    const was = letterStart(letter, oldLetters); const now = letterStart(letter, this.letters);
    const estimate = clamp(letter === '#' && isAfterZ(oldFocus, oldLetters) ? this.total - (oldTotal - oldFocus)
      : was === null || now === null ? oldFocus : now + (oldFocus - was));
    const moved = () => this.focusMoves !== moves;   // a key moved the focus (a clamp to new letters is not a move)
    if (!focused) { this.run = null; if (!moved()) this.focusAt = estimate; return finish(true, moved() ? null : estimate); }
    const t0 = this.now();
    try {
      // From the focused title on (id '' also takes titles of the same name before it), anchored on the estimate.
      const rows = await this.query({ type: 'vodPage', kind: this.kind, by: { kind: 'all' }, sourceIds: this.sourceIds, at: { kind: 'after', key: { name: focused.name, id: '' } } });
      this.time('refresh', t0);
      const k = rows.findIndex((r) => r.id === focused.id);
      const start = clamp(estimate - Math.max(0, k));
      this.run = rows.length ? { start, rows, atStart: start === 0, atEnd: rows.length < PAGE } : null;
      this.error = null;
      if (moved()) return finish(true, null);   // the focus moved meanwhile: it stays where it is
      this.focusAt = k >= 0 ? start + k : estimate;
      return finish(true, this.focusAt);
    } catch (e) {
      this.error = (e as Error).message; this.run = null;
      return finish(false, null);
    }
  }
}
