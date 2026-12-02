// Globals a react-native-workers runtime lacks. No Expo here: worker graphs import nothing from expo*.
// - URL/URLSearchParams: WHATWG (the LAN guard compares normalised hosts), the pure-JS package Expo's polyfill uses.
// - fetch: RN's fetch cannot read bodies in a worker ("Could not get BlobModule"). This one is ONE native GET hop
//   (sbtl-native fetchText: no-cache + Pragma, 300 s read timeout, body decoded like TextDecoder) and only accepts
//   redirect: 'manual', i.e. local-adapter's guardedFetch, which runs the URL guard on every hop. Anything else is
//   refused so no code in a worker reaches the network around the LAN guard.
import { URL as WURL, URLSearchParams as WURLSearchParams } from 'whatwg-url-minimum';
import type { SbtlNative } from '../native/wrap';

const MAX_TEXT_BYTES = 512 * 1024 * 1024;

export interface WorkerResponse {
  status: number; ok: boolean; statusText: string;
  headers: { get(name: string): string | null };
  text(): Promise<string>; json(): Promise<unknown>;
}
export interface WorkerFetchInit { method?: string; redirect?: string; cache?: string }

export function makeWorkerFetch(n: Pick<SbtlNative, 'fetchText'>, maxBytes = MAX_TEXT_BYTES) {
  return async (input: unknown, init?: WorkerFetchInit): Promise<WorkerResponse> => {
    if (init?.method && init.method.toUpperCase() !== 'GET') throw new Error('worker fetch: GET only');
    if (init?.redirect !== 'manual') throw new Error('worker fetch: only guardedFetch may fetch here (redirect: manual)');
    const r = await n.fetchText(String(input), maxBytes);
    let used = false;
    const take = () => { if (used) throw new TypeError('body already read'); used = true; return r.text; };
    return {
      status: r.status, ok: r.status >= 200 && r.status < 300, statusText: r.statusText,
      headers: { get: (k) => (k.toLowerCase() === 'location' ? r.location : null) },
      text: async () => take(), json: async () => JSON.parse(take()),
    };
  };
}

export function installWorkerGlobals(n: Pick<SbtlNative, 'fetchText'>): void {
  const set = (k: string, v: unknown) => Object.defineProperty(globalThis, k, { value: v, writable: true, configurable: true });
  set('URL', WURL); set('URLSearchParams', WURLSearchParams); set('fetch', makeWorkerFetch(n));
}
