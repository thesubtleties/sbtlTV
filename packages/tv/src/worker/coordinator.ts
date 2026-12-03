/**
 * The data worker's logic (spec section 1; desktop's data-process.ts is the model). It owns the data file: at start a
 * write connection opens first (integrity check, migrations, recovery) and closes again, then the read connection
 * answers every query. Jobs run on two on-demand workers, one per lane (owner, PR #227 review): the sync worker for
 * bulk syncs and the quick worker for episodes, details, playlist import and TMDB-moves confirmation, so the thread
 * that answers queries never waits on a write lock. Each worker is started when its lane gets a job and closed after
 * WORKER_IDLE_MS without work. Everything the runtime provides (platform, workers, timers, posting) is passed in, so this
 * runs under vitest on real SQLite.
 *
 * C2 = happy path. A worker that dies fails its job's stage; its lane gets a new worker at the next job or scheduler
 * tick. Restart backoff, two strikes, the hang watchdog and onTrimMemory are C3.
 */
import { needsLogin, type DataSettings, type Source, type SyncProgress } from '@sbtltv/core';
import { changedSourceIds, deletedSourceIds, dueJobs, JobLanes, jobKey, laneFor, openDatabase, openStrikeStore, orphanStrikeSources, parkedProgress,
  parkedReports, recoverStrikes, routeRendererMessage, sweepStagingFiles, workerStoppedProgress,
  type Db, type EnqueueOptions, type LaneName, type Platform, type StrikeStore, type SyncJob } from '@sbtltv/data';
import { cleanErrorText } from '../../../electron/src/log-redact';
import { clearTempDir } from '../host/temp';
import { movesUpTo, type TmdbMovesPolicy } from '../host/moves';
import type { FromData, FromSync, ToData, ToSync, TvControl } from './protocol';

export interface SyncLink { post(m: ToSync): void; terminate(): void }
export interface Timers { setTimeout(f: () => void, ms: number): unknown; clearTimeout(h: unknown): void; setInterval(f: () => void, ms: number): unknown; clearInterval(h: unknown): void }
export interface CoordinatorDeps {
  platform: Platform;
  dataDir: string; cacheDir: string;
  mkdirs(path: string): void;
  // One worker per lane, same code (sync-runner.ts): the lane only names it.
  startWorker(lane: LaneName, onMessage: (m: FromSync) => void, onExit: (why: string) => void): SyncLink;
  post(m: FromData): void;
  applySettings(s: DataSettings): void;
  tmdbMoves: TmdbMovesPolicy;
  timers?: Timers; now?: () => number;
}

export const SYNC_IDLE_MS = 3 * 60_000;           // spec: a worker closes after a few idle minutes
export const SCHEDULER_INTERVAL_MS = 5 * 60_000;  // as desktop
const CLOSE_GRACE_MS = 2000;                      // a closing worker gets this long to close its writer itself
export const LOW_MEMORY_HOLD_MS = 60_000;         // after Android's low-memory signal, new jobs wait this long
export const WATCHDOG_MS = 10 * 60_000;          // spec: a job worker silent this long is stopped (a strike)
const WATCHDOG_CHECK_MS = 60_000;
const LANES: LaneName[] = ['sync', 'quick'];

// Every log line built from text a worker or an error sent goes through the redactor: provider errors can carry URLs
// with logins.
const errorText = (e: unknown) => cleanErrorText(e instanceof Error ? e.stack ?? e.message : String(e));

const realTimers: Timers = {
  setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  setInterval: (f, ms) => setInterval(f, ms), clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
};

const COUNTS = {
  channels: 'select count(*) c from channels', programmes: 'select count(*) c from epg_programs', links: 'select count(*) c from epg_links',
  movies: 'select count(*) c from vod_movies', series: 'select count(*) c from vod_series',
  moviesMatched: 'select count(*) c from vod_movies where tmdb_id is not null', seriesMatched: 'select count(*) c from vod_series where tmdb_id is not null',
};

export function createCoordinator(d: CoordinatorDeps): { handle(m: ToData): void } {
  const timers = d.timers ?? realTimers;
  const now = d.now ?? Date.now;
  const dbPath = `${d.dataDir}/sbtltv-data.sqlite`;
  const tmdbPath = `${d.dataDir}/tmdb-titles.sqlite`;
  const tempDir = `${d.cacheDir}/sbtl-tmp`;

  type State = 'starting' | 'running' | 'failed' | 'stopped';
  let state = 'starting' as State;
  let sources: Source[] = [];
  let settings: DataSettings | null = null;
  let read: Db | null = null;
  let strikes: StrikeStore | null = null;
  let schedulerTimer: unknown = null;
  const links: Record<LaneName, SyncLink | null> = { sync: null, quick: null };
  const idleTimers: Record<LaneName, unknown> = { sync: null, quick: null };
  // Restart backoff per lane (desktop's): 1 s, 2 s, 4 s ... 30 s; a worker that gets ready resets it.
  const restarts: Record<LaneName, number> = { sync: 0, quick: 0 };
  const restartTimers: Record<LaneName, unknown> = { sync: null, quick: null };
  const lastHeard: Record<LaneName, number> = { sync: 0, quick: 0 };
  // In the background (owner): the running job finishes, the next one is held here until the app is back in front.
  let background = false;
  // Low memory (onTrimMemory): workers close as soon as their running job ends; no new worker until this time.
  let lowMemoryUntil = 0;
  let lowMemoryTimer: unknown = null;
  const lowMemory = () => now() < lowMemoryUntil;
  // Lanes running a job at the signal: their worker goes when that job ends, however long it takes.
  const closeAfterJob: Record<LaneName, boolean> = { sync: false, quick: false };
  const held: Record<LaneName, SyncJob | null> = { sync: null, quick: null };
  let watchdogTimer: unknown = null;
  const inFlight: Record<LaneName, SyncJob | null> = { sync: null, quick: null };
  const tags = new Map<SyncJob, number[]>();

  const ctl = (reply: Extract<FromData, { t: 'ctl' }>['reply']) => d.post({ t: 'ctl', reply });
  const log = (category: string, message: string) => ctl({ type: 'log', category, message: cleanErrorText(message) });
  const progress = (p: SyncProgress | null) => {
    if (!p) return;
    const clean = p.message ? { ...p, message: cleanErrorText(p.message) } : p;
    ctl({ type: 'sync', progress: clean }); d.post({ t: 'event', ev: { kind: 'sync', progress: clean } });
  };

  const lanes = new JobLanes({
    send: (lane, job) => {
      inFlight[lane] = job;
      if (background) {
        // Not started: an app killed now must not strike it (the lanes marked it running before sending).
        held[lane] = job; const key = jobKey(job); if (key) strikes?.abandon(key);
        return;
      }
      lastHeard[lane] = now(); links[lane]?.post({ type: 'job', job });
    },
    // A worker died mid-job: its stage is reported failed (the banner clears); the job runs again first when the
    // lane's next worker is ready.
    failed: (job) => progress(workerStoppedProgress(job)),
    // Two crashes in a row (job-strikes.ts, desktop's rule): a manual sync, an edit of the source or an app update
    // retries it; every client that connects later is told again (parkedReports).
    parked: (job) => {
      log('data', `job ${jobKey(job)} crashed its worker twice; parked until a manual sync or an app update`);
      progress(parkedProgress(job));
    },
  });

  // A deleted or edited source starts clean: a new URL or login may be what fixes the crash.
  const forgetSource = (sourceId: string) => strikes?.clearSource(sourceId);

  function done(lane: LaneName): void {
    const job = inFlight[lane]; inFlight[lane] = null;
    // Low memory: this worker takes nothing more (rest before finished, so the next job isn't sent) and goes.
    const leaving = (lowMemory() || closeAfterJob[lane]) && links[lane] !== null;
    closeAfterJob[lane] = false;
    if (leaving) lanes.rest(lane);
    lanes.finished(lane);
    if (job) {
      for (const tag of tags.get(job) ?? []) ctl({ type: 'debug-job-done', tag });
      tags.delete(job);
      // The TV saves nothing keyed by TMDB id yet: moves are confirmed (spec addendum C: a quick-lane job).
      if (job.kind !== 'ackTmdbMoves' && read) {
        try { const upTo = movesUpTo(read, d.tmdbMoves); if (upTo !== null) enqueue({ kind: 'ackTmdbMoves', upTo }); }
        catch (e) { log('data', `reading TMDB moves failed: ${errorText(e)}`); }
      }
    }
    if (leaving) {
      closeWorker(lane, 'low memory');
      // Hold already over (a long job): the queue gets a fresh worker now; its memory starts from zero.
      if (lanes.pending(lane).length > 0) ensureWorker(lane);
    } else if (lanes.pending(lane).length === 0) startIdleTimer(lane);
  }

  function enqueue(job: SyncJob, opts?: EnqueueOptions): boolean {
    const queued = lanes.enqueue(job, opts);
    const lane = laneFor(job);
    stopIdleTimer(lane); ensureWorker(lane);
    return queued;
  }

  function ensureWorker(lane: LaneName): void {
    // A dead lane waits out its backoff; after a low-memory signal nothing starts until the hold ends.
    if (links[lane] || state !== 'running' || restartTimers[lane] !== null || lowMemory()) return;
    const mine: SyncLink = d.startWorker(lane, (m) => { if (links[lane] === mine) { lastHeard[lane] = now(); onWorker(lane, m); } }, (why) => { if (links[lane] === mine) onWorkerExit(lane, why); });
    links[lane] = mine;
    mine.post({ type: 'init', dbPath, tempDir, tmdbPath, stagingDir: d.dataDir, settings: settings!, sources });
  }

  function onWorker(lane: LaneName, m: FromSync): void {
    switch (m.type) {
      case 'ready': restarts[lane] = 0; lanes.setReady(lane); break;
      case 'job-finished': done(lane); break;
      case 'progress': progress(m.progress); break;
      case 'changed': for (const table of m.tables) d.post({ t: 'event', ev: { kind: 'changed', table, sourceId: m.sourceId } }); break;
      case 'log': log(m.category, m.message); break;
      case 'reset': ctl({ type: 'reset', reason: cleanErrorText(m.reason) }); break;
      case 'fatal': log('data', `${lane} worker: ${m.error}`); onWorkerExit(lane, 'fatal error'); break;
      case 'alive': break;   // lastHeard is updated for every message
      default: break;   // proof messages never come from the coordinator's own workers
    }
  }

  function onWorkerExit(lane: LaneName, why: string): void {
    const dead = links[lane]; links[lane] = null; inFlight[lane] = null; held[lane] = null; closeAfterJob[lane] = false;
    stopIdleTimer(lane);
    try { dead?.terminate(); } catch { /* already gone */ }
    log('data', `${lane} worker stopped: ${why}`);
    lanes.crashed(lane);   // reports the job in flight as failed and queues it first again (or parks it)
    restarts[lane]++;
    if (lanes.pending(lane).length === 0) return;   // nothing to do: the lane's next job starts a worker
    const delay = Math.min(30_000, 1000 * 2 ** (restarts[lane] - 1));
    log('data', `${lane} worker restarting in ${delay} ms`);
    restartTimers[lane] = timers.setTimeout(() => { restartTimers[lane] = null; ensureWorker(lane); }, delay);
  }

  // A worker with a job in flight that has said nothing for WATCHDOG_MS is stuck: stopped and treated as a crash, so
  // the job fails, counts a strike and runs again on a new worker (or is parked).
  function watchdog(): void {
    for (const lane of LANES) {
      if (links[lane] && inFlight[lane] && !held[lane] && now() - lastHeard[lane] > WATCHDOG_MS) {
        log('data', `${lane} worker said nothing for ${WATCHDOG_MS / 60_000} minutes during a job; stopping it`);
        onWorkerExit(lane, 'no answer during a job');
      }
    }
  }

  function startIdleTimer(lane: LaneName): void {
    stopIdleTimer(lane);
    idleTimers[lane] = timers.setTimeout(() => {
      idleTimers[lane] = null;
      if (links[lane] && lanes.pending(lane).length === 0) closeWorker(lane, 'idle time');
    }, SYNC_IDLE_MS);
  }

  // A normal close (idle, low memory): the lane rests (no report, no strike); its next job starts a new worker.
  function closeWorker(lane: LaneName, why: string): void {
    const closing = links[lane]; if (!closing) return;
    stopIdleTimer(lane);
    links[lane] = null;
    lanes.rest(lane);
    closing.post({ type: 'shutdown' });
    timers.setTimeout(() => { try { closing.terminate(); } catch { /* already gone */ } }, CLOSE_GRACE_MS);
    log('data', `${lane} worker closed (${why})`);
  }

  function onLowMemory(level: number): void {
    log('data', `low memory (level ${level}): workers close after their running job`);
    lowMemoryUntil = now() + LOW_MEMORY_HOLD_MS;
    if (lowMemoryTimer !== null) timers.clearTimeout(lowMemoryTimer);
    lowMemoryTimer = timers.setTimeout(endLowMemory, LOW_MEMORY_HOLD_MS);
    for (const lane of LANES) {
      if (!links[lane]) continue;
      if (inFlight[lane]) closeAfterJob[lane] = true; else closeWorker(lane, 'low memory');
    }
  }
  function endLowMemory(): void {
    lowMemoryUntil = 0;
    if (lowMemoryTimer !== null) { timers.clearTimeout(lowMemoryTimer); lowMemoryTimer = null; }
    for (const lane of LANES) if (lanes.pending(lane).length > 0) ensureWorker(lane);
  }
  function stopIdleTimer(lane: LaneName): void { if (idleTimers[lane] !== null) { timers.clearTimeout(idleTimers[lane]); idleTimers[lane] = null; } }

  const enabledSourceIds = () => sources.filter((s) => s.enabled && !needsLogin(s)).map((s) => s.id);

  function scheduleDue(): void {
    if (!read || !settings) return;
    // Logged only when queued: a job already queued or running is not a new sync.
    for (const due of dueJobs(read, sources, settings, now())) { if (enqueue(due.job)) log(due.category, due.message); }
    // A lane with jobs and no worker (none owed a backoff) gets one here at the latest.
    for (const lane of LANES) if (lanes.pending(lane).length > 0) ensureWorker(lane);
  }

  // Rows of sources that are no longer configured are removed; never when no sources are handed over at all, so a
  // transient empty list can't wipe the file (deletedSourceIds' rule).
  function reconcileSources(): void {
    if (!read) return;
    for (const id of deletedSourceIds(read, sources)) { log('data', `removing rows of deleted source ${id}`); forgetSource(id); enqueue({ kind: 'deleteSource', sourceId: id }); }
    if (strikes) for (const id of orphanStrikeSources(strikes, sources.map((s) => s.id))) forgetSource(id);
  }

  function init(m: Extract<TvControl, { type: 'init' }>): void {
    sources = m.sources; settings = m.settings;
    try {
      d.applySettings(settings);
      // Nothing runs yet: whatever a crash left in our temp folder goes (spec addendum C: at data worker start, before
      // any lane), and so do guide staging files and a half-unpacked prebuilt titles file (~100 MB).
      d.mkdirs(tempDir);
      const swept = clearTempDir(d.platform.files, tempDir);
      if (swept > 0) log('data', `removed ${swept} leftover temp files`);
      sweepStagingFiles(d.platform, d.dataDir);
      d.platform.files.remove(`${tmdbPath}.part`);
      // The first writer of the run checks, migrates and if needed recovers the file; the workers' writers skip that.
      openDatabase(d.platform, dbPath, { readOnly: false, busyTimeoutMs: 120_000, recover: true, log: (msg) => log('data', msg), onReset: (reason) => ctl({ type: 'reset', reason }) }).close();
      read = openDatabase(d.platform, dbPath, { readOnly: true, busyTimeoutMs: 5000 });
      // Strikes live next to the data file in their own small file (never waits behind a sync transaction). A job still
      // marked running died with the app (a Hermes out-of-memory aborts the whole process): that is a strike too.
      strikes = openStrikeStore(d.platform, `${d.dataDir}/job-state.sqlite`, m.appVersion, (msg) => log('data', msg));
      recoverStrikes(strikes, (msg) => log('data', msg));
      for (const key of strikes.listParked()) log('data', `job ${key} is parked after crashing twice; waiting for a manual sync or an app update`);
      lanes.useStrikes(strikes);
    } catch (e) {
      state = 'failed';
      ctl({ type: 'fatal', error: `data worker could not start: ${errorText(e)}` });
      return;
    }
    state = 'running';
    ctl({ type: 'ready' });
    d.post({ t: 'event', ev: { kind: 'ready' } });
    for (const p of parkedReports(strikes!, sources.map((s) => s.id))) progress(p);
    reconcileSources();
    scheduleDue();
    schedulerTimer = timers.setInterval(scheduleDue, SCHEDULER_INTERVAL_MS);
    watchdogTimer = timers.setInterval(watchdog, WATCHDOG_CHECK_MS);
  }

  function shutdown(): void {
    state = 'stopped';
    lanes.stop();
    if (schedulerTimer !== null) { timers.clearInterval(schedulerTimer); schedulerTimer = null; }
    if (watchdogTimer !== null) { timers.clearInterval(watchdogTimer); watchdogTimer = null; }
    if (lowMemoryTimer !== null) { timers.clearTimeout(lowMemoryTimer); lowMemoryTimer = null; }
    for (const lane of LANES) {
      stopIdleTimer(lane);
      if (restartTimers[lane] !== null) { timers.clearTimeout(restartTimers[lane]); restartTimers[lane] = null; }
      const l = links[lane]; links[lane] = null;
      if (l) { l.post({ type: 'shutdown' }); timers.setTimeout(() => { try { l.terminate(); } catch { /* gone */ } }, CLOSE_GRACE_MS); }
    }
    try { read?.close(); } catch { /* already closed */ }
    try { strikes?.close(); } catch { /* already closed */ }
    read = null;
  }

  function setBackground(on: boolean): void {
    if (on === background) return;
    background = on;
    if (on) {
      // Running jobs go on, but Android may kill a background app at any moment: that is not a crash of the job.
      for (const lane of LANES) { const job = inFlight[lane]; const key = job && jobKey(job); if (key) strikes?.abandon(key); }
      log('data', 'in the background: running jobs finish, new ones wait');
      return;
    }
    for (const lane of LANES) {
      const job = held[lane]; held[lane] = null;
      if (!job || !links[lane]) continue;
      const key = jobKey(job); if (key) strikes?.started(key);
      lastHeard[lane] = now(); links[lane]!.post({ type: 'job', job });
    }
  }

  // A debug job that joined an equal job already queued or running (the scheduler's, say) is answered when that one ends.
  function debugJob(job: SyncJob, tag: number, manual: boolean): void {
    const tagJob = (j: SyncJob) => tags.set(j, [...(tags.get(j) ?? []), tag]);
    if (enqueue(job, { manual })) { tagJob(job); return; }
    const key = jobKey(job);
    const same = key === null ? undefined : lanes.pending(laneFor(job)).find((j) => jobKey(j) === key);
    if (same) tagJob(same); else ctl({ type: 'debug-job-done', tag });
  }

  function control(m: TvControl): void {
    if (m.type === 'init') { if (state === 'starting') init(m); return; }
    if (state !== 'running') return;
    switch (m.type) {
      case 'sources': {
        const gone = sources.filter((s) => !m.sources.some((n) => n.id === s.id));
        for (const id of changedSourceIds(sources, m.sources)) forgetSource(id);
        for (const s of gone) forgetSource(s.id);
        sources = m.sources;
        for (const lane of LANES) links[lane]?.post({ type: 'sources', sources });
        for (const s of gone) enqueue({ kind: 'deleteSource', sourceId: s.id });
        scheduleDue();
        break;
      }
      case 'settings':
        settings = m.settings; d.applySettings(settings);
        for (const lane of LANES) links[lane]?.post({ type: 'settings', settings });
        scheduleDue();
        break;
      case 'deleteSource': forgetSource(m.sourceId); enqueue({ kind: 'deleteSource', sourceId: m.sourceId }); break;
      case 'shutdown': shutdown(); break;
      case 'lifecycle': setBackground(m.state === 'background'); if (m.state === 'active' && lowMemoryUntil > 0) endLowMemory(); break;
      case 'trim': onLowMemory(m.level); break;
      case 'debug-job': debugJob(m.job, m.tag, m.manual === true); break;
      // terminate() fires no exit callback (react-native-workers), so the crash path runs here.
      case 'debug-kill': if (links[m.lane]) { log('data', `debug: killing the ${m.lane} worker`); onWorkerExit(m.lane, 'killed (debug)'); } break;
      case 'debug-counts': {
        const counts: Record<string, number> = {};
        for (const [k, sql] of Object.entries(COUNTS)) counts[k] = (read!.prepare(sql).get() as { c: number }).c;
        ctl({ type: 'debug-counts', tag: m.tag, counts });
        break;
      }
      default: break;   // debug-proof is the entry's (proofs.ts)
    }
  }

  const NOT_RUNNING: Record<Exclude<State, 'running'>, string> = {
    starting: 'data worker is still starting', failed: 'data worker could not start', stopped: 'data worker stopped',
  };

  return {
    handle(m) {
      if (m.t === 'ctl') { control(m.msg); return; }
      if (state !== 'running' || !read) {
        d.post({ t: 'reply', reply: { id: m.req.id, ok: false, error: NOT_RUNNING[state === 'running' ? 'starting' : state] } });
        return;
      }
      routeRendererMessage(read, m.req, (reply) => d.post({ t: 'reply', reply }), enqueue, enabledSourceIds);
    },
  };
}
