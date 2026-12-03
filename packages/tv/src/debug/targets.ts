// The spec's Finish line (thoughts/shared/specs/2026-11-28-tv-data-worker-design.md) judged from one stick run.
// A measured target passes only on a run that can prove it: every sync stage ok, the app in front the whole time,
// and (for the sync time) a cold start with the prebuilt titles really downloaded. Values compare unrounded.

export interface StageFacts { stage: string; kind: 'sync' | 'episodes'; ok: boolean; longestFreezeMs: number; peakPssKb: number }
export interface RunFacts {
  cold: boolean;   // no data file and no titles file before the run
  prebuilt: 'installed' | 'current' | 'unavailable' | 'unknown';
  interrupted: boolean;   // the app left the front during the run
  syncWallMs: number | null;   // init sent -> last sync stage done
  stages: StageFacts[];
  wholeRunFreezeMs: number;   // every frame gap of the run, query replies included
  idleWorkersUp: { peakPssKb: number; valid: boolean; why?: string };
  search: { ms: number; ok: boolean; rows: number } | null;
}
export interface TargetResult { measure: string; value: number | null; target: number | null; unit: 'ms' | 's' | 'MB' | ''; pass: boolean | null; note?: string }

const one = (v: number) => Math.round(v * 10) / 10;

// AppState changes seen during the run ("<iso time> <state>"). Android reports `active` once as the run starts;
// only another state (background, inactive) means the app left the front.
export const leftTheFront = (states: string[]): boolean => states.some((s) => !s.endsWith(' active'));

export function finishLineTargets(f: RunFacts): TargetResult[] {
  const syncs = f.stages.filter((s) => s.kind === 'sync');
  const failed = syncs.filter((s) => !s.ok).map((s) => s.stage);
  const why: string[] = [];
  if (syncs.length === 0) why.push('no sync stages');
  if (failed.length) why.push(`failed: ${failed.join(', ')}`);
  if (f.interrupted) why.push('the app left the front during the run');
  const runOk = why.length === 0;
  const result = (measure: string, value: number | null, target: number | null, unit: TargetResult['unit'], pass: boolean | null, notes: string[] = []): TargetResult =>
    ({ measure, value: value === null ? null : one(value), target, unit, pass, ...(notes.length ? { note: notes.join('; ') } : {}) });

  const syncS = f.syncWallMs === null ? null : f.syncWallMs / 1000;
  const coldWhy = [...why, ...(f.cold ? [] : ['not cold: data or titles file was present']), ...(f.prebuilt === 'installed' ? [] : [`prebuilt titles ${f.prebuilt}`])];
  const freeze = syncs.length ? Math.max(...syncs.map((s) => s.longestFreezeMs)) : null;
  const peaks = syncs.map((s) => s.peakPssKb);
  const peakMb = peaks.length ? Math.max(...peaks) / 1024 : null;
  const peakWhy = peaks.some((p) => p < 0) ? [...why, 'a stage has no memory reading'] : why;
  const idleMb = f.idleWorkersUp.peakPssKb < 0 ? null : f.idleWorkersUp.peakPssKb / 1024;
  const idleWhy = [...(f.interrupted ? ['the app left the front during the run'] : []), ...(f.idleWorkersUp.valid ? [] : [f.idleWorkersUp.why ?? 'job workers not up']), ...(idleMb === null ? ['no memory reading'] : [])];
  const s = f.search;
  const searchWhy = !s ? ['not run'] : !s.ok ? ['failed'] : s.rows === 0 ? ['no rows'] : [];

  return [
    result('first sync, all sources', syncS, 180, 's', coldWhy.length === 0 && syncS !== null && syncS <= 180, coldWhy),
    result('longest UI freeze during syncs', freeze, 300, 'ms', runOk && freeze !== null && freeze <= 300, why),
    result('longest UI freeze, whole run (query replies included; informational)', f.wholeRunFreezeMs, null, 'ms', null),
    result('first-sync peak memory (Pss + SwapPss)', peakMb, 220, 'MB', peakWhy.length === 0 && peakMb !== null && peakMb <= 220, peakWhy),
    result('idle memory, job workers up (10 s peak)', idleMb, 120, 'MB', idleWhy.length === 0 && idleMb !== null && idleMb <= 120, idleWhy),
    result('guide search "news"', s ? s.ms : null, 300, 'ms', searchWhy.length === 0 && s !== null && s.ms <= 300, searchWhy),
    result('counts identical to a same-time desktop run', null, null, '', null, ['manual: compare stages[].counts with the desktop harness']),
  ];
}
