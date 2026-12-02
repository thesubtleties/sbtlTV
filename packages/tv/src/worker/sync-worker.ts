// The sync worker (bulk lane). C1: proves a NESTED worker gets op-sqlite + sbtl-native by running the same
// self-tests as the UI; also the cancel probe (a terminated runtime's download stops and its file goes).
// C2 makes this the bulk-lane runner.
import './prelude';   // must stay first
import { runSelfTests } from '../selftest/runner';
import { dbSuite } from '../selftest/db.selftest';
import { filesSuite } from '../selftest/files.selftest';
import { netSuite } from '../selftest/net.selftest';
import { startCancelProbe, workerSuite } from '../selftest/worker.selftest';
import type { ProbeReply, ProofReply, ProofRequest } from './protocol';

declare const self: { onmessage: ((e: { data: ProofRequest }) => void) | null; postMessage(v: ProofReply | ProbeReply): void };
self.onmessage = async (e) => {
  try {
    if (e.data.cmd === 'selftest') self.postMessage({ runtime: 'sync', results: await runSelfTests([dbSuite, filesSuite, netSuite, workerSuite]) });
    // Starts a large download and reports the .part path once bytes land; the data worker then terminates us.
    if (e.data.cmd === 'cancel-test') self.postMessage({ probe: await startCancelProbe() });
  } catch (err) { self.postMessage({ error: err instanceof Error ? err.message : String(err) }); }
};
