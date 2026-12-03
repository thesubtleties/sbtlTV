import { describe, expect, it } from 'vitest';
import { finishLineTargets, leftTheFront, prebuiltOutcome, type RunFacts } from './targets';

const MB = 1024;
const good = (): RunFacts => ({
  cold: true, prebuilt: 'installed', interrupted: false, syncWallMs: 170_000,
  stages: [
    { stage: 'channels+guide', kind: 'sync', ok: true, longestFreezeMs: 60, peakPssKb: 150 * MB },
    { stage: 'vod+tmdb', kind: 'sync', ok: true, longestFreezeMs: 40, peakPssKb: 200 * MB },
    { stage: 'episodes', kind: 'episodes', ok: true, longestFreezeMs: 900, peakPssKb: 230 * MB },
  ],
  wholeRunFreezeMs: 668,
  idleWorkersUp: { peakPssKb: 110 * MB, valid: true },
  search: { ms: 250, ok: true, rows: 12 },
});
const by = (f: RunFacts, prefix: string) => finishLineTargets(f).find((t) => t.measure.startsWith(prefix))!;

describe('finish-line targets', () => {
  it('a good run passes every measured target; whole-run freeze and desktop counts are not pass/fail', () => {
    const t = finishLineTargets(good());
    const informational = ['longest UI freeze, whole run', 'counts identical'];
    for (const x of t) expect([x.measure, x.pass]).toEqual([x.measure, informational.some((m) => x.measure.startsWith(m)) ? null : true]);
    expect(by(good(), 'first sync').value).toBe(170);
    expect(by(good(), 'longest UI freeze during syncs').value).toBe(60);   // the episodes stage is not a sync
    expect(by(good(), 'first-sync peak memory').value).toBe(200);
    expect(by(good(), 'longest UI freeze, whole run')).toMatchObject({ value: 668, pass: null });
    expect(by(good(), 'counts')).toMatchObject({ pass: null });
  });

  it('a failed sync stage fails the sync, freeze and memory targets', () => {
    const f = good(); f.stages[1].ok = false;
    for (const m of ['first sync', 'longest UI freeze during syncs', 'first-sync peak memory']) expect(by(f, m).pass).toBe(false);
  });

  it('no sync stages (no sources) fails, never an empty pass', () => {
    const f = good(); f.stages = []; f.syncWallMs = null;
    for (const m of ['first sync', 'longest UI freeze during syncs', 'first-sync peak memory']) expect(by(f, m).pass).toBe(false);
  });

  it('the sync time only passes cold with the prebuilt really downloaded', () => {
    const warm = good(); warm.cold = false;
    expect(by(warm, 'first sync').pass).toBe(false);
    for (const p of ['current', 'unavailable', 'unknown'] as const) { const f = good(); f.prebuilt = p; expect(by(f, 'first sync').pass).toBe(false); }
  });

  it('an interrupted run (the app left the front) fails the measured targets', () => {
    const f = good(); f.interrupted = true;
    for (const m of ['first sync', 'longest UI freeze during syncs', 'first-sync peak memory', 'idle memory']) expect(by(f, m).pass).toBe(false);
  });

  it('idle only passes when the job workers really were up for the whole window', () => {
    const f = good(); f.idleWorkersUp = { peakPssKb: 100 * MB, valid: false, why: 'sync worker not up at the end' };
    expect(by(f, 'idle memory')).toMatchObject({ pass: false });
    expect(by(f, 'idle memory').note).toContain('sync worker not up');
  });

  it('values compare before rounding: 220.4 MB and 180.4 s fail', () => {
    const f = good(); f.stages[1].peakPssKb = 220.4 * MB; f.syncWallMs = 180_400;
    expect(by(f, 'first-sync peak memory')).toMatchObject({ value: 220.4, pass: false });
    expect(by(f, 'first sync')).toMatchObject({ value: 180.4, pass: false });
  });

  it('a missing memory reading fails, with a note', () => {
    const f = good(); f.stages[0].peakPssKb = null;
    expect(by(f, 'first-sync peak memory')).toMatchObject({ value: null, pass: false, note: 'no value' });
    const idle = good(); idle.idleWorkersUp = { peakPssKb: null, valid: true };
    expect(by(idle, 'idle memory')).toMatchObject({ value: null, pass: false, note: 'no value' });
  });

  it('search passes only with rows, in time', () => {
    const f = good(); f.search = { ms: 100, ok: true, rows: 0 };
    expect(by(f, 'guide search').pass).toBe(false);
    f.search = null; expect(by(f, 'guide search').pass).toBe(false);
    f.search = { ms: 100, ok: false, rows: 5 }; expect(by(f, 'guide search')).toMatchObject({ pass: false, note: 'failed' });
    f.search = { ms: 1840, ok: true, rows: 293 }; expect(by(f, 'guide search')).toMatchObject({ value: 1840, pass: false });
  });
});

describe('app state during the run', () => {
  it('only a state other than active counts as leaving the front (Android reports active once at start)', () => {
    const at = '2026-12-03T05:49:34.872Z';
    expect(leftTheFront([{ at, state: 'active' }])).toBe(false);
    expect(leftTheFront([])).toBe(false);
    expect(leftTheFront([{ at, state: 'background' }, { at, state: 'active' }])).toBe(true);
    expect(leftTheFront([{ at, state: 'inactive' }])).toBe(true);
  });
});

describe('prebuilt outcome from the sync log', () => {
  it('reads the lines tmdb-prebuilt and sync-vod write', () => {
    expect(prebuiltOutcome('TMDB match: installed prebuilt titles from 2026-12-02 (1256587 movies, 200236 series)')).toBe('installed');
    expect(prebuiltOutcome('TMDB match: prebuilt titles unavailable: getaddrinfo ENOTFOUND github.com')).toBe('unavailable');
    expect(prebuiltOutcome('TMDB match: using cached movie titles from 2026-12-02')).toBe('current');
    expect(prebuiltOutcome('Got 9999 channels')).toBeNull();
  });
});
