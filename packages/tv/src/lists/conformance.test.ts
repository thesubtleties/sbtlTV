// The shared Sync conformance cases (@sbtltv/core), run on the TV's lists; desktop's apply.ts runs the same.
import { describe, expect, it } from 'vitest';
import { CONFORMANCE_CASES, type ListsView, type SyncRecord } from '@sbtltv/core';
import { open } from './test-records';
import type { ListRecord } from './types';

describe('Sync conformance (shared with desktop)', () => {
  it.each(CONFORMANCE_CASES)('$name', (c) => {
    const s = open();
    // The shared cases are list records only (core's fixture has no settings)
    for (const st of c.steps) { if ('local' in st) s.local(st.local as ListRecord); else s.applyIncoming([st.incoming as ListRecord]); }
    const v: ListsView = { watchlist: [], progress: {}, favorites: [] };
    for (const e of s.entries('wl')) { const r = e.record as Extract<ListRecord, { k: 'wl' }>; v.watchlist.push(`${r.type}:${r.tmdb}`); }
    for (const e of [...s.entries('pm'), ...s.entries('pe')]) {
      const r = e.record as Extract<ListRecord, { k: 'pm' | 'pe' }>;
      v.progress[r.k === 'pm' ? `pm:${r.tmdb}` : `pe:${r.series}:${r.s}:${r.e}`] = { pos: r.pos, done: r.done };
    }
    for (const e of s.entries('fav')) { const r = e.record as Extract<ListRecord, { k: 'fav' }>; v.favorites.push(`${r.host}:${r.ch}`); }
    v.watchlist.sort(); v.favorites.sort();
    expect(v).toEqual(c.expect);
  });
});
