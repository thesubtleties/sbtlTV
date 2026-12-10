// Sync on the device: the sync file in the app's private documents (read once, written natively), the Keystore, the
// relay (native proof-of-work), the lists file, the settings store, and the app's front/background (AppState).
import { AppState } from 'react-native';
import type { SyncView } from '@sbtltv/mailbox/client/sync-engine';
import { Transport } from '@sbtltv/mailbox/client/transport';
import { TV_VERSION } from '../app-version';
import type { DataClient } from '../client/data-client';
import { getListsStore } from '../lists/rn-lists';
import { startMovesRunner } from '../lists/moves';
import { native } from '../native/sbtl-native';
import { makeNativePow } from '../receive/pow';
import { relayFetch } from '../receive/relay-fetch';
import { getSettingsStore } from '../settings/rn-store';
import { createTvSync, type TvSync } from './service';
import { keystoreSealer, openTvSyncFiles } from './tv-files';
import { nativeBoxCodec } from './native-box';

export async function startTvSync(d: { base: string; client: DataClient | null; log: (m: string) => void; onView: (v: SyncView) => void }): Promise<TvSync & { close(): void }> {
  const files = await openTvSyncFiles(`${native.dirs().document}/sync-state.json`, {
    async read(p) { if (!native.exists(p)) return null; let t = ''; for await (const c of native.readText(p, 65536)) t += c; return t; },
    writeAtomic: (p, t) => native.writeAtomic(p, t), remove: (p) => (native.exists(p) ? native.removeAsync(p) : Promise.resolve()), rename: (a, b) => native.rename(a, b),
  }, d.log);
  const lists = getListsStore();
  const pow = makeNativePow(native);
  const sync = createTvSync({
    files, sealer: keystoreSealer(native), box: nativeBoxCodec(native), lists, settings: await getSettingsStore(), log: d.log, onView: d.onView,
    transport: (auth) => new Transport({ base: d.base, version: TV_VERSION, app: 'tv', fetch: relayFetch, auth, solvePow: pow }),
  });

  // TMDB-id moves: at start and after every TMDB match pass (as desktop's useApplyTmdbMoves); a failure confirms nothing
  const moves = d.client && startMovesRunner({ store: lists, query: d.client.query, record: (r) => sync.engine.record(r) });
  const runMoves = () => { void moves?.run().catch((e: unknown) => d.log(`TMDB moves not applied (${e instanceof Error ? e.name : 'error'})`)); };
  runMoves();
  const offMoves = d.client?.subscribe((ev) => { if (ev.kind === 'sync' && ev.progress.stage === 'tmdb' && ev.progress.state === 'finished') runMoves(); });

  sync.lifecycle(AppState.currentState === 'active' ? 'active' : 'background');
  const app = AppState.addEventListener('change', (s) => { if (s === 'active' || s === 'background') sync.lifecycle(s); });
  return { ...sync, close: () => { app.remove(); offMoves?.(); sync.engine.stop(); } };
}
