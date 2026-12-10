// DEBUG ONLY: one Sync client for the debug screen (spec 2026-12-06 section 8), started on first use with the relay the
// tester picks; switching relays needs a relaunch. Logs go to logcat as "SYNC ..." (event names only).
import type { SyncView } from '@sbtltv/mailbox/client/sync-engine';
import type { DataClient } from '../client/data-client';
import type { TvSyncClient } from '../sync/client';
import { startSyncClient } from '../sync/rn-sync';

let started: Promise<TvSyncClient> | null = null;
let base: string | null = null;
const views = new Set<(v: SyncView) => void>();
const lists = new Set<() => void>();

export function debugSync(want: string, client: DataClient | null): Promise<TvSyncClient> {
  if (started) return started;
  base = want;
  const p = startSyncClient({
    base: want, client, log: (m) => console.log(`SYNC ${m}`),
    onView: (v) => { for (const f of views) f(v); }, onListsChanged: () => { for (const f of lists) f(); },
  });
  started = p;
  p.catch(() => { started = null; base = null; });
  return p;
}
export const debugSyncBase = () => base;
export const runningDebugSync = () => started;
export function onDebugSyncView(f: (v: SyncView) => void): () => void { views.add(f); return () => { views.delete(f); }; }
export function onDebugListsChanged(f: () => void): () => void { lists.add(f); return () => { lists.delete(f); }; }
