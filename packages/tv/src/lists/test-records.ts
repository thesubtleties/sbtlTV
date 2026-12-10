// Records and a store for the lists tests: the same builders as the shared cases (core sync-conformance.ts).
import type { ListRecord } from './types';
import { nodePlatform } from '@sbtltv/data/node';
import { openListsStore } from './store';

export const wl = (at: number, removed = false, type: 'movie' | 'series' = 'movie', tmdb = 603): ListRecord => ({ k: 'wl', type, tmdb, name: 'T', at, ...(removed && { removed: true as const }) });
export const pm = (at: number, pos: number, removed = false, tmdb = 9, done = false): ListRecord => ({ k: 'pm', tmdb, name: 'M', pos, dur: 100, done, at, ...(removed && { removed: true as const }) });
export const pe = (at: number, pos: number, removed = false): ListRecord => ({ k: 'pe', series: 1399, s: 1, e: 3, name: 'E', pos, dur: 3000, done: false, at, ...(removed && { removed: true as const }) });
export const fav = (at: number, removed = false): ListRecord => ({ k: 'fav', host: 'provider.example', ch: '1234', name: 'C', at, ...(removed && { removed: true as const }) });
export const open = (file = ':memory:') => openListsStore(nodePlatform().openDb(file, { readOnly: false, busyTimeoutMs: 1000 }));
