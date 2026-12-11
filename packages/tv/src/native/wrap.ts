import type { Spec } from '../../specs/NativeSbtlNative';

export interface FetchResult { status: number; statusText: string; location: string | null; bytes: number }
type RawStage = ReturnType<Spec['memoryStageEnd']>;
// The codegen shape with its -1 "no reading" as null.
export type MemoryStage = { [K in keyof RawStage]: K extends 'stage' | 'samples' ? RawStage[K] : number | null };
/** One player event as native sends it (-1 / '' = none). */
export type RawPlayerEvent = Parameters<Parameters<Spec['onPlayerEvent']>[0]>[0];
export interface TextFetch { status: number; statusText: string; location: string | null; text: string }
export interface SbtlNative {
  dirs(): { document: string; cache: string };
  exists(p: string): boolean; list(dir: string): string[]; size(p: string): number; remove(p: string): void;
  mkdirs(p: string): void; writeText(p: string, text: string): void; readHead(p: string, bytes: number): Uint8Array;
  uuid(): string; memoryInfo(): { pssKb: number; rssKb: number; freeDiskBytes: number };
  memoryStageBegin(stage: string): void; memoryStageEnd(): MemoryStage; keepScreenOn(on: boolean): boolean; captureKeys(on: boolean): void;
  removeAsync(p: string): Promise<void>; rename(from: string, to: string): Promise<void>;
  readText(p: string, chunkBytes: number): AsyncIterable<string>;
  fetchToFile(url: string, dest: string, maxBytes: number, decoded: boolean): Promise<FetchResult>;
  fetchText(url: string, maxBytes: number): Promise<TextFetch>;
  gunzipFile(src: string, dest: string, maxBytes: number): Promise<void>; sha256File(p: string): Promise<string>;
  randomBytes(n: number): Uint8Array; cancelPow(id: number): void;
  solvePow(input: string, bits: number, start: number, id: number): Promise<string>;
  sealSecret(text: string): Promise<string>; openSecret(sealed: string): Promise<string>; resetSecretKey(): Promise<void>;
  sealSecretSync(text: string): string; openSecretSync(sealed: string): string;
  gzipSync(dataB64: string): string; gunzipSync(dataB64: string, maxBytes: number): string;
  openBoxSync(sealedB64: string, keyB64: string, aadB64: string, maxBytes: number): string; sealBoxSync(plain: string, keyB64: string, aadB64: string): string;
  relayRequest(method: string, url: string, headersJson: string, body: string, maxBytes: number, origin: string): Promise<{ status: number; headersJson: string; text: string }>;
  writeAtomic(p: string, text: string): Promise<void>;
  openDrop(sealedB64: string, keyB64: string, aadB64: string, maxBytes: number): Promise<string>;
  onTrimMemory(fn: (level: number) => void): () => void;
  playerCreate(): number; playerRelease(id: number): void;
  playerOpen(id: number, url: string, live: boolean, startAtMs: number, seq: number, allowLan: boolean): boolean;
  playerPlay(id: number): void; playerPause(id: number): void; playerSeek(id: number, ms: number): void;
  playerStop(id: number): void; playerSelectTrack(id: number, type: 'audio' | 'text', index: number): void;
  onPlayerEvent(fn: (e: RawPlayerEvent) => void): () => void;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function fromBase64(s: string): Uint8Array {
  const clean = s.replace(/=+$/, ''); const out = new Uint8Array(Math.floor((clean.length * 3) / 4)); let bits = 0; let val = 0; let j = 0;
  for (const ch of clean) { val = ((val << 6) | B64.indexOf(ch)) & 0xffffff; bits += 6; if (bits >= 8) { bits -= 8; out[j++] = (val >> bits) & 0xff; } }
  return out.subarray(0, j);
}

// Adapts the codegen shapes (no nulls across codegen: '' and done flags) to what the platform code uses.
export function wrapNative(n: Spec): SbtlNative {
  return {
    dirs: () => n.dirs(), exists: (p) => n.exists(p), list: (d) => n.list(d), size: (p) => n.size(p), remove: (p) => { n.remove(p); },
    mkdirs: (p) => { n.mkdirs(p); }, writeText: (p, t) => { n.writeText(p, t); }, readHead: (p, b) => fromBase64(n.readHead(p, b)),
    uuid: () => n.uuid(), memoryInfo: () => n.memoryInfo(),
    memoryStageBegin: (s) => { n.memoryStageBegin(s); }, memoryStageEnd: () => {
      const r = n.memoryStageEnd(); const v = (x: number) => (x < 0 ? null : x);
      return { stage: r.stage, samples: r.samples, peakPssKb: v(r.peakPssKb), peakRamPssKb: v(r.peakRamPssKb), peakSwapPssKb: v(r.peakSwapPssKb), peakRssKb: v(r.peakRssKb), lastPssKb: v(r.lastPssKb), maxReadUs: v(r.maxReadUs) };
    }, keepScreenOn: (on) => n.keepScreenOn(on), captureKeys: (on) => { n.captureKeys(on); },
    removeAsync: (p) => n.removeAsync(p), rename: (f, t) => n.rename(f, t),
    // Each chunk arrives on a later turn of the JS thread (decoded on the module's pool), so the UI runs in between.
    async *readText(p, chunkBytes) {
      const id = await n.openText(p, chunkBytes);
      try { for (;;) { const r = await n.readText(id); if (r.done) break; if (r.text) yield r.text; } }
      finally { await n.closeText(id); }
    },
    fetchToFile: async (u, d, m, dec) => { const r = await n.fetchToFile(u, d, m, dec); return { ...r, location: r.location || null }; },
    fetchText: async (u, m) => { const r = await n.fetchText(u, m); return { ...r, location: r.location || null }; },
    gunzipFile: (s, d, m) => n.gunzipFile(s, d, m), sha256File: (p) => n.sha256File(p),
    onTrimMemory: (fn) => { const sub = n.onTrimMemory(fn); return () => sub.remove(); },
    randomBytes: (k) => fromBase64(n.randomBytes(k)), cancelPow: (id) => { n.cancelPow(id); },
    solvePow: (i, b, s, id) => n.solvePow(i, b, s, id),
    sealSecret: (t) => n.sealSecret(t), openSecret: (s) => n.openSecret(s), resetSecretKey: () => n.resetSecretKey(),
    sealSecretSync: (t) => n.sealSecretSync(t), openSecretSync: (s) => n.openSecretSync(s),
    gzipSync: (b) => n.gzipSync(b), gunzipSync: (b, m) => n.gunzipSync(b, m),
    openBoxSync: (s, k, a, m) => n.openBoxSync(s, k, a, m), sealBoxSync: (p, k, a) => n.sealBoxSync(p, k, a),
    relayRequest: (m, u, h, b, x, o) => n.relayRequest(m, u, h, b, x, o),
    writeAtomic: (p, t) => n.writeAtomic(p, t), openDrop: (s, k, a, m) => n.openDrop(s, k, a, m),
    playerCreate: () => n.playerCreate(), playerRelease: (id) => { n.playerRelease(id); },
    playerOpen: (id, u, live, at, seq, lan) => n.playerOpen(id, u, live, at, seq, lan),
    playerPlay: (id) => { n.playerPlay(id); }, playerPause: (id) => { n.playerPause(id); }, playerSeek: (id, ms) => { n.playerSeek(id, ms); },
    playerStop: (id) => { n.playerStop(id); }, playerSelectTrack: (id, t, i) => { n.playerSelectTrack(id, t, i); },
    onPlayerEvent: (fn) => { const sub = n.onPlayerEvent(fn); return () => sub.remove(); },
  };
}
