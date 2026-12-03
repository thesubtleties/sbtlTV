import { describe, expect, it } from 'vitest';
import { createDataClient, RetryableError, type DataLink, type ClientTimers } from './data-client';
import type { FromData, ToData, TvControl } from '../worker/protocol';

type Fake = { sent: ToData[]; deliver(m: FromData): void; fail(e: string): void; terminated: boolean };
function fakeLinks() {
  const made: Fake[] = []; let throwNext = false;
  const factory = (): DataLink => {
    if (throwNext) { throwNext = false; throw new Error('Worker constructor failed'); }
    let onMsg: (m: FromData) => void = () => {}; let onErr: (e: string) => void = () => {};
    const f: Fake = { sent: [], deliver: (m) => onMsg(m), fail: (e) => onErr(e), terminated: false };
    made.push(f);
    return { post: (m) => f.sent.push(m), onMessage: (fn) => { onMsg = fn; }, onError: (fn) => { onErr = fn; }, terminate: () => { f.terminated = true; } };
  };
  return { made, factory, get last() { return made[made.length - 1]; }, failNextStart: () => { throwNext = true; } };
}
class Timers implements ClientTimers {
  now = 0; private items: { at: number; f: () => void; id: number }[] = []; private n = 1;
  setTimeout(f: () => void, ms: number) { const id = this.n++; this.items.push({ at: this.now + ms, f, id }); return id; }
  clearTimeout(h: unknown) { this.items = this.items.filter((i) => i.id !== h); }
  tick(ms: number) { const end = this.now + ms; for (;;) { const due = this.items.filter((i) => i.at <= end).sort((a, b) => a.at - b.at)[0]; if (!due) break; this.items = this.items.filter((i) => i !== due); this.now = due.at; due.f(); } this.now = end; }
}
const idOf = (m: ToData) => (m as { req: { id: number } }).req.id;
const ready = (f: Fake) => f.deliver({ t: 'ctl', reply: { type: 'ready' } });
const reqs = (f: Fake) => f.sent.filter((m) => m.t === 'req');
const ctls = (f: Fake) => f.sent.filter((m) => m.t === 'ctl').map((m) => (m as { msg: TvControl }).msg);
const settings = { epgRefreshHours: 6, vodRefreshHours: 24, allowLanSources: false, debugLoggingEnabled: false };
const init: TvControl = { type: 'init', sources: [], settings, appVersion: '1' };

describe('data client', () => {
  it('numbers requests and resolves each with its own reply, in any order', async () => {
    const l = fakeLinks(); const c = createDataClient(l.factory, { timers: new Timers() }); ready(l.last);
    const a = c.query({ type: 'syncStatus' }); const b = c.query({ type: 'tmdbMoves' });
    const [ra, rb] = reqs(l.last).map(idOf);
    l.last.deliver({ t: 'reply', reply: { id: rb, ok: true, data: 'B' } }); l.last.deliver({ t: 'reply', reply: { id: ra, ok: true, data: 'A' } });
    expect([await a, await b]).toEqual(['A', 'B']);
  });
  it("a failed reply rejects with the worker's message (not retryable)", async () => {
    const l = fakeLinks(); const c = createDataClient(l.factory, { timers: new Timers() }); ready(l.last);
    const q = c.query({ type: 'syncStatus' });
    l.last.deliver({ t: 'reply', reply: { id: idOf(reqs(l.last)[0]), ok: false, error: 'bad sourceIds' } });
    const e = await q.catch((x: unknown) => x);
    expect((e as Error).message).toBe('bad sourceIds'); expect(e).not.toBeInstanceOf(RetryableError);
  });
  it('events go to subscribers until they unsubscribe; control replies to control listeners; a throwing listener starves no one', () => {
    const l = fakeLinks(); const c = createDataClient(l.factory, { timers: new Timers() }); const heard: unknown[] = [];
    c.subscribe(() => { throw new Error('bad'); }); const off = c.subscribe((e) => heard.push(e)); c.onControl((r) => heard.push(r));
    l.last.deliver({ t: 'event', ev: { kind: 'ready' } }); off(); l.last.deliver({ t: 'event', ev: { kind: 'ready' } });
    l.last.deliver({ t: 'ctl', reply: { type: 'ready' } });
    expect(heard).toEqual([{ kind: 'ready' }, { type: 'ready' }]);
  });

  it('the worker dying: in-flight queries fail once (retryable), it is stopped, listeners hear fatal, and a new one starts after 1 s with the last init', async () => {
    const t = new Timers(); const l = fakeLinks(); const c = createDataClient(l.factory, { timers: t }); const heard: unknown[] = [];
    c.onControl((r) => heard.push(r));
    c.control(init);
    c.control({ type: 'sources', sources: [{ id: 's', name: 'S', type: 'xtream', url: 'http://p', enabled: true }] });
    c.control({ type: 'lifecycle', state: 'background' });
    ready(l.last);
    const q = c.query({ type: 'syncStatus' });
    const first = l.last;
    first.fail('boom');
    await expect(q).rejects.toBeInstanceOf(RetryableError);
    expect(first.terminated).toBe(true);
    expect(heard).toContainEqual({ type: 'fatal', error: 'data worker stopped: boom' });
    await expect(c.query({ type: 'syncStatus' })).rejects.toBeInstanceOf(RetryableError);   // nothing posted while down
    expect(reqs(first)).toHaveLength(1);
    t.tick(999); expect(l.made).toHaveLength(1);
    t.tick(1);   expect(l.made).toHaveLength(2);
    const again = ctls(l.last);
    expect(again[0]).toMatchObject({ type: 'init', settings, appVersion: '1' });
    expect((again[0] as Extract<TvControl, { type: 'init' }>).sources.map((s) => s.id)).toEqual(['s']);   // the latest sources
    expect(again[1]).toEqual({ type: 'lifecycle', state: 'background' });
  });

  it('a worker that was ready and dies: back after 1, 2, 4 ... s up to 30 s; 60 s up after ready resets it', () => {
    const t = new Timers(); const l = fakeLinks(); const c = createDataClient(l.factory, { timers: t, now: () => t.now });
    c.control(init);
    const delays: number[] = [];
    for (let i = 0; i < 7; i++) {
      ready(l.last);   // started fine, then dies right after ready (a fault after start): no reset
      const before = l.made.length; l.last.fail('boom');
      let waited = 0; while (l.made.length === before && waited < 60_000) { t.tick(500); waited += 500; }
      delays.push(waited);
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    ready(l.last); t.tick(60_000);   // a minute up: healthy
    const before = l.made.length; l.last.fail('boom');
    t.tick(999); expect(l.made).toHaveLength(before);
    t.tick(1); expect(l.made).toHaveLength(before + 1);
  });

  it('three failed starts in a row stop the retries and say so; the app coming back to the front tries again', () => {
    const t = new Timers(); const l = fakeLinks(); const c = createDataClient(l.factory, { timers: t, now: () => t.now }); const heard: unknown[] = [];
    c.onControl((r) => heard.push(r));
    c.control(init);
    for (let i = 0; i < 3; i++) { l.last.deliver({ t: 'ctl', reply: { type: 'fatal', error: 'data worker could not start: disk full' } }); t.tick(60_000); }
    expect(l.made).toHaveLength(3);
    t.tick(10 * 60_000);
    expect(l.made).toHaveLength(3);
    expect(heard).toContainEqual(expect.objectContaining({ type: 'fatal', error: expect.stringContaining('gave up after 3 tries') }));
    c.control({ type: 'lifecycle', state: 'active' });
    expect(l.made).toHaveLength(4);
    expect(ctls(l.last)[0]).toMatchObject({ type: 'init' });
  });

  it('a query before the current worker is ready fails retryably and is not sent', async () => {
    const l = fakeLinks(); const c = createDataClient(l.factory, { timers: new Timers() });
    await expect(c.query({ type: 'syncStatus' })).rejects.toBeInstanceOf(RetryableError);
    expect(reqs(l.last)).toHaveLength(0);
    ready(l.last);
    void c.query({ type: 'syncStatus' });
    expect(reqs(l.last)).toHaveLength(1);
  });

  it('a fatal reply followed by the error for the same worker: one restart, one fatal to listeners', () => {
    const t = new Timers(); const l = fakeLinks(); const c = createDataClient(l.factory, { timers: t, now: () => t.now }); const fatals: unknown[] = [];
    c.onControl((r) => { if (r.type === 'fatal') fatals.push(r); });
    ready(l.last);
    l.last.deliver({ t: 'ctl', reply: { type: 'fatal', error: 'x' } }); l.made[0].fail('x again');
    t.tick(60_000);
    expect(fatals).toHaveLength(1); expect(l.made).toHaveLength(2);
    l.made[0].deliver({ t: 'event', ev: { kind: 'ready' } });   // the old worker is no longer heard
    const evs: unknown[] = []; c.subscribe((e) => evs.push(e)); l.made[0].deliver({ t: 'event', ev: { kind: 'ready' } });
    expect(evs).toEqual([]);
  });

  it('settings and a deleted source while running are in the init a new worker gets', () => {
    const t = new Timers(); const l = fakeLinks(); const c = createDataClient(l.factory, { timers: t, now: () => t.now });
    c.control({ ...init, sources: [{ id: 'a', name: 'A', type: 'xtream', url: 'http://a', enabled: true }, { id: 'b', name: 'B', type: 'xtream', url: 'http://b', enabled: true }] } as TvControl);
    c.control({ type: 'settings', settings: { ...settings, allowLanSources: true } });
    c.control({ type: 'deleteSource', sourceId: 'a' });
    ready(l.last); l.last.fail('boom'); t.tick(1000);
    const again = ctls(l.last)[0] as Extract<TvControl, { type: 'init' }>;
    expect(again.settings.allowLanSources).toBe(true);
    expect(again.sources.map((x) => x.id)).toEqual(['b']);
  });

  it('a Worker that fails to construct counts as a death (retried with backoff), not a stuck client', () => {
    const t = new Timers(); const l = fakeLinks(); const c = createDataClient(l.factory, { timers: t, now: () => t.now });
    c.control(init); ready(l.last);
    l.failNextStart(); l.last.fail('boom');
    t.tick(1000); expect(l.made).toHaveLength(1);   // the constructor threw
    t.tick(2000); expect(l.made).toHaveLength(2);   // tried again
  });

  it('listeners stay across a restart and hear the new worker', () => {
    const t = new Timers(); const l = fakeLinks(); const c = createDataClient(l.factory, { timers: t }); const evs: unknown[] = [];
    c.subscribe((e) => evs.push(e));
    l.last.fail('boom'); t.tick(1000);
    l.last.deliver({ t: 'event', ev: { kind: 'ready' } });
    expect(evs).toEqual([{ kind: 'ready' }]);
  });

  it('close asks the worker to shut down, terminates it shortly after, and never restarts it', async () => {
    const t = new Timers(); const l = fakeLinks(); const c = createDataClient(l.factory, { timers: t });
    const q = c.query({ type: 'syncStatus' });
    c.close();
    await expect(q).rejects.toBeInstanceOf(RetryableError);
    expect(ctls(l.last).at(-1)).toEqual({ type: 'shutdown' });
    expect(l.last.terminated).toBe(false);
    t.tick(2000); expect(l.last.terminated).toBe(true);
    l.last.fail('gone'); t.tick(60_000);
    expect(l.made).toHaveLength(1);
    c.control({ type: 'deleteSource', sourceId: 'x' });
    expect(ctls(l.last).filter((m) => m.type === 'deleteSource')).toHaveLength(0);
  });

  it('close during a pending restart: no new worker', () => {
    const t = new Timers(); const l = fakeLinks(); const c = createDataClient(l.factory, { timers: t });
    ready(l.last); l.last.fail('boom'); c.close(); t.tick(60_000);
    expect(l.made).toHaveLength(1);
  });
});
