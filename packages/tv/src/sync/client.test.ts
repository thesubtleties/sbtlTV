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
    expect(r.links[0].got.map((m) => m.t)).toEqual(['start', 'settings', 'lifecycle', 'pull']);   // in front: Sync starts with the worker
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
    expect(r.links[1].got.map((m) => m.t)).toEqual(['start', 'settings', 'lifecycle', 'nudge']);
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

  it('background then straight back to front: the worker stays, Sync stops then starts again (review F1)', async () => {
    const r = rig(() => null);
    const a1 = r.c.lifecycle('active');
    const l = r.links[0];
    const reply = (t: string) => { const m = [...l.got].reverse().find((x) => x.t === t && 'tag' in x) as { tag: number }; l.send({ t: 'reply', tag: m.tag, ok: true }); };
    reply('lifecycle'); await a1;
    const bg = r.c.lifecycle('background');
    const fg = r.c.lifecycle('active');
    const tags = l.got.filter((m) => m.t === 'lifecycle').map((m) => (m as { tag: number; state: string }));
    l.send({ t: 'reply', tag: tags[1].tag, ok: true }); await bg;
    l.send({ t: 'reply', tag: tags[2].tag, ok: true }); await fg;
    expect([r.links.length, l.terminated, tags.map((m) => m.state)]).toEqual([1, false, ['active', 'background', 'active']]);
  });

  it('a new worker while in front is told to start Sync; one that reports an error is stopped (review F1)', async () => {
    const r = rig();
    await r.c.lifecycle('active');
    r.links[0].exit('uncaught');
    expect(r.links[0].terminated).toBe(true);
    r.c.nudge();
    expect(r.links[1].got.map((m) => (m.t === 'lifecycle' ? `lifecycle ${m.state}` : m.t))).toEqual(['start', 'settings', 'lifecycle active', 'nudge']);
    expect(r.logs.at(-1)).toBe('Sync worker stopped');   // fixed text, never the error's own words
  });

  it('what was waiting on a worker that is stopped fails, so nothing hangs (the moves runner, review F1)', async () => {
    const r = rig((m) => (m.t === 'lifecycle' ? { t: 'reply', tag: m.tag, ok: true } : null));
    await r.c.lifecycle('active');
    const moves = r.c.moves([]);
    await r.c.lifecycle('background');
    expect(r.links[0].terminated).toBe(true);
    await expect(Promise.race([moves, new Promise((res) => setTimeout(() => res('hung'), 50))])).rejects.toThrow('Sync worker stopped');
  });

  it('a change in the background is written and sent by a worker that stops again; nothing keeps running (review F1)', async () => {
    const r = rig();
    await r.c.lifecycle('active'); await r.c.lifecycle('background');
    r.c.change({ k: 'wl', type: 'movie', tmdb: 1, name: 'x', at: 1 });
    await new Promise((res) => setTimeout(res, 10));
    expect(r.links[1].got.map((m) => (m.t === 'lifecycle' ? `lifecycle ${m.state}` : m.t))).toEqual(['start', 'settings', 'change', 'lifecycle background']);
    expect(r.links[1].terminated).toBe(true);
  });

  it("a change carries the player's local part and its push flag to the worker; a plain change stays as before", () => {
    const r = rig();
    r.c.change({ k: 'pm', tmdb: 603, name: 'M', pos: 42, dur: 100, done: false, at: 1 }, { local: { streamId: '77' }, push: false });
    r.c.change({ k: 'wl', type: 'movie', tmdb: 1, name: 'x', at: 2 });
    expect(r.links[0].got.filter((m) => m.t === 'change')).toEqual([
      { t: 'change', record: { k: 'pm', tmdb: 603, name: 'M', pos: 42, dur: 100, done: false, at: 1 }, local: { streamId: '77' }, push: false },
      { t: 'change', record: { k: 'wl', type: 'movie', tmdb: 1, name: 'x', at: 2 } },
    ]);
  });

  it('two requests at once are answered by their own tags (review F6)', async () => {
    const r = rig(() => null);
    const a = r.c.pull(), b = r.c.leave();
    const [ta, tb] = r.links[0].got.filter((m) => m.t === 'pull' || m.t === 'leave').map((m) => (m as { tag: number }).tag);
    r.links[0].send({ t: 'reply', tag: tb, ok: false, error: 'x' }); r.links[0].send({ t: 'reply', tag: ta, ok: true });
    await expect(a).resolves.toBeUndefined(); await expect(b).rejects.toThrow('x');
  });

  it("a late exit of a worker already replaced doesn't touch the new one (review F6)", async () => {
    const r = rig((m) => ('tag' in m && m.t === 'lifecycle' ? { t: 'reply', tag: m.tag, ok: true } : null));
    await r.c.lifecycle('active'); await r.c.lifecycle('background'); await r.c.lifecycle('active');
    const p = r.c.pull();
    r.links[0].exit('terminated');
    r.links[1].send({ t: 'reply', tag: (r.links[1].got.at(-1) as { tag: number }).tag, ok: true });
    await expect(p).resolves.toBeUndefined();
    expect(r.links[1].terminated).toBe(false);
  });

  it('close is final: nothing starts a worker after it (review F1)', async () => {
    const r = rig();
    r.c.nudge(); r.c.close();
    expect(r.links[0].terminated).toBe(true);
    r.c.nudge();
    await expect(r.c.pull()).rejects.toThrow('closed');
    expect(r.links).toHaveLength(1);
  });

  it('background with no worker starts none', async () => {
    const r = rig();
    await r.c.lifecycle('background');
    expect(r.links).toHaveLength(0);
  });

  it('a change sent while the worker is stopping is not lost: the worker ends only after a later stop (review F1)', async () => {
    const r = rig(() => null);
    r.c.nudge();
    const l = r.links[0];
    const bg = r.c.lifecycle('background');
    r.c.change({ k: 'wl', type: 'movie', tmdb: 1, name: 'x', at: 1 });
    const stops = () => l.got.filter((m) => m.t === 'lifecycle' && m.state === 'background') as { tag: number }[];
    l.send({ t: 'reply', tag: stops()[0].tag, ok: true });
    await new Promise((res) => setTimeout(res, 0));
    expect(l.terminated).toBe(false);
    for (const m of stops().slice(1)) l.send({ t: 'reply', tag: m.tag, ok: true });
    await bg; await new Promise((res) => setTimeout(res, 0));
    expect(l.terminated).toBe(true);
  });
});
