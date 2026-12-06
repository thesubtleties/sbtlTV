// The library's data (spec section 2): vodLetters on open and after a sync, vodPage around the focus, all through one
// loader so there is never more than one request in flight. Rows live in one Run (pages.ts); the view is pushed to
// onChange after each change.
import type { DataRequestBody, VodKind, VodLetterCount, VodLetters, VodPageRow } from '@sbtltv/core';
import { addPage, letterAt, nextNeed, PAGE, rowAt, trimRun, type Need, type Run } from './pages';

export interface LibraryView { total: number; letters: VodLetterCount[]; run: Run | null; error: string | null; timings: { what: string; ms: number }[] }
type Query = (body: DataRequestBody) => Promise<unknown>;

export class LibraryData {
  private total = 0; private letters: VodLetterCount[] = []; private run: Run | null = null; private error: string | null = null;
  private timings: { what: string; ms: number }[] = [];
  private focusAt = 0; private busy = false; private closed = false; private again = false;
  private lettersWanted = false;
  private refreshWaiters: ((at: number | null) => void)[] = [];

  constructor(private readonly query: Query, private readonly kind: VodKind, private readonly sourceIds: string[],
    private readonly onChange: (v: LibraryView) => void, private readonly now: () => number = Date.now) {}

  view(): LibraryView { return { total: this.total, letters: this.letters, run: this.run, error: this.error, timings: this.timings }; }
  close(): void { this.closed = true; for (const w of this.refreshWaiters.splice(0)) w(null); }

  async open(): Promise<void> { this.lettersWanted = true; this.pump(); }

  focus(index: number): void {
    this.focusAt = index;
    if (this.run) this.run = trimRun(this.run, index);
    this.pump();
  }

  /** Ask again for what failed (the data worker is ready again): letters if they never loaded, then pages. */
  retry(): void { this.pump(); }

  /**
   * A sync changed the table: new letters, then the rows around the focused title, kept on screen until the new ones
   * arrive. Resolves to the focus's new index (the same title if it still exists), or null if nothing was loaded.
   * Calls while one is waiting share it. The new index is estimated from the title's offset in its letter (from the
   * end for # titles after Z): off by the titles a sync added or removed before it in that letter.
   */
  refresh(): Promise<number | null> {
    return new Promise((resolve) => { this.refreshWaiters.push(resolve); this.pump(); });
  }

  private emit() { if (!this.closed) this.onChange(this.view()); }
  private time(what: string, t0: number) { this.timings.push({ what, ms: Math.round(this.now() - t0) }); if (this.timings.length > 200) this.timings.shift(); }
  private ask<T>(body: DataRequestBody): Promise<T> { return this.query(body) as Promise<T>; }

  // One loader: a refresh first, then letters if they are missing, then the page the window needs. A pump asked for
  // while it runs (the focus moved) makes it look again before it stops.
  private pump() {
    this.again = true;
    if (this.busy || this.closed) return;
    void (async () => {
      while (this.again && !this.closed) { this.again = false; while (!this.closed && (await this.step())); }
    })();
  }
  private async step(): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    try {
      if (this.refreshWaiters.length) {
        const waiters = this.refreshWaiters.splice(0);
        const at = await this.doRefresh();
        for (const w of waiters) w(at);
        return true;
      }
      if (this.lettersWanted) return await this.loadLetters();
      return await this.loadPage();
    } finally { this.busy = false; this.emit(); }
  }

  private async loadLetters(): Promise<boolean> {
    const t0 = this.now();
    try {
      const l = await this.ask<VodLetters>({ type: 'vodLetters', kind: this.kind, by: { kind: 'all' }, sourceIds: this.sourceIds });
      this.total = l.total; this.letters = l.letters; this.error = null; this.lettersWanted = false;
      this.focusAt = Math.min(this.focusAt, Math.max(0, this.total - 1));
      return true;
    } catch (e) { this.error = (e as Error).message; return false; }
    finally { this.time('letters', t0); }
  }

  private async loadPage(): Promise<boolean> {
    const need: Need = nextNeed(this.run, Math.min(this.focusAt, Math.max(0, this.total - 1)), this.total, this.letters);
    if (!need || this.total === 0) return false;
    const t0 = this.now();
    try {
      const rows = await this.ask<VodPageRow[]>({ type: 'vodPage', kind: this.kind, by: { kind: 'all' }, sourceIds: this.sourceIds, at: need.at });
      this.run = trimRun(addPage(this.run, need, rows), this.focusAt);
      this.error = null;
      this.time(need.at.kind === 'letter' ? `letter ${need.at.letter}` : need.at.kind, t0);
      return true;
    } catch (e) { this.error = (e as Error).message; return false; }
  }

  private async doRefresh(): Promise<number | null> {
    const focused = rowAt(this.run, this.focusAt);
    const oldLetters = this.letters; const oldTotal = this.total; const oldFocus = this.focusAt;
    this.lettersWanted = true;
    if (!(await this.loadLetters())) return null;
    if (this.total === 0) { this.run = null; this.focusAt = 0; return null; }
    const clamp = (i: number) => Math.max(0, Math.min(this.total - 1, i));
    // Where the focused title should be now: the same offset in its letter (from the end after Z).
    const last = oldLetters.filter((l) => l.letter !== '#').at(-1);
    const letter = letterAt(oldFocus, oldLetters);
    let estimate: number;
    if (letter === '#' && last && oldFocus >= last.start + last.count) estimate = this.total - (oldTotal - oldFocus);
    else {
      const was = letter === '#' ? 0 : oldLetters.find((l) => l.letter === letter)?.start;
      const now = letter === '#' ? 0 : this.letters.find((l) => l.letter === letter)?.start;
      estimate = was === undefined || now === undefined ? oldFocus : now + (oldFocus - was);
    }
    estimate = clamp(estimate);
    if (!focused) { this.run = null; this.focusAt = estimate; return estimate; }
    // The page from the focused title on (id '' also takes titles of the same name before it), anchored so it lands
    // on the estimate; the old rows stay on screen until it arrives.
    const t0 = this.now();
    try {
      const rows = await this.ask<VodPageRow[]>({ type: 'vodPage', kind: this.kind, by: { kind: 'all' }, sourceIds: this.sourceIds, at: { kind: 'after', key: { name: focused.name, id: '' } } });
      this.time('refresh', t0);
      const k = rows.findIndex((r) => r.id === focused.id);
      const start = clamp(estimate - Math.max(0, k));
      this.run = rows.length ? { start, rows, atStart: start === 0, atEnd: rows.length < PAGE } : null;
      this.focusAt = k >= 0 ? start + k : estimate;
      this.error = null;
      return this.focusAt;
    } catch (e) { this.error = (e as Error).message; this.focusAt = estimate; return null; }
  }
}
export { rowAt };
