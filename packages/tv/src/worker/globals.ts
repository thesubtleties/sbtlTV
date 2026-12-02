// Globals a react-native-workers runtime lacks. No Expo here: worker graphs import nothing from expo*.
// - URL/URLSearchParams: WHATWG (the LAN guard compares normalised hosts), the pure-JS package Expo's polyfill uses.
// - fetch: RN's fetch cannot read bodies in a worker ("Could not get BlobModule"). This one is ONE native GET hop
//   (sbtl-native fetchText: no-cache + Pragma, 300 s read timeout, body decoded like TextDecoder). It only accepts
//   redirect: 'manual' (local-adapter's guardedFetch, which follows redirects hop by hop) and checks every URL against
//   the LAN block itself, so it fails closed even before anyone installs setUrlGuard in this runtime.
import { URL as WURL, URLSearchParams as WURLSearchParams } from 'whatwg-url-minimum';
import { checkProviderUrl } from '@sbtltv/core';
import type { SbtlNative } from '../native/wrap';

// A whole provider body is held as one string (Java builds it, then Hermes keeps a copy). The stick's Java heap is
// 192 MB and a worker's Hermes heap 256 MB, so bigger bodies fail cleanly here instead of killing the app.
// Owner, 2026-12-01: 32 MB until M3U is read in chunks from a file.
export const MAX_TEXT_BYTES = 32 * 1024 * 1024;

export interface WorkerResponse {
  status: number; ok: boolean; statusText: string;
  headers: { get(name: string): string | null };
  text(): Promise<string>; json(): Promise<unknown>;
}
export interface WorkerFetchInit { method?: string; redirect?: string; cache?: string }
export interface WorkerFetchOptions {
  maxBytes?: number;
  allowLan?: () => boolean;
  // Debug builds only: the app's Metro origin. The workers library loads a nested worker's bundle with a plain
  // fetch(url) from Metro; exactly that request (same origin, a .bundle path, the rnworkers flag) is let through.
  devBundleOrigin?: string | null;
}

function isDevWorkerBundle(url: URL, origin: string | null | undefined): boolean {
  return !!origin && url.origin === origin && url.pathname.endsWith('.bundle') && url.searchParams.get('resolver.rnworkers') === 'true';
}

export function makeWorkerFetch(n: Pick<SbtlNative, 'fetchText'>, opts: WorkerFetchOptions = {}) {
  const maxBytes = opts.maxBytes ?? MAX_TEXT_BYTES;
  return async (input: unknown, init?: WorkerFetchInit): Promise<WorkerResponse> => {
    if (init?.method && init.method.toUpperCase() !== 'GET') throw new Error('worker fetch: GET only');
    const url = new URL(String(input));
    const devBundle = init === undefined && isDevWorkerBundle(url, opts.devBundleOrigin);
    if (!devBundle) {
      if (init?.redirect !== 'manual') throw new Error('worker fetch: only guardedFetch may fetch here (redirect: manual)');
      checkProviderUrl(url.href, opts.allowLan?.() ?? false);
    }
    let r: Awaited<ReturnType<SbtlNative['fetchText']>>;
    // The URL as parsed here, so the guard and the request read the same URL.
    try { r = await n.fetchText(url.href, maxBytes); }
    catch (e) { if ((e as { code?: string }).code === 'ERR_SIZE_CAP') throw new Error(`Response exceeds ${Math.round(maxBytes / 1024 / 1024)}MB limit`); throw e; }
    let used = false;
    const take = () => { if (used) throw new TypeError('body already read'); used = true; return r.text; };
    return {
      status: r.status, ok: r.status >= 200 && r.status < 300, statusText: r.statusText,
      headers: { get: (k) => (k.toLowerCase() === 'location' ? r.location : null) },
      text: async () => take(), json: async () => JSON.parse(take()),
    };
  };
}

// LAN sources stay blocked until the coordinator passes the user's setting (C2).
let allowLan = false;
export function setWorkerAllowLan(value: boolean): void { allowLan = value; }

export function installWorkerGlobals(n: Pick<SbtlNative, 'fetchText'>, devBundleOrigin: string | null): void {
  const set = (k: string, v: unknown) => Object.defineProperty(globalThis, k, { value: v, writable: true, configurable: true });
  set('URL', WURL); set('URLSearchParams', WURLSearchParams);
  set('fetch', makeWorkerFetch(n, { allowLan: () => allowLan, devBundleOrigin }));
}
