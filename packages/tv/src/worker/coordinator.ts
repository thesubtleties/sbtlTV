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
import { profileGuideSearch } from './search-profile';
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
// A job worker whose job reports nothing (progress, log, changed) for this long is stuck: stopped, a strike (owner: 20 min,
// counting the job's own reports, not the thread being free). Also a worker that never gets ready.
export const WATCHDOG_MS = 20 * 60_000;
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
  const lastProgress: Record<LaneName, number> = { sync: 0, quick: 0 };
  const workerStarted: Record<LaneName, number> = { sync: 0, quick: 0 };
  const workerReady: Record<LaneName, boolean> = { sync: false, quick: false };
  let lastWatchdogCheck = 0;
  // In the background (owner): the running job finishes, its worker closes, and nothing starts until the app is back.
  let background = false;
  // Low memory (onTrimMemory): workers close as soon as their running job ends; no new worker until this time.
  let lowMemoryUntil = 0;
  let lowMemoryTimer: unknown = null;
  const lowMemory = () => now() < lowMemoryUntil;
  // Lanes running a job at the signal: their worker goes when that job ends, however long it takes.
  const closeAfterJob: Record<LaneName, boolean> = { sync: false, quick: false };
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
    send: (lane, job) => { inFlight[lane] = job; lastProgress[lane] = now(); links[lane]?.post({ type: 'job', job }); },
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
    // Low memory or the background: this worker takes nothing more (rest before finished, so the next job isn't
    // sent) and goes; the queue waits for a new worker.
    const leaving = (closeAfterJob[lane] || background) && links[lane] !== null;
    closeAfterJob[lane] = false;
    if (leaving) lanes.rest(lane);
    lanes.finished(lane);
    if (job) {
      for (const tag of tags.get(job) ?? []) ctl({ type: 'debug-job-done', tag });
      tags.delete(job);
      // Moves the host confirms itself go as a quick-lane job (spec addendum C); under 'ui' the UI confirms them.
      if (job.kind !== 'ackTmdbMoves' && read) {
        try { const upTo = movesUpTo(read, d.tmdbMoves); if (upTo !== null) enqueue({ kind: 'ackTmdbMoves', upTo }); }
        catch (e) { log('data', `reading TMDB moves failed: ${errorText(e)}`); }
      }
    }
    if (leaving) {
      closeWorker(lane, background ? 'in the background' : 'low memory');
      // Low-memory hold already over (a long job): the queue gets a fresh worker now; its memory starts from zero.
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
    // A dead lane waits out its backoff; after a low-memory signal or in the background nothing starts.
    if (links[lane] || state !== 'running' || restartTimers[lane] !== null || lowMemory() || background) return;
    const mine: SyncLink = d.startWorker(lane, (m) => { if (links[lane] === mine) onWorker(lane, m); }, (why) => { if (links[lane] === mine) onWorkerExit(lane, why); });
    links[lane] = mine; workerStarted[lane] = now(); workerReady[lane] = false;
    mine.post({ type: 'init', dbPath, tempDir, tmdbPath, stagingDir: d.dataDir, settings: settings!, sources });
  }

  function onWorker(lane: LaneName, m: FromSync): void {
    switch (m.type) {
      case 'ready': restarts[lane] = 0; workerReady[lane] = true; lanes.setReady(lane); break;
      case 'job-finished': done(lane); break;
      // The job's own reports are what keeps the watchdog away.
      case 'progress': lastProgress[lane] = now(); progress(m.progress); break;
      case 'changed': lastProgress[lane] = now(); for (const table of m.tables) d.post({ t: 'event', ev: { kind: 'changed', table, sourceId: m.sourceId } }); break;
      case 'log': lastProgress[lane] = now(); log(m.category, m.message); break;
      case 'reset': ctl({ type: 'reset', reason: cleanErrorText(m.reason) }); break;
      case 'fatal': log('data', `${lane} worker: ${m.error}`); onWorkerExit(lane, 'fatal error'); break;
      default: break;   // proof messages never come from the coordinator's own workers
    }
  }

  function onWorkerExit(lane: LaneName, why: string): void {
    const dead = links[lane]; links[lane] = null; inFlight[lane] = null; closeAfterJob[lane] = false; workerReady[lane] = false;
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

  // A worker whose job has reported nothing for WATCHDOG_MS, or that never got ready, is stuck: stopped and treated as
  // a crash (the job fails, counts a strike and runs again, or is parked). Timers stop while the stick sleeps but the
  // clock doesn't: a check that comes far later than its period was a sleep, and the clocks start over. Never in the
  // background (an app there is not running jobs it could be blamed for).
  function watchdog(): void {
    const t = now(); const gap = t - lastWatchdogCheck; lastWatchdogCheck = t;
    if (gap > 2 * WATCHDOG_CHECK_MS) { for (const lane of LANES) { lastProgress[lane] = t; workerStarted[lane] = t; } return; }
    if (background) return;
    for (const lane of LANES) {
      if (!links[lane]) continue;
      if (!workerReady[lane] && t - workerStarted[lane] > WATCHDOG_MS) { log('data', `${lane} worker never got ready; stopping it`); onWorkerExit(lane, 'never ready'); continue; }
      if (inFlight[lane] && t - lastProgress[lane] > WATCHDOG_MS) {
        log('data', `${lane} worker's job reported nothing for ${WATCHDOG_MS / 60_000} minutes; stopping it`);
        onWorkerExit(lane, 'no progress during a job');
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
    lastWatchdogCheck = now();
    schedulerTimer = timers.setInterval(guarded('scheduler', scheduleDue), SCHEDULER_INTERVAL_MS);
    watchdogTimer = timers.setInterval(guarded('watchdog', watchdog), WATCHDOG_CHECK_MS);
    // After ready: a throw here must not take the data worker down (the client would restart it, and it would throw
    // again right after ready).
    guarded('start', () => {
      for (const p of parkedReports(strikes!, sources.map((s) => s.id))) progress(p);
      reconcileSources();
      scheduleDue();
    })();
  }

  function guarded(what: string, f: () => void): () => void {
    return () => { try { f(); } catch (e) { log('data', `${what} failed: ${errorText(e)}`); } };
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
      log('data', 'in the background: running jobs finish, then their workers close; new jobs wait');
      return;
    }
    // Back in front: a job still running is running again for the strike count (an app death now is its crash), and
    // lanes with queued jobs get workers.
    for (const lane of LANES) { const job = inFlight[lane]; const key = job && jobKey(job); if (key) strikes?.started(key); }
    for (const lane of LANES) if (lanes.pending(lane).length > 0) ensureWorker(lane);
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
    // Where the app is and low memory count from the first moment, also before init.
    if (m.type === 'lifecycle') { setBackground(m.state === 'background'); if (m.state === 'active' && lowMemoryUntil > 0) endLowMemory(); return; }
    if (m.type === 'trim') { onLowMemory(m.level); return; }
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
      case 'debug-job': debugJob(m.job, m.tag, m.manual === true); break;
      // terminate() fires no exit callback (react-native-workers), so the crash path runs here.
      case 'debug-kill': if (links[m.lane]) { log('data', `debug: killing the ${m.lane} worker`); onWorkerExit(m.lane, 'killed (debug)'); } break;
      case 'debug-counts': {
        const counts: Record<string, number> = {};
        for (const [k, sql] of Object.entries(COUNTS)) counts[k] = (read!.prepare(sql).get() as { c: number }).c;
        ctl({ type: 'debug-counts', tag: m.tag, counts });
        break;
      }
      // The stick test's idle windows check which job workers really are up (and that the app stayed in front).
      case 'debug-search-profile': {
        if (!read) { ctl({ type: 'debug-search-profile', tag: m.tag, profile: null, error: 'data worker not running' }); break; }
        try { ctl({ type: 'debug-search-profile', tag: m.tag, profile: profileGuideSearch(read, m.request) }); }
        catch (e) { ctl({ type: 'debug-search-profile', tag: m.tag, profile: null, error: String((e as Error).message ?? e) }); }
        break;
      }
      case 'debug-status': ctl({ type: 'debug-status', tag: m.tag, workers: { sync: links.sync !== null, quick: links.quick !== null }, background }); break;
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
