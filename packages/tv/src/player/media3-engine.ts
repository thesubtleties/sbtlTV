// The Media3 engine over the native module: the only caller of native.playerOpen (boundaries.test.ts). One native
// listener; events go to their player's subscribers, decoded and checked (a bad event never throws into the emitter).
import type { RawPlayerEvent, SbtlNative } from '../native/wrap';
import type { PlayerEngine } from './engine';
import type { ErrorKind, PlayerEvent, PlayState, Stats, Track } from './types';

type Native = Pick<SbtlNative, 'playerCreate' | 'playerRelease' | 'playerOpen' | 'playerPlay' | 'playerPause' | 'playerSeek' | 'playerStop' | 'playerSelectTrack' | 'onPlayerEvent'>;
const STATES: readonly string[] = ['idle', 'buffering', 'playing', 'paused', 'ended', 'error'] satisfies PlayState[];
const ERRORS: readonly string[] = ['network', 'http', 'decoder', 'format', 'limit', 'other'] satisfies ErrorKind[];
const json = <T>(s: string): T | null => { try { return JSON.parse(s) as T; } catch { return null; } };

export function decode(r: RawPlayerEvent): PlayerEvent | null {
  switch (r.kind) {
    case 'state': return STATES.includes(r.state) ? { kind: 'state', state: r.state as PlayState } : null;
    case 'time': return { kind: 'time', posMs: Math.max(0, r.posMs), durMs: r.durMs >= 0 ? r.durMs : null };
    case 'tracks': { const t = json<Track[]>(r.tracks); return Array.isArray(t) ? { kind: 'tracks', tracks: t } : null; }
    case 'firstFrame': return { kind: 'firstFrame', afterMs: r.atMs };
    case 'error': return { kind: 'error', error: (ERRORS.includes(r.error) ? r.error : 'other') as ErrorKind, status: r.status };
    case 'stats': { const s = json<Stats>(r.stats); return s && typeof s === 'object' ? { kind: 'stats', stats: s } : null; }
    default: return null;
  }
}

export function media3Engine(n: Native): PlayerEngine {
  const subs = new Map<number, Set<(e: PlayerEvent) => void>>();
  n.onPlayerEvent((r) => {
    const fns = subs.get(r.id); if (!fns) return;
    const e = decode(r); if (!e) return;
    for (const f of [...fns]) { try { f(e); } catch { /* one subscriber's throw doesn't stop the others */ } }
  });
  return {
    create: () => { const id = n.playerCreate(); subs.set(id, new Set()); return id; },
    release: (id) => { subs.delete(id); n.playerRelease(id); },
    open: (id, url, o) => { n.playerOpen(id, url, o.live, o.startAtMs); },
    play: (id) => n.playerPlay(id), pause: (id) => n.playerPause(id), seek: (id, ms) => n.playerSeek(id, ms), stop: (id) => n.playerStop(id),
    selectTrack: (id, t, i) => n.playerSelectTrack(id, t, i),
    on: (id, fn) => { const s = subs.get(id); if (!s) return () => {}; s.add(fn); return () => { s.delete(fn); }; },
  };
}
