// Frame gaps (UI JS thread) and remote press -> the next JS frame, for the stick measure. Off-screen, cheap per key.
import type { RemotePress } from './keys';
declare const performance: { now(): number };
const pct = (a: number[], p: number) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] : 0);
export class LibraryPerf {
  private gaps: number[] = []; private lat: number[] = []; private pending: number | null = null; private offset: number | null = null;
  private last = 0; private raf = 0; private live = true; keys = 0;
  start() { const tick = (t: number) => { if (!this.live) return; if (this.last) { this.gaps.push(t - this.last); if (this.gaps.length > 3000) this.gaps.shift(); } this.last = t;
    if (this.pending !== null) { this.lat.push(performance.now() - this.pending); if (this.lat.length > 1000) this.lat.shift(); this.pending = null; } this.raf = requestAnimationFrame(tick); };
    this.raf = requestAnimationFrame(tick); }
  stop() { this.live = false; cancelAnimationFrame(this.raf); }
  key(p: RemotePress) { this.keys++; if (p.now <= 0) return; const o = performance.now() - p.now; this.offset = this.offset === null ? o : Math.min(this.offset, o); if (this.pending === null) this.pending = p.at + this.offset; }
  read() { return { keys: this.keys, frames: this.gaps.length, slowFrames: this.gaps.filter((g) => g > 34).length, worstFrameMs: Math.round(Math.max(0, ...this.gaps)), keyToFrameP50: Math.round(pct(this.lat, 0.5)), keyToFrameP95: Math.round(pct(this.lat, 0.95)) }; }
}
