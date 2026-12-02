import { describe, expect, it } from 'vitest';
import { createDataClient, RetryableError, type DataLink } from './data-client';
import type { FromData, ToData } from '../worker/protocol';

function fakeLink() {
  const sent: ToData[] = []; let onMsg: (m: FromData) => void = () => {}; let onErr: (e: string) => void = () => {}; let terminated = false;
  const link: DataLink = { post: (m) => sent.push(m), onMessage: (f) => { onMsg = f; }, onError: (f) => { onErr = f; }, terminate: () => { terminated = true; } };
  return { link, sent, deliver: (m: FromData) => onMsg(m), fail: (e: string) => onErr(e), get terminated() { return terminated; } };
}
const idOf = (m: ToData) => (m as { req: { id: number } }).req.id;

describe('data client', () => {
  it('numbers requests and resolves each with its own reply, in any order', async () => {
    const f = fakeLink(); const c = createDataClient(f.link);
    const a = c.query({ type: 'syncStatus' }); const b = c.query({ type: 'tmdbMoves' });
    const [ra, rb] = f.sent.map(idOf);
    expect(ra).not.toBe(rb);
    f.deliver({ t: 'reply', reply: { id: rb, ok: true, data: 'B' } }); f.deliver({ t: 'reply', reply: { id: ra, ok: true, data: 'A' } });
    expect([await a, await b]).toEqual(['A', 'B']);
  });
  it("a failed reply rejects with the worker's message (not retryable)", async () => {
    const f = fakeLink(); const c = createDataClient(f.link);
    const q = c.query({ type: 'syncStatus' });
    f.deliver({ t: 'reply', reply: { id: idOf(f.sent[0]), ok: false, error: 'bad sourceIds' } });
    const e = await q.catch((x: unknown) => x);
    expect(e).toBeInstanceOf(Error); expect((e as Error).message).toBe('bad sourceIds'); expect(e).not.toBeInstanceOf(RetryableError);
  });
  it('the worker dying rejects every in-flight query once, retryably, and later ones at once', async () => {
    const f = fakeLink(); const c = createDataClient(f.link);
    const q1 = c.query({ type: 'syncStatus' }); const q2 = c.query({ type: 'tmdbMoves' });
    f.fail('boom');
    await expect(q1).rejects.toBeInstanceOf(RetryableError); await expect(q2).rejects.toBeInstanceOf(RetryableError);
    await expect(c.query({ type: 'syncStatus' })).rejects.toBeInstanceOf(RetryableError);
    c.control({ type: 'shutdown' });
    expect(f.sent).toHaveLength(2);   // nothing posted to a dead worker
  });
  it('events go to subscribers until they unsubscribe; control replies to control listeners', () => {
    const f = fakeLink(); const c = createDataClient(f.link); const evs: unknown[] = []; const ctl: unknown[] = [];
    const off = c.subscribe((e) => evs.push(e)); c.onControl((r) => ctl.push(r));
    f.deliver({ t: 'event', ev: { kind: 'ready' } }); off(); f.deliver({ t: 'event', ev: { kind: 'ready' } });
    f.deliver({ t: 'ctl', reply: { type: 'ready' } });
    expect([evs, ctl]).toEqual([[{ kind: 'ready' }], [{ type: 'ready' }]]);
  });
  it('a reply for an unknown id is ignored; close terminates and rejects what is pending', async () => {
    const f = fakeLink(); const c = createDataClient(f.link);
    f.deliver({ t: 'reply', reply: { id: 999, ok: true, data: 1 } });
    const q = c.query({ type: 'syncStatus' }); c.close();
    await expect(q).rejects.toBeInstanceOf(RetryableError); expect(f.terminated).toBe(true);
  });
  it('control messages are posted as ctl envelopes', () => {
    const f = fakeLink(); const c = createDataClient(f.link);
    c.control({ type: 'deleteSource', sourceId: 's1' });
    expect(f.sent).toEqual([{ t: 'ctl', msg: { type: 'deleteSource', sourceId: 's1' } }]);
  });
  it('a worker error also stops the worker and tells control listeners at once (no waiting out a timeout)', () => {
    const f = fakeLink(); const c = createDataClient(f.link); const ctl: unknown[] = [];
    c.onControl((r) => ctl.push(r));
    f.fail('boom');
    expect(f.terminated).toBe(true);
    expect(ctl).toEqual([{ type: 'fatal', error: 'data worker stopped: boom' }]);
  });
  it('a listener that throws does not keep the others from hearing the event', () => {
    const f = fakeLink(); const c = createDataClient(f.link); const heard: string[] = [];
    c.subscribe(() => { throw new Error('bad listener'); }); c.subscribe(() => heard.push('second'));
    c.onControl(() => { throw new Error('bad'); }); c.onControl(() => heard.push('ctl'));
    f.deliver({ t: 'event', ev: { kind: 'ready' } }); f.deliver({ t: 'ctl', reply: { type: 'ready' } });
    expect(heard).toEqual(['second', 'ctl']);
  });
});
