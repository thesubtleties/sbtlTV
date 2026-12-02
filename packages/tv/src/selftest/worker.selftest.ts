// Runs in every runtime that has the worker globals (data + sync workers). Network suites already cover the native
// transfers; this pins the worker-only pieces: WHATWG URL, the guarded-only fetch and its built-in LAN block.
// No setUrlGuard here: the worker fetch guards itself, and a test must never replace a guard the coordinator set.
import { guardedFetch } from '@sbtltv/local-adapter';
import { native } from '../native/sbtl-native';
import { rnPlatform } from '../platform';
import { assertEq, type SelfTestSuite } from './runner';

const MANIFEST = 'https://github.com/thesubtleties/sbtlTV-tmdb-cache/releases/latest/download/tmdb-titles-v1.json';
// ~25 MB: large enough that a download is still running when the data worker terminates the probe's runtime.
const BIG = 'https://raw.githubusercontent.com/thesubtleties/sbtlTV-tmdb-cache/main/data/tmdb-movies-enriched.ndjson.gz';

export const workerSuite: SelfTestSuite = { name: 'worker', tests: [
  { name: 'WHATWG URL normalises hosts', run: () => { assertEq(new URL('http://EXAMPLE.com:80/a/../b').href, 'http://example.com/b', 'href'); } },
  { name: 'guardedFetch: real redirect, JSON body', run: async () => {
    const r = await guardedFetch(MANIFEST, { cache: 'no-store' }); assertEq(r.status, 200, 'status'); assertEq(typeof (await r.json()), 'object', 'json');
  } },
  { name: 'a LAN address is refused with no guard installed (fails closed)', run: async () => {
    let msg = ''; try { await guardedFetch('http://192.168.0.1/x'); } catch (e) { msg = (e as Error).message; }
    assertEq(msg.startsWith('Blocked: local network access is disabled'), true, 'blocked');
  } },
  { name: 'plain fetch (no redirect: manual) is refused', run: async () => {
    let msg = ''; try { await fetch(MANIFEST); } catch (e) { msg = (e as Error).message; }
    assertEq(msg.includes('guardedFetch'), true, 'refused');
  } },
] };

// For the data worker's cancel test: start a large download into the host's temp folder (swept at every start, so
// a leaked file can't stay), resolve with its path once bytes land. Never awaited to the end: the data worker
// terminates this runtime.
export async function startCancelProbe(): Promise<string> {
  const dir = `${native.dirs().cache}/sbtl-tmp`; native.mkdirs(dir);
  const part = `${dir}/selftest-cancel-${native.uuid()}.part`;
  void rnPlatform().net.downloadToFile(BIG, part, { maxBytes: 256 * 1024 * 1024, allowLan: false, label: 'cancel probe' }).catch(() => {});
  const t0 = Date.now();
  while (!(native.exists(part) && native.size(part) > 256 * 1024)) {
    if (Date.now() - t0 > 30_000) throw new Error('cancel probe: no bytes after 30 s');
    await new Promise((r) => setTimeout(r, 50));
  }
  return part;
}
