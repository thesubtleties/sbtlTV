/**
 * A provider's movie and series lists, streamed: downloaded to a file (fetchToFile, the same request the client's
 * fetchJson makes), then read in chunks and handed over one item at a time. Same rules as fetchJson: a non-2xx status
 * throws `Xtream API error: <status> <text>`, an empty 200 is retried once after 1.5 s, a body that is not a list
 * counts as an empty list, anything unparseable throws the same diagnostic (no login details).
 */
import type { Movie, Series } from '@sbtltv/core';
import { bodyHead, type XtreamClient, type XtreamSeries, type XtreamVodStream } from '@sbtltv/local-adapter';
import type { VodClient } from './sync-vod.js';
import type { Platform } from './platform.js';
import { scanJsonArray } from './json-items.js';
import { VOD_STAGING_PREFIX } from './vod-staging.js';

// tempDir: where the downloaded list goes; syncVod passes the staging folder, so a crash's leftover is swept at start
// (vod-staging- prefix) and the file sits with the data file's permissions, not in a shared temp folder.
export interface ListFetch { platform: Platform; tempDir: string; allowLan: boolean; sleep?(ms: number): Promise<void> }

export const LIST_MAX_BYTES = 2048 * 1024 * 1024;
const CHUNK = 256 * 1024;
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

class Unparseable extends Error {}

function head(platform: Platform, file: string): string {
  const bytes = platform.files.readHead(file, 480);
  try { return new TextDecoder().decode(bytes); } catch { return String.fromCharCode(...bytes); }
}

// What response.text() would have called empty: no bytes, or only the byte-order marks it strips (up to two).
function emptyText(platform: Platform, file: string, bytes: number): boolean {
  if (bytes === 0) return true;
  if (bytes !== 3 && bytes !== 6) return false;
  const b = platform.files.readHead(file, bytes);
  for (let i = 0; i < b.length; i += 3) if (b[i] !== 0xef || b[i + 1] !== 0xbb || b[i + 2] !== 0xbf) return false;
  return true;
}

export async function streamXtreamList(f: ListFetch, url: string, onItem: (raw: unknown) => void): Promise<number> {
  const { platform } = f;
  const file = platform.files.join(f.tempDir, `${VOD_STAGING_PREFIX}list-${platform.uuid()}.json`);
  try {
    for (let attempt = 1; ; attempt++) {
      const r = await platform.net.fetchToFile(url, file, { maxBytes: LIST_MAX_BYTES, allowLan: f.allowLan, label: 'Provider list' });
      if (r.status < 200 || r.status >= 300) throw new Error(`Xtream API error: ${r.status} ${r.statusText}`);
      if (attempt === 1 && emptyText(platform, file, r.bytes)) { await (f.sleep ?? delay)(1500); continue; }
      try {
        const res = await scanJsonArray(platform.files.readText(file, CHUNK), (text) => {
          let value: unknown;
          try { value = JSON.parse(text); } catch (e) { throw new Unparseable(e instanceof Error ? e.message : String(e)); }
          onItem(value);
        });
        if (res.kind === 'array') return res.items;
        try { JSON.parse(res.text); } catch (e) { throw new Unparseable(e instanceof Error ? e.message : String(e)); }
        return 0;
      } catch (error) {
        if (!(error instanceof Unparseable) && !(error instanceof SyntaxError)) throw error;
        const h = r.bytes > 0 ? `, starts with ${bodyHead(head(platform, file))}` : '';
        throw new Error(`Xtream API returned unparseable JSON (HTTP ${r.status}, ${r.bytes} bytes${h}): ${error.message}`);
      }
    }
  } finally {
    // A file still held open (Windows) must not turn a good list into a failure; the sweep removes it later.
    try { platform.files.remove(file); } catch { /* swept at the next start */ }
  }
}

// Items are passed to the mappers as the panel sent them (any shape); the mappers read the fields they know.
export function xtreamVodLists(client: XtreamClient, f: ListFetch): Pick<VodClient, 'streamMovies' | 'streamSeries'> {
  return {
    streamMovies: (onItem: (m: Movie) => void) => streamXtreamList(f, client.vodStreamsUrl(), (raw) => onItem(client.toMovie(raw as XtreamVodStream))),
    streamSeries: (onItem: (s: Series) => void) => streamXtreamList(f, client.seriesUrl(), (raw) => onItem(client.toSeries(raw as XtreamSeries))),
  };
}
