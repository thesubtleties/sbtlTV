import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { guardedFetch, setUrlGuard } from '@sbtltv/local-adapter';
import { nodePlatform } from '../src/node/index.js';

const p = nodePlatform();
let server: Server | null = null;
afterEach(() => { server?.close(); server = null; });
const serve = (handler: Parameters<typeof createServer>[1]) => new Promise<string>((res) => { server = createServer(handler).listen(0, '127.0.0.1', () => res(`http://127.0.0.1:${(server!.address() as { port: number }).port}`)); });

test('openDb gives a working database with the node:sqlite shape', () => {
  const db = p.openDb(path.join(mkdtempSync(path.join(tmpdir(), 'd-')), 'x.sqlite'), { readOnly: false, busyTimeoutMs: 5000 });
  db.exec('create table t (a text)');
  db.prepare('insert into t values (?)').run('hi');
  expect(db.prepare('select a from t where a = $a').get({ $a: 'hi' })).toEqual({ a: 'hi' });
  db.close();
});

test('download: writes the body and reports status and size', async () => {
  const base = await serve((_q, r) => r.end('hello'));
  const dest = path.join(mkdtempSync(path.join(tmpdir(), 'd-')), 'f.tmp');
  expect(await p.net.downloadToFile(`${base}/x`, dest, { maxBytes: 100, allowLan: true, label: 'EPG download' })).toEqual({ status: 200, bytes: 5 });
  expect(readFileSync(dest, 'utf8')).toBe('hello');
});

test('download: over the cap fails with the limit message and leaves no file', async () => {
  const base = await serve((_q, r) => r.end('x'.repeat(2000)));
  const dir = mkdtempSync(path.join(tmpdir(), 'd-'));
  await expect(p.net.downloadToFile(`${base}/x`, path.join(dir, 'f.tmp'), { maxBytes: 1000, allowLan: true, label: 'EPG download' })).rejects.toThrow('EPG download exceeds 0MB limit');
  expect(readdirSync(dir)).toEqual([]);
});

test('download: a connection dropped part-way leaves no file', async () => {
  const base = await serve((_q, r) => { r.writeHead(200, { 'content-length': '1000' }); r.write('partial'); setTimeout(() => r.destroy(), 20); });
  const dir = mkdtempSync(path.join(tmpdir(), 'd-'));
  await expect(p.net.downloadToFile(`${base}/x`, path.join(dir, 'f.tmp'), { maxBytes: 1e9, allowLan: true, label: 'EPG download' })).rejects.toThrow();
  expect(readdirSync(dir)).toEqual([]);
});

test('download: with LAN sources off, a LAN address is refused and nothing is written', async () => {
  // Loopback counts as LAN (core url-guard), so a local test server can't host an allowed first hop. The every-hop
  // check is today's get() moved unchanged; this pins that the guard runs and fails clean.
  const base = await serve((_q, r) => r.end('should not be fetched'));
  const dir = mkdtempSync(path.join(tmpdir(), 'd-'));
  await expect(p.net.downloadToFile(`${base}/x`, path.join(dir, 'f.tmp'), { maxBytes: 1e9, allowLan: false, label: 'EPG download' })).rejects.toThrow('local network access is disabled');
  expect(readdirSync(dir)).toEqual([]);
});

test('gunzip: inflates; over the cap fails and leaves no output', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'd-'));
  writeFileSync(path.join(dir, 'a.gz'), gzipSync('<tv></tv>'));
  await p.gunzip.gunzipFile(path.join(dir, 'a.gz'), path.join(dir, 'a.xml'), { maxBytes: 100, label: 'EPG decompression' });
  expect(readFileSync(path.join(dir, 'a.xml'), 'utf8')).toBe('<tv></tv>');
  writeFileSync(path.join(dir, 'b.gz'), gzipSync('y'.repeat(5000)));
  await expect(p.gunzip.gunzipFile(path.join(dir, 'b.gz'), path.join(dir, 'b.xml'), { maxBytes: 100, label: 'EPG decompression' })).rejects.toThrow('EPG decompression exceeds');
  expect(readdirSync(dir).sort()).toEqual(['a.gz', 'a.xml', 'b.gz']);
});

test('files: readHead, readText in chunks, remove of a missing file is fine', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'd-'));
  writeFileSync(path.join(dir, 't.txt'), 'é'.repeat(3000));
  expect(Array.from(p.files.readHead(path.join(dir, 't.txt'), 2))).toEqual([0xc3, 0xa9]);
  // 2-, 3- and 4-byte characters at odd chunk sizes: boundaries land inside characters, and each chunk must hold whole ones.
  const mixed = 'aé€😀'.repeat(500);
  writeFileSync(path.join(dir, 'm.txt'), mixed);
  for (const size of [1, 3, 5, 7, 1021]) {
    const chunks: string[] = []; for await (const c of p.files.readText(path.join(dir, 'm.txt'), size)) chunks.push(c);
    expect(chunks.some((c) => c.includes('\uFFFD'))).toBe(false);
    expect(chunks.join('')).toBe(mixed);
  }
  expect(() => p.files.remove(path.join(dir, 'missing'))).not.toThrow();
});

test('files.removeAsync reports a failed delete instead of hiding it (the guide cleanup logs it)', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'd-'));
  await expect(p.files.removeAsync(dir)).rejects.toThrow();   // a directory can't be unlinked
});

function serveOnce(handler: Parameters<typeof createServer>[1]): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address() as { port: number }; resolve({ url: `http://127.0.0.1:${port}`, close: () => server.close() }); });
  });
}
const dest = () => path.join(mkdtempSync(path.join(tmpdir(), 'ftf-')), 'body.json');

test('fetchToFile streams a body to a file, gzip decoded like fetch does', async () => {
  const body = JSON.stringify([{ a: 'é' }, { b: 2 }]);
  const s = await serveOnce((_req, res) => { res.writeHead(200, { 'content-encoding': 'gzip', 'content-type': 'application/json' }); res.end(gzipSync(body)); });
  try {
    const out = dest();
    const r = await nodePlatform().net.fetchToFile(`${s.url}/list`, out, { maxBytes: 1e6, allowLan: true, label: 'List' });
    assert.equal(r.status, 200);
    assert.equal(r.bytes, Buffer.byteLength(body));
    assert.equal(readFileSync(out, 'utf8'), body);
  } finally { s.close(); }
});

test('fetchToFile reports a non-2xx status and writes nothing', async () => {
  const s = await serveOnce((_req, res) => { res.writeHead(503, 'Busy'); res.end('nope'); });
  try {
    const out = dest();
    const r = await nodePlatform().net.fetchToFile(`${s.url}/x`, out, { maxBytes: 1e6, allowLan: true, label: 'List' });
    assert.deepEqual(r, { status: 503, statusText: 'Busy', bytes: 0 });
    assert.equal(existsSync(out), false);
  } finally { s.close(); }
});

test('fetchToFile refuses a LAN address when LAN sources are not allowed (before connecting)', async () => {
  await assert.rejects(nodePlatform().net.fetchToFile('http://192.168.1.10/x', dest(), { maxBytes: 1e6, allowLan: false, label: 'List' }), /local network access is disabled/);
});

test('fetchToFile follows redirects (each hop guarded) and stops after 5', async () => {
  let hits = 0;
  const s = await serveOnce((req, res) => {
    hits++;
    if (req.url === '/final') { res.writeHead(200); res.end('[1]'); return; }
    if (req.url === '/hop') { res.writeHead(302, { location: '/final' }); res.end(); return; }
    res.writeHead(302, { location: '/loop' }); res.end();
  });
  try {
    const out = dest();
    assert.equal((await nodePlatform().net.fetchToFile(`${s.url}/hop`, out, { maxBytes: 1e6, allowLan: true, label: 'List' })).status, 200);
    assert.equal(readFileSync(out, 'utf8'), '[1]');
    await assert.rejects(nodePlatform().net.fetchToFile(`${s.url}/loop`, dest(), { maxBytes: 1e6, allowLan: true, label: 'List' }), /too many redirects \(5\)/);
  } finally { s.close(); }
});

test('fetchToFile enforces the size cap and removes the partial file', async () => {
  const s = await serveOnce((_req, res) => { res.writeHead(200); res.end('x'.repeat(5000)); });
  try {
    const out = dest();
    await assert.rejects(nodePlatform().net.fetchToFile(`${s.url}/big`, out, { maxBytes: 1000, allowLan: true, label: 'Provider list' }), /Provider list exceeds/);
    assert.equal(existsSync(out), false);
  } finally { s.close(); }
});

test('fetchToFile writes the body readable by the owner only (provider lists carry stream URLs with logins)', async () => {
  if (process.platform === 'win32') return;
  const s = await serveOnce((_req, res) => { res.writeHead(200); res.end('[1]'); });
  try {
    const out = dest();
    await nodePlatform().net.fetchToFile(`${s.url}/x`, out, { maxBytes: 1e6, allowLan: true, label: 'List' });
    assert.equal(statSync(out).mode & 0o077, 0);
  } finally { s.close(); }
});

test('fetchToFile checks every redirect hop: a public URL that redirects to the LAN is refused', async () => {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => { calls.push(url); return new Response(null, { status: 302, headers: { location: 'http://192.168.1.10/list' } }); });
  try {
    await assert.rejects(nodePlatform().net.fetchToFile('http://provider.example/api', dest(), { maxBytes: 1e6, allowLan: false, label: 'List' }), /local network access is disabled/);
    assert.deepEqual(calls, ['http://provider.example/api']);
  } finally { vi.unstubAllGlobals(); }
});

test('fetchToFile makes the same fetch call as guardedFetch(url, { cache: "no-store" }) (desktop requests unchanged)', async () => {
  const inits: unknown[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: unknown) => { inits.push(init); return new Response('[]', { status: 200 }); });
  try {
    await nodePlatform().net.fetchToFile('http://provider.example/api', dest(), { maxBytes: 1e6, allowLan: false, label: 'List' });
    setUrlGuard(() => {});
    await guardedFetch('http://provider.example/api', { cache: 'no-store' });
    assert.deepEqual(inits[0], inits[1]);
    assert.deepEqual(inits[0], { cache: 'no-store', redirect: 'manual' });
  } finally { setUrlGuard(null); vi.unstubAllGlobals(); }
});

test('files.sha256 streams the file and returns lowercase hex', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sha-'));
  const f = path.join(dir, 'f.bin');
  const data = Buffer.alloc(3 * 1024 * 1024 + 7, 0xab); // more than one read chunk
  writeFileSync(f, data);
  expect(await p.files.sha256(f)).toBe(createHash('sha256').update(data).digest('hex'));
});

test('files.sha256 rejects for a missing file', async () => {
  await expect(p.files.sha256('/nonexistent/sbtl-sha')).rejects.toThrow();
});

test('files.rename replaces an existing target', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ren-'));
  writeFileSync(path.join(dir, 'a'), 'new'); writeFileSync(path.join(dir, 'b'), 'old');
  await p.files.rename(path.join(dir, 'a'), path.join(dir, 'b'));
  expect(readFileSync(path.join(dir, 'b'), 'utf8')).toBe('new');
  expect(existsSync(path.join(dir, 'a'))).toBe(false);
});
