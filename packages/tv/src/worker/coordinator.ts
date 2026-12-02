/**
 * The data worker's logic (spec section 1; desktop's data-process.ts is the model). It owns the data file: the quick
 * lane's write connection opens first (integrity check, migrations, recovery), then the read connection that answers
 * every query. Quick jobs (episodes, details, playlist import, TMDB-moves confirmation) run here on that writer; bulk
 * jobs go to the sync worker, started when one is queued and closed after SYNC_IDLE_MS without work. Everything the
 * runtime provides (platform, workers, timers, posting) is passed in, so this runs under vitest on real SQLite.
 *
 * C2 = happy path. A sync worker that dies fails its job's stage and is started again by the next bulk job; restart
 * backoff, two strikes, the hang watchdog and onTrimMemory are C3.
 */
import { needsLogin, type DataSettings, type DataTable, type Source, type SyncProgress } from '@sbtltv/core';
import { deletedSourceIds, dueJobs, JobLanes, laneFor, openDatabase, routeRendererMessage, runJob, sweepStagingFiles, workerStoppedProgress,
  type Db, type EnqueueOptions, type LaneName, type Platform, type StageContext, type SyncJob } from '@sbtltv/data';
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
  startSync(onMessage: (m: FromSync) => void, onExit: (why: string) => void): SyncLink;
  post(m: FromData): void;
  applySettings(s: DataSettings): void;
  tmdbMoves: TmdbMovesPolicy;
  timers?: Timers; now?: () => number;
}

export const SYNC_IDLE_MS = 3 * 60_000;           // spec: the sync worker closes after a few idle minutes
export const SCHEDULER_INTERVAL_MS = 5 * 60_000;  // as desktop
const CLOSE_GRACE_MS = 2000;                      // a closing sync worker gets this long to close its writer itself

// Every log line built from an error goes through the redactor: provider errors can carry URLs with logins.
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

  let state: 'starting' | 'running' | 'stopped' = 'starting';
  let sources: Source[] = [];
  let settings: DataSettings | null = null;
  let read: Db | null = null;
  let quickDb: Db | null = null;
  let link: SyncLink | null = null;
  let idleTimer: unknown = null;
  let schedulerTimer: unknown = null;
  const inFlight: Record<LaneName, SyncJob | null> = { sync: null, quick: null };
  const tags = new Map<SyncJob, number>();

  const ctl = (reply: Extract<FromData, { t: 'ctl' }>['reply']) => d.post({ t: 'ctl', reply });
  const log = (category: string, message: string) => ctl({ type: 'log', category, message });
  const progress = (p: SyncProgress | null) => { if (!p) return; ctl({ type: 'sync', progress: p }); d.post({ t: 'event', ev: { kind: 'sync', progress: p } }); };

  const lanes = new JobLanes({
    send: (lane, job) => {
      inFlight[lane] = job;
      if (lane === 'sync') { link?.post({ type: 'job', job }); return; }
      // Later, never inside send: finishing a job pumps the lanes, which would call send again from within itself.
      timers.setTimeout(() => {
        runJob(quickCtx(), sources, job)
          .catch((e) => log('sync', `Job ${job.kind} crashed: ${errorText(e)}`))
          .finally(() => done('quick'));
      }, 0);
    },
    // The sync worker died mid-job: its stage is reported failed (the banner clears); the job runs again first when
    // the next sync worker is ready.
    failed: (job) => progress(workerStoppedProgress(job)),
    parked: () => {},   // C3 wires the strike store; without one nothing is ever parked
  });

  function quickCtx(): StageContext {
    return {
      db: quickDb!, platform: d.platform, tempDir, tmdbPath, stagingDir: d.dataDir, allowLanSources: settings!.allowLanSources,
      log: (c, m) => log(c, cleanErrorText(m)),
      progress: (p) => progress(p.message ? { ...p, message: cleanErrorText(p.message) } : p),
      changed: (tables: DataTable[], sourceId) => { for (const table of tables) d.post({ t: 'event', ev: { kind: 'changed', table, sourceId } }); },
    };
  }

  function done(lane: LaneName): void {
    const job = inFlight[lane]; inFlight[lane] = null;
    lanes.finished(lane);
    if (!job) return;
    const tag = tags.get(job);
    if (tag !== undefined) { tags.delete(job); ctl({ type: 'debug-job-done', tag }); }
    // The TV saves nothing keyed by TMDB id yet: moves are confirmed (spec addendum C: a quick-lane job).
    if (job.kind !== 'ackTmdbMoves' && read) {
      const upTo = movesUpTo(read, d.tmdbMoves);
      if (upTo !== null) enqueue({ kind: 'ackTmdbMoves', upTo });
    }
    if (lane === 'sync' && lanes.pending('sync').length === 0) startIdleTimer();
  }

  function enqueue(job: SyncJob, opts?: EnqueueOptions): boolean {
    const queued = lanes.enqueue(job, opts);
    if (laneFor(job) === 'sync') { stopIdleTimer(); ensureSync(); }
    return queued;
  }

  function ensureSync(): void {
    if (link || state !== 'running') return;
    const mine: SyncLink = d.startSync((m) => { if (link === mine) onSync(m); }, (why) => { if (link === mine) onSyncExit(why); });
    link = mine;
    link.post({ type: 'init', dbPath, tempDir, tmdbPath, stagingDir: d.dataDir, settings: settings!, sources });
  }

  function onSync(m: FromSync): void {
    switch (m.type) {
      case 'ready': lanes.setReady('sync'); break;
      case 'job-finished': done('sync'); break;
      case 'progress': progress(m.progress); break;
      case 'changed': for (const table of m.tables) d.post({ t: 'event', ev: { kind: 'changed', table, sourceId: m.sourceId } }); break;
      case 'log': log(m.category, m.message); break;
      case 'reset': ctl({ type: 'reset', reason: m.reason }); break;
      case 'fatal': log('data', cleanErrorText(m.error)); onSyncExit('fatal error'); break;
      default: break;   // proof messages never come from the coordinator's own sync worker
    }
  }

  function onSyncExit(why: string): void {
    const dead = link; link = null; inFlight.sync = null;
    try { dead?.terminate(); } catch { /* already gone */ }
    log('data', `sync worker stopped: ${cleanErrorText(why)}`);
    lanes.crashed('sync');   // reports the job in flight as failed and queues it first again
  }

  function startIdleTimer(): void {
    stopIdleTimer();
    idleTimer = timers.setTimeout(() => {
      idleTimer = null;
      if (!link || lanes.pending('sync').length > 0) return;
      const closing = link; link = null;
      // JobLanes has no "asleep" state: crashed() with nothing in flight only marks the lane not ready (no report, no
      // strike); the next bulk job starts a new sync worker, which sets it ready again.
      lanes.crashed('sync');
      closing.post({ type: 'shutdown' });
      timers.setTimeout(() => { try { closing.terminate(); } catch { /* already gone */ } }, CLOSE_GRACE_MS);
      log('data', 'sync worker closed after idle time');
    }, SYNC_IDLE_MS);
  }
  function stopIdleTimer(): void { if (idleTimer !== null) { timers.clearTimeout(idleTimer); idleTimer = null; } }

  const enabledSourceIds = () => sources.filter((s) => s.enabled && !needsLogin(s)).map((s) => s.id);

  function scheduleDue(): void {
    if (!read || !settings) return;
    // Logged only when queued: a job already queued or running is not a new sync.
    for (const due of dueJobs(read, sources, settings, now())) { if (enqueue(due.job)) log(due.category, due.message); }
  }

  // Rows of sources that are no longer configured are removed; never when no sources are handed over at all, so a
  // transient empty list can't wipe the file (deletedSourceIds' rule).
  function reconcileSources(): void {
    if (!read) return;
    for (const id of deletedSourceIds(read, sources)) { log('data', `removing rows of deleted source ${id}`); enqueue({ kind: 'deleteSource', sourceId: id }); }
  }

  function init(m: Extract<TvControl, { type: 'init' }>): void {
    sources = m.sources; settings = m.settings;
    d.applySettings(settings);
    // Nothing runs yet: whatever a crash left in our temp folder goes (spec addendum C: at data worker start, before
    // any lane; the quick lane's playlist import writes there too), and so do guide staging files and a half-unpacked
    // prebuilt titles file (~100 MB).
    d.mkdirs(tempDir);
    const swept = clearTempDir(d.platform.files, tempDir);
    if (swept > 0) log('data', `removed ${swept} leftover temp files`);
    sweepStagingFiles(d.platform, d.dataDir);
    d.platform.files.remove(`${tmdbPath}.part`);
    try {
      quickDb = openDatabase(d.platform, dbPath, { readOnly: false, busyTimeoutMs: 120_000, recover: true, log: (msg) => log('data', msg), onReset: (reason) => ctl({ type: 'reset', reason }) });
      read = openDatabase(d.platform, dbPath, { readOnly: true, busyTimeoutMs: 5000 });
    } catch (e) {
      ctl({ type: 'fatal', error: `data worker could not open the data file: ${errorText(e)}` });
      return;
    }
    state = 'running';
    ctl({ type: 'ready' });
    d.post({ t: 'event', ev: { kind: 'ready' } });
    lanes.setReady('quick');
    reconcileSources();
    scheduleDue();
    schedulerTimer = timers.setInterval(scheduleDue, SCHEDULER_INTERVAL_MS);
  }

  function shutdown(): void {
    state = 'stopped';
    lanes.stop();
    stopIdleTimer();
    if (schedulerTimer !== null) { timers.clearInterval(schedulerTimer); schedulerTimer = null; }
    const l = link; link = null;
    if (l) { l.post({ type: 'shutdown' }); timers.setTimeout(() => { try { l.terminate(); } catch { /* gone */ } }, CLOSE_GRACE_MS); }
    try { read?.close(); } catch { /* already closed */ }
    try { quickDb?.close(); } catch { /* already closed */ }
    read = null; quickDb = null;
  }

  function control(m: TvControl): void {
    if (m.type === 'init') { if (state === 'starting') init(m); return; }
    if (state !== 'running') return;
    switch (m.type) {
      case 'sources': {
        const gone = sources.filter((s) => !m.sources.some((n) => n.id === s.id));
        sources = m.sources;
        link?.post({ type: 'sources', sources });
        for (const s of gone) enqueue({ kind: 'deleteSource', sourceId: s.id });
        scheduleDue();
        break;
      }
      case 'settings':
        settings = m.settings; d.applySettings(settings);
        link?.post({ type: 'settings', settings });
        scheduleDue();
        break;
      case 'deleteSource': enqueue({ kind: 'deleteSource', sourceId: m.sourceId }); break;
      case 'shutdown': shutdown(); break;
      case 'debug-job': tags.set(m.job, m.tag); enqueue(m.job); break;
      case 'debug-counts': {
        const counts: Record<string, number> = {};
        for (const [k, sql] of Object.entries(COUNTS)) counts[k] = (read!.prepare(sql).get() as { c: number }).c;
        ctl({ type: 'debug-counts', tag: m.tag, counts });
        break;
      }
      default: break;   // debug-proof is the entry's (proofs.ts)
    }
  }

  return {
    handle(m) {
      if (m.t === 'ctl') { control(m.msg); return; }
      if (state !== 'running' || !read) {
        d.post({ t: 'reply', reply: { id: m.req.id, ok: false, error: state === 'stopped' ? 'data worker stopped' : 'data worker is still starting' } });
        return;
      }
      routeRendererMessage(read, m.req, (reply) => d.post({ t: 'reply', reply }), enqueue, enabledSourceIds);
    },
  };
}
