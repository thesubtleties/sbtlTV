// The spec's Finish line (thoughts/shared/specs/2026-11-28-tv-data-worker-design.md) judged from one stick run.
// A measured target passes only on a run that can prove it: every sync stage ok, the app in front the whole time,
// and (for the sync time) a cold start with the prebuilt titles really downloaded. Values compare unrounded.

export interface StageFacts { stage: string; kind: 'sync' | 'episodes'; ok: boolean; longestFreezeMs: number; peakPssKb: number | null }
export type Prebuilt = 'installed' | 'current' | 'unavailable' | 'unknown';
export interface AppStateChange { at: string; state: string }
export interface RunFacts {
  cold: boolean;   // no data file and no titles file before the run
  prebuilt: Prebuilt;
  interrupted: boolean;   // the app left the front during the run
  syncWallMs: number | null;   // init sent -> last sync stage done
  stages: StageFacts[];
  wholeRunFreezeMs: number;   // every frame gap of the run, query replies included
  idleWorkersUp: { peakPssKb: number | null; valid: boolean; why?: string };
  search: { ms: number; ok: boolean; rows: number } | null;
}
export interface TargetResult { measure: string; value: number | null; target: number | null; unit: 'ms' | 's' | 'MB' | ''; pass: boolean | null; note?: string }

const one = (v: number) => Math.round(v * 10) / 10;

// Android reports `active` once as the run starts; only another state (background, inactive) means the app left
// the front.
export const leftTheFront = (changes: AppStateChange[]): boolean => changes.some((c) => c.state !== 'active');

// Which prebuilt outcome a sync log line reports (tmdb-prebuilt.ts / tmdb-store.ts wording), or null.
export function prebuiltOutcome(line: string): Prebuilt | null {
  if (/installed prebuilt titles/.test(line)) return 'installed';
  if (/prebuilt titles unavailable/.test(line)) return 'unavailable';
  if (/using cached (movie|series) titles/.test(line)) return 'current';
  return null;
}

// A measured row: passes with a value, within the target, and nothing in `why`.
function judged(measure: string, value: number | null, target: number, unit: TargetResult['unit'], why: string[]): TargetResult {
  const reasons = value === null ? [...why, 'no value'] : why;
  return { measure, value: value === null ? null : one(value), target, unit, pass: reasons.length === 0 && value !== null && value <= target, ...(reasons.length ? { note: reasons.join('; ') } : {}) };
}
const informational = (measure: string, value: number | null, unit: TargetResult['unit'], note?: string): TargetResult =>
  ({ measure, value, target: null, unit, pass: null, ...(note ? { note } : {}) });

export function finishLineTargets(f: RunFacts): TargetResult[] {
  const syncs = f.stages.filter((s) => s.kind === 'sync');
  const left = f.interrupted ? ['the app left the front during the run'] : [];
  const run = [
    ...(syncs.length === 0 ? ['no sync stages'] : []),
    ...syncs.filter((s) => !s.ok).map((s) => `failed: ${s.stage}`),
    ...left,
  ];
  const cold = [...(f.cold ? [] : ['not cold: data or titles file was present']), ...(f.prebuilt === 'installed' ? [] : [`prebuilt titles ${f.prebuilt}`])];
  const peaks = syncs.map((s) => s.peakPssKb);
  const peakMb = peaks.length && peaks.every((p) => p !== null) ? Math.max(...(peaks as number[])) / 1024 : null;
  const idleMb = f.idleWorkersUp.peakPssKb === null ? null : f.idleWorkersUp.peakPssKb / 1024;
  const s = f.search;
  return [
    judged('first sync, all sources', f.syncWallMs === null ? null : f.syncWallMs / 1000, 180, 's', [...run, ...cold]),
    judged('longest UI freeze during syncs', syncs.length ? Math.max(...syncs.map((x) => x.longestFreezeMs)) : null, 300, 'ms', run),
    informational('longest UI freeze, whole run (query replies included)', f.wholeRunFreezeMs, 'ms'),
    judged('first-sync peak memory (Pss + SwapPss)', peakMb, 220, 'MB', run),
    judged('idle memory, job workers up (10 s peak)', idleMb, 120, 'MB', [...left, ...(f.idleWorkersUp.valid ? [] : [f.idleWorkersUp.why ?? 'job workers not up'])]),
    judged('guide search "news"', s ? s.ms : null, 300, 'ms', !s ? ['not run'] : !s.ok ? ['failed'] : s.rows === 0 ? ['no rows'] : []),
    informational('counts identical to a same-time desktop run', null, '', 'manual: compare stages[].counts with the desktop harness'),
  ];
}
