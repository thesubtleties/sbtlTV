import { AppState, Platform as RNPlatform } from 'react-native';
import type { DataRequestBody, ReplyForBody, Source } from '@sbtltv/core';
import type { SyncJob } from '@sbtltv/data';
import { native as SbtlNative } from '../native/sbtl-native';
import type { DataClient } from '../client/data-client';
import type { TvControlReply } from '../worker/protocol';
import { TV_VERSION } from '../app-version';
import { forgetTestLogins, readTestLogins, sendToTestComputer } from './handoff';
import { getSettingsStore } from '../settings/rn-store';
import { connectStore, dataSettingsFrom } from '../settings/data-settings';
import { mbFromKb, startFrameGaps, startMeasure, type Measured } from './measure';
import { finishLineTargets, leftTheFront, prebuiltOutcome, type AppStateChange, type Prebuilt, type StageFacts } from './targets';

export interface StageResult extends Measured { stage: string; kind: StageFacts['kind']; ok: boolean; problems: string[]; ms: number; counts: Record<string, number>; diskMb: Record<string, number> }
export interface QueryResult { query: string; ms: number; rows: number; ok: boolean; error?: string; longestFreezeMs: number; peakPssMb: number | null }
type WorkerStatus = Extract<TvControlReply, { type: 'debug-status' }>;
type Counts = Extract<TvControlReply, { type: 'debug-counts' }>;

const docs = () => SbtlNative.dirs().document;
const mbFromBytes = (b: number) => Math.round((b / 1048576) * 10) / 10;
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
export function ensureInit(client: DataClient): Promise<Source[]> {
  let p = started.get(client);
  if (!p) {
    p = (async () => {
      // The store holds the logins (sealed); the debug test logins move into it once, then their plain copy goes.
      const store = await getSettingsStore();
      if (store.summaries().length === 0) { for (const s of await readTestLogins()) await store.addSource(s); forgetTestLogins(); }
      const ready = nextControl(client, (r): r is Extract<TvControlReply, { type: 'ready' }> => r.type === 'ready', 60_000);
      client.control({ type: 'init', sources: store.sources(), settings: dataSettingsFrom(store.settings()), appVersion: TV_VERSION });
      await ready;
      connectStore(client, store);
      return store.sources();
    })();
    started.set(client, p);
    p.catch(() => started.delete(client));
  }
  return p;
}

// The stick test as a client of the data worker: the sync stages in desktop order, then the TV's real queries, then
// two idle windows; results (with the Finish line judged by targets.ts) to stick-results.json. The UI thread only
// waits, so the frame gaps measured here are the real UI freeze. `getClient` is called after the whole-run freeze
// monitor starts, so starting the data worker is measured too (unless an earlier button already started it).
export async function runStickTest(getClient: () => DataClient, clientExisted: boolean, status: (s: string) => void): Promise<void> {
  const wholeRun = startFrameGaps();
  // Before the data worker opens (or creates) the files: "cold" means neither the data nor the titles file exists.
  const dataFile = `${docs()}/sbtltv-data.sqlite`;
  const titlesFile = `${docs()}/tmdb-titles.sqlite`;
  const present = { data: SbtlNative.exists(dataFile), titles: SbtlNative.exists(titlesFile) };
  const beforeRun = SbtlNative.memoryInfo();
  // An older run's results never pass for this one.
  SbtlNative.remove(`${docs()}/stick-results.json`);
  const logs: string[] = [];
  const log = (c: string, m: string) => { logs.push(`${new Date().toISOString()} [${c}] ${m}`); if (logs.length > 20000) logs.shift(); };
  log('stick', `before the run: data file ${present.data}, titles file ${present.titles}, data worker already started ${clientExisted} (${docs()})`);
  // Fire OS's screensaver sends the app to the background (timers pause, the coordinator holds new jobs).
  const awake = SbtlNative.keepScreenOn(true);
  const appStates: AppStateChange[] = [];
  const appSub = AppState.addEventListener('change', (state) => { appStates.push({ at: new Date().toISOString(), state }); log('stick', `app state: ${state}`); });
  const client = getClient();
  // The running stage's problems: a failed or parked progress report, a crashed job, a dead data worker.
  let current: { problems: string[] } | null = null;
  const problem = (p: string) => { current?.problems.push(p); };
  // The prebuilt titles outcome, read as the lines arrive (the kept log drops its oldest lines on a long run).
  // installed > unavailable > current: after installing, the matcher also logs "using cached".
  let prebuilt: Prebuilt = 'unknown';
  const rank: Record<Prebuilt, number> = { unknown: 0, current: 1, unavailable: 2, installed: 3 };
  const offLog = client.onControl((r) => {
    if (r.type === 'log') {
      log(r.category, r.message);
      if (/Job \S+ crashed/.test(r.message)) problem(`crashed: ${r.message.slice(0, 200)}`);
      const o = prebuiltOutcome(r.message); if (o && rank[o] > rank[prebuilt]) prebuilt = o;
    }
    else if (r.type === 'sync') {
      log('progress', JSON.stringify(r.progress)); status(`${r.progress.stage} ${r.progress.state}${r.progress.message ? ': ' + r.progress.message : ''}`);
      if (r.progress.state === 'failed') problem(`${r.progress.stage} failed${r.progress.parked ? ' (parked)' : ''}`);
    } else if (r.type === 'reset' || r.type === 'fatal') { log('data', JSON.stringify(r)); problem(r.type); }
  });
  // Results go to the private documents and to the test computer (no secrets in them).
  const write = async (name: string, text: string) => { SbtlNative.writeText(`${docs()}/${name}`, text); await sendToTestComputer(name, text); };
  try {
    const syncT0 = Date.now();
    const sources = await ensureInit(client);
    let tag = 1;
    const counts = async (): Promise<Counts['counts']> => {
      const t = tag++;
      const reply = nextControl(client, (r): r is Counts => r.type === 'debug-counts' && r.tag === t, 60_000);
      client.control({ type: 'debug-counts', tag: t });
      return (await reply).counts;
    };
    const workerStatus = (): Promise<WorkerStatus> => {
      const t = tag++;
      const reply = nextControl(client, (r): r is WorkerStatus => r.type === 'debug-status' && r.tag === t, 60_000);
      client.control({ type: 'debug-status', tag: t });
      return reply;
    };
    const size = (p: string) => (SbtlNative.exists(p) ? SbtlNative.size(p) : 0);
    const disk = () => ({ data: mbFromBytes(size(dataFile) + size(`${dataFile}-wal`)), tmdb: mbFromBytes(size(titlesFile)), free: mbFromBytes(SbtlNative.memoryInfo().freeDiskBytes) });
    const stages: StageResult[] = [];
    const stage = async (name: string, kind: StageFacts['kind'], job: SyncJob) => {
      status(`running ${name}...`); const t0 = Date.now(); const t = tag++;
      const mine = { problems: [] as string[] }; current = mine;
      const stop = startMeasure(name);
      let m: Measured;
      try {
        const done = nextControl(client, (r): r is Extract<TvControlReply, { type: 'debug-job-done' }> => r.type === 'debug-job-done' && r.tag === t, STAGE_TIMEOUT_MS);
        // manual, as a Sync press: a job parked by earlier crashes runs again (and is reported parked at start).
        client.control({ type: 'debug-job', job, tag: t, manual: true });
        await done;
      } finally { m = stop(); current = null; }
      stages.push({ stage: name, kind, ok: mine.problems.length === 0, problems: mine.problems, ms: Date.now() - t0, ...m, counts: await counts(), diskMb: disk() });
      log('stick', `stage ${name}: ${JSON.stringify(stages[stages.length - 1])}`);
    };
    for (const s of sources) {
      await stage(`channels+guide ${s.id.slice(0, 8)}`, 'sync', { kind: 'channels', sourceId: s.id });
      if (s.type === 'xtream') await stage(`vod+tmdb ${s.id.slice(0, 8)}`, 'sync', { kind: 'vod', sourceId: s.id });
    }
    const syncWallMs = stages.length ? Date.now() - syncT0 : null;
    const queries: QueryResult[] = [];
    const q = async <B extends DataRequestBody>(name: string, body: B): Promise<{ data: ReplyForBody<B> | undefined; result: QueryResult }> => {
      const stop = startMeasure(`query ${name}`); const t0 = Date.now();
      let data: ReplyForBody<B> | undefined; let error: string | undefined; let m: Measured;
      try { data = await client.query(body); } catch (e) { error = (e as Error).message; } finally { m = stop(); }
      const d: unknown = data;
      const rows = Array.isArray(d) ? d.length : d && typeof d === 'object' ? Object.values(d).reduce((n: number, v) => n + (Array.isArray(v) ? v.length : 0), 0) : typeof d === 'number' ? d : 0;
      const result: QueryResult = { query: name, ms: Date.now() - t0, rows, ok: error === undefined, error, longestFreezeMs: m.longestFreezeMs, peakPssMb: m.peakPssMb };
      queries.push(result);
      return { data, result };
    };
    const sourceIds = sources.map((s) => s.id);
    const cats = (await q('categories', { type: 'categories', sourceIds })).data ?? [];
    const chans = (await q('channels of the first category', { type: 'channels', categoryId: cats[0]?.category_id ?? null, sourceIds, sort: 'number' })).data ?? [];
    const now = Date.now();
    await q('guide window: 50 channels x 6 h', { type: 'programsInRange', streamIds: chans.slice(0, 50).map((c) => c.stream_id), windowStartMs: now, windowEndMs: now + 6 * 3600_000 });
    const search = (await q('guide search "news"', { type: 'guideSearch', query: 'news', sourceIds, nowMs: now, hideAdult: true })).result;
    const vcats = (await q('movie categories', { type: 'vodCategories', kind: 'movie', sourceIds })).data ?? [];
    await q('movies of the first category', { type: 'movies', by: { kind: 'categories', categoryIds: vcats.slice(0, 1).map((c) => c.category_id) }, sourceIds, limit: 200 });
    const series = (await q('series (all, 50)', { type: 'series', by: { kind: 'all' }, sourceIds, limit: 50 })).data ?? [];
    if (series[0]) {
      await stage('episodes (first series)', 'episodes', { kind: 'episodes', sourceId: sourceIds[0], seriesId: series[0].series_id });
      await q('episodes of the first series', { type: 'episodes', seriesIds: [series[0].series_id] });
    }
    // Idle: the peak of a quiet 10 s window, first with the job workers up (the spec's "both workers up" target),
    // then after they closed (data worker only). Which workers were up is asked at both ends of each window.
    const idleWindow = async (name: string, waitMs: number, want: boolean) => {
      status(`idle: ${name} (waiting ${Math.round(waitMs / 1000)} s)`); await sleep(waitMs);
      const before = await workerStatus();
      const stop = startMeasure(name); let m: Measured;
      try { await sleep(IDLE_WINDOW_MS); } finally { m = stop(); }
      const after = await workerStatus();
      const why: string[] = [];
      for (const [end, st] of [['start', before], ['end', after]] as const) {
        if (st.workers.sync !== want) why.push(`sync worker ${want ? 'not up' : 'still up'} at the ${end}`);
        if (st.background) why.push(`app in the background at the ${end}`);
      }
      const r = { ...m, valid: why.length === 0, why: why.join('; ') || undefined, workers: { start: before.workers, end: after.workers } };
      log('stick', `idle ${name}: ${JSON.stringify(r)}`);
      return r;
    };
    const idleWorkersUp = await idleWindow('job workers up', 5_000, true);
    const idleWorkersClosed = await idleWindow('job workers closed', AFTER_IDLE_CLOSE_MS, false);
    const wholeRunFreezeMs = wholeRun();
    const targets = finishLineTargets({
      cold: !present.data && !present.titles, prebuilt, interrupted: leftTheFront(appStates), syncWallMs,
      stages, wholeRunFreezeMs, idleWorkersUp, search,
    });
    log('stick', `targets ${JSON.stringify(targets)}`);
    const results = {
      device: { ...(RNPlatform.constants as object), keptAwake: awake },
      // Before getClient(): UI only, unless an earlier button had started the data worker.
      beforeRun: { pssMb: mbFromKb(beforeRun.pssKb), dataWorkerAlreadyStarted: clientExisted },
      present, prebuilt, appStates, targets, idle: { workersUp: idleWorkersUp, workersClosed: idleWorkersClosed },
      stages, queries,
      gaps: ['TV log keeps provider hostnames in error text (desktop labels them in main): label before any log sharing'],
    };
    await write('stick-results.json', JSON.stringify(results, null, 2));
    await write('stick-log.txt', logs.join('\n'));
    console.log('RESULTS written ' + JSON.stringify({ targets: targets.map((x) => [x.measure, x.value, x.pass]), stages: stages.map((x) => [x.stage, x.ok, x.ms, x.peakPssMb, x.longestFreezeMs]), counts: stages.at(-1)?.counts, queries: queries.map((x) => [x.query, x.ms, x.rows, x.ok]) }));
    status('done: results written');
  } catch (e) {
    // No results file for a broken run: say so in the log the test computer gets, so an older results file is never
    // mistaken for this run.
    log('stick', `RUN FAILED (no results written): ${(e as Error).message}`);
    await write('stick-log.txt', logs.join('\n')).catch(() => undefined);
    throw e;
  } finally { offLog(); appSub.remove(); SbtlNative.keepScreenOn(false); wholeRun(); }
}

// Guide search profiling: the data worker's split of each search (search-profile.ts, cold + 2 warm), next to the
// same search timed from the UI (worker time + reply transfer + decode on the UI thread), 3 times each.
// Results to stick-search-profile.json. Needs synced data (run "Sync everything" once on this install).
export async function runSearchProfile(getClient: () => DataClient, status: (s: string) => void): Promise<void> {
  const client = getClient();
  const sources = await ensureInit(client);
  const sourceIds = sources.map((s) => s.id);
  const terms = ['news', 'football', 'bbc', 'the', 'movie', 'li'];
  let tag = 1000;
  const out: unknown[] = [];
  for (const query of terms) {
    status(`search profile: ${query}`);
    const nowMs = Date.now();
    const t = tag++;
    const reply = nextControl(client, (r): r is Extract<TvControlReply, { type: 'debug-search-profile' }> => r.type === 'debug-search-profile' && r.tag === t, 120_000);
    client.control({ type: 'debug-search-profile', tag: t, request: { query, sourceIds, nowMs, hideAdult: true } });
    const worker = await reply;
    const fromUi: { ms: number; freezeMs: number; ok: boolean }[] = [];
    for (let i = 0; i < 3; i++) {
      const gaps = startFrameGaps(); const t0 = Date.now(); let ok = true;
      try { await client.query({ type: 'guideSearch', query, sourceIds, nowMs, hideAdult: true }); } catch { ok = false; }
      fromUi.push({ ms: Date.now() - t0, freezeMs: gaps(), ok });
    }
    out.push({ query, worker: worker.profile, error: worker.error, fromUi });
  }
  const text = JSON.stringify({ device: RNPlatform.constants, at: new Date().toISOString(), searches: out }, null, 2);
  SbtlNative.writeText(`${docs()}/stick-search-profile.json`, text);
  await sendToTestComputer('stick-search-profile.json', text);
  status('done: search profile written');
}
