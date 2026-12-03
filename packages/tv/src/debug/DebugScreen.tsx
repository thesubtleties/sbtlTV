import React, { useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { runSelfTests } from '../selftest/runner';
import { dbSuite } from '../selftest/db.selftest';
import { filesSuite } from '../selftest/files.selftest';
import { netSuite } from '../selftest/net.selftest';
import { runSearchProfile, runStickTest } from './run';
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
  useEffect(() => { const tick = () => { setFrame((f) => (f + 1) % 1000); raf.current = requestAnimationFrame(tick); }; raf.current = requestAnimationFrame(tick); return () => cancelAnimationFrame(raf.current); }, []);
  const selfTest = async () => {
    setBusy(true); setStatus('self-test...');
    const r = await runSelfTests([dbSuite, filesSuite, netSuite]);
    const failed = r.filter((x) => !x.ok);
    setSelfTestOk(failed.length === 0); setBusy(false);
    setStatus(failed.length ? `self-test FAILED: ${failed.map((f) => `${f.suite}/${f.name}: ${f.error}`).join('; ')}` : `self-test passed (${r.length})`);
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
  return (
    <View style={{ flex: 1, backgroundColor: '#000', padding: 40 }}>
      <Text style={{ color: '#0cc', fontSize: 28, marginBottom: 20 }}>sbtlTV stick test</Text>
      <View style={{ flexDirection: 'row', marginBottom: 20 }}>{button('Self-test', selfTest, true, true)}{button('Sync everything', sync, selfTestOk)}{button('Worker self-test', () => viaWorker('selftest', 2), true)}{button('Worker cancel test', () => viaWorker('cancel-test', 1), true)}{button('Kill sync worker', () => { client().control({ type: 'debug-kill', lane: 'sync' }); console.log('WORKERTEST kill sent'); setStatus('kill sent to the sync worker'); }, true, false, true)}</View>
      <View style={{ flexDirection: 'row', marginBottom: 20 }}>{button('Search profile', searchProfile, true)}</View>
      <Text style={{ color: '#fff', fontSize: 18 }}>{status}</Text>
      <Text style={{ color: '#666', fontSize: 14, marginTop: 20 }}>frame {frame}</Text>
    </View>
  );
}
