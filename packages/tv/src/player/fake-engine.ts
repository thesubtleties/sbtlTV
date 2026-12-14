import type { PlayerEngine } from './engine';
import type { PlayerEvent } from './types';

/** For tests: records calls (URLs only through lastUrl), lets a test emit events. */
export function fakeEngine(): PlayerEngine & { calls: string[]; emit(id: number, e: PlayerEvent): void; lastUrl(id: number): string | null } {
  const subs = new Map<number, Set<(e: PlayerEvent) => void>>(); const urls = new Map<number, string | null>(); let next = 1;
  const calls: string[] = [];
  return {
    calls, lastUrl: (id) => urls.get(id) ?? null,
    emit: (id, e) => { for (const f of [...(subs.get(id) ?? [])]) f(e); },
    create: () => { const id = next++; subs.set(id, new Set()); calls.push(`create ${id}`); return id; },
    release: (id) => { subs.delete(id); calls.push(`release ${id}`); },
    open: (id, url, o) => { urls.set(id, url); calls.push(`open ${id} live=${o.live} at=${o.startAtMs}${o.allowLan ? ' lan' : ''}`); },
    play: (id) => { calls.push(`play ${id}`); }, pause: (id) => { calls.push(`pause ${id}`); },
    seek: (id, ms) => { calls.push(`seek ${id} ${ms}`); },
    stop: (id) => { urls.set(id, null); calls.push(`stop ${id}`); },
    selectTrack: (id, t, i) => { calls.push(`track ${id} ${t} ${i}`); },
    on: (id, fn) => { const s = subs.get(id); if (!s) return () => {}; s.add(fn); return () => { s.delete(fn); }; },
  };
}
