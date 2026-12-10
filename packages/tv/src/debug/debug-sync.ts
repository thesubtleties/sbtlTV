// DEBUG ONLY: one TV Sync for the debug screen (spec 2026-12-06 section 8), started on first use with the relay the
// tester picks; switching relays needs a relaunch. Logs go to logcat as "SYNC ..." (event names only).
import type { SyncView } from '@sbtltv/mailbox/client/sync-engine';
import type { DataClient } from '../client/data-client';
import { startTvSync } from '../sync/rn-sync';
import type { TvSync } from '../sync/service';

let started: Promise<TvSync & { close(): void }> | null = null;
let base: string | null = null;
const views = new Set<(v: SyncView) => void>();

export function debugSync(want: string, client: DataClient | null): Promise<TvSync & { close(): void }> {
  if (!started) {
    base = want;
    started = startTvSync({ base: want, client, log: (m) => console.log(`SYNC ${m}`), onView: (v) => { for (const f of views) f(v); } });
    started.catch(() => { started = null; base = null; });
  }
  return started;
}
export const debugSyncBase = () => base;
export const runningDebugSync = () => started;
export function onDebugSyncView(f: (v: SyncView) => void): () => void { views.add(f); return () => { views.delete(f); }; }
