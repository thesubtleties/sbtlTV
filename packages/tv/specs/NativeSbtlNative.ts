// The sbtl-native TurboModule (Kotlin: android/app/src/main/java/com/sbtltv/sbtlnative/SbtlNativeModule.kt).
// Codegen reads this file: object types stay inline, nulls are encoded ('' / done flags) and adapted in src/native.
import type { CodegenTypes, TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

// A method returning void runs ASYNCHRONOUSLY in a TurboModule (fire-and-forget on the native module queue): the
// file calls the code relies on finishing first return a boolean (always true), which makes them synchronous.

export interface Spec extends TurboModule {
  dirs(): { document: string; cache: string };
  exists(path: string): boolean;
  list(dir: string): Array<string>;
  size(path: string): number;
  remove(path: string): boolean;
  mkdirs(path: string): boolean;
  writeText(path: string, text: string): boolean;
  readHead(path: string, bytes: number): string;
  uuid(): string;
  memoryInfo(): { pssKb: number; rssKb: number; freeDiskBytes: number };
  // The process's memory sampled every 100 ms on a native thread (MemorySampler.kt), one stage at a time. kB; -1 =
  // no reading. peakPssKb/lastPssKb = Pss + SwapPss (the stick swaps to zram); the parts' peaks beside it. Boolean: synchronous (see above).
  memoryStageBegin(stage: string): boolean;
  memoryStageEnd(): { stage: string; peakPssKb: number; peakRamPssKb: number; peakSwapPssKb: number; peakRssKb: number; lastPssKb: number; samples: number; maxReadUs: number };
  keepScreenOn(on: boolean): boolean;   // false: no activity (a worker runtime)
  captureKeys(on: boolean): boolean;   // remote keys to JS ('tvkey' events) instead of Android's focus
  removeAsync(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  openText(path: string, chunkBytes: number): Promise<number>;
  readText(id: number): Promise<{ text: string; done: boolean }>;
  closeText(id: number): Promise<void>;
  fetchToFile(url: string, dest: string, maxBytes: number, decoded: boolean): Promise<{ status: number; statusText: string; location: string; bytes: number }>;
  fetchText(url: string, maxBytes: number): Promise<{ status: number; statusText: string; location: string; text: string }>;
  gunzipFile(src: string, dest: string, maxBytes: number): Promise<void>;
  sha256File(path: string): Promise<string>;
  // Setup and relay: SecureRandom bytes (base64), the relay's proof-of-work (own thread; cancelPow(id) stops it),
  // a received setup's gzip (capped), and the Keystore box for the TV's secrets (base64 iv+ciphertext+tag).
  randomBytes(n: number): string;
  cancelPow(id: number): boolean;
  solvePow(input: string, bits: number, start: number, id: number): Promise<string>;
  sealSecret(text: string): Promise<string>;
  openSecret(sealed: string): Promise<string>;
  resetSecretKey(): Promise<void>;
  // Sync (synchronous on the JS thread: the shared engine seals and packs synchronously). The same Keystore box; an
  // open that can never succeed throws a message starting ERR_SECRET_LOST. gzip in and out as base64, unpacking capped.
  sealSecretSync(text: string): string;
  openSecretSync(sealed: string): string;
  gzipSync(dataB64: string): string;
  gunzipSync(dataB64: string, maxBytes: number): string;
  // Sync's boxes (SyncBox.kt): the box's JSON in and out as text, sealed boxes as base64; opening is capped.
  openBoxSync(sealedB64: string, keyB64: string, aadB64: string, maxBytes: number): string;
  sealBoxSync(plain: string, keyB64: string, aadB64: string): string;
  // The relay from Sync's worker (Relay.kt): one request as given, no redirects, only under `origin`, reply capped.
  // body '' = none; headers as JSON objects.
  relayRequest(method: string, url: string, headersJson: string, body: string, maxBytes: number, origin: string): Promise<{ status: number; headersJson: string; text: string }>;
  // Replace a file so a power cut leaves the old or the new one (tmp + fsync + rename + folder fsync), off the JS thread.
  writeAtomic(path: string, text: string): Promise<void>;
  // A received drop: strict base64, AES-256-GCM open with the knock's aad, capped gunzip -> the setup's text.
  openDrop(sealedB64: string, keyB64: string, aadB64: string, maxBytes: number): Promise<string>;
  // Android's low-memory signal (onTrimMemory level; only the levels TrimLevels.kt forwards).
  readonly onTrimMemory: CodegenTypes.EventEmitter<number>;
  // Playback (spec 2026-12-10): players by id (Players.kt), Media3 on the main thread. Booleans, not void: a void
  // TurboModule method would run asynchronously. No URL ever comes back: events carry kinds, numbers and track/stats JSON.
  playerCreate(): number;
  playerRelease(id: number): boolean;
  // seq: this open's number; every event carries the number of the open it belongs to (stale events are dropped in JS)
  // allowLan: the 'Allow LAN sources' setting; off = no hop may reach this machine or the home network
  playerOpen(id: number, url: string, live: boolean, startAtMs: number, seq: number, allowLan: boolean): boolean;
  playerPlay(id: number): boolean;
  playerPause(id: number): boolean;
  playerSeek(id: number, ms: number): boolean;
  playerStop(id: number): boolean;
  playerSelectTrack(id: number, type: string, index: number): boolean;
  // -1 / '' = none (no nulls across codegen). kind: state | time | tracks | firstFrame | error | stats.
  readonly onPlayerEvent: CodegenTypes.EventEmitter<{ id: number; seq: number; kind: string; state: string; posMs: number; durMs: number; error: string; status: number; tracks: string; stats: string; afterMs: number }>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('SbtlNative');
