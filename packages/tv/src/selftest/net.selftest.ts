import { native as SbtlNative } from '../native/sbtl-native';
import { rnPlatform } from '../platform';
import { assertEq, type SelfTestSuite } from './runner';

const P = rnPlatform();
const cache = () => SbtlNative.dirs().cache;
const URL_TV = 'https://raw.githubusercontent.com/thesubtleties/sbtlTV-tmdb-cache/main/data/tmdb-tvs-enriched.ndjson.gz';

export const netSuite: SelfTestSuite = { name: 'net', tests: [
  { name: 'download (redirect loop + guard) and gunzip through rnPlatform', run: async () => {
    const gz = `${cache()}/selftest-${P.uuid()}.gz`; const out = `${cache()}/selftest-${P.uuid()}.ndjson`;
    const r = await P.net.downloadToFile(URL_TV, gz, { maxBytes: 256 * 1024 * 1024, allowLan: false, label: 'TMDB download' });
    assertEq(r.status, 200, 'status'); assertEq(r.bytes > 1_000_000, true, 'bytes');
    await P.gunzip.gunzipFile(gz, out, { maxBytes: 1024 * 1024 * 1024, label: 'TMDB decompression' });
    assertEq(P.files.size(out) > 10_000_000, true, 'inflated size');
    const capped = `${cache()}/selftest-${P.uuid()}.ndjson`;
    let msg = ''; try { await P.gunzip.gunzipFile(gz, capped, { maxBytes: 1024 * 1024, label: 'TMDB decompression' }); } catch (e) { msg = (e as Error).message; }
    assertEq(msg, 'TMDB decompression exceeds 1MB limit', 'cap text'); assertEq(P.files.exists(capped), false, 'capped output removed');
    P.files.remove(gz); P.files.remove(out);
  } },
  { name: 'a LAN address is refused before any request', run: async () => {
    let msg = ''; try { await P.net.downloadToFile('http://192.168.0.1/x', `${cache()}/nope`, { maxBytes: 1, allowLan: false, label: 'x' }); } catch (e) { msg = (e as Error).message; }
    assertEq(msg.startsWith('Blocked: local network access is disabled'), true, 'blocked');
  } },
  { name: 'fetchToFile: the prebuilt manifest through a real redirect lands whole; a 404 comes back as a status', run: async () => {
    // No API rate limit here (github.com release downloads), and a real redirect to the asset host on every run.
    const base = 'https://github.com/thesubtleties/sbtlTV-tmdb-cache/releases/latest/download';
    const out = `${cache()}/selftest-${P.uuid()}.json`;
    const r = await P.net.fetchToFile(`${base}/tmdb-titles-v1.json`, out, { maxBytes: 1024 * 1024, allowLan: false, label: 'Provider list' });
    assertEq(r.status, 200, 'status'); assertEq(r.bytes, P.files.size(out), 'bytes = size on disk');
    let text = ''; for await (const c of P.files.readText(out, 65536)) text += c;
    assertEq((JSON.parse(text) as { normVersion: number }).normVersion, 1, 'parsed manifest');
    const missing = `${cache()}/selftest-${P.uuid()}.json`;
    const nf = await P.net.fetchToFile(`${base}/does-not-exist-sbtl.json`, missing, { maxBytes: 1024 * 1024, allowLan: false, label: 'Provider list' });
    assertEq([nf.status, nf.bytes, P.files.exists(missing)], [404, 0, false], '404');
    const capped = `${cache()}/selftest-${P.uuid()}.json`;
    let msg = ''; try { await P.net.fetchToFile(`${base}/tmdb-titles-v1.json`, capped, { maxBytes: 10, allowLan: false, label: 'Provider list' }); } catch (e) { msg = (e as Error).message; }
    assertEq([msg, P.files.exists(capped)], ['Provider list exceeds 0MB limit', false], 'cap');
    P.files.remove(out);
  } },
  { name: 'a read finishes while a 54 MB download runs (own thread pool)', run: async () => {
    const base = 'https://github.com/thesubtleties/sbtlTV-tmdb-cache/releases';
    const manifest = `${cache()}/selftest-${P.uuid()}.json`;
    await P.net.fetchToFile(`${base}/latest/download/tmdb-titles-v1.json`, manifest, { maxBytes: 1024 * 1024, allowLan: false, label: 'x' });
    let text = ''; for await (const c of P.files.readText(manifest, 65536)) text += c;
    const asset = JSON.parse(text) as { tag: string; asset: string };
    const gz = `${cache()}/selftest-${P.uuid()}.gz`; let downloadDone = 0;
    const download = P.net.downloadToFile(`${base}/download/${asset.tag}/${asset.asset}`, gz, { maxBytes: 256 * 1024 * 1024, allowLan: false, label: 'x' }).then(() => { downloadDone = Date.now(); });
    for await (const _ of P.files.readText(manifest, 16)) { /* many small reads on the pool */ }
    const readDone = Date.now();
    await download;
    assertEq(readDone < downloadDone, true, 'read finished first');
    P.files.remove(gz); P.files.remove(manifest);
  } },
] };
