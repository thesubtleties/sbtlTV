import { native as SbtlNative } from '../native/sbtl-native';

const mb = (kb: number) => (kb < 0 ? -1 : Math.round(kb / 1024));

export interface Measured { peakPssMb: number; peakRssMb: number; lastPssMb: number; memSamples: number; longestFreezeMs: number }

// Memory: the process (UI + both workers), sampled every 100 ms on a native thread (MemorySampler.kt), so a blocked
// UI thread cannot hide a peak. Freeze: the longest gap between animation frames (= how long the UI's JS thread was
// blocked); that one has to be measured here. One measure at a time (the native sampler holds one stage).
export function startMeasure(stage: string): () => Measured {
  SbtlNative.memoryStageBegin(stage);
  let longest = 0; let last = performance.now(); let raf = 0; let live = true;
  const frame = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; if (live) raf = requestAnimationFrame(frame); };
  raf = requestAnimationFrame(frame);
  // stop() also counts the time since the last frame: a reply decoded on this thread right before stop() blocks it
  // without a frame in between, and would otherwise never show.
  return () => {
    live = false; longest = Math.max(longest, performance.now() - last); cancelAnimationFrame(raf);
    const m = SbtlNative.memoryStageEnd();
    return { peakPssMb: mb(m.peakPssKb), peakRssMb: mb(m.peakRssKb), lastPssMb: mb(m.lastPssKb), memSamples: m.samples, longestFreezeMs: Math.round(longest) };
  };
}
