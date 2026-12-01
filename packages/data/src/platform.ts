/** What the shared data code needs from the system it runs on. Sized to what the code uses today. */
export type SqlScalar = null | number | bigint | string | Uint8Array;
/** Named values (`$name` keys), passed before any positional ones (node:sqlite's two forms). */
export type SqlNamed = Record<string, SqlScalar>;
export interface RunResult { changes: number | bigint; lastInsertRowid: number | bigint }
export interface Statement {
  get(...params: SqlScalar[]): unknown;
  get(named: SqlNamed, ...params: SqlScalar[]): unknown;
  all(...params: SqlScalar[]): unknown[];
  all(named: SqlNamed, ...params: SqlScalar[]): unknown[];
  run(...params: SqlScalar[]): RunResult;
  run(named: SqlNamed, ...params: SqlScalar[]): RunResult;
}
/** The shape of node:sqlite's DatabaseSync that the code uses; transactions are exec('BEGIN') / exec('COMMIT'). */
export interface Db { prepare(sql: string): Statement; exec(sql: string): void; close(): void }
export interface OpenDbOptions { readOnly: boolean; busyTimeoutMs: number }
export type Log = (message: string) => void;
export interface Files {
  join(...parts: string[]): string;
  dirname(p: string): string;
  basename(p: string): string;
  exists(p: string): boolean;
  list(dir: string): string[];
  /** Removes a file if present (never throws for a missing file). */
  remove(p: string): void;
  /** Rejects when the delete fails (a missing file included); callers that don't care catch it themselves. */
  removeAsync(p: string): Promise<void>;
  size(p: string): number;
  /** The first `bytes` bytes (fewer if the file is shorter). */
  readHead(p: string, bytes: number): Uint8Array;
  /** The file as UTF-8 text, in chunks of about `chunkBytes`. A character split across a chunk boundary must arrive
   * whole in one chunk (a streaming decoder); the XMLTV parser only joins strings and can't repair a broken one. */
  readText(p: string, chunkBytes: number): AsyncIterable<string>;
  /** Replaces `to` with `from` (both in the same folder); atomic where the system allows. */
  rename(from: string, to: string): Promise<void>;
  /** The file's SHA-256 as lowercase hex, read in chunks (never held whole). Rejects when the file can't be read. */
  sha256(p: string): Promise<string>;
}
export interface Net {
  /** Streams a URL to `dest`: identity encoding, no-cache, LAN guard on every hop, at most 5 redirects, `maxBytes` cap
   * (error `${label} exceeds ${MB}MB limit`). On any failure `dest` is removed and the error rethrown. */
  downloadToFile(url: string, dest: string, opts: { maxBytes: number; allowLan: boolean; label: string }): Promise<{ status: number; bytes: number }>;
  /**
   * A provider API request with the body streamed to `dest` (never held as one string): the same request the clients
   * make (`fetch`, cache: 'no-store', default headers and compression), every redirect hop checked against the LAN
   * block, at most 5 redirects. A 2xx body is written to `dest` and `bytes` counts what was written; any other status
   * is returned with nothing written. Over `maxBytes`: error `${label} exceeds ${MB}MB limit`. On any failure `dest`
   * is removed and the error rethrown.
   * For a native version: the body is decoded as fetch decodes it (gzip etc.) and `bytes`/`maxBytes` count decoded
   * bytes; `statusText` may be empty (HTTP/2); `dest` is overwritten (the empty-answer retry reuses the path); `maxBytes`
   * can exceed 2^31, so it is a 64-bit value natively.
   */
  fetchToFile(url: string, dest: string, opts: { maxBytes: number; allowLan: boolean; label: string }): Promise<{ status: number; statusText: string; bytes: number }>;
}
export interface Gunzip {
  /** Inflates `src` into `dest` with a `maxBytes` cap (same error text as Net). On failure `dest` is removed. */
  gunzipFile(src: string, dest: string, opts: { maxBytes: number; label: string }): Promise<void>;
}
export interface Platform { openDb(path: string, opts: OpenDbOptions): Db; files: Files; net: Net; gunzip: Gunzip; uuid(): string }
