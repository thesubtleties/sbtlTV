/**
 * The sync worker's logic (desktop's sync-worker.ts is the model): the bulk lane on its own write connection, one job
 * at a time from the data worker, reporting log lines, progress, changed tables and completion back. The data worker
 * opened (and if needed recovered or migrated) the file first, so this writer never recovers. Runtime pieces are
 * passed in, so this runs under vitest on real SQLite.
 */
import type { DataSettings, DataTable, Source, SyncProgress } from '@sbtltv/core';
import { openDatabase, PREBUILT_RELEASES_URL, runJob, type Db, type Platform, type StageContext, type SyncJob } from '@sbtltv/data';
import { cleanErrorText } from '../../../electron/src/log-redact';
import type { FromSync, SyncInit, ToSync } from './protocol';

export interface SyncRunnerDeps {
  platform: Platform;
  mkdirs(path: string): void;
  post(m: FromSync): void;
  exit(): void;
  applySettings(s: DataSettings): void;   // LAN rule for this runtime
  run?: (ctx: StageContext, sources: Source[], job: SyncJob) => Promise<void>;   // tests only; runJob otherwise
}

export const ALIVE_EVERY_MS = 30_000;

// Every log line built from an error goes through the redactor: provider errors can carry URLs with logins.
const errorText = (e: unknown) => cleanErrorText(e instanceof Error ? e.stack ?? e.message : String(e));

export function createSyncRunner(d: SyncRunnerDeps): { handle(m: ToSync): void } {
  let db: Db | null = null;
  let init: SyncInit | null = null;
  let sources: Source[] = [];
  let settings: DataSettings | null = null;
  const log = (category: string, message: string) => d.post({ type: 'log', category, message });

  function ctx(): StageContext {
    const i = init!;
    return {
      db: db!, platform: d.platform, tempDir: i.tempDir, tmdbPath: i.tmdbPath, stagingDir: i.stagingDir, allowLanSources: settings!.allowLanSources,
      // TV only: the nightly prebuilt titles file from the cache repo's releases (desktop builds its own).
      prebuiltTitles: { releasesUrl: PREBUILT_RELEASES_URL },
      log: (c, m) => log(c, cleanErrorText(m)),
      // A failure's message reaches the screen: logins never.
      progress: (p: SyncProgress) => d.post({ type: 'progress', progress: p.message ? { ...p, message: cleanErrorText(p.message) } : p }),
      changed: (tables: DataTable[], sourceId) => d.post({ type: 'changed', tables, sourceId }),
    };
  }

  return {
    handle(m) {
      switch (m.type) {
        case 'init': {
          init = m; sources = m.sources; settings = m.settings;
          d.applySettings(settings);
          try {
            // The data worker's first writer checked and migrated the file at start; this one only opens it.
            db = openDatabase(d.platform, m.dbPath, { readOnly: false, busyTimeoutMs: 120_000, recover: false, skipCheck: true, log: (msg) => log('data', msg) });
          } catch (e) {
            d.post({ type: 'fatal', error: `sync worker could not open the data file: ${errorText(e)}` });
            return;
          }
          d.post({ type: 'ready' });
          break;
        }
        case 'sources': sources = m.sources; break;
        case 'settings': settings = m.settings; d.applySettings(settings); break;
        case 'job': {
          if (!db || !init) { log('data', 'sync worker got a job before init'); d.post({ type: 'job-finished' }); return; }
          const job = m.job;
          // The temp folder lives in the cache, which Android or the user may empty while the app runs.
          d.mkdirs(init.tempDir);
          // Heard while the job runs (only when this thread is free between steps; a long synchronous step is
          // covered by the watchdog's 10 minutes).
          const alive = setInterval(() => d.post({ type: 'alive' }), ALIVE_EVERY_MS);
          (d.run ?? runJob)(ctx(), sources, job)
            .catch((e) => log('sync', `Job ${job.kind} crashed: ${errorText(e)}`))
            .finally(() => { clearInterval(alive); d.post({ type: 'job-finished' }); });
          break;
        }
        case 'shutdown':
          try { db?.close(); } catch { /* already closed */ }
          db = null;
          d.exit();
          break;
        default: break;   // debug-proof belongs to the entry
      }
    },
  };
}
