import React, { useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { runSelfTests } from '../selftest/runner';
import { dbSuite } from '../selftest/db.selftest';
import { filesSuite } from '../selftest/files.selftest';
import { netSuite } from '../selftest/net.selftest';
import { setupSuite } from '../selftest/vault.selftest';
import { ensureInit, runSearchProfile, runStickTest } from './run';
import { sendToTestComputer } from './handoff';
import { LibraryScreen, type LibraryReport } from '../library/LibraryScreen';
import { ReceivePanel } from './ReceivePanel';
import { SyncPanel } from './SyncPanel';
import { native } from '../native/sbtl-native';
import { startDataClient } from '../client/start';
import type { DataClient } from '../client/data-client';
import type { SelfTestResult } from '../worker/protocol';

// Placeholder: deletable without touching src/platform, src/host or the native module.
export function DebugScreen() {
  const [status, setStatus] = useState('ready');
  const [selfTestOk, setSelfTestOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [frame, setFrame] = useState(0);
  const raf = useRef(0);
  // The Movies/Series grid when open (its source ids): declared first, the frame counter below pauses while it shows.
  const [library, setLibrary] = useState<string[] | null>(null);
  const [receiving, setReceiving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  // Paused while the library shows: this screen's re-render every frame would load the library's measured frames.
  useEffect(() => { if (library) return; const tick = () => { setFrame((f) => (f + 1) % 1000); raf.current = requestAnimationFrame(tick); }; raf.current = requestAnimationFrame(tick); return () => cancelAnimationFrame(raf.current); }, [library]);
  const selfTest = async () => {
    setBusy(true); setStatus('self-test...');
    const r = await runSelfTests([dbSuite, filesSuite, netSuite, setupSuite]);
    const failed = r.filter((x) => !x.ok);
    setSelfTestOk(failed.length === 0); setBusy(false);
    setStatus(failed.length ? `self-test FAILED: ${failed.map((f) => `${f.suite}/${f.name}: ${f.error}`).join('; ')}` : `self-test passed (${r.length})`);
  };
  // Just the setup checks (Keystore, proof-of-work, relay crypto): quick, without the network suite's downloads.
  const setupSelfTest = async () => {
    setBusy(true); setStatus('setup self-test...');
    const r = await runSelfTests([setupSuite]);
    const failed = r.filter((x) => !x.ok); setBusy(false);
    setStatus(failed.length ? `setup self-test FAILED: ${failed.map((f) => `${f.name}: ${f.error}`).join('; ')}` : `setup self-test passed (${r.length})`);
  };
  // One supervised data worker for the screen (started on first use; the client restarts it if it dies).
  const clientRef = useRef<DataClient | null>(null);
  const client = () => (clientRef.current ??= startDataClient());
  // Worker proofs (C1): the data worker runs the self-tests, then a nested sync worker does; or the cancel test.
  // One run at a time; an error, a dead worker or 5 minutes of silence ends the run (busy never sticks).
  const viaWorker = (cmd: 'selftest' | 'cancel-test', expect: number) => {
    setBusy(true); setStatus(`worker ${cmd}...`);
    const c = client();
    const lines: string[] = []; let over = false;
    const finish = (_dropWorker: boolean) => { over = true; clearTimeout(timer); off(); setBusy(false); };
    const add = (line: string, last = false) => {
      if (over) return;   // a late reply from a run that already ended
      lines.push(line); console.log('WORKERTEST ' + line); setStatus(lines.join(' | '));
      if (last || lines.length >= expect) finish(false);
    };
    const timer = setTimeout(() => { if (!over) { add('FAILED no answer in 5 min', true); finish(true); } }, 5 * 60_000);
    const off = c.onControl((r) => {
      if (r.type !== 'debug-proof') return;
      const d = r.reply;
      if ('error' in d) return add(`FAILED ${d.error}`, true);
      if ('cancel' in d) return add(`cancel ${d.cancel.ok ? 'ok' : 'FAILED'}: ${d.cancel.detail}`);
      const res: SelfTestResult[] = d.results; const failed = res.filter((x) => !x.ok);
      add(`${d.runtime} ${res.length - failed.length}/${res.length}${failed.length ? ': ' + failed.map((f) => `${f.suite}/${f.name}: ${f.error}`).join('; ') : ''}`);
    });
    c.control({ type: 'debug-proof', cmd });
  };
  const sync = async () => {
    setBusy(true);
    try { await runStickTest(client, clientRef.current !== null, setStatus); }
    catch (e) { setStatus(`stick test failed: ${(e as Error).message}`); console.log('STICK failed ' + (e as Error).message + ' | ' + String((e as Error).stack).split('\n').slice(0, 6).join(' | ')); }
    setBusy(false);
  };
  // The Movies/Series grid (the app has no setup yet: test logins). Memory is sampled while it is open; on Back its
  // frame/key numbers and page timings go to stick-library.json.
  const openLibrary = async () => {
    setBusy(true);
    try { const sources = await ensureInit(client()); native.memoryStageBegin('library'); setLibrary(sources.map((x) => x.id)); }
    catch (e) { setStatus(`library failed: ${(e as Error).message}`); }
    setBusy(false);
  };
  const closeLibrary = async (r: LibraryReport) => {
    const mem = native.memoryStageEnd();
    setLibrary(null);
    const mb = (kb: number | null) => (kb === null ? null : Math.round(kb / 1024));
    const text = JSON.stringify({ at: new Date().toISOString(), ...r, peakPssMb: mb(mem.peakPssKb), lastPssMb: mb(mem.lastPssKb) }, null, 2);
    native.writeText(`${native.dirs().document}/stick-library.json`, text);
    await sendToTestComputer('stick-library.json', text);
    setStatus(`library: ${r.keys} keys, slow frames ${r.slowFrames}/${r.frames}, key->frame p95 ${r.keyToFrameP95} ms`);
  };
  const searchProfile = async () => {
    setBusy(true);
    try { await runSearchProfile(client, setStatus); }
    catch (e) { setStatus(`search profile failed: ${(e as Error).message}`); }
    setBusy(false);
  };
  // duringRuns: usable while a run is busy (the kill button exists to interrupt one).
  const button = (label: string, onPress: () => void, enabled: boolean, first = false, duringRuns = false) => (
    <Pressable hasTVPreferredFocus={first} disabled={!enabled || (busy && !duringRuns)} onPress={onPress}
      style={({ focused }) => ({ padding: 16, marginRight: 20, borderRadius: 8, backgroundColor: focused ? '#0aa' : '#222', opacity: enabled && (!busy || duringRuns) ? 1 : 0.4 })}>
      <Text style={{ color: '#fff', fontSize: 20 }}>{label}</Text>
    </Pressable>
  );
  if (receiving) return <ReceivePanel onExit={() => setReceiving(false)} />;
  if (syncing) return <SyncPanel client={client()} onExit={() => setSyncing(false)} />;
  if (library) return <LibraryScreen client={client()} sourceIds={library} onExit={(r) => void closeLibrary(r)} />;
  return (
    <View style={{ flex: 1, backgroundColor: '#000', padding: 40 }}>
      <Text style={{ color: '#0cc', fontSize: 28, marginBottom: 20 }}>sbtlTV stick test</Text>
      <View style={{ flexDirection: 'row', marginBottom: 20 }}>{button('Self-test', selfTest, true, true)}{button('Sync everything', sync, selfTestOk)}{button('Worker self-test', () => viaWorker('selftest', 2), true)}{button('Worker cancel test', () => viaWorker('cancel-test', 1), true)}{button('Kill sync worker', () => { client().control({ type: 'debug-kill', lane: 'sync' }); console.log('WORKERTEST kill sent'); setStatus('kill sent to the sync worker'); }, true, false, true)}</View>
      <View style={{ flexDirection: 'row', marginBottom: 20 }}>{button('Search profile', searchProfile, true)}{button('Library', () => void openLibrary(), true)}{button('Receive a setup', () => setReceiving(true), true)}{button('Sync', () => setSyncing(true), true)}{button('Setup self-test', () => void setupSelfTest(), true)}</View>
      <Text style={{ color: '#fff', fontSize: 18 }}>{status}</Text>
      <Text style={{ color: '#666', fontSize: 14, marginTop: 20 }}>frame {frame}</Text>
    </View>
  );
}
