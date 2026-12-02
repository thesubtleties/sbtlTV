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

describe('worker fetch: the guard fails closed', () => {
  it('refuses a LAN address with no guard installed anywhere, before any request', async () => {
    const { n, calls } = fake({ status: 200 });
    await expect(makeWorkerFetch(n)('http://192.168.0.10/player_api.php', { redirect: 'manual' })).rejects.toThrow(/Blocked: local network access is disabled/);
    expect(calls).toEqual([]);
  });
  it('allows a LAN address only when the setting says so', async () => {
    const { n, calls } = fake({ status: 200 });
    await makeWorkerFetch(n, { allowLan: () => true })('http://192.168.0.10/x', { redirect: 'manual' });
    expect(calls).toEqual(['http://192.168.0.10/x']);
  });
  it('sends the URL exactly as the guard parsed it', async () => {
    const { n, calls } = fake({ status: 200 });
    await makeWorkerFetch(n)('HTTP://Example.COM:80/a/../b', { redirect: 'manual' });
    expect(calls).toEqual(['http://example.com/b']);
  });
  it('a body over the cap fails with the same text as other downloads', async () => {
    const n = { fetchText: async () => { throw Object.assign(new Error('size cap exceeded'), { code: 'ERR_SIZE_CAP' }); } };
    await expect(makeWorkerFetch(n, { maxBytes: 32 * 1024 * 1024 })('http://p/x', { redirect: 'manual' })).rejects.toThrow('Response exceeds 32MB limit');
  });
  it('guardedFetch runs through it (the shared clients\' path)', async () => {
    const { n, calls } = fake({ status: 200, text: '{"user_info":{}}' });
    const prev = globalThis.fetch;
    Object.defineProperty(globalThis, 'fetch', { value: makeWorkerFetch(n), writable: true, configurable: true });
    try {
      const { guardedFetch } = await import('@sbtltv/local-adapter');
      const r = await guardedFetch('http://p/x', { cache: 'no-store' });
      expect([r.status, await r.json()]).toEqual([200, { user_info: {} }]);
      expect(calls).toEqual(['http://p/x']);
    } finally { Object.defineProperty(globalThis, 'fetch', { value: prev, writable: true, configurable: true }); }
  });
});

describe('worker fetch: Metro worker bundles in debug builds', () => {
  const bundle = 'http://localhost:8081/src/worker/sync-worker.bundle?platform=android&dev=true&minify=false&modulesOnly=false&runModule=true&resolver.rnworkers=true';
  it('loads a worker bundle from the app\'s own Metro (no init, as the library calls it)', async () => {
    const { n, calls } = fake({ status: 200, text: 'code' });
    const r = await makeWorkerFetch(n, { devBundleOrigin: 'http://localhost:8081' })(bundle);
    expect([r.ok, await r.text(), calls]).toEqual([true, 'code', [bundle]]);
  });
  it('refuses it in release (no Metro origin) and for any other URL or origin', async () => {
    const { n, calls } = fake({ status: 200 });
    await expect(makeWorkerFetch(n)(bundle)).rejects.toThrow(/guardedFetch/);
    await expect(makeWorkerFetch(n, { devBundleOrigin: 'http://localhost:8081' })('http://localhost:8081/other.bundle?resolver.rnworkers=true&x=1'.replace('other.bundle', 'player_api.php'))).rejects.toThrow(/guardedFetch/);
    await expect(makeWorkerFetch(n, { devBundleOrigin: 'http://localhost:8081' })(bundle.replace('localhost:8081', '192.168.0.10:8081'))).rejects.toThrow(/guardedFetch/);
    await expect(makeWorkerFetch(n, { devBundleOrigin: 'http://localhost:8081' })(bundle.replace('&resolver.rnworkers=true', ''))).rejects.toThrow(/guardedFetch/);
    expect(calls).toEqual([]);
  });
});
