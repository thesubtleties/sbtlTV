// The TV's Sync against the real relay app and a desktop-shaped engine (Node's crypto and zlib on both sides here; the
// TV shims' parity with Node is src/shims/node-crypto.shimtest.ts).
import { describe, expect, it } from 'vitest';
import type { ListRecord } from '../lists/types';
import { createApp } from '@sbtltv/mailbox/server/app';
import { SyncEngine } from '@sbtltv/mailbox/client/sync-engine';
import { SyncStore, type SyncFiles } from '@sbtltv/mailbox/client/sync-store';
import { Transport, type Fetch } from '@sbtltv/mailbox/client/transport';
import { createTvSync } from './service';
import { open } from '../lists/test-records';

const memFiles = (): SyncFiles => { let t: string | null = null; return { read: () => t, write: (x) => { t = x; }, remove: () => { t = null; }, keepAside: () => { t = null; } }; };
const sealer = { available: () => true, seal: (s: string) => s, open: (s: string) => s };

function rig() {
  const { app } = createApp({ powBits: 2, minVersion: '0.17.0', minTvVersion: '1.0.0' });
  const fetch: Fetch = (r) => Promise.resolve(app.fetch(r as Request)) as ReturnType<Fetch>;
  const t = (app_: 'desktop' | 'tv', version: string) => (auth: string) => new Transport({ base: 'http://relay', version, fetch, auth, bits: 2, ...(app_ === 'tv' && { app: 'tv' as const }) });
  // The desktop: its lists are what onApply handed over; its snapshot is one watchlist entry
  const got: ListRecord[] = [];
  const at = Date.now();
  const desktop: SyncEngine = new SyncEngine({
    store: new SyncStore(memFiles(), sealer), transport: t('desktop', '0.18.1'), defaultName: 'Linux PC', log: () => {},
    onApply: (r) => { got.push(...r); desktop.confirm(r); }, onSettings: () => {}, onChange: () => {}, timers: false,
    onSnapshotNeeded: () => desktop.record([{ k: 'wl', type: 'movie', tmdb: 603, name: 'T', at }]),
  });
  const lists = open();
  const tv = createTvSync({ files: memFiles(), sealer, lists, settings: { settings: () => ({}), setSettings: async () => {} }, transport: t('tv', '1.0.0'), log: () => {}, onView: () => {}, timers: false });
  return { desktop, tv, lists, got, at };
}

describe('TV Sync with a desktop, through the relay', () => {
  it('joins as "TV" and both sides get each other\'s entries', async () => {
    const r = rig();
    const join = await r.desktop.joinPayload();
    await r.tv.activateJoin(join);
    await r.desktop.pull();   // sees the TV's box: active, sends its snapshot
    await r.tv.engine.pull();
    expect(r.desktop.view().computers.map((c) => c.name).sort()).toEqual(['Linux PC', 'TV']);
    expect(r.tv.engine.view().status).toBe('active');
    expect(r.lists.entries('wl').map((e) => e.key)).toEqual(['wl:movie:603']);
  });

  it('the TV removes an entry; the desktop gets the removal', async () => {
    const r = rig();
    await r.tv.activateJoin(await r.desktop.joinPayload());
    await r.desktop.pull(); await r.tv.engine.pull();
    r.tv.change({ k: 'wl', type: 'movie', tmdb: 603, name: 'T', at: r.at + 1000, removed: true });
    await r.tv.engine.flush();
    await r.desktop.pull();
    expect(r.got).toContainEqual({ k: 'wl', type: 'movie', tmdb: 603, name: 'T', at: r.at + 1000, removed: true });
    expect(r.lists.counts().wl).toBe(0);
  });
});
