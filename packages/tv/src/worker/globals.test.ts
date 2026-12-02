import { describe, expect, it } from 'vitest';
import { makeWorkerFetch } from './globals';

const fake = (r: { status: number; statusText?: string; location?: string | null; text?: string }) => {
  const calls: string[] = [];
  return { calls, n: { fetchText: async (url: string) => { calls.push(url); return { status: r.status, statusText: r.statusText ?? '', location: r.location ?? null, text: r.text ?? '' }; } } };
};

describe('worker fetch', () => {
  it('answers what the provider clients read: status, ok, statusText, location, text, json', async () => {
    const { n } = fake({ status: 200, statusText: 'OK', text: '{"a":1}' });
    const r = await makeWorkerFetch(n)('http://p/x', { cache: 'no-store', redirect: 'manual' });
    expect([r.status, r.ok, r.statusText]).toEqual([200, true, 'OK']);
    expect(await r.json()).toEqual({ a: 1 });
  });
  it('returns a redirect as a status + location (guardedFetch checks the next hop)', async () => {
    const { n } = fake({ status: 302, location: 'http://q/y' });
    const r = await makeWorkerFetch(n)('http://p/x', { redirect: 'manual' });
    expect([r.status, r.ok, r.headers.get('Location'), r.headers.get('content-type')]).toEqual([302, false, 'http://q/y', null]);
  });
  it('refuses a call that is not redirect: manual, before any request', async () => {
    const { n, calls } = fake({ status: 200 });
    await expect(makeWorkerFetch(n)('http://p/x')).rejects.toThrow(/guardedFetch/);
    await expect(makeWorkerFetch(n)('http://p/x', { redirect: 'follow' })).rejects.toThrow(/guardedFetch/);
    expect(calls).toEqual([]);
  });
  it('refuses anything but GET', async () => {
    const { n, calls } = fake({ status: 200 });
    await expect(makeWorkerFetch(n)('http://p/x', { method: 'POST', redirect: 'manual' })).rejects.toThrow(/GET only/);
    expect(calls).toEqual([]);
  });
  it('a 404 is a status, not a throw (the clients build their own message)', async () => {
    const { n } = fake({ status: 404, statusText: 'Not Found' });
    const r = await makeWorkerFetch(n)('http://p/x', { redirect: 'manual' });
    expect([r.ok, r.status, r.statusText, await r.text()]).toEqual([false, 404, 'Not Found', '']);
  });
  it('text() can be read once and json() after text() is refused like fetch', async () => {
    const { n } = fake({ status: 200, text: '[1]' });
    const r = await makeWorkerFetch(n)('http://p/x', { redirect: 'manual' });
    expect(await r.text()).toBe('[1]');
    await expect(r.json()).rejects.toThrow(/already read/);
  });
});
