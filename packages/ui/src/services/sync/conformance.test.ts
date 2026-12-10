// packages/ui/src/services/sync/conformance.test.ts
/** The shared Sync conformance cases (@sbtltv/core), run on desktop's lists: Dexie rows written as the app writes them,
 *  records from Sync through applyRecords. The TV's lists store runs the same cases. */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { CONFORMANCE_CASES, type ListsView, type SyncRecord } from '@sbtltv/core';
import { db } from '../../db';
import { applyRecords } from './apply';
import { episodeProgressId } from '../continue-watching/series-key';
import type { MatchContext } from './applyFavorites';

const noChannels: MatchContext = { sources: [], allSources: [], byId: new Map(), byGuide: [] };

/** A change made on this computer, written as the app writes it (rows, not records). */
async function local(r: SyncRecord): Promise<void> {
  const when = new Date(r.at);
  if (r.k === 'wl') {
    const id = `${r.type}_${r.tmdb}`;
    if (r.removed) await db.watchlist.delete(id);
    else await db.watchlist.put({ id, type: r.type, tmdb_id: r.tmdb, name: r.name, added: when });
  } else if (r.k === 'pm') {
    const id = `movie_tmdb_${r.tmdb}`;
    if (r.removed) await db.watchProgress.delete(id);
    else await db.watchProgress.put({ id, type: 'movie', tmdb_id: r.tmdb, name: r.name, position: r.pos, duration: r.dur, progress: 0, completed: r.done, updated_at: when });
  } else if (r.k === 'pe') {
    const id = episodeProgressId(String(r.series), r.s, r.e);
    if (r.removed) await db.watchProgress.delete(id);
    else await db.watchProgress.put({ id, type: 'episode', tmdb_id: r.series, series_tmdb_id: r.series, season_num: r.s, episode_num: r.e, name: r.name, position: r.pos, duration: r.dur, progress: 0, completed: r.done, updated_at: when });
  } else {
    throw new Error('local steps are watchlist and progress only');
  }
}

async function view(): Promise<ListsView> {
  const v: ListsView = { watchlist: (await db.watchlist.toArray()).map((w) => `${w.type}:${w.tmdb_id}`).sort(), progress: {}, favorites: [] };
  for (const p of await db.watchProgress.toArray()) {
    v.progress[p.type === 'movie' ? `pm:${p.tmdb_id}` : `pe:${p.series_tmdb_id}:${p.season_num}:${p.episode_num}`] = { pos: p.position, done: p.completed };
  }
  v.favorites = (await db.favorites.toArray()).flatMap((f) => (f.ids ?? []).map((i) => `${i.host}:${i.ch}`)).sort();
  return v;
}

beforeEach(async () => { await db.watchlist.clear(); await db.watchProgress.clear(); await db.favorites.clear(); });

describe('Sync conformance (shared with the TV lists store)', () => {
  it.each(CONFORMANCE_CASES)('$name', async (c) => {
    for (const s of c.steps) {
      if ('local' in s) await local(s.local);
      else await applyRecords([s.incoming], async () => [], async () => noChannels);
    }
    expect(await view()).toEqual(c.expect);
  });
});
