// The data worker. C1: runs the self-tests itself, then starts the sync worker NESTED (the spec's shape) and has it
// run them too; the cancel test terminates the sync worker mid-download and checks the partial file is gone.
// C2 turns this into the coordinator (write connection first, then read; routeRendererMessage; lanes).
import './prelude';   // must stay first
import { Worker } from '@ammarahmed/react-native-workers';
import { native } from '../native/sbtl-native';
import { runSelfTests } from '../selftest/runner';
import { dbSuite } from '../selftest/db.selftest';
import { filesSuite } from '../selftest/files.selftest';
import { netSuite } from '../selftest/net.selftest';
import { workerSuite } from '../selftest/worker.selftest';
import type { ProbeReply, ProofReply, ProofRequest } from './protocol';

declare const self: { onmessage: ((e: { data: ProofRequest }) => void) | null; postMessage(v: ProofReply): void };

function startSync(onMessage: (d: ProofReply | ProbeReply) => void): Worker {
  const w = new Worker('./sync-worker', { nativeModules: true });
  w.onmessage = (e: { data: ProofReply | ProbeReply }) => onMessage(e.data);
  w.onerror = (e: unknown) => onMessage({ error: `sync worker: ${String((e as { message?: string }).message ?? e)}` });
  return w;
}

self.onmessage = async (e) => {
  try {
    if (e.data.cmd === 'selftest') {
      self.postMessage({ runtime: 'data', results: await runSelfTests([dbSuite, filesSuite, netSuite, workerSuite]) });
      const w = startSync((d) => { if (!('probe' in d)) { self.postMessage(d); w.terminate(); } });
      w.postMessage({ cmd: 'selftest' });
    }
    if (e.data.cmd === 'cancel-test') {
      const w = startSync(async (d) => {
        if (!('probe' in d)) { self.postMessage(d); w.terminate(); return; }
        // Runs outside the onmessage try (a later callback): failures still answer, never an unhandled rejection.
        try {
          const part = d.probe; const before = native.size(part);
          w.terminate();
          const t0 = Date.now();
          while (native.exists(part) && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 100));
          const gone = !native.exists(part);
          if (!gone) native.remove(part);   // never leave the probe's file behind either way
          self.postMessage({ runtime: 'sync', cancel: { ok: gone, detail: `${before} bytes when terminated; ${gone ? `gone after ${Date.now() - t0} ms` : 'STILL THERE after 5 s'}` } });
        } catch (err) { self.postMessage({ error: `cancel test: ${err instanceof Error ? err.message : String(err)}` }); }
      });
      w.postMessage({ cmd: 'cancel-test' });
    }
    if (e.data.cmd !== 'selftest' && e.data.cmd !== 'cancel-test') self.postMessage({ error: `unknown command ${String((e.data as { cmd?: unknown }).cmd)}` });
  } catch (err) { self.postMessage({ error: err instanceof Error ? err.message : String(err) }); }
};
