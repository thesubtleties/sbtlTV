import type { PlayerEvent } from './types';

/** The one player interface (spec section 1). Media3 today, mpv later. A player is an id; events are per player. */
export interface PlayerEngine {
  create(): number;
  release(id: number): void;
  /** allowLan: the 'Allow LAN sources' setting (off: the stream may not reach this machine or the home network). */
  open(id: number, url: string, opts: { live: boolean; startAtMs: number; allowLan: boolean }): void;
  play(id: number): void;
  pause(id: number): void;
  seek(id: number, ms: number): void;
  stop(id: number): void;
  selectTrack(id: number, type: 'audio' | 'text', index: number): void;
  /** Events of one player; returns the unsubscribe. */
  on(id: number, fn: (e: PlayerEvent) => void): () => void;
}
