import { describe, expect, it } from 'vitest';
import type { ListRecord } from '../lists/types';
import { KeyringUnavailable } from '@sbtltv/mailbox/client/sync-store';
import type { FromSyncHost, ToSyncHost } from './host-protocol';
import { createSyncHost, type SettingsLike } from './host';
import type { TvSync } from './service';
import type { ListsStore } from '../lists/types';
import { open, pm, wl } from '../lists/test-records';

function rig(opts: { joinFails?: Error } = {}) {
  const out: FromSyncHost[] = [];
  const calls: string[] = [];
  const recorded: ListRecord[][] = [];
  let lists!: ListsStore;
  const fake = (l: ListsStore): TvSync => ({
    engine: {
      start: () => calls.push('start'), stop: () => calls.push('stop'), flush: async () => { calls.push('flush'); },
      pull: async () => { calls.push('pull'); }, leave: async () => { calls.push('leave'); }, record: (r: ListRecord[]) => recorded.push(r),
      giverSent: () => calls.push('giverSent'), abandonPending: () => calls.push('abandonPending'), view: () => ({ status: 'active' }),
    } as never,
    change: (r) => { l.local(r); calls.push('change'); },
    nudge: () => calls.push('nudge'),
    lifecycle: async (s) => { if (s === 'background') await new Promise((res) => setTimeout(res, 5)); calls.push(`lifecycle ${s}`); },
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
  it('a change whose record is not newer but brings a new local part tells the readers (review 7)', async () => {
    const r = rig();
    await r.send({ t: 'change', record: pm(10, 42, false, 603), push: false });
    await new Promise((res) => setTimeout(res, 0)); r.out.length = 0;
    await r.send({ t: 'change', record: pm(10, 42, false, 603), local: { streamId: '77' }, push: false });
    await new Promise((res) => setTimeout(res, 0));
    expect(r.out).toContainEqual({ t: 'listsChanged' });
  });
  it('the record and its local part are one write: if the local part fails, the record is not kept either (review 7)', async () => {
    const real = open(); const out: FromSyncHost[] = [];
    const lists = { ...real, setLocal: () => { throw new Error('disk'); } };
    const host = createSyncHost({ lists, post: (m) => out.push(m), open: async () => { throw new Error('no sync'); } });
    host.handle({ t: 'change', record: pm(10, 42, false, 603), local: { streamId: '77' }, push: false }); await host.idle();
    expect(real.entries('pm')).toEqual([]);
  });
  it('with Sync running, the record reaches the engine only after it and its local part were written (review F6)', async () => {
    const real = open(); const recorded: ListRecord[][] = [];
    const lists = { ...real, setLocal: () => { throw new Error('disk'); } };
    const host = createSyncHost({ lists, post: () => {}, open: async (_b, l) => ({ engine: { record: (r: ListRecord[]) => recorded.push(r) }, change: (r: ListRecord) => { if (l.local(r)) recorded.push([r]); } } as never) });
    host.handle({ t: 'start', base: 'b' });
    host.handle({ t: 'change', record: pm(10, 42, false, 603), local: { streamId: '77' } }); await host.idle();
    expect(recorded).toEqual([]); expect(real.entries('pm')).toEqual([]);
  });
  it("a save adds to the entry's local part instead of replacing it (subtitle fields stay; review F6)", async () => {
    const r = rig();
    await r.send({ t: 'start', base: 'b' });
    await r.send({ t: 'change', record: pm(10, 42, false, 603), local: { streamId: '77' }, push: false });
    r.lists().setLocal('pm:603', { subDelay: 1.5 });
    await r.send({ t: 'change', record: pm(11, 50, false, 603), local: { streamId: '77', sourceId: 's1' }, push: false });
    expect(r.lists().entries('pm')[0].local).toEqual({ streamId: '77', sourceId: 's1', subDelay: 1.5 });
  });
  it('local-only progress (no TMDB match) is written to the lists file, never to Sync (owner O1)', async () => {
    const r = rig(); await r.send({ t: 'start', base: 'b' });
    await r.send({ t: 'localProgress', key: 'lm:s1:77', value: { pos: 40, dur: 100, done: false, at: 10, name: 'M' } });
    expect(r.lists().localProgress('lm:s1:77')).toMatchObject({ pos: 40 }); expect(r.calls).toEqual([]); expect(r.recorded).toEqual([]);
  });
  it("the player's progress: its local part is kept; push false writes the lists without telling Sync", async () => {
    const r = rig();
    await r.send({ t: 'start', base: 'b' });
    await r.send({ t: 'change', record: pm(10, 42, false, 603), local: { streamId: '77', sourceId: 's1' }, push: false });
    expect(r.lists().entries('pm')[0]).toMatchObject({ key: 'pm:603', record: { pos: 42 }, local: { streamId: '77', sourceId: 's1' } });
    expect(r.calls).toEqual([]);
    await r.send({ t: 'change', record: pm(11, 50, false, 603), local: { streamId: '77', sourceId: 's1' } });
    expect(r.recorded).toEqual([[pm(11, 50, false, 603)]]);
    expect(r.lists().entries('pm')[0]).toMatchObject({ record: { pos: 50 }, local: { streamId: '77' } });
  });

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

  it("lifecycle: Sync's own lifecycle runs, and the answer comes only once it finished (background waits for the file)", async () => {
    const r = rig();
    await r.send({ t: 'start', base: 'b' });
    r.host.handle({ t: 'lifecycle', tag: 1, state: 'background' });
    await new Promise((res) => setTimeout(res, 1));
    expect(replies(r.out)).toEqual([]);
    await r.host.idle(); await r.send({ t: 'lifecycle', tag: 2, state: 'active' });
    expect([r.calls, replies(r.out).map((x) => x.tag)]).toEqual([['lifecycle background', 'lifecycle active'], [1, 2]]);
  });

  it('a change before Sync started (or while its start fails) is still written to the lists (review)', async () => {
    const out: FromSyncHost[] = []; const lists = open();
    const host = createSyncHost({ lists, post: (m) => out.push(m), open: async () => { throw new Error('keystore busy'); } });
    host.handle({ t: 'change', record: wl(4) }); host.handle({ t: 'start', base: 'b' }); host.handle({ t: 'change', record: wl(5, false, 'movie', 604) });
    await host.idle();
    expect(lists.counts().wl).toBe(2);
  });

  it('a failed start is tried again with the next request', async () => {
    let tries = 0; const out: FromSyncHost[] = [];
    const host = createSyncHost({ lists: open(), post: (m) => out.push(m), open: async (_b, l) => { if (++tries === 1) throw new Error('keystore busy'); return { engine: { pull: async () => {} }, change: (r: ListRecord) => l.local(r) } as unknown as TvSync; } });
    host.handle({ t: 'start', base: 'b' }); host.handle({ t: 'pull', tag: 1 });
    await host.idle();
    expect([tries, replies(out)]).toEqual([2, [{ t: 'reply', tag: 1, ok: true }]]);
    expect(out.filter((m) => m.t === 'log').map((m) => (m as { line: string }).line)).toEqual(['Sync worker: start failed (Error)']);
  });
  it("settings: the UI's latest values replace the old ones (a setting cleared there is cleared here)", async () => {
    let seen: SettingsLike | null = null;
    const host = createSyncHost({ lists: open(), post: () => {}, open: async (_b, _l, s) => { seen = s; return {} as TvSync; } });
    host.handle({ t: 'settings', values: { theme: 'dark' } }); host.handle({ t: 'settings', values: {} }); host.handle({ t: 'start', base: 'b' });
    await host.idle();
    expect(seen!.settings()).toEqual({});
  });

  it('messages wait for a slow start in order: a pull sent right after start is answered once Sync is open (review)', async () => {
    const out: FromSyncHost[] = []; const calls: string[] = [];
    const host = createSyncHost({ lists: open(), post: (m) => out.push(m), open: async () => {
      await new Promise((res) => setTimeout(res, 5));
      return { engine: { pull: async () => { calls.push('pull'); } }, nudge: () => calls.push('nudge') } as unknown as TvSync;
    } });
    host.handle({ t: 'start', base: 'b' }); host.handle({ t: 'pull', tag: 1 }); host.handle({ t: 'nudge' });
    await host.idle();
    expect([replies(out), calls]).toEqual([[{ t: 'reply', tag: 1, ok: true }], ['pull', 'nudge']]);
  });
  it('readers are told only when Sync actually wrote something', async () => {
    const r = rig();
    await r.send({ t: 'start', base: 'b' });
    r.lists().applyIncoming([wl(2)]); await Promise.resolve();
    r.lists().applyIncoming([wl(1)]); await Promise.resolve();   // older: nothing written
    expect(r.out.filter((m) => m.t === 'listsChanged')).toHaveLength(1);
  });
});
