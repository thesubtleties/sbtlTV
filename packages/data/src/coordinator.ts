import type { DataSettings, Source, SyncProgress } from '@sbtltv/core';
import type { Db } from './platform.js';
import type { SyncJob } from './router.js';
import { runQuery } from './queries.js';
import { dueSyncs } from './scheduler.js';
import { jobFromKey, type StrikeStore } from './job-strikes.js';

export function stageOf(job: SyncJob): SyncProgress['stage'] | null {
  switch (job.kind) {
    case 'channels': case 'importPlaylist': return 'channels';
    case 'vod': return 'vod';
    case 'episodes': return 'episodes';
    case 'rematch': return 'epg';
    default: return null;
  }
}

// A failed-stage progress for a job (null for jobs no stage banner shows: deletes, details, clearAll).
function stageFailed(job: SyncJob, message: string, extra: Partial<SyncProgress> = {}): SyncProgress | null {
  const stage = stageOf(job);
  if (!stage || !('sourceId' in job)) return null;
  return { sourceId: job.sourceId, stage, state: 'failed', message, ...extra, ...(job.kind === 'episodes' ? { seriesId: job.seriesId } : {}) };
}

// The worker died mid-job: the renderer is told the stage failed so its banner clears.
export function workerStoppedProgress(job: SyncJob): SyncProgress | null {
  return stageFailed(job, 'sync worker stopped unexpectedly; retrying');
}

export const PARKED_MESSAGE = 'Stopped after crashing twice. Sync again to retry.';
// The series view shows this next to its own "Try again" button.
export const PARKED_EPISODES_MESSAGE = 'Stopped after crashing twice.';

// A job parked by the two-strikes rule (lanes.ts, job-strikes.ts): the stage shows as failed, with the way out.
export function parkedProgress(job: SyncJob): SyncProgress | null {
  return stageFailed(job, job.kind === 'episodes' ? PARKED_EPISODES_MESSAGE : PARKED_MESSAGE, { parked: true });
}

export function parkedProgressForKey(key: string): SyncProgress | null {
  const job = jobFromKey(key);
  return job ? parkedProgress(job) : null;
}

// What to tell a renderer as it connects: every parked job of a source that is still configured (a deleted source's
// parks are cleared, but a delete that happened while the app was closed is only reconciled later).
export function parkedReports(store: StrikeStore, configuredSourceIds: string[]): SyncProgress[] {
  const ids = new Set(configuredSourceIds);
  return store.listParked().map(jobFromKey).filter((j): j is NonNullable<typeof j> => j !== null && ids.has(j.sourceId))
    .map(parkedProgress).filter((p): p is SyncProgress => p !== null);
}

// Sources with parked jobs that are no longer configured (deleted while the app was closed, with no rows left to
// reconcile). Nothing when no sources are handed over, so a transient empty list never clears anything.
export function orphanStrikeSources(store: StrikeStore, configuredSourceIds: string[]): string[] {
  if (configuredSourceIds.length === 0) return [];
  const ids = new Set(configuredSourceIds);
  const out = new Set<string>();
  for (const key of store.listParked()) { const j = jobFromKey(key); if (j && !ids.has(j.sourceId)) out.add(j.sourceId); }
  return [...out].sort();
}

// Start-up: a job still marked running died with the process (job-strikes.ts recoverInterrupted).
export function recoverStrikes(store: StrikeStore, log: (message: string) => void): void {
  for (const key of store.recoverInterrupted()) log(`job ${key} was running when the data process stopped`);
}

// Sources whose settings changed (a new URL may fix a crash): their strikes are forgotten.
export function changedSourceIds(prev: Source[], next: Source[]): string[] {
  const before = new Map(prev.map((s) => [s.id, JSON.stringify(s)]));
  return next.filter((s) => before.has(s.id) && before.get(s.id) !== JSON.stringify(s)).map((s) => s.id);
}

export function dueJobs(db: Db, sources: Source[], settings: DataSettings, nowMs: number): { job: SyncJob; category: string; message: string }[] {
  const metas = runQuery(db, { id: 0, type: 'syncStatus' }) as Parameters<typeof dueSyncs>[0];
  const out: { job: SyncJob; category: string; message: string }[] = [];
  for (const d of dueSyncs(metas, sources, settings, nowMs)) {
    // By id, never by name (a name can say who the provider is); the log shows it as [source N].
    if (d.channels) out.push({ job: { kind: 'channels', sourceId: d.sourceId }, category: 'sync', message: `Source ${d.sourceId} is stale, syncing...` });
    if (d.vod) out.push({ job: { kind: 'vod', sourceId: d.sourceId }, category: 'vod', message: `Source ${d.sourceId} is stale, syncing VOD...` });
  }
  return out;
}

// Rows for sources that are no longer configured (a delete that arrived while the process was down). Skipped when no
// sources are handed over at all, so a transient empty list can never wipe the file.
export function deletedSourceIds(db: Db, sources: Source[]): string[] {
  if (sources.length === 0) return [];
  const stored = db.prepare(`
    select source_id from sources_meta union select source_id from channels
    union select source_id from vod_movies union select source_id from vod_series`).all() as { source_id: string }[];
  const configured = new Set(sources.map((s) => s.id));
  return stored.map((r) => r.source_id).filter((id) => !configured.has(id));
}
