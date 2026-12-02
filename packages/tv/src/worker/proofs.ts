// The debug screen's worker proofs (C1): self-tests here and in a NESTED sync worker, and the cancel test (a sync
// worker terminated mid-download must lose its partial file). Each proof starts its OWN sync worker, never the
// coordinator's, so a proof can't disturb a running sync.
import { Worker } from '@ammarahmed/react-native-workers';
import { native } from '../native/sbtl-native';
import { runSelfTests } from '../selftest/runner';
import { dbSuite } from '../selftest/db.selftest';
import { filesSuite } from '../selftest/files.selftest';
import { netSuite } from '../selftest/net.selftest';
import { workerSuite } from '../selftest/worker.selftest';
import type { FromSync, ProofReply } from './protocol';

function startProofWorker(onMessage: (d: FromSync) => void): Worker {
  const w = new Worker('./sync-worker', { nativeModules: true });
  w.onmessage = (e: { data: FromSync }) => onMessage(e.data);
  w.onerror = (e: unknown) => onMessage({ type: 'debug-proof', reply: { error: `sync worker: ${String((e as { message?: string }).message ?? e)}` } });
  return w;
}

export async function runProof(cmd: 'selftest' | 'cancel-test', reply: (r: ProofReply) => void): Promise<void> {
  try {
    if (cmd === 'selftest') {
      reply({ runtime: 'data', results: await runSelfTests([dbSuite, filesSuite, netSuite, workerSuite]) });
      const w = startProofWorker((d) => { if (d.type === 'debug-proof') { reply(d.reply); w.terminate(); } });
      w.postMessage({ type: 'debug-proof', cmd: 'selftest' });
      return;
    }
    const w = startProofWorker(async (d) => {
      if (d.type === 'debug-proof') { reply(d.reply); w.terminate(); return; }
      if (d.type !== 'probe') return;
      // A later callback, outside the caller's try: failures still answer, never an unhandled rejection.
      try {
        const part = d.part; const before = native.size(part);
        w.terminate();
        const t0 = Date.now();
        while (native.exists(part) && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 100));
        const gone = !native.exists(part);
        if (!gone) native.remove(part);   // never leave the probe's file behind either way
        reply({ runtime: 'sync', cancel: { ok: gone, detail: `${before} bytes when terminated; ${gone ? `gone after ${Date.now() - t0} ms` : 'STILL THERE after 5 s'}` } });
      } catch (err) { reply({ error: `cancel test: ${err instanceof Error ? err.message : String(err)}` }); }
    });
    w.postMessage({ type: 'debug-proof', cmd: 'cancel-test' });
  } catch (err) { reply({ error: err instanceof Error ? err.message : String(err) }); }
}
