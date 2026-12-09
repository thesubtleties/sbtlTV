import { describe, expect, it } from 'vitest';
import { makeNativePow } from './pow';

function fakeNative() {
  const calls: { input: string; bits: number; start: number; id: number }[] = []; const cancelled: number[] = [];
  let finish: (v: string) => void = () => {}; let fail: (e: Error) => void = () => {};
  const n = {
    solvePow: (input: string, bits: number, start: number, id: number) => { calls.push({ input, bits, start, id }); return new Promise<string>((res, rej) => { finish = res; fail = rej; }); },
    cancelPow: (id: number) => { cancelled.push(id); fail(new Error('stopped')); },
  };
  return { n, calls, cancelled, finish: (v: string) => finish(v) };
}

describe('native proof-of-work', () => {
  it('passes the work to the native solver with its own id and a start point', async () => {
    const f = fakeNative(); const pow = makeNativePow(f.n, () => 0.5);
    const p = pow('in', 20, new AbortController().signal);
    f.finish('99');
    expect(await p).toBe('99');
    expect(f.calls[0]).toMatchObject({ input: 'in', bits: 20, start: Math.floor(0.5 * 2 ** 47) });
  });
  it('an abort cancels that search natively', async () => {
    const f = fakeNative(); const pow = makeNativePow(f.n, () => 0);
    const ac = new AbortController();
    const p = pow('in', 20, ac.signal);
    ac.abort();
    await expect(p).rejects.toThrow();
    expect(f.cancelled).toEqual([f.calls[0].id]);
  });
  it('an already aborted signal never starts native work', async () => {
    const f = fakeNative(); const pow = makeNativePow(f.n, () => 0);
    const ac = new AbortController(); ac.abort();
    await expect(pow('in', 20, ac.signal)).rejects.toThrow();
    expect(f.calls).toEqual([]);
  });
  it('each search gets a different id', async () => {
    const f = fakeNative(); const pow = makeNativePow(f.n, () => 0);
    void pow('a', 1, new AbortController().signal); void pow('b', 1, new AbortController().signal);
    expect(new Set(f.calls.map((c) => c.id)).size).toBe(2);
  });
  it('an abort after the search finished cancels nothing', async () => {
    const f = fakeNative(); const pow = makeNativePow(f.n, () => 0);
    const ac = new AbortController(); const p = pow('in', 20, ac.signal);
    f.finish('1'); await p; ac.abort();
    expect(f.cancelled).toEqual([]);
  });
});
