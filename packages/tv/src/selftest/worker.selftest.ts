// Runs in every runtime that has the worker globals (data + sync workers). Network suites already cover the native
// transfers; this pins the worker-only pieces: WHATWG URL, the guarded-only fetch, the URL guard in this runtime.
import { guardedFetch, setUrlGuard } from '@sbtltv/local-adapter';
import { checkProviderUrl } from '@sbtltv/core';
import { native } from '../native/sbtl-native';
import { assertEq, type SelfTestSuite } from './runner';

const MANIFEST = 'https://github.com/thesubtleties/sbtlTV-tmdb-cache/releases/latest/download/tmdb-titles-v1.json';
const BIG = 'https://raw.githubusercontent.com/thesubtleties/sbtlTV-tmdb-cache/main/data/tmdb-tvs-enriched.ndjson.gz';

export const workerSuite: SelfTestSuite = { name: 'worker', tests: [
  { name: 'WHATWG URL normalises hosts', run: () => { assertEq(new URL('http://EXAMPLE.com:80/a/../b').href, 'http://example.com/b', 'href'); } },
  { name: 'guardedFetch: real redirect, JSON body', run: async () => {
    setUrlGuard((u) => checkProviderUrl(u, false));
    try { const r = await guardedFetch(MANIFEST, { cache: 'no-store' }); assertEq(r.status, 200, 'status'); assertEq(typeof (await r.json()), 'object', 'json'); }
    finally { setUrlGuard(null); }
  } },
  { name: 'guardedFetch refuses a LAN address before any request', run: async () => {
    setUrlGuard((u) => checkProviderUrl(u, false));
    let msg = ''; try { await guardedFetch('http://192.168.0.1/x'); } catch (e) { msg = (e as Error).message; } finally { setUrlGuard(null); }
    assertEq(msg.startsWith('Blocked: local network access is disabled'), true, 'blocked');
  } },
  { name: 'plain fetch (no redirect: manual) is refused', run: async () => {
    let msg = ''; try { await fetch(MANIFEST); } catch (e) { msg = (e as Error).message; }
    assertEq(msg.includes('guardedFetch'), true, 'refused');
  } },
] };

// For the data worker's cancel test: start a large download, resolve with the .part path once bytes land on disk.
// The download is never awaited to the end: the data worker terminates this runtime.
export async function startCancelProbe(): Promise<string> {
  const part = `${native.dirs().cache}/selftest-cancel-${native.uuid()}.part`;
  void native.fetchToFile(BIG, part, 1024 * 1024 * 1024, false).catch(() => {});
  const t0 = Date.now();
  while (!(native.exists(part) && native.size(part) > 256 * 1024)) {
    if (Date.now() - t0 > 30_000) throw new Error('cancel probe: no bytes after 30 s');
    await new Promise((r) => setTimeout(r, 50));
  }
  return part;
}
