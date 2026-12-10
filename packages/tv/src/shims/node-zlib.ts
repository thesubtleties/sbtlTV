// What Metro gives `node:zlib` on the TV (metro.config.js): gzip in native code (Gzip.kt), unpacking capped. Only the
// relay protocol uses it (Sync's boxes, a setup or join the TV gives); a received drop is opened natively (Drop.kt).
import { Buffer } from 'buffer';
import { native } from '../native/sbtl-native';

/** As Sync's own cap (protocol/sync.ts MAX_PLAIN_BYTES) when the caller gives none. */
const DEFAULT_MAX = 16 * 1024 * 1024;
const b64 = (b: Uint8Array) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('base64');

export function gzipSync(b: Uint8Array): Buffer { return Buffer.from(native.gzipSync(b64(b)), 'base64'); }
export function gunzipSync(b: Uint8Array, o?: { maxOutputLength?: number }): Buffer {
  return Buffer.from(native.gunzipSync(b64(b), o?.maxOutputLength ?? DEFAULT_MAX), 'base64');
}
