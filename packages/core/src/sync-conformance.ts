// packages/core/src/sync-conformance.ts
/**
 * Sync conformance cases, run by every app's lists (desktop: services/sync/apply.ts over Dexie; TV: the lists store),
 * so their rules can't drift apart. Expected = Sync's own rule (isNewer: later wins; on a tie a removal wins, then the
 * larger JSON text), owner 2026-12-09.
 *
 * These are lists-layer cases: what the lists do with records handed to them and with changes made on the computer
 * itself, in any order. Most orders here are rare in practice: the engine normally hands over only records that beat
 * this computer's own (so "a later local add/position stays" happens on joining, when nothing is applied yet, or in a
 * race), and per key it hands over a newer winner each time (so "out-of-order positions" is the lists' own rule, not an
 * engine sequence). Left out: an older or same-time add after a removal (once a removal is handed over, only a record
 * that beats it follows) and local removals (desktop keeps none; on joining, every app sends live entries only and
 * starts without old removals, owner 2026-12-09).
 *
 * Same-time ties reach the lists only in a race (a hand-over before the lists confirmed the previous one); the cases
 * fix what the lists then do. They don't make computers agree on a tie: the engine hands over a record only when it is
 * later than what it last applied for that key, so a same-time winner from another computer is kept in this
 * computer's box but not shown here (an engine limit, the same on every app; issue #244).
 *
 * Local steps are watchlist and progress only (desktop's local favorites go through channel rows); favorites arrive
 * as incoming records.
 */
import { isNewer, recordKey, type SyncRecord } from './sync-records';

export type ConformanceStep = { local: SyncRecord } | { incoming: SyncRecord };
/** What the lists show: watchlist 'movie:603'; progress 'pm:9' / 'pe:1399:1:3'; favorites 'host:ch'. Lists sorted. */
export interface ListsView { watchlist: string[]; progress: Record<string, { pos: number; done: boolean }>; favorites: string[] }
export interface ConformanceCase { name: string; steps: ConformanceStep[]; expect: ListsView }

const wl = (at: number, removed = false, type: 'movie' | 'series' = 'movie', tmdb = 603): SyncRecord => ({ k: 'wl', type, tmdb, name: 'T', at, ...(removed && { removed: true as const }) });
const pm = (at: number, pos: number, removed = false, tmdb = 9, done = false): SyncRecord => ({ k: 'pm', tmdb, name: 'M', pos, dur: 100, done, at, ...(removed && { removed: true as const }) });
const pe = (at: number, pos: number, removed = false): SyncRecord => ({ k: 'pe', series: 1399, s: 1, e: 3, name: 'E', pos, dur: 3000, done: false, at, ...(removed && { removed: true as const }) });
const fav = (at: number, removed = false): SyncRecord => ({ k: 'fav', host: 'provider.example', ch: '1234', name: 'C', at, ...(removed && { removed: true as const }) });
const none: ListsView = { watchlist: [], progress: {}, favorites: [] };

export const CONFORMANCE_CASES: readonly ConformanceCase[] = [
  { name: 'added, removed elsewhere, added again', steps: [{ incoming: wl(1) }, { incoming: wl(2, true) }, { incoming: wl(3) }], expect: { ...none, watchlist: ['movie:603'] } },
  { name: 'an older removal leaves a later local add', steps: [{ local: wl(2_000) }, { incoming: wl(1_000, true) }], expect: { ...none, watchlist: ['movie:603'] } },
  { name: 'same-time add and removal: removal wins', steps: [{ incoming: wl(5) }, { incoming: wl(5, true) }], expect: none },
  { name: 'movie and series with one TMDB id stay apart', steps: [{ incoming: wl(1, false, 'series', 1399) }, { incoming: wl(5, true, 'movie', 1399) }], expect: { ...none, watchlist: ['series:1399'] } },
  { name: 'a local position saved later stays', steps: [{ local: pm(9_000, 99) }, { incoming: pm(5_000, 1) }], expect: { ...none, progress: { 'pm:9': { pos: 99, done: false } } } },
  { name: 'out-of-order positions: the latest wins', steps: [{ incoming: pm(7_000, 20) }, { incoming: pm(6_000, 30) }], expect: { ...none, progress: { 'pm:9': { pos: 20, done: false } } } },
  { name: 'an older episode removal leaves a later local episode', steps: [{ local: pe(9_000, 2500) }, { incoming: pe(6_000, 0, true) }], expect: { ...none, progress: { 'pe:1399:1:3': { pos: 2500, done: false } } } },
  { name: 'same-time episode and removal: removal wins', steps: [{ incoming: pe(5, 50) }, { incoming: pe(5, 0, true) }], expect: none },
  { name: 'same-time positions: the larger record wins', steps: [{ incoming: pm(5, 10) }, { incoming: pm(5, 20) }], expect: { ...none, progress: { 'pm:9': { pos: 20, done: false } } } },
  { name: 'same-time positions, other order: the larger record wins', steps: [{ incoming: pm(5, 20) }, { incoming: pm(5, 10) }], expect: { ...none, progress: { 'pm:9': { pos: 20, done: false } } } },
  { name: 'a removed movie comes back when watched again', steps: [{ incoming: pm(1, 10) }, { incoming: pm(2, 0, true) }, { incoming: pm(3, 40) }], expect: { ...none, progress: { 'pm:9': { pos: 40, done: false } } } },
  { name: 'same-time episode positions: the larger record wins', steps: [{ incoming: pe(5, 10) }, { incoming: pe(5, 20) }], expect: { ...none, progress: { 'pe:1399:1:3': { pos: 20, done: false } } } },
  { name: 'same-time episode positions, other order', steps: [{ incoming: pe(5, 20) }, { incoming: pe(5, 10) }], expect: { ...none, progress: { 'pe:1399:1:3': { pos: 20, done: false } } } },
  { name: 'same-time movie position and removal: removal wins', steps: [{ incoming: pm(5, 10) }, { incoming: pm(5, 0, true) }], expect: none },
  { name: 'a finished movie stays finished', steps: [{ local: pm(1, 50) }, { incoming: pm(2, 100, false, 9, true) }], expect: { ...none, progress: { 'pm:9': { pos: 100, done: true } } } },
  { name: 'removed elsewhere, then added again elsewhere, over a local entry', steps: [{ local: wl(1) }, { incoming: wl(2, true) }, { incoming: wl(3) }], expect: { ...none, watchlist: ['movie:603'] } },
  { name: 'favorite added then removed', steps: [{ incoming: fav(1) }, { incoming: fav(2, true) }], expect: none },
  { name: 'same-time favorite and removal: removal wins', steps: [{ incoming: fav(5) }, { incoming: fav(5, true) }], expect: none },
];

/** The reference: per key, the isNewer winner of every step's record; removed winners are absent. */
export function expectedByRule(steps: ConformanceStep[]): ListsView {
  const win = new Map<string, SyncRecord>();
  for (const s of steps) {
    const r = 'local' in s ? s.local : s.incoming;
    if (isNewer(r, win.get(recordKey(r)))) win.set(recordKey(r), r);
  }
  const v: ListsView = { watchlist: [], progress: {}, favorites: [] };
  for (const r of win.values()) {
    if ('removed' in r && r.removed) continue;
    if (r.k === 'wl') v.watchlist.push(`${r.type}:${r.tmdb}`);
    else if (r.k === 'pm') v.progress[`pm:${r.tmdb}`] = { pos: r.pos, done: r.done };
    else if (r.k === 'pe') v.progress[`pe:${r.series}:${r.s}:${r.e}`] = { pos: r.pos, done: r.done };
    else if (r.k === 'fav') v.favorites.push(`${r.host}:${r.ch}`);
  }
  v.watchlist.sort(); v.favorites.sort();
  return v;
}
