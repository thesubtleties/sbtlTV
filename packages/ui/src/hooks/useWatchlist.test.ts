import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../db';
import { applyRecords } from '../services/sync/apply';
import { watchlistRecord } from '../services/sync/records';
import { findWatchlistEntry, toggleWatchlist, orderWatchlistRows, buildWatchlistIndex, watchlistEntryIn, watchlistIndexStore, watchlistStreamFallback } from './useWatchlist';

beforeEach(async () => { await db.watchlist.clear(); });

// A title's TMDB id can change after it was put on the list (a later match, or a re-match after a provider rename).
describe('a watchlist entry is found by TMDB id or by its stream id', () => {
  it('an entry saved before the match (stream id only) is found once the title has a TMDB id', async () => {
    await toggleWatchlist('movie', { streamId: 's1_m1', name: 'Heat' });
    expect((await findWatchlistEntry('movie', 949, 's1_m1'))?.id).toBe('movie_s1_m1');
  });

  it('an entry saved with a TMDB id keeps following that id: a row re-matched to another title is not it', async () => {
    await toggleWatchlist('movie', { tmdbId: 949, streamId: 's1_x', name: 'Heat' });
    expect(await findWatchlistEntry('movie', 777, 's1_x')).toBeUndefined();
    await toggleWatchlist('movie', { tmdbId: 777, streamId: 's1_x', name: 'Other' });   // adds the other title
    expect((await db.watchlist.toArray()).map((w) => w.id).sort()).toEqual(['movie_777', 'movie_949']);
  });

  it('removing a title syncs the removal under the id it was saved with', async () => {
    await toggleWatchlist('movie', { streamId: 's1_m1', name: 'Heat' });
    await toggleWatchlist('movie', { tmdbId: 949, streamId: 's1_m1', name: 'Heat' });
    expect(await db.watchlist.count()).toBe(0);
  });

  it("another kind's entry with the same stream id is not taken for it", async () => {
    await toggleWatchlist('series', { streamId: 's1_m1', name: 'Heat' });
    expect(await findWatchlistEntry('movie', undefined, 's1_m1')).toBeUndefined();
  });
});

describe('watchlist rows keep the order they were added in, whatever key found them', () => {
  it('a row found by stream id after its TMDB id changed sorts by its entry', () => {
    const items = [
      { id: 'movie_777', type: 'movie' as const, tmdb_id: 777, stream_id: 's1_a', name: 'A', added: new Date(2) },
      { id: 'movie_s1_b', type: 'movie' as const, stream_id: 's1_b', name: 'B', added: new Date(1) },
    ];
    const rows = [{ tmdb_id: 949, stream_id: 's1_a' }, { tmdb_id: 5, stream_id: 's1_b' }, { tmdb_id: 949, stream_id: 's1_a' }];
    expect(orderWatchlistRows(items, rows, (r) => r.tmdb_id, (r) => r.stream_id).map((r) => r.stream_id)).toEqual(['s1_b', 's1_a']);
  });
});

// Every poster card asks "on the list?": they share one index of the list (loaded once, updated once per change), so a
// card's check is a lookup in memory, never a database read.
describe('the shared watchlist index', () => {
  const entry = (id: string, tmdb_id: number | undefined, stream_id: string) => ({ id, type: 'movie' as const, tmdb_id, stream_id, name: id, added: new Date(1) });

  it('finds an entry by TMDB id, or an entry saved before the title had one by its stream id', () => {
    const index = buildWatchlistIndex([entry('movie_777', 777, 's1_a'), entry('movie_s1_b', undefined, 's1_b')]);
    expect(watchlistEntryIn(index, 'movie', 777, 'x')?.id).toBe('movie_777');
    expect(watchlistEntryIn(index, 'movie', 949, 's1_a')).toBeUndefined();   // s1_a was re-matched to another title
    expect(watchlistEntryIn(index, 'movie', 5, 's1_b')?.id).toBe('movie_s1_b');
    expect(watchlistEntryIn(index, 'movie', 6, 's1_c')).toBeUndefined();
    expect(watchlistEntryIn(index, 'movie', undefined, undefined)).toBeUndefined();
  });

  it('one subscription for all cards follows the list as it changes', async () => {
    const changed = new Promise<void>((resolve) => {
      const stop = watchlistIndexStore('movie').subscribe(() => {
        if (watchlistEntryIn(watchlistIndexStore('movie').get(), 'movie', 949, 's1_m1')) { stop(); resolve(); }
      });
    });
    await toggleWatchlist('movie', { tmdbId: 949, streamId: 's1_m1', name: 'Heat' });
    await changed;
  });
});

describe('the shared index follows Sync', () => {
  const until = (cond: () => boolean) => new Promise<void>((resolve) => {
    const store = watchlistIndexStore('movie');
    const stop = store.subscribe(() => { if (cond()) { stop(); resolve(); } });
    if (cond()) { stop(); resolve(); }
  });
  const onList = () => !!watchlistEntryIn(watchlistIndexStore('movie').get(), 'movie', 949, 's1_m1');

  it('a title added on another computer shows on the cards here, and its removal too', async () => {
    await until(() => !onList());                 // the index has caught up with the empty list first
    const shown = until(onList);
    await applyRecords([watchlistRecord('movie', 949, 'Heat', 1000)], async () => []);
    await shown;
    const gone = until(() => !onList());
    await applyRecords([watchlistRecord('movie', 949, 'Heat', 2000, true)], async () => []);
    await gone;
  });
});

describe('which entries My List also fetches by stream id', () => {
  const e = (id: string, tmdb_id: number | undefined, stream_id: string) => ({ id, type: 'movie' as const, tmdb_id, stream_id, name: id, added: new Date(1) });
  it('entries saved without a TMDB id, and entries whose TMDB id finds no row; never one whose TMDB id is found', () => {
    const items = [e('movie_s1_a', undefined, 's1_a'), e('movie_949', 949, 's1_x'), e('movie_5', 5, 's1_gone')];
    expect(watchlistStreamFallback(items, new Set([949]))).toEqual(['s1_a', 's1_gone']);
  });
});
