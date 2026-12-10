// Sync on the device: its own worker (tvsync-worker.ts) driven by the client (client.ts), with the app's front/background
// (AppState) and TMDB-id moves, which come from the data worker and are carried in the lists by Sync's worker.
import { AppState } from 'react-native';
import type { SyncView } from '@sbtltv/mailbox/client/sync-engine';
import { Worker } from '@ammarahmed/react-native-workers';
import type { DataClient } from '../client/data-client';
import { getSettingsStore } from '../settings/rn-store';
import { startMovesRunner } from '../lists/moves';
import { createSyncClient, type TvSyncClient } from './client';
import type { FromSyncHost, ToSyncHost } from './host-protocol';

export interface StartSyncDeps {
  base: string; client: DataClient | null; log: (m: string) => void;
  onView: (v: SyncView) => void; onListsChanged: () => void;
}

export async function startSyncClient(d: StartSyncDeps): Promise<TvSyncClient> {
  const settings = await getSettingsStore();
  const sync = createSyncClient({
    base: d.base, log: d.log, onView: d.onView, onListsChanged: d.onListsChanged, settings,
    spawn: (onMessage, onExit) => {
      const w = new Worker('../worker/tvsync-worker', { nativeModules: true });
      w.onmessage = (e: { data: FromSyncHost }) => onMessage(e.data);
      w.onerror = (e: unknown) => onExit(String((e as { message?: string }).message ?? e));
      return { post: (m: ToSyncHost) => w.postMessage(m), terminate: () => w.terminate() };
    },
  });

  // TMDB-id moves: at start and after every TMDB match pass (as desktop's useApplyTmdbMoves); confirmed only once carried
  const moves = d.client && startMovesRunner({ query: d.client.query, carry: (m) => sync.moves(m) });
  const runMoves = () => { void moves?.run().catch((e: unknown) => d.log(`TMDB moves not applied (${e instanceof Error ? e.name : 'error'})`)); };
  runMoves();
  const offMoves = d.client?.subscribe((ev) => { if (ev.kind === 'sync' && ev.progress.stage === 'tmdb' && ev.progress.state === 'finished') runMoves(); });

  void sync.lifecycle(AppState.currentState === 'active' ? 'active' : 'background').catch(() => {});
  const app = AppState.addEventListener('change', (s) => { if (s === 'active' || s === 'background') void sync.lifecycle(s).catch(() => {}); });
  const close = sync.close;
  return { ...sync, close: () => { app.remove(); offMoves?.(); close(); } };
}
