// DEBUG ONLY: receive a desktop "Send a setup" (spec 2026-12-06 section 6) on the stick before real screens exist. Plain
// buttons and text; the real screen comes with the settings and first-run screens.
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Buffer } from 'buffer';
import { native } from '../native/sbtl-native';
import { getSettingsStore } from '../settings/rn-store';
import { makeNativePow } from '../receive/pow';
import { relayFetch } from '../receive/relay-fetch';
import { LIVE_RELAY, MAX_SETUP_BYTES, startReceive, type ReceiveSession, type SessionView } from '../receive/session';
import { runningDebugSync } from './debug-sync';

/** A relay on the test computer, reached through `adb reverse tcp:8787 tcp:8787`. */
const LOCAL_RELAY = 'http://127.0.0.1:8787';

const viewText = (v: SessionView): string => {
  switch (v.step) {
    case 'starting': return 'Making a code...';
    case 'code': return `Code: ${v.code}  (type it in sbtlTV on the computer: Sync & transfer > Send a setup)`;
    case 'words': return `Same words on the computer?  ${v.words.join('  ')}`;
    case 'preview': return 'Received. Apply this?';
    case 'applied': return 'Applied.';
    case 'failed': return `Ended: ${v.reason}`;
    case 'apply-failed': return `Couldn't save it (${v.reason}). Try Accept again.`;
  }
};

export function ReceivePanel({ onExit }: { onExit: () => void }) {
  const [view, setView] = useState<SessionView | null>(null);
  const [note, setNote] = useState('');
  const session = useRef<ReceiveSession | null>(null);
  useEffect(() => () => { void session.current?.cancel(); }, []);
  useEffect(() => { void getSettingsStore().then((s) => setNote(`${s.secretsLost ? 'Saved logins could not be opened (key reset): enter them again. ' : ''}${s.summaries().length} sources; API keys: ${(['tmdb', 'posterDb', 'subdl'] as const).filter((k) => s.apiKey(k)).join(', ') || 'none'}; settings: ${JSON.stringify(s.settings())}`)).catch((e: Error) => setNote(`store: ${e.message}`)); }, [view]);

  const start = async (base: string) => {
    await session.current?.cancel();
    const store = await getSettingsStore();
    // A Sync join is read only when Sync was started on the Sync panel (same relay)
    const sync = await runningDebugSync()?.catch(() => null) ?? undefined;
    session.current = startReceive({
      base, store, fetch: relayFetch, solvePow: makeNativePow(native), ...(sync && { sync: { view: () => sync.view() ?? { status: 'off' as const }, activateJoin: (j) => sync.activateJoin(j) } }),
      openDrop: (sealed, key, aad) => native.openDrop(sealed, Buffer.from(key).toString('base64'), Buffer.from(aad).toString('base64'), MAX_SETUP_BYTES),
    }, setView);
  };
  const button = (label: string, onPress: () => void, first = false) => (
    <Pressable key={label} hasTVPreferredFocus={first} onPress={onPress}
      style={({ focused }) => ({ padding: 16, marginRight: 20, borderRadius: 8, backgroundColor: focused ? '#0aa' : '#222' })}>
      <Text style={{ color: '#fff', fontSize: 20 }}>{label}</Text>
    </Pressable>
  );
  const s = session.current;
  return (
    <View style={{ flex: 1, backgroundColor: '#000', padding: 40 }}>
      <Text style={{ color: '#0cc', fontSize: 28, marginBottom: 20 }}>Receive a setup</Text>
      <View style={{ flexDirection: 'row', marginBottom: 20 }}>
        {button('Local relay', () => void start(LOCAL_RELAY), true)}
        {button('Live relay', () => void start(LIVE_RELAY))}
        {view?.step === 'words' && s && button('Same words', () => s.confirmWords())}
        {(view?.step === 'preview' || view?.step === 'apply-failed') && s && button('Accept', () => void s.accept())}
        {s && view?.step !== 'applied' && view?.step !== 'failed' && button('Cancel', () => void s.cancel())}
        {button('Reset secrets key', () => void native.resetSecretKey().then(() => setNote('Key reset: relaunch the app to see the lost-logins path')))}
        {button('Back', onExit)}
      </View>
      {view && <Text style={{ color: '#fff', fontSize: 22, marginBottom: 12 }}>{viewText(view)}</Text>}
      {view?.step === 'preview' && view.lines.map((l) => <Text key={l} style={{ color: '#ccc', fontSize: 18 }}>{l}</Text>)}
      <Text style={{ color: '#666', fontSize: 14, marginTop: 20 }}>{note}</Text>
    </View>
  );
}
