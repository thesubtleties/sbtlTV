/**
 * A provider's movie and series lists, streamed: downloaded to a file (fetchToFile, the same request the client's
 * fetchJson makes), then read in chunks and handed over one item at a time. Same rules as fetchJson: a non-2xx status
 * throws `Xtream API error: <status> <text>`, an empty 200 is retried once after 1.5 s, a body that is not a list
 * counts as an empty list, anything unparseable throws the same diagnostic (no login details).
 */
import type { Movie, Series } from '@sbtltv/core';
import { bodyHead, type XtreamClient } from '@sbtltv/local-adapter';
import type { Platform } from './platform.js';
import { scanJsonArray } from './json-items.js';

export interface ListFetch { platform: Platform; tempDir: string; allowLan: boolean; sleep?(ms: number): Promise<void> }

export const LIST_MAX_BYTES = 2048 * 1024 * 1024;
const CHUNK = 256 * 1024;
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

class Unparseable extends Error {}

function head(platform: Platform, file: string): string {
  const bytes = platform.files.readHead(file, 480);
  try { return new TextDecoder().decode(bytes); } catch { return String.fromCharCode(...bytes); }
}

export async function streamXtreamList(f: ListFetch, url: string, onItem: (raw: unknown) => void): Promise<number> {
  const { platform } = f;
  const file = platform.files.join(f.tempDir, `provider-list-${platform.uuid()}.json`);
  try {
    for (let attempt = 1; ; attempt++) {
      const r = await platform.net.fetchToFile(url, file, { maxBytes: LIST_MAX_BYTES, allowLan: f.allowLan, label: 'Provider list' });
      if (r.status < 200 || r.status >= 300) throw new Error(`Xtream API error: ${r.status} ${r.statusText}`);
      if (r.bytes === 0 && attempt === 1) { await (f.sleep ?? delay)(1500); continue; }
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
    platform.files.remove(file);
  }
}

export function xtreamVodLists(client: XtreamClient, f: ListFetch) {
  return {
    streamMovies: (onItem: (m: Movie) => void) => streamXtreamList(f, client.vodStreamsUrl(), (raw) => onItem(client.toMovie(raw as never))),
    streamSeries: (onItem: (s: Series) => void) => streamXtreamList(f, client.seriesUrl(), (raw) => onItem(client.toSeries(raw as never))),
  };
}
