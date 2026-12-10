// The data worker (spec section 1): owns the data file through the coordinator; the UI talks to it with the client.
// Jobs run on two on-demand workers (bulk and quick lanes), both sync-worker.ts.
// Logic lives in coordinator.ts (tested on the host); this file only wires it to react-native-workers.
import './prelude';   // must stay first
import { Worker } from '@ammarahmed/react-native-workers';
import { setRedactor } from '@sbtltv/data';
import { cleanErrorText } from '../../../electron/src/log-redact';
import { native } from '../native/sbtl-native';
import { rnPlatform } from '../platform';
import { createCoordinator, type SyncLink } from './coordinator';
import { applyLanRule } from './lan-rule';
import { runProof } from './proofs';
import type { FromData, FromSync, ToData } from './protocol';

declare const self: { onmessage: ((e: { data: ToData }) => void) | null; postMessage(v: FromData): void };

// Errors this runtime stores (a source's sync error) are cleaned of logins first; the data package refuses otherwise.
setRedactor(cleanErrorText);
const { document: dataDir, cache: cacheDir } = native.dirs();

const coordinator = createCoordinator({
  platform: rnPlatform(), dataDir, cacheDir, mkdirs: (p) => native.mkdirs(p),
  post: (m) => self.postMessage(m),
  applySettings: applyLanRule,
  // TMDB-id moves: Sync's worker carries them in the lists, then the UI confirms them (host/moves.ts, src/lists/moves.ts).
  tmdbMoves: 'ui',
  // Both lanes run the same worker code (sync-worker.ts); the lane only names it in logs.
  startWorker: (_lane, onMessage, onExit): SyncLink => {
    const w = new Worker('./sync-worker', { nativeModules: true });
    w.onmessage = (e: { data: FromSync }) => onMessage(e.data);
    w.onerror = (e: unknown) => onExit(String((e as { message?: string }).message ?? e));
    return { post: (m) => w.postMessage(m), terminate: () => w.terminate() };
  },
});

self.onmessage = (e) => {
  const m = e.data;
  if (m.t === 'ctl' && m.msg.type === 'debug-proof') { void runProof(m.msg.cmd, (reply) => self.postMessage({ t: 'ctl', reply: { type: 'debug-proof', reply } })); return; }
  coordinator.handle(m);
};
