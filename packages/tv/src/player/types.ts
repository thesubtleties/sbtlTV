// What a player reports (spec 2026-12-10 section 1). No URL anywhere in these.
export type PlayState = 'idle' | 'buffering' | 'playing' | 'paused' | 'ended' | 'error';
export type ErrorKind = 'network' | 'http' | 'decoder' | 'format' | 'limit' | 'other';
/** One audio or text track; native always sends every field (Player.kt tracksJson). */
export interface Track { type: 'audio' | 'text'; index: number; lang: string; label: string; selected: boolean; mime: string; supported: boolean }
export interface Stats { w: number; h: number; codec: string; dropped: number; bufferMs: number }
export type PlayerEvent =
  | { kind: 'state'; state: PlayState }
  | { kind: 'time'; posMs: number; durMs: number | null }
  | { kind: 'tracks'; tracks: Track[] }
  | { kind: 'firstFrame'; afterMs: number }
  | { kind: 'error'; error: ErrorKind; status: number }
  | { kind: 'stats'; stats: Stats };
