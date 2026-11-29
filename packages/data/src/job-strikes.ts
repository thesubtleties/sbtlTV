/**
 * Job strikes: a job that takes its worker (or the whole process) down twice in a row is parked instead of retried
 * forever. Kept in its own small SQLite file next to the data file, so a strike is written immediately even while a
 * sync holds a long write transaction on the data file. Any failure here falls back to memory: the store must never
 * stop a job from running (that is today's behaviour, retry forever).
 */
import type { Db, Log, Platform } from './platform.js';
import type { SyncJob } from './router.js';

export const STRIKES_TO_PARK = 2;

// Ids only, never names. Jobs that carry data (an imported playlist, detail fields) are new work every time: no key.
export function jobKey(job: SyncJob): string | null {
  switch (job.kind) {
    case 'channels': case 'vod': case 'rematch': case 'deleteSource': return `${job.kind}:${job.sourceId}`;
    case 'episodes': return `episodes:${job.seriesId}`;
    case 'clearAll': return 'clearAll';
    default: return null;
  }
}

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
  /** Every parked job, sorted (start-up reports them all: a park is not silent across runs). */
  listParked(): string[];
  unpark(key: string): void;
  /** At start-up: jobs still marked running died with the process. Each gets a strike; returns their keys. */
  recoverInterrupted(): string[];
  close(): void;
}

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
    recoverInterrupted: () => {
      const out: string[] = [];
      for (const [k, r] of rows) if (r.inFlight) { r.inFlight = false; r.strikes++; out.push(k); }
      return out.sort();
    },
    close: () => {},
  };
}

class FileStrikes implements StrikeStore {
  constructor(private db: Db) {}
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
  recoverInterrupted(): string[] {
    const keys = (this.db.prepare('select key from job_strikes where in_flight = 1 order by key').all() as { key: string }[]).map((r) => r.key);
    if (keys.length) this.db.exec('update job_strikes set strikes = strikes + 1, in_flight = 0 where in_flight = 1');
    return keys;
  }
  close(): void { this.db.close(); }
}

function openFile(platform: Platform, path: string, appVersion: string): StrikeStore {
  const db = platform.openDb(path, { readOnly: false, busyTimeoutMs: 1000 });
  try {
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
    crashed: (k) => call((s) => s.crashed(k)), isParked: (k) => call((s) => s.isParked(k)), listParked: () => call((s) => s.listParked()), unpark: (k) => call((s) => s.unpark(k)),
    recoverInterrupted: () => call((s) => s.recoverInterrupted()), close: () => call((s) => s.close()),
  };
}

export function openStrikeStore(platform: Platform, path: string, appVersion: string, log: Log): StrikeStore {
  try { return guarded(openFile(platform, path, appVersion), log); } catch (e) {
    log(`job state file unusable (${message(e)}); recreating it`);
    try {
      for (const p of [path, `${path}-wal`, `${path}-shm`]) platform.files.remove(p);
      return guarded(openFile(platform, path, appVersion), log);
    } catch (e2) {
      log(`job state file still unusable (${message(e2)}); strikes kept in memory`);
      return memoryStrikes();
    }
  }
}
