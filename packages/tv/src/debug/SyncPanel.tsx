// DEBUG ONLY: TV Sync and the TV as giver on the stick before real screens exist (spec 2026-12-06 section 8). Plain
// buttons and text. The code field takes `adb shell input text <code>`; the real code-entry screen comes later.
import React, { useEffect, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import type { SyncView } from '@sbtltv/mailbox/client/sync-engine';
import type { SendState } from '@sbtltv/mailbox/client/send';
import type { DataClient } from '../client/data-client';
import { getListsReader } from '../lists/rn-lists';
import { native } from '../native/sbtl-native';
import { makeNativePow } from '../receive/pow';
import { relayFetch } from '../receive/relay-fetch';
import { LIVE_RELAY } from '../receive/session';
import { getSettingsStore } from '../settings/rn-store';
import { giveJoin, giveSetup, type GiveSession } from '../send/giver';
import { debugSync, debugSyncBase, onDebugListsChanged, onDebugSyncView } from './debug-sync';

export const LOCAL_RELAY = 'http://127.0.0.1:8787';
/** A fixed test title for the push path (TMDB 603). */
const TEST_TMDB = 603;

const sendText = (s: SendState): string => s.step === 'words' ? `Same words on the other device?  ${s.words.join('  ')}` : s.step === 'failed' ? `Ended: ${s.reason}` : s.step;
const ago = (t: number | null) => (t === null ? 'never' : `${Math.round((Date.now() - t) / 1000)} s ago`);

export function SyncPanel({ client, onExit }: { client: DataClient | null; onExit: () => void }) {
  const [view, setView] = useState<SyncView | null>(null);
  const [counts, setCounts] = useState('');
  const [code, setCode] = useState('');
  const [give, setGive] = useState<{ session: GiveSession; state: SendState } | null>(null);
  const [note, setNote] = useState('');
  const [tick, setTick] = useState(0);
  const [listsRev, setListsRev] = useState(0);
  useEffect(() => onDebugSyncView(setView), []);
  useEffect(() => onDebugListsChanged(() => setListsRev((n) => n + 1)), []);
  // A counter that keeps moving while the screen is live (Sync works in its own worker)
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 250); return () => clearInterval(t); }, []);
  useEffect(() => {
    try {
      const r = getListsReader(); const newest = r.entries('pm')[0]?.record.at;
      setCounts(`${JSON.stringify(r.counts())}${newest ? `  newest progress ${new Date(newest).toISOString()}` : ''}`);
    } catch (e) { setCounts(`lists: ${(e as Error).message}`); }
  }, [view, give, listsRev]);

  const sync = async (base = debugSyncBase() ?? LOCAL_RELAY) => { const s = await debugSync(base, client); setView(s.view()); return s; };
  const act = (label: string, f: () => Promise<unknown>) => () => { setNote(`${label}...`); f().then(() => setNote(`${label}: done`), (e: Error) => setNote(`${label}: ${e.message}`)); };
  const giverDeps = async () => ({ base: debugSyncBase() ?? LOCAL_RELAY, fetch: relayFetch, solvePow: makeNativePow(native), store: await getSettingsStore(), log: (m: string) => console.log(`SYNC ${m}`) });
  const onGive = (state: SendState) => setGive((g) => (g ? { ...g, state } : g));

  const button = (label: string, onPress: () => void, first = false) => (
    <Pressable key={label} hasTVPreferredFocus={first} onPress={onPress}
      style={({ focused }) => ({ padding: 14, marginRight: 16, marginBottom: 12, borderRadius: 8, backgroundColor: focused ? '#0aa' : '#222' })}>
      <Text style={{ color: '#fff', fontSize: 18 }}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={{ flex: 1, backgroundColor: '#000', padding: 40 }}>
      <Text style={{ color: '#0cc', fontSize: 28, marginBottom: 16 }}>Sync  <Text style={{ color: '#666', fontSize: 18 }}>{`live ${tick}`}</Text></Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        {button('Local relay', act('start', () => sync(LOCAL_RELAY)), true)}
        {button('Live relay', act('start', () => sync(LIVE_RELAY)))}
        {button('Pull now', act('pull', async () => (await sync()).pull()))}
        {button('Add test entry', act('add', async () => (await sync()).change({ k: 'wl', type: 'movie', tmdb: TEST_TMDB, name: 'Sync test', at: Date.now() })))}
        {button('Remove test entry', act('remove', async () => (await sync()).change({ k: 'wl', type: 'movie', tmdb: TEST_TMDB, name: 'Sync test', at: Date.now(), removed: true })))}
        {button('Leave Sync', act('leave', async () => (await sync()).leave()))}
        {button('Back', onExit)}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' }}>
        <TextInput value={code} onChangeText={setCode} placeholder="code" autoCapitalize="characters"
          style={{ color: '#fff', fontSize: 20, borderWidth: 1, borderColor: '#555', width: 220, padding: 10, marginRight: 16, marginBottom: 12 }} />
        {button('Send a setup', act('send', async () => { await give?.session.cancel(); const session = giveSetup(await giverDeps(), code, ['sources', 'logins', 'apiKeys', 'settings'], onGive); setGive({ session, state: { step: 'ringing' } }); }))}
        {button('Add a computer', act('add computer', async () => { await give?.session.cancel(); const s = await sync(); const session = await giveJoin({ ...(await giverDeps()), sync: s }, code, onGive); setGive({ session, state: { step: 'ringing' } }); }))}
        {give?.state.step === 'words' && button('Same words', () => give.session.confirmWords())}
        {give && give.state.step !== 'received' && give.state.step !== 'failed' && button('Cancel', act('cancel', () => give.session.cancel()))}
      </View>
      <Text style={{ color: '#fff', fontSize: 20, marginTop: 8 }}>
        {view ? `Status: ${view.status}; last sync ${ago(view.lastSync)}; parts ${Object.entries(view.parts).filter(([, on]) => on).map(([p]) => p).join(', ')}` : 'Sync not started'}
        {debugSyncBase() ? `  (${debugSyncBase() === LOCAL_RELAY ? 'local' : 'live'} relay)` : ''}
      </Text>
      {view?.computers.map((c) => <Text key={c.id} style={{ color: '#ccc', fontSize: 18 }}>{`${c.name}${c.thisOne ? ' (this TV)' : ''}${c.lastSeen ? `, seen ${ago(c.lastSeen)}` : ''}`}</Text>)}
      <Text style={{ color: '#ccc', fontSize: 18, marginTop: 8 }}>Lists: {counts}</Text>
      {give && <Text style={{ color: '#fff', fontSize: 20, marginTop: 8 }}>{sendText(give.state)}</Text>}
      <Text style={{ color: '#666', fontSize: 14, marginTop: 12 }}>{note}</Text>
    </View>
  );
}
