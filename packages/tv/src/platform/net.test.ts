import { expect, test } from 'vitest';
import { makeNet } from './net';

const files = () => { const removed: string[] = []; return { removed, f: { remove: (p: string) => removed.push(p) } as never }; };
const native = (hops: Record<string, { status: number; statusText?: string; location?: string; bytes?: number }>) => ({
  calls: [] as string[], decoded: [] as boolean[],
  async fetchToFile(url: string, _dest: string, _max: number, decoded: boolean) {
    this.calls.push(url); this.decoded.push(decoded);
    const h = hops[url]; if (!h) throw new Error('unexpected ' + url);
    return { status: h.status, statusText: h.statusText ?? '', location: h.location ?? null, bytes: h.bytes ?? 0 };
  },
});

test('follows a redirect, checking every hop', async () => {
  const n = native({ 'http://a.example/x': { status: 302, location: '/y' }, 'http://a.example/y': { status: 200, bytes: 9 } });
  const { f } = files();
  expect(await makeNet(n, f).downloadToFile('http://a.example/x', '/d', { maxBytes: 100, allowLan: false, label: 'EPG download' })).toEqual({ status: 200, bytes: 9 });
  expect(n.calls).toEqual(['http://a.example/x', 'http://a.example/y']);
});
test('a LAN hop is refused (after a public first hop) and nothing is left behind', async () => {
  const n = native({ 'http://a.example/x': { status: 302, location: 'http://192.168.0.1/admin' } });
  const { f, removed } = files();
  await expect(makeNet(n, f).downloadToFile('http://a.example/x', '/d', { maxBytes: 100, allowLan: false, label: 'EPG download' })).rejects.toThrow('Blocked: local network access is disabled');
  expect(n.calls).toEqual(['http://a.example/x']);
  expect(removed).toContain('/d');
});
test('gives up after 5 redirects, with the redacted URL', async () => {
  const hops: Record<string, { status: number; location: string }> = {};
  for (let i = 0; i < 7; i++) hops[`http://a.example/${i}?pw=secret`] = { status: 301, location: `http://a.example/${i + 1}?pw=secret` };
  const n = native(hops); const { f } = files();
  await expect(makeNet(n, f).downloadToFile('http://a.example/0?pw=secret', '/d', { maxBytes: 1, allowLan: false, label: 'x' })).rejects.toThrow('too many redirects (5) fetching http://a.example/5');
});
test('non-2xx is an HTTP error; the cap error has the shared text', async () => {
  const { f } = files();
  await expect(makeNet(native({ 'http://a.example/x': { status: 404 } }), f).downloadToFile('http://a.example/x', '/d', { maxBytes: 1, allowLan: false, label: 'x' })).rejects.toThrow('HTTP 404');
  const capped = { async fetchToFile() { throw Object.assign(new Error('size cap exceeded'), { code: 'ERR_SIZE_CAP' }); } };
  await expect(makeNet(capped as never, f).downloadToFile('http://a.example/x', '/d', { maxBytes: 4 * 1024 * 1024 * 1024, allowLan: false, label: 'EPG download' })).rejects.toThrow('EPG download exceeds 4096MB limit');
});

const opts = { maxBytes: 100, allowLan: false, label: 'Provider list' };
test('fetchToFile: decoded hops, every hop guarded, statusText passed through', async () => {
  const n = native({ 'http://p.example/a': { status: 302, location: 'http://q.example/b' }, 'http://q.example/b': { status: 200, statusText: 'OK', bytes: 7 } });
  const { f } = files();
  expect(await makeNet(n, f).fetchToFile('http://p.example/a', '/l', opts)).toEqual({ status: 200, statusText: 'OK', bytes: 7 });
  expect(n.calls).toEqual(['http://p.example/a', 'http://q.example/b']);
  expect(n.decoded).toEqual([true, true]);
});
test('fetchToFile: a non-2xx is returned, not thrown, and dest is left alone', async () => {
  const { f, removed } = files();
  expect(await makeNet(native({ 'http://p.example/a': { status: 404, statusText: 'Not Found' } }), f).fetchToFile('http://p.example/a', '/l', opts))
    .toEqual({ status: 404, statusText: 'Not Found', bytes: 0 });
  expect(removed).toEqual([]);
});
test('fetchToFile: a 3xx without Location is returned as its status', async () => {
  const { f } = files();
  expect(await makeNet(native({ 'http://p.example/a': { status: 304 } }), f).fetchToFile('http://p.example/a', '/l', opts)).toEqual({ status: 304, statusText: '', bytes: 0 });
});
test('fetchToFile: LAN hop refused and dest removed; 6th redirect refused; cap text shared', async () => {
  const { f, removed } = files();
  await expect(makeNet(native({ 'http://p.example/a': { status: 302, location: 'http://10.0.0.1/x' } }), f).fetchToFile('http://p.example/a', '/l', opts)).rejects.toThrow('Blocked: local network access is disabled');
  expect(removed).toContain('/l');
  const hops: Record<string, { status: number; location: string }> = {};
  for (let i = 0; i < 7; i++) hops[`http://p.example/${i}`] = { status: 301, location: `http://p.example/${i + 1}` };
  await expect(makeNet(native(hops), f).fetchToFile('http://p.example/0', '/l', opts)).rejects.toThrow('too many redirects (5)');
  const capped = { async fetchToFile() { throw Object.assign(new Error('size cap exceeded'), { code: 'ERR_SIZE_CAP' }); } };
  await expect(makeNet(capped as never, f).fetchToFile('http://p.example/a', '/l', { ...opts, maxBytes: 3 * 1024 * 1024 * 1024 })).rejects.toThrow('Provider list exceeds 3072MB limit');
});
test('downloadToFile still asks for raw bytes', async () => {
  const n = native({ 'http://a.example/x': { status: 200, bytes: 1 } }); const { f } = files();
  await makeNet(n, f).downloadToFile('http://a.example/x', '/d', { maxBytes: 10, allowLan: false, label: 'x' });
  expect(n.decoded).toEqual([false]);
});
