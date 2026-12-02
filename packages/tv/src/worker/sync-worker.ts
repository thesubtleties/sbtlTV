// A job worker, started by the data worker for either lane (bulk syncs, or quick jobs) when that lane gets a job. Logic lives in sync-runner.ts
// (tested on the host); this file only wires it to react-native-workers. Also answers the debug screen's proofs
// (self-tests in a nested worker; the cancel probe).
import './prelude';   // must stay first
import { setRedactor } from '@sbtltv/data';
import { cleanErrorText } from '../../../electron/src/log-redact';
import { native } from '../native/sbtl-native';
import { rnPlatform } from '../platform';
import { runSelfTests } from '../selftest/runner';
import { dbSuite } from '../selftest/db.selftest';
import { filesSuite } from '../selftest/files.selftest';
import { netSuite } from '../selftest/net.selftest';
import { startCancelProbe, workerSuite } from '../selftest/worker.selftest';
import { applyLanRule } from './lan-rule';
import { createSyncRunner } from './sync-runner';
import type { FromSync, ToSync } from './protocol';

declare const self: { onmessage: ((e: { data: ToSync }) => void) | null; postMessage(v: FromSync): void; close(): void };

setRedactor(cleanErrorText);
const runner = createSyncRunner({
  platform: rnPlatform(), mkdirs: (p) => native.mkdirs(p),
  post: (m) => self.postMessage(m), exit: () => self.close(), applySettings: applyLanRule,
});

async function proof(cmd: 'selftest' | 'cancel-test'): Promise<void> {
  try {
    if (cmd === 'selftest') self.postMessage({ type: 'debug-proof', reply: { runtime: 'sync', results: await runSelfTests([dbSuite, filesSuite, netSuite, workerSuite]) } });
    // Starts a large download and reports the .part path once bytes land; the data worker then terminates us.
    else self.postMessage({ type: 'probe', part: await startCancelProbe() });
  } catch (err) { self.postMessage({ type: 'debug-proof', reply: { error: err instanceof Error ? err.message : String(err) } }); }
}

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'debug-proof') { void proof(m.cmd); return; }
  runner.handle(m);
};
