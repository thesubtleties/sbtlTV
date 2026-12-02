import { describe, expect, it } from 'vitest';
import { createDataClient, RetryableError, type DataLink, type ClientTimers } from './data-client';
import type { FromData, ToData, TvControl } from '../worker/protocol';

type Fake = { sent: ToData[]; deliver(m: FromData): void; fail(e: string): void; terminated: boolean };
function fakeLinks() {
  const made: Fake[] = [];
  const factory = (): DataLink => {
    let onMsg: (m: FromData) => void = () => {}; let onErr: (e: string) => void = () => {};
    const f: Fake = { sent: [], deliver: (m) => onMsg(m), fail: (e) => onErr(e), terminated: false };
    made.push(f);
    return { post: (m) => f.sent.push(m), onMessage: (fn) => { onMsg = fn; }, onError: (fn) => { onErr = fn; }, terminate: () => { f.terminated = true; } };
  };
  return { made, factory, get last() { return made[made.length - 1]; } };
}
class Timers implements ClientTimers {
  now = 0; private items: { at: number; f: () => void; id: number }[] = []; private n = 1;
  setTimeout(f: () => void, ms: number) { const id = this.n++; this.items.push({ at: this.now + ms, f, id }); return id; }
  clearTimeout(h: unknown) { this.items = this.items.filter((i) => i.id !== h); }
  tick(ms: number) { const end = this.now + ms; for (;;) { const due = this.items.filter((i) => i.at <= end).sort((a, b) => a.at - b.at)[0]; if (!due) break; this.items = this.items.filter((i) => i !== due); this.now = due.at; due.f(); } this.now = end; }
}
const idOf = (m: ToData) => (m as { req: { id: number } }).req.id;
const ctls = (f: Fake) => f.sent.filter((m) => m.t === 'ctl').map((m) => (m as { msg: TvControl }).msg);
const settings = { epgRefreshHours: 6, vodRefreshHours: 24, allowLanSources: false, debugLoggingEnabled: false };
const init: TvControl = { type: 'init', sources: [], settings, appVersion: '1' };

describe('data client', () => {
  it('numbers requests and resolves each with its own reply, in any order', async () => {
    const l = fakeLinks(); const c = createDataClient(l.factory, { timers: new Timers() });
    const a = c.query({ type: 'syncStatus' }); const b = c.query({ type: 'tmdbMoves' });
    const [ra, rb] = l.last.sent.map(idOf);
    l.last.deliver({ t: 'reply', reply: { id: rb, ok: true, data: 'B' } }); l.last.deliver({ t: 'reply', reply: { id: ra, ok: true, data: 'A' } });
    expect([await a, await b]).toEqual(['A', 'B']);
  });
  it("a failed reply rejects with the worker's message (not retryable)", async () => {
    const l = fakeLinks(); const c = createDataClient(l.factory, { timers: new Timers() });
    const q = c.query({ type: 'syncStatus' });
    l.last.deliver({ t: 'reply', reply: { id: idOf(l.last.sent[0]), ok: false, error: 'bad sourceIds' } });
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
    const q = c.query({ type: 'syncStatus' });
    const first = l.last;
    first.fail('boom');
    await expect(q).rejects.toBeInstanceOf(RetryableError);
    expect(first.terminated).toBe(true);
    expect(heard).toContainEqual({ type: 'fatal', error: 'data worker stopped: boom' });
    await expect(c.query({ type: 'syncStatus' })).rejects.toBeInstanceOf(RetryableError);   // nothing posted while down
    expect(first.sent.filter((m) => m.t === 'req')).toHaveLength(1);
    t.tick(999); expect(l.made).toHaveLength(1);
    t.tick(1);   expect(l.made).toHaveLength(2);
    const again = ctls(l.last);
    expect(again[0]).toMatchObject({ type: 'init', settings, appVersion: '1' });
    expect((again[0] as Extract<TvControl, { type: 'init' }>).sources.map((s) => s.id)).toEqual(['s']);   // the latest sources
    expect(again[1]).toEqual({ type: 'lifecycle', state: 'background' });
  });

  it('restarts back off 1, 2, 4 ... s up to 30 s; a ready worker resets it; a fatal reply restarts too', () => {
    const t = new Timers(); const l = fakeLinks(); const c = createDataClient(l.factory, { timers: t });
    c.control(init);
    const delays: number[] = [];
    for (let i = 0; i < 7; i++) {
      const before = l.made.length; l.last.fail('boom');
      let waited = 0; while (l.made.length === before && waited < 60_000) { t.tick(500); waited += 500; }
      delays.push(waited);
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    l.last.deliver({ t: 'ctl', reply: { type: 'ready' } });
    const before = l.made.length;
    l.last.deliver({ t: 'ctl', reply: { type: 'fatal', error: 'data worker could not start: disk' } });
    expect(l.made[before - 1].terminated).toBe(true);
    t.tick(1000); expect(l.made).toHaveLength(before + 1);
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
  });
});
