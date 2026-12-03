import { native as SbtlNative } from '../native/sbtl-native';

export const mbFromKb = (kb: number | null) => (kb === null ? null : Math.round(kb / 1024));

// Memory figures: Pss + SwapPss (the stick swaps to zram); MB rounded for reading, kB for comparing; null = no reading.
export interface Measured {
  peakPssMb: number | null; peakPssKb: number | null; peakRamPssMb: number | null; peakSwapPssMb: number | null;
  peakRssMb: number | null; lastPssMb: number | null; memSamples: number; maxMemReadMs: number | null; longestFreezeMs: number;
}

// The longest gap between animation frames (= how long the UI's JS thread was blocked) until stop(). stop() also
// counts the time since the last frame: a reply decoded on this thread right before stop() blocks it without a
// frame in between, and would otherwise never show.
export function startFrameGaps(): () => number {
  let longest = 0; let last = performance.now(); let raf = 0; let live = true;
  const frame = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; if (live) raf = requestAnimationFrame(frame); };
  raf = requestAnimationFrame(frame);
  return () => { if (live) { live = false; longest = Math.max(longest, performance.now() - last); cancelAnimationFrame(raf); } return Math.round(longest); };
}

// Memory: the process (UI + both workers), sampled every 100 ms on a native thread (MemorySampler.kt), so a blocked
// UI thread cannot hide a peak. Plus the frame gaps. One measure at a time (the native sampler holds one stage):
// callers stop it in a finally.
export function startMeasure(stage: string): () => Measured {
  SbtlNative.memoryStageBegin(stage);
  const gaps = startFrameGaps();
  let done: Measured | null = null;
  return () => {
    if (done) return done;
    const longestFreezeMs = gaps();
    const m = SbtlNative.memoryStageEnd();
    done = {
      peakPssMb: mbFromKb(m.peakPssKb), peakPssKb: m.peakPssKb, peakRamPssMb: mbFromKb(m.peakRamPssKb), peakSwapPssMb: mbFromKb(m.peakSwapPssKb),
      peakRssMb: mbFromKb(m.peakRssKb), lastPssMb: mbFromKb(m.lastPssKb), memSamples: m.samples,
      maxMemReadMs: m.maxReadUs === null ? null : Math.round(m.maxReadUs / 100) / 10, longestFreezeMs,
    };
    return done;
  };
}
