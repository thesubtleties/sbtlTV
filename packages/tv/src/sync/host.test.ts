import { describe, expect, it } from 'vitest';
import type { SyncRecord } from '@sbtltv/core';
import { KeyringUnavailable } from '@sbtltv/mailbox/client/sync-store';
import type { FromSyncHost, ToSyncHost } from './host-protocol';
import { createSyncHost, type SettingsLike } from './host';
import type { TvSync } from './service';
import type { ListsStore } from '../lists/types';
import { open, wl } from '../lists/test-records';

function rig(opts: { joinFails?: Error } = {}) {
  const out: FromSyncHost[] = [];
  const calls: string[] = [];
  const recorded: SyncRecord[][] = [];
  let lists!: ListsStore;
  const fake = (l: ListsStore): TvSync => ({
    engine: {
      start: () => calls.push('start'), stop: () => calls.push('stop'), flush: async () => { calls.push('flush'); },
      pull: async () => { calls.push('pull'); }, leave: async () => { calls.push('leave'); }, record: (r: SyncRecord[]) => recorded.push(r),
      giverSent: () => calls.push('giverSent'), abandonPending: () => calls.push('abandonPending'), view: () => ({ status: 'active' }),
    } as never,
    change: (r) => { l.local(r); calls.push('change'); },
    nudge: () => calls.push('nudge'),
    lifecycle: (s) => { calls.push(`lifecycle ${s}`); },
    activateJoin: async () => { if (opts.joinFails) throw opts.joinFails; calls.push('join'); },
    joinPayload: async () => ({ key: 'k', computers: [] }),
  });
  let opened = 0;
  const host = createSyncHost({ lists: open(), post: (m) => out.push(m), open: async (_base, l) => { opened++; lists = l; return fake(l); } });
  const send = async (m: ToSyncHost) => { host.handle(m); await host.idle(); };
  return { host, send, out, calls, recorded, lists: () => lists, opened: () => opened };
}
const replies = (out: FromSyncHost[]) => out.filter((m) => m.t === 'reply');

describe('Sync host (in its worker)', () => {
  it('starts once, then handles messages in order and answers by tag', async () => {
    const r = rig();
    await r.send({ t: 'start', base: 'http://relay' }); await r.send({ t: 'start', base: 'http://relay' });
    await r.send({ t: 'nudge' }); await r.send({ t: 'pull', tag: 1 }); await r.send({ t: 'joinPayload', tag: 2 });
    expect(r.opened()).toBe(1);
    expect(r.calls).toEqual(['nudge', 'pull']);
    expect(replies(r.out)).toEqual([{ t: 'reply', tag: 1, ok: true }, { t: 'reply', tag: 2, ok: true, value: { key: 'k', computers: [] } }]);
  });

  it('before start, a request is answered with an error, not dropped', async () => {
    const r = rig();
    await r.send({ t: 'pull', tag: 5 });
    expect(replies(r.out)).toEqual([{ t: 'reply', tag: 5, ok: false, error: 'not started' }]);
  });

  it('a failed join answers with the reason, and says when it was the Keystore', async () => {
    const k = rig({ joinFails: new KeyringUnavailable() });
    await k.send({ t: 'start', base: 'b' }); await k.send({ t: 'join', tag: 3, join: { key: 'k', computers: [] } });
    expect(replies(k.out)).toEqual([{ t: 'reply', tag: 3, ok: false, error: 'keyring unavailable', keyring: true }]);
    const o = rig({ joinFails: new Error('offline') });
    await o.send({ t: 'start', base: 'b' }); await o.send({ t: 'join', tag: 4, join: { key: 'k', computers: [] } });
    expect(replies(o.out)).toEqual([{ t: 'reply', tag: 4, ok: false, error: 'offline' }]);
  });

  it('tells readers when the lists changed: a change, Sync applying winners, carried moves', async () => {
    const r = rig();
    await r.send({ t: 'start', base: 'b' });
    await r.send({ t: 'change', record: wl(1) });
    r.lists().applyIncoming([wl(2)]); await Promise.resolve();
    expect(r.out.filter((m) => m.t === 'listsChanged')).toHaveLength(2);
    r.lists().setLocal('wl:movie:603', { streamId: 's' });
    await r.send({ t: 'moves', tag: 9, moves: [{ seq: 1, kind: 'movie', itemId: 's', from: 603, to: 604 }] });
    expect(r.recorded.at(-1)!.map((x) => (x as { tmdb: number }).tmdb)).toEqual([603, 604]);
    expect(r.out.filter((m) => m.t === 'listsChanged')).toHaveLength(3);
    expect(replies(r.out).at(-1)).toEqual({ t: 'reply', tag: 9, ok: true });
  });

  it("settings: the UI's values are what Sync reads; Sync's go back to the UI to store", async () => {
    let seen: SettingsLike | null = null;
    const out: FromSyncHost[] = [];
    const host = createSyncHost({ lists: open(), post: (m) => out.push(m), open: async (_b, _l, settings) => { seen = settings; return {} as TvSync; } });
    host.handle({ t: 'settings', values: { theme: 'dark' } }); host.handle({ t: 'start', base: 'b' }); await host.idle();
    expect(seen!.settings()).toEqual({ theme: 'dark' });
    await seen!.setSettings({ theme: 'light' });
    expect(out.filter((m) => m.t === 'applySettings')).toEqual([{ t: 'applySettings', values: { theme: 'light' } }]);
    expect(seen!.settings()).toEqual({ theme: 'light' });
  });

  it('background: answers after the changes went out and the timers stopped; front: start', async () => {
    const r = rig();
    await r.send({ t: 'start', base: 'b' });
    await r.send({ t: 'lifecycle', tag: 1, state: 'background' }); await r.send({ t: 'lifecycle', tag: 2, state: 'active' });
    expect(r.calls).toEqual(['flush', 'stop', 'start']);
    expect(replies(r.out).map((x) => x.tag)).toEqual([1, 2]);
  });
});
