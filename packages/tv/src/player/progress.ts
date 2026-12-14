// Desktop's watch-progress rules (packages/ui: App.tsx progress saves, hooks/useWatchProgress.ts, hooks/resumeSettle.ts).
export const TICK_MS = 15_000;
/** A resume has landed once playback is near its target (or past 20 s): before that, a save could write a slow start's 0. */
export const resumeSettled = (posS: number, targetS: number | null): boolean => targetS === null || posS >= targetS - 5 || posS >= 20;
export const isDone = (posS: number, durS: number): boolean => durS > 0 && Math.round((posS / durS) * 100) >= 90;
/** Where to start, in seconds: the saved position, unless it is done or under 10 s (then 0), as desktop. */
export const resumeFrom = (saved: { pos: number; done: boolean } | null): number => (saved && !saved.done && saved.pos >= 10 ? saved.pos : 0);
