// Sync on the device: its own worker (tvsync-worker.ts) driven by the client (client.ts), with the app's front/background
// (AppState) and TMDB-id moves, which come from the data worker and are carried in the lists by Sync's worker.
import { AppState } from 'react-native';
import type { SyncView } from '@sbtltv/mailbox/client/sync-engine';
import { Worker } from '@ammarahmed/react-native-workers';
import type { DataClient } from '../client/data-client';
import { getSettingsStore } from '../settings/rn-store';
import { watchMoves } from '../lists/moves';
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

  // TMDB-id moves: confirmed only once carried (lists/moves.ts watchMoves)
  const offMoves = d.client && watchMoves({ client: d.client, carry: (m) => sync.moves(m), log: d.log });

  void sync.lifecycle(AppState.currentState === 'active' ? 'active' : 'background').catch(() => {});
  const app = AppState.addEventListener('change', (s) => { if (s === 'active' || s === 'background') void sync.lifecycle(s).catch(() => {}); });
  const close = sync.close;
  return { ...sync, close: () => { app.remove(); offMoves?.(); close(); } };
}
