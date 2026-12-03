import { Platform as RNPlatform } from 'react-native';
import type { DataSettings, Source } from '@sbtltv/core';
import type { SyncJob } from '@sbtltv/data';
import { native as SbtlNative } from '../native/sbtl-native';
import type { DataClient } from '../client/data-client';
import type { TvControlReply } from '../worker/protocol';
import { readTestLogins, sendToTestComputer } from './handoff';
import { startMeasure, type Measured } from './measure';

export interface StageResult extends Measured { stage: string; ms: number; counts: Record<string, number>; diskMb: Record<string, number> }
export interface QueryResult { query: string; ms: number; rows: number; ok: boolean; error?: string; longestFreezeMs: number; peakPssMb: number }
export interface TargetResult { measure: string; value: number; target: number; unit: 'ms' | 's' | 'MB'; pass: boolean }

const docs = () => SbtlNative.dirs().document;
const mb = (b: number) => Math.round((b / 1048576) * 10) / 10;
const settings: DataSettings = { epgRefreshHours: 6, vodRefreshHours: 24, allowLanSources: false, debugLoggingEnabled: true };
const STAGE_TIMEOUT_MS = 30 * 60_000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
// A job worker closes after 3 idle minutes (coordinator SYNC_IDLE_MS): wait past it for the data-worker-only idle.
const AFTER_IDLE_CLOSE_MS = 200_000;
const IDLE_WINDOW_MS = 10_000;

// The next control reply that matches, or a rejection after `ms`.
function nextControl<R extends TvControlReply>(client: DataClient, match: (r: TvControlReply) => r is R, ms: number): Promise<R> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { off(); reject(new Error('no answer from the data worker')); }, ms);
    const off = client.onControl((r) => {
      if (match(r)) { clearTimeout(timer); off(); resolve(r); return; }
      // The data worker died: fail now (retryable: the debug screen starts a new one on the next press).
      if (r.type === 'fatal') { clearTimeout(timer); off(); reject(Object.assign(new Error(r.error), { retryable: true })); }
    });
  });
}

// One init per client: the data worker ignores a second one.
const started = new WeakMap<DataClient, Promise<Source[]>>();
function ensureInit(client: DataClient): Promise<Source[]> {
  let p = started.get(client);
  if (!p) {
    p = (async () => {
      const sources = await readTestLogins();
      const ready = nextControl(client, (r): r is Extract<TvControlReply, { type: 'ready' }> => r.type === 'ready', 60_000);
      client.control({ type: 'init', sources, settings, appVersion: '0.0.1' });
      await ready;
      return sources;
    })();
    started.set(client, p);
    p.catch(() => started.delete(client));
  }
  return p;
}

// The stick test as a client of the data worker: the sync stages in desktop order, then the TV's real queries;
// results to stick-results.json. The UI thread only waits, so the frame gaps measured here are the real UI freeze.
export async function runStickTest(client: DataClient, status: (s: string) => void): Promise<void> {
  // Before the data worker opens (or creates) the data file: an install over an earlier build must find its data here.
  const dataFile = `${docs()}/sbtltv-data.sqlite`;
  const present = SbtlNative.exists(dataFile);
  const logs: string[] = [];
  const log = (c: string, m: string) => { logs.push(`${new Date().toISOString()} [${c}] ${m}`); if (logs.length > 20000) logs.shift(); };
  log('stick', `data file present before sync: ${present} (${docs()})`);
  const offLog = client.onControl((r) => {
    if (r.type === 'log') log(r.category, r.message);
    else if (r.type === 'sync') { log('progress', JSON.stringify(r.progress)); status(`${r.progress.stage} ${r.progress.state}${r.progress.message ? ': ' + r.progress.message : ''}`); }
    else if (r.type === 'reset' || r.type === 'fatal') log('data', JSON.stringify(r));
  });
  // Results go to the private documents and to the test computer (no secrets in them).
  const write = async (name: string, text: string) => { SbtlNative.writeText(`${docs()}/${name}`, text); await sendToTestComputer(name, text); };
  try {
    const idle = SbtlNative.memoryInfo();   // UI only: no worker yet
    const sources = await ensureInit(client);
    let tag = 1;
    const counts = async () => {
      const t = tag++;
      const reply = nextControl(client, (r): r is Extract<TvControlReply, { type: 'debug-counts' }> => r.type === 'debug-counts' && r.tag === t, 60_000);
      client.control({ type: 'debug-counts', tag: t });
      return (await reply).counts;
    };
    const size = (p: string) => (SbtlNative.exists(p) ? SbtlNative.size(p) : 0);
    const disk = () => ({ data: mb(size(dataFile) + size(`${dataFile}-wal`)), tmdb: mb(size(`${docs()}/tmdb-titles.sqlite`)), free: mb(SbtlNative.memoryInfo().freeDiskBytes) });
    const stages: StageResult[] = [];
    const stage = async (name: string, job: SyncJob) => {
      status(`running ${name}...`); const stop = startMeasure(name); const t0 = Date.now(); const t = tag++;
      const done = nextControl(client, (r): r is Extract<TvControlReply, { type: 'debug-job-done' }> => r.type === 'debug-job-done' && r.tag === t, STAGE_TIMEOUT_MS);
      // manual, as a Sync press: a job parked by earlier crashes runs again (and is reported parked at start).
      client.control({ type: 'debug-job', job, tag: t, manual: true });
      await done;
      const m = stop(); stages.push({ stage: name, ms: Date.now() - t0, ...m, counts: await counts(), diskMb: disk() });
      log('stick', `stage ${name}: ${JSON.stringify(stages[stages.length - 1])}`);
    };
    for (const s of sources) {
      await stage(`channels+guide ${s.id.slice(0, 8)}`, { kind: 'channels', sourceId: s.id });
      if (s.type === 'xtream') await stage(`vod+tmdb ${s.id.slice(0, 8)}`, { kind: 'vod', sourceId: s.id });
    }
    const queries: QueryResult[] = [];
    const q = async (name: string, body: Record<string, unknown>) => {
      const stop = startMeasure(`query ${name}`); const t0 = Date.now();
      let data: unknown; let error: string | undefined;
      try { data = await client.query(body as never); } catch (e) { error = (e as Error).message; }
      const m = stop();
      const rows = Array.isArray(data) ? data.length : data && typeof data === 'object' ? Object.values(data as object).reduce((n: number, v) => n + (Array.isArray(v) ? v.length : 0), 0) : typeof data === 'number' ? data : 0;
      queries.push({ query: name, ms: Date.now() - t0, rows, ok: error === undefined, error, longestFreezeMs: m.longestFreezeMs, peakPssMb: m.peakPssMb });
      return data;
    };
    const sourceIds = sources.map((s) => s.id);
    const cats = ((await q('categories', { type: 'categories', sourceIds })) as { category_id: string }[] | undefined) ?? [];
    const chans = ((await q('channels of the first category', { type: 'channels', categoryId: cats[0]?.category_id ?? null, sourceIds, sort: 'number' })) as { stream_id: string }[] | undefined) ?? [];
    const now = Date.now();
    await q('guide window: 50 channels x 6 h', { type: 'programsInRange', streamIds: chans.slice(0, 50).map((c) => c.stream_id), windowStartMs: now, windowEndMs: now + 6 * 3600_000 });
    await q('guide search "news"', { type: 'guideSearch', query: 'news', sourceIds, nowMs: now, hideAdult: true });
    const vcats = ((await q('movie categories', { type: 'vodCategories', kind: 'movie', sourceIds })) as { category_id: string }[] | undefined) ?? [];
    await q('movies of the first category', { type: 'movies', by: { kind: 'categories', categoryIds: vcats.slice(0, 1).map((c) => c.category_id) }, sourceIds, limit: 200 });
    const series = ((await q('series (all, 50)', { type: 'series', by: { kind: 'all' }, sourceIds, limit: 50 })) as { series_id: string }[] | undefined) ?? [];
    if (series[0]) {
      await stage('episodes (first series)', { kind: 'episodes', sourceId: sourceIds[0], seriesId: series[0].series_id });
      await q('episodes of the first series', { type: 'episodes', seriesIds: [series[0].series_id] });
    }
    // Idle: the peak of a quiet 10 s window, first with the job workers still up (the spec's "both workers up"
    // target), then after they closed (data worker only).
    const idleWindow = async (name: string, waitMs: number) => {
      status(`idle: ${name} (waiting ${Math.round(waitMs / 1000)} s)`); await sleep(waitMs);
      const stop = startMeasure(name); await sleep(IDLE_WINDOW_MS); const m = stop();
      log('stick', `idle ${name}: ${JSON.stringify(m)}`);
      return { peakPssMb: m.peakPssMb, lastPssMb: m.lastPssMb, peakRssMb: m.peakRssMb, samples: m.memSamples };
    };
    const idleWorkersUp = await idleWindow('job workers up', 5_000);
    const idleWorkersClosed = await idleWindow('job workers closed', AFTER_IDLE_CLOSE_MS);
    const syncs = stages.filter((x) => !x.stage.startsWith('episodes'));
    const target = (measure: string, value: number, limit: number, unit: TargetResult['unit']): TargetResult => ({ measure, value, target: limit, unit, pass: value >= 0 && value <= limit });
    const search = queries.find((x) => x.query.startsWith('guide search'));
    const targets = [
      target(`first sync, all sources${present ? ' (NOT cold: data file was present)' : ''}`, Math.round(syncs.reduce((n, x) => n + x.ms, 0) / 1000), 180, 's'),
      target('longest UI freeze during syncs', Math.max(0, ...syncs.map((x) => x.longestFreezeMs)), 300, 'ms'),
      target('first-sync peak memory (PSS)', Math.max(-1, ...syncs.map((x) => x.peakPssMb)), 220, 'MB'),
      target('idle memory, job workers up (10 s peak)', idleWorkersUp.peakPssMb, 120, 'MB'),
      target('guide search "news"', search?.ok ? search.ms : -1, 300, 'ms'),
    ];
    log('stick', `targets ${JSON.stringify(targets)}`);
    const results = {
      device: { ...(RNPlatform.constants as object), idleBeforeInitPssMb: Math.round(idle.pssKb / 1024) },
      cold: !present, targets, idle: { workersUp: idleWorkersUp, workersClosed: idleWorkersClosed },
      stages, queries,
      gaps: ['TV log keeps provider hostnames in error text (desktop labels them in main): label before any log sharing'],
    };
    await write('stick-results.json', JSON.stringify(results, null, 2));
    await write('stick-log.txt', logs.join('\n'));
    console.log('RESULTS written ' + JSON.stringify({ targets: targets.map((x) => [x.measure, x.value, x.pass]), stages: stages.map((s) => [s.stage, s.ms, s.peakPssMb, s.longestFreezeMs]), counts: stages.at(-1)?.counts, queries: queries.map((x) => [x.query, x.ms, x.rows, x.ok]) }));
    status('done: results written');
  } finally { offLog(); }
}
