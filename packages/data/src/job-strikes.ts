/**
 * Job strikes: a job that takes its worker (or the whole process) down twice in a row is parked instead of retried
 * forever. Kept in its own small SQLite file next to the data file, so a strike is written immediately even while a
 * sync holds a long write transaction on the data file. Any failure here falls back to memory: the store must never
 * stop a job from running (that is today's behaviour, retry forever).
 */
import type { Log, Platform } from './platform.js';
import type { SyncJob } from './router.js';

export const STRIKES_TO_PARK = 2;

type KeyedJob = Extract<SyncJob, { kind: 'channels' | 'vod' | 'rematch' | 'episodes' }>;

// Ids only, never names. Jobs that carry data (an imported playlist, detail fields) are new work every time, and
// source cleanup (deleteSource, clearAll) is tiny and must always run: no key, never parked.
export function jobKey(job: SyncJob): string | null {
  switch (job.kind) {
    case 'channels': case 'vod': case 'rematch': return `${job.kind}:${job.sourceId}`;
    case 'episodes': return `episodes:${job.seriesId}`;
    default: return null;
  }
}

// The inverse of jobKey. A series id is `${sourceId}_${providerId}` (source ids are uuids, never containing '_').
export function jobFromKey(key: string): KeyedJob | null {
  const i = key.indexOf(':');
  if (i < 0) return null;
  const kind = key.slice(0, i); const id = key.slice(i + 1);
  if (!id) return null;
  if (kind === 'channels' || kind === 'vod' || kind === 'rematch') return { kind, sourceId: id };
  if (kind === 'episodes') { const u = id.indexOf('_'); return u > 0 ? { kind, sourceId: id.slice(0, u), seriesId: id } : null; }
  return null;
}

const keyOfSource = (key: string, sourceId: string) => { const j = jobFromKey(key); return j !== null && j.sourceId === sourceId; };

export interface StrikeStore {
  /** The job is about to run. */
  started(key: string): void;
  /** The job ended (finished, or failed with an error rather than a crash): its strikes reset. */
  finished(key: string): void;
  /** The job stopped for a normal reason (shutdown, the app left the screen): no strike, no reset. */
  abandon(key: string): void;
  /** The job's worker died: one more strike. Returns the strikes in a row now. */
  crashed(key: string): number;
  isParked(key: string): boolean;
  /** Every parked job, sorted. */
  listParked(): string[];
  unpark(key: string): void;
  /** A source was deleted or its settings changed: forget its jobs (parked or not). */
  clearSource(sourceId: string): void;
  /**
   * At start-up: jobs still marked running died with the process. A job that was running alone gets a strike; when
   * several were running, the culprit is unknown and none is struck. Returns the keys struck.
   */
  recoverInterrupted(): string[];
  close(): void;
}

// Until a coordinator hands over its store: today's behaviour, never park.
export const noStrikes: StrikeStore = {
  started() {}, finished() {}, abandon() {}, crashed: () => 0, isParked: () => false, listParked: () => [], unpark() {},
  clearSource() {}, recoverInterrupted: () => [], close() {},
};

export function memoryStrikes(): StrikeStore {
  const rows = new Map<string, { strikes: number; inFlight: boolean }>();
  const row = (k: string) => { let r = rows.get(k); if (!r) { r = { strikes: 0, inFlight: false }; rows.set(k, r); } return r; };
  return {
    started: (k) => { row(k).inFlight = true; },
    finished: (k) => { rows.delete(k); },
    abandon: (k) => { const r = rows.get(k); if (r) r.inFlight = false; },
    crashed: (k) => { const r = row(k); r.inFlight = false; r.strikes++; return r.strikes; },
    isParked: (k) => (rows.get(k)?.strikes ?? 0) >= STRIKES_TO_PARK,
    listParked: () => [...rows].filter(([, r]) => r.strikes >= STRIKES_TO_PARK).map(([k]) => k).sort(),
    unpark: (k) => { rows.delete(k); },
    clearSource: (id) => { for (const k of [...rows.keys()]) if (keyOfSource(k, id)) rows.delete(k); },
    recoverInterrupted: () => {
      const running = [...rows].filter(([, r]) => r.inFlight);
      for (const [, r] of running) r.inFlight = false;
      if (running.length !== 1) return [];
      running[0][1].strikes++;
      return [running[0][0]];
    },
    close: () => {},
  };
}

class FileStrikes implements StrikeStore {
  constructor(private db: ReturnType<Platform['openDb']>) {}
  started(k: string): void { this.db.prepare('insert into job_strikes(key, strikes, in_flight) values (?, 0, 1) on conflict(key) do update set in_flight = 1').run(k); }
  finished(k: string): void { this.db.prepare('delete from job_strikes where key = ?').run(k); }
  abandon(k: string): void { this.db.prepare('update job_strikes set in_flight = 0 where key = ?').run(k); }
  crashed(k: string): number {
    this.db.prepare('insert into job_strikes(key, strikes, in_flight) values (?, 1, 0) on conflict(key) do update set strikes = strikes + 1, in_flight = 0').run(k);
    return (this.db.prepare('select strikes from job_strikes where key = ?').get(k) as { strikes: number }).strikes;
  }
  isParked(k: string): boolean {
    const r = this.db.prepare('select strikes from job_strikes where key = ?').get(k) as { strikes: number } | undefined;
    return (r?.strikes ?? 0) >= STRIKES_TO_PARK;
  }
  listParked(): string[] {
    return (this.db.prepare('select key from job_strikes where strikes >= ? order by key').all(STRIKES_TO_PARK) as { key: string }[]).map((r) => r.key);
  }
  unpark(k: string): void { this.finished(k); }
  clearSource(id: string): void {
    const keys = (this.db.prepare('select key from job_strikes').all() as { key: string }[]).map((r) => r.key).filter((k) => keyOfSource(k, id));
    for (const k of keys) this.finished(k);
  }
  recoverInterrupted(): string[] {
    const keys = (this.db.prepare('select key from job_strikes where in_flight = 1 order by key').all() as { key: string }[]).map((r) => r.key);
    if (keys.length === 1) this.db.prepare('update job_strikes set strikes = strikes + 1, in_flight = 0 where key = ?').run(keys[0]);
    else if (keys.length > 1) this.db.exec('update job_strikes set in_flight = 0 where in_flight = 1');
    return keys.length === 1 ? keys : [];
  }
  close(): void { this.db.close(); }
}

function openFile(platform: Platform, path: string, appVersion: string): StrikeStore {
  const db = platform.openDb(path, { readOnly: false, busyTimeoutMs: 1000 });
  try {
    // WAL + NORMAL: a strike write costs no fsync on the data process thread, and still survives a process crash
    // (only a power cut can lose the last write, which only loses a strike count).
    db.exec('pragma journal_mode = wal');
    db.exec('pragma synchronous = normal');
    db.exec('create table if not exists job_strikes(key text primary key, strikes integer not null, in_flight integer not null)');
    db.exec('create table if not exists meta(key text primary key, value text not null)');
    const v = db.prepare("select value from meta where key = 'app_version'").get() as { value: string } | undefined;
    // A new app version gets a clean slate: the crash may be fixed.
    if (v?.value !== appVersion) {
      db.exec('delete from job_strikes');
      db.prepare("insert into meta(key, value) values ('app_version', ?) on conflict(key) do update set value = excluded.value").run(appVersion);
    }
    return new FileStrikes(db);
  } catch (e) {
    try { db.close(); } catch { /* closing a broken file */ }
    throw e;
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Every call is guarded: a failing file degrades to the memory store for the rest of the run.
function guarded(inner: StrikeStore, log: Log): StrikeStore {
  let store = inner;
  let failed = false;
  const call = <T>(f: (s: StrikeStore) => T): T => {
    try { return f(store); } catch (e) {
      if (failed) throw e;
      failed = true;
      log(`job state file failed (${message(e)}); strikes kept in memory for this run`);
      try { store.close(); } catch { /* already broken */ }
      store = memoryStrikes();
      return f(store);
    }
  };
  return {
    started: (k) => call((s) => s.started(k)), finished: (k) => call((s) => s.finished(k)), abandon: (k) => call((s) => s.abandon(k)),
    crashed: (k) => call((s) => s.crashed(k)), isParked: (k) => call((s) => s.isParked(k)), listParked: () => call((s) => s.listParked()),
    unpark: (k) => call((s) => s.unpark(k)), clearSource: (id) => call((s) => s.clearSource(id)),
    recoverInterrupted: () => call((s) => s.recoverInterrupted()), close: () => call((s) => s.close()),
  };
}

export function openStrikeStore(platform: Platform, path: string, appVersion: string, log: Log): StrikeStore {
  try { return guarded(openFile(platform, path, appVersion), log); } catch (e) {
    log(`job state file unusable (${message(e)}); recreating it`);
    try {
      for (const p of [path, `${path}-wal`, `${path}-shm`, `${path}-journal`]) platform.files.remove(p);
      return guarded(openFile(platform, path, appVersion), log);
    } catch (e2) {
      log(`job state file still unusable (${message(e2)}); strikes kept in memory`);
      return memoryStrikes();
    }
  }
}
