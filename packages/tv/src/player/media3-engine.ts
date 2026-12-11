// The Media3 engine over the native module: the only caller of native.playerOpen (boundaries.test.ts). One native
// listener; events go to their player's subscribers, decoded and checked (a bad event never throws into the emitter).
// Every open (and stop) gets a new number per player; native tags each event with its open's number, and events of an
// earlier open or of a stopped one are dropped here (a channel change can cross the old stream's events in flight).
import type { RawPlayerEvent, SbtlNative } from '../native/wrap';
import type { PlayerEngine } from './engine';
import type { ErrorKind, PlayerEvent, PlayState, Stats, Track } from './types';

type Native = Pick<SbtlNative, 'playerCreate' | 'playerRelease' | 'playerOpen' | 'playerPlay' | 'playerPause' | 'playerSeek' | 'playerStop' | 'playerSelectTrack' | 'onPlayerEvent'>;
const STATES: readonly string[] = ['idle', 'buffering', 'playing', 'paused', 'ended', 'error'] satisfies PlayState[];
const ERRORS: readonly string[] = ['network', 'http', 'decoder', 'format', 'limit', 'other'] satisfies ErrorKind[];
const json = <T>(s: string): T | null => { try { return JSON.parse(s) as T; } catch { return null; } };

const isTrack = (t: unknown): t is Track => {
  const x = t as Record<string, unknown> | null;
  return !!x && (x.type === 'audio' || x.type === 'text') && typeof x.index === 'number' && typeof x.lang === 'string' && typeof x.label === 'string'
    && typeof x.selected === 'boolean' && typeof x.mime === 'string' && typeof x.supported === 'boolean';
};

export function decode(r: RawPlayerEvent): PlayerEvent | null {
  switch (r.kind) {
    case 'state': return STATES.includes(r.state) ? { kind: 'state', state: r.state as PlayState } : null;
    case 'time': return { kind: 'time', posMs: Math.max(0, r.posMs), durMs: r.durMs >= 0 ? r.durMs : null };
    // Each track checked: a malformed one is left out instead of throwing later in the session
    case 'tracks': { const t = json<unknown[]>(r.tracks); return Array.isArray(t) ? { kind: 'tracks', tracks: t.filter(isTrack) } : null; }
    case 'firstFrame': return { kind: 'firstFrame', afterMs: r.afterMs };
    case 'error': return { kind: 'error', error: (ERRORS.includes(r.error) ? r.error : 'other') as ErrorKind, status: r.status };
    case 'stats': { const s = json<Stats>(r.stats); return s && typeof s === 'object' ? { kind: 'stats', stats: s } : null; }
    default: return null;
  }
}

export function media3Engine(n: Native): PlayerEngine {
  const subs = new Map<number, Set<(e: PlayerEvent) => void>>();
  const seqs = new Map<number, number>();   // the current open's number, per player
  const next = (id: number) => { const s = (seqs.get(id) ?? 0) + 1; seqs.set(id, s); return s; };
  n.onPlayerEvent((r) => {
    const fns = subs.get(r.id); if (!fns || r.seq !== seqs.get(r.id)) return;
    const e = decode(r); if (!e) return;
    for (const f of [...fns]) { try { f(e); } catch { /* one subscriber's throw doesn't stop the others */ } }
  });
  return {
    create: () => { const id = n.playerCreate(); subs.set(id, new Set()); return id; },
    release: (id) => { subs.delete(id); seqs.delete(id); n.playerRelease(id); },
    open: (id, url, o) => { n.playerOpen(id, url, o.live, o.startAtMs, next(id), o.allowLan); },
    play: (id) => n.playerPlay(id), pause: (id) => n.playerPause(id), seek: (id, ms) => n.playerSeek(id, ms), stop: (id) => { next(id); n.playerStop(id); },
    selectTrack: (id, t, i) => n.playerSelectTrack(id, t, i),
    on: (id, fn) => { const s = subs.get(id); if (!s) return () => {}; s.add(fn); return () => { s.delete(fn); }; },
  };
}
