import { checkProviderUrl, redactUrl } from '@sbtltv/core';
import type { Files, Net } from '@sbtltv/data';
import type { FetchResult } from '../../modules/sbtl-native';

const MAX_REDIRECTS = 5;
type NativeFetch = { fetchToFile(url: string, dest: string, maxBytes: number, decoded: boolean): Promise<FetchResult> };
const capText = (label: string, maxBytes: number) => `${label} exceeds ${Math.round(maxBytes / 1024 / 1024)}MB limit`;

// One native request per hop; every hop is checked against the LAN block here, in the shared guard, because the
// native side never follows a redirect itself. Returns the first non-redirect answer.
async function hops(native: NativeFetch, url: string, dest: string, maxBytes: number, allowLan: boolean, label: string, decoded: boolean, tooMany: (current: string) => string): Promise<FetchResult> {
  // Always the URL as parsed here: the guard and the request read the same URL (no second parser on the raw string).
  let current = new URL(url).href;
  for (let redirects = 0; ; redirects++) {
    checkProviderUrl(current, allowLan);
    let r: FetchResult;
    try { r = await native.fetchToFile(current, dest, maxBytes, decoded); }
    catch (e) { if ((e as { code?: string }).code === 'ERR_SIZE_CAP') throw new Error(capText(label, maxBytes)); throw e; }
    if (r.status >= 300 && r.status < 400 && r.location) {
      if (redirects >= MAX_REDIRECTS) throw new Error(tooMany(current));
      current = new URL(r.location, current).toString();
      continue;
    }
    return r;
  }
}

// Cleanup after a failure: a failing remove must never replace the error that caused it (as node's unlink().catch()).
const removeQuietly = (files: Pick<Files, 'remove'>, p: string) => { try { files.remove(p); } catch { /* the real error wins */ } };

export function makeNet(native: NativeFetch, files: Pick<Files, 'remove'>): Net {
  return {
    // A download byte for byte (EPG, TMDB): node/platform.ts's get() loop; a non-2xx is an error.
    async downloadToFile(url, dest, { maxBytes, allowLan, label }) {
      try {
        const r = await hops(native, url, dest, maxBytes, allowLan, label, false, (c) => `too many redirects (${MAX_REDIRECTS}) fetching ${redactUrl(c)}`);
        if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}${r.statusText ? `: ${r.statusText}` : ''}`);
        return { status: r.status, bytes: r.bytes };
      } catch (e) { removeQuietly(files, dest); throw e; }
    },
    // A provider API request (node/platform.ts fetchToFile): fetch's request, decoded; a non-2xx is returned with
    // nothing written (the caller decides), and dest is only removed when something fails.
    async fetchToFile(url, dest, { maxBytes, allowLan, label }) {
      try {
        const r = await hops(native, url, dest, maxBytes, allowLan, label, true, () => `too many redirects (${MAX_REDIRECTS})`);
        return { status: r.status, statusText: r.statusText, bytes: r.status >= 200 && r.status < 300 ? r.bytes : 0 };
      } catch (e) { removeQuietly(files, dest); throw e; }
    },
  };
}
