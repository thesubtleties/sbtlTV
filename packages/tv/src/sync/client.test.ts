import { describe, expect, it, vi } from 'vitest';
import { KeyringUnavailable } from '@sbtltv/mailbox/client/sync-store';
import type { FromSyncHost, ToSyncHost } from './host-protocol';
import { createSyncClient, type SyncLink } from './client';

/** A fake worker: records what it gets; replies come from the test (answer) or automatically (auto). */
function rig(auto: (m: ToSyncHost) => FromSyncHost | null = (m) => ('tag' in m ? { t: 'reply', tag: m.tag, ok: true } : null)) {
  const links: { got: ToSyncHost[]; terminated: boolean; send(m: FromSyncHost): void; exit(why: string): void }[] = [];
  const views: unknown[] = []; let listsChanged = 0; const logs: string[] = [];
  const store = { values: { theme: 'dark' } as { theme?: 'dark' | 'light' }, setSettings: vi.fn(async () => {}), fns: [] as (() => void)[] };
  const c = createSyncClient({
    base: 'http://relay', log: (l) => logs.push(l), onView: (v) => views.push(v), onListsChanged: () => { listsChanged++; },
    settings: { settings: () => store.values, setSettings: store.setSettings, onChange: (f) => { store.fns.push(f); return () => {}; } },
    spawn: (onMessage, onExit): SyncLink => {
      const l = { got: [] as ToSyncHost[], terminated: false, send: onMessage, exit: onExit };
      links.push(l);
      return { post: (m) => { l.got.push(m); const r = auto(m); if (r) void Promise.resolve().then(() => onMessage(r)); }, terminate: () => { l.terminated = true; } };
    },
  });
  return { c, links, views, logs, store, lists: () => listsChanged };
}

describe('Sync client (UI side)', () => {
  it('starts the worker on first use with the relay and the settings, then answers requests by tag', async () => {
    const r = rig();
    await r.c.pull();
    expect(r.links[0].got.map((m) => m.t)).toEqual(['start', 'settings', 'pull']);
    expect(r.links[0].got[0]).toEqual({ t: 'start', base: 'http://relay' });
    expect(r.links[0].got[1]).toEqual({ t: 'settings', values: { theme: 'dark' } });
  });

  it("a Keystore failure comes back as KeyringUnavailable; another as its message", async () => {
    const k = rig((m) => (m.t === 'join' ? { t: 'reply', tag: m.tag, ok: false, error: 'keyring unavailable', keyring: true } : null));
    await expect(k.c.activateJoin({ key: 'k', computers: [] })).rejects.toBeInstanceOf(KeyringUnavailable);
    const o = rig((m) => (m.t === 'join' ? { t: 'reply', tag: m.tag, ok: false, error: 'offline' } : null));
    await expect(o.c.activateJoin({ key: 'k', computers: [] })).rejects.toThrow('offline');
  });

  it('the worker dying fails what was waiting; the next use starts a new one', async () => {
    const r = rig(() => null);
    const p = r.c.pull();
    r.links[0].exit('crashed');
    await expect(p).rejects.toThrow('Sync worker stopped');
    r.c.nudge();
    expect(r.links).toHaveLength(2);
    expect(r.links[1].got.map((m) => m.t)).toEqual(['start', 'settings', 'nudge']);
  });

  it('background: Sync stops, then the worker closes; front: a new one starts and Sync starts', async () => {
    const r = rig();
    await r.c.lifecycle('active');
    await r.c.lifecycle('background');
    expect(r.links[0].got.map((m) => m.t)).toEqual(['start', 'settings', 'lifecycle', 'lifecycle']);
    expect(r.links[0].terminated).toBe(true);
    await r.c.lifecycle('active');
    expect(r.links[1].got.map((m) => m.t)).toEqual(['start', 'settings', 'lifecycle']);
  });

  it("the worker's views, list changes and settings reach the UI side; settings changed there reach the worker", async () => {
    const r = rig();
    r.c.nudge();
    r.links[0].send({ t: 'view', view: { status: 'active' } as never });
    r.links[0].send({ t: 'listsChanged' });
    r.links[0].send({ t: 'applySettings', values: { theme: 'light' } });
    expect([r.views, r.lists(), r.c.view()]).toEqual([[{ status: 'active' }], 1, { status: 'active' }]);
    expect(r.store.setSettings).toHaveBeenCalledWith({ theme: 'light' });
    r.store.values = { theme: 'light' }; r.store.fns.forEach((f) => f());
    expect(r.links[0].got.at(-1)).toEqual({ t: 'settings', values: { theme: 'light' } });
  });
});
