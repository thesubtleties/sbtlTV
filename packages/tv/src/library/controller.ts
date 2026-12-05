// The library's data (spec section 2): vodLetters once per open/refresh, vodPage around the focus through the data
// client, one request in flight. Rows live in one Run (pages.ts); the view is pushed to onChange after each change.
import type { DataRequestBody, VodKind, VodLetterCount, VodLetters, VodPageRow } from '@sbtltv/core';
import { addPage, nextNeed, rowAt, trimRun, type Need, type Run } from './pages';

export interface LibraryView { total: number; letters: VodLetterCount[]; run: Run | null; error: string | null; timings: { what: string; ms: number }[] }
type Query = (body: DataRequestBody) => Promise<unknown>;

export class LibraryData {
  private total = 0; private letters: VodLetterCount[] = []; private run: Run | null = null; private error: string | null = null;
  private timings: { what: string; ms: number }[] = [];
  private focusAt = 0; private busy = false; private closed = false;

  constructor(private readonly query: Query, private readonly kind: VodKind, private readonly sourceIds: string[],
    private readonly onChange: (v: LibraryView) => void, private readonly now: () => number = Date.now) {}

  view(): LibraryView { return { total: this.total, letters: this.letters, run: this.run, error: this.error, timings: this.timings }; }
  close(): void { this.closed = true; }

  async open(): Promise<void> { await this.loadLetters(); this.pump(); }

  focus(index: number): void {
    this.focusAt = index;
    if (this.run) this.run = trimRun(this.run, index);
    this.pump();
  }

  /** A sync changed the table: new letters and the focused letter's page; the focused title's new index, if loaded. */
  async refresh(focusId: string | null): Promise<number | null> {
    await this.loadLetters();
    this.run = null;
    await this.pumpOnce();
    const run = this.view().run;   // via view(): TS keeps this.run narrowed to null across the await
    const found = run ? run.rows.findIndex((r) => r.id === focusId) : -1;
    const at = run && found >= 0 ? run.start + found : null;
    if (at !== null) this.focusAt = at;
    this.pump();
    return at;
  }

  private emit() { if (!this.closed) this.onChange(this.view()); }
  private time(what: string, t0: number) { this.timings.push({ what, ms: Math.round(this.now() - t0) }); if (this.timings.length > 200) this.timings.shift(); }

  private async loadLetters() {
    const t0 = this.now();
    try {
      const l = (await this.query({ type: 'vodLetters', kind: this.kind, by: { kind: 'all' }, sourceIds: this.sourceIds })) as VodLetters;
      this.total = l.total; this.letters = l.letters; this.error = null;
    } catch (e) { this.error = (e as Error).message; }
    this.time('letters', t0); this.emit();
  }

  // Asks for what the window needs until nothing is (or a request fails); never two requests at once.
  private pump() {
    if (this.busy || this.closed) return;
    void (async () => { while (!this.closed && (await this.pumpOnce())); })();
  }
  private async pumpOnce(): Promise<boolean> {
    if (this.busy) return false;
    const need: Need = nextNeed(this.run, Math.min(this.focusAt, Math.max(0, this.total - 1)), this.total, this.letters);
    if (!need || this.total === 0) return false;
    this.busy = true;
    const t0 = this.now();
    try {
      const rows = (await this.query({ type: 'vodPage', kind: this.kind, by: { kind: 'all' }, sourceIds: this.sourceIds, at: need.at })) as VodPageRow[];
      this.run = trimRun(addPage(this.run, need, rows), this.focusAt);
      this.error = null;
      this.time(need.at.kind === 'letter' ? `letter ${need.at.letter}` : need.at.kind, t0);
      return true;
    } catch (e) {
      this.error = (e as Error).message;
      return false;
    } finally { this.busy = false; this.emit(); }
  }
}
export { rowAt };
