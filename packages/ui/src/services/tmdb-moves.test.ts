import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { db } from '../db';
import { setSyncActive } from './sync/outbox';
import { applyTmdbMoves, applyPendingTmdbMoves } from './tmdb-moves';

const query = vi.fn();
vi.mock('../data/client', () => ({ data: { query: (...a: unknown[]) => query(...a) } }));

// A row the data layer moved to another TMDB id (a rename re-match, or the closest-year rule update): what this computer
// saved FROM THAT ROW under the old id follows it, so My List keeps the film that was saved and played.
const record = vi.fn();
beforeEach(async () => {
  await db.watchlist.clear(); await db.watchProgress.clear();
  record.mockReset();
  (globalThis as unknown as { window: unknown }).window = { sync: { record } };
  setSyncActive(true);
  query.mockReset();
});
afterEach(() => { setSyncActive(false); });
const sent = () => record.mock.calls.flat(2) as { k: string; tmdb?: number; series?: number; removed?: true; at: number }[];
const move = (kind: 'movie' | 'series', itemId: string, from: number, to: number, seq = 1) => ({ seq, kind, itemId, from, to });

describe('a moved title takes its watchlist entry along', () => {
  it('the entry saved from that row moves to the new id (Kidnapped 1959: 801112 -> 43037), and Sync follows', async () => {
    await db.watchlist.put({ id: 'movie_801112', type: 'movie', tmdb_id: 801112, stream_id: 's1_k', name: 'Kidnapped', added: new Date(5) });
    await applyTmdbMoves([move('movie', 's1_k', 801112, 43037)]);
    expect((await db.watchlist.toArray()).map((w) => [w.id, w.tmdb_id, w.stream_id, +w.added])).toEqual([['movie_43037', 43037, 's1_k', 5]]);
    expect(sent().filter((r) => r.k === 'wl').map((r) => [r.tmdb, !!r.removed])).toEqual([[801112, true], [43037, false]]);
  });

  it('an entry saved from another provider\'s copy of the old id stays (that copy is still that film)', async () => {
    await db.watchlist.put({ id: 'movie_801112', type: 'movie', tmdb_id: 801112, stream_id: 's2_real2023', name: 'Kidnapped', added: new Date(5) });
    await applyTmdbMoves([move('movie', 's1_k', 801112, 43037)]);
    expect((await db.watchlist.toArray()).map((w) => w.id)).toEqual(['movie_801112']);
    expect(sent()).toEqual([]);
  });

  it('when the new id is already on the list, the old entry just goes (one entry, not two)', async () => {
    await db.watchlist.bulkPut([
      { id: 'movie_801112', type: 'movie', tmdb_id: 801112, stream_id: 's1_k', name: 'Kidnapped', added: new Date(5) },
      { id: 'movie_43037', type: 'movie', tmdb_id: 43037, stream_id: 's1_k', name: 'Kidnapped', added: new Date(9) },
    ]);
    await applyTmdbMoves([move('movie', 's1_k', 801112, 43037)]);
    expect((await db.watchlist.toArray()).map((w) => w.id)).toEqual(['movie_43037']);
  });
});

describe('a moved title takes its watch progress along', () => {
  it('movie progress from that row gets the new id', async () => {
    await db.watchProgress.put({ id: 'movie_s1_k', type: 'movie', tmdb_id: 801112, stream_id: 's1_k', position: 600, duration: 6000, progress: 10, completed: false, updated_at: new Date(7) });
    await applyTmdbMoves([move('movie', 's1_k', 801112, 43037)]);
    expect((await db.watchProgress.get('movie_s1_k'))?.tmdb_id).toBe(43037);
    expect(sent().filter((r) => r.k === 'pm').map((r) => [r.tmdb, !!r.removed])).toEqual([[801112, true], [43037, false]]);
  });

  it('episode progress of a moved series is re-keyed under the new series id', async () => {
    await db.watchProgress.put({ id: 'episode_1_S1_E2', type: 'episode', series_tmdb_id: 1, series_stream_id: 's1_sr', stream_id: 'e2', season_num: 1, episode_num: 2, position: 5, duration: 50, progress: 10, completed: false, updated_at: new Date(7) });
    await applyTmdbMoves([move('series', 's1_sr', 1, 4607)]);
    expect((await db.watchProgress.toArray()).map((p) => [p.id, p.series_tmdb_id, p.position])).toEqual([['episode_4607_S1_E2', 4607, 5]]);
    expect(sent().filter((r) => r.k === 'pe').map((r) => [r.series, !!r.removed])).toEqual([[1, true], [4607, false]]);
  });

  it('when the new key already has a newer record, the newer one is kept', async () => {
    await db.watchProgress.bulkPut([
      { id: 'episode_1_S1_E2', type: 'episode', series_tmdb_id: 1, series_stream_id: 's1_sr', stream_id: 'e2', season_num: 1, episode_num: 2, position: 5, duration: 50, progress: 10, completed: false, updated_at: new Date(7) },
      { id: 'episode_4607_S1_E2', type: 'episode', series_tmdb_id: 4607, series_stream_id: 's1_sr', stream_id: 'e2', season_num: 1, episode_num: 2, position: 40, duration: 50, progress: 80, completed: false, updated_at: new Date(9) },
    ]);
    await applyTmdbMoves([move('series', 's1_sr', 1, 4607)]);
    expect((await db.watchProgress.toArray()).map((p) => [p.id, p.position])).toEqual([['episode_4607_S1_E2', 40]]);
  });
});

it('nothing saved for a moved title: nothing changes, nothing is sent', async () => {
  await applyTmdbMoves([move('movie', 's1_k', 801112, 43037)]);
  expect(await db.watchlist.count()).toBe(0);
  expect(sent()).toEqual([]);
});

describe('what Sync sends for a move', () => {
  it('the new id goes out after the removal of the old one, so no earlier removal of the new id can beat it', async () => {
    await db.watchlist.put({ id: 'movie_801112', type: 'movie', tmdb_id: 801112, stream_id: 's1_k', name: 'Kidnapped', added: new Date(5) });
    await db.watchProgress.put({ id: 'movie_s1_k', type: 'movie', tmdb_id: 801112, stream_id: 's1_k', position: 600, duration: 6000, progress: 10, completed: false, updated_at: new Date(7) });
    const before = Date.now();
    await applyTmdbMoves([move('movie', 's1_k', 801112, 43037)]);
    for (const k of ['wl', 'pm']) {
      const [gone, added] = sent().filter((r) => r.k === k);
      expect(gone.removed).toBe(true);
      expect(added.removed).toBeUndefined();
      expect(gone.at).toBeGreaterThanOrEqual(before);
      expect(added.at).toBeGreaterThan(gone.at);
    }
  });
});

describe("another provider's copy of the old id keeps its progress", () => {
  it('movie progress from another row is not relabelled', async () => {
    await db.watchProgress.put({ id: 'movie_s2_real', type: 'movie', tmdb_id: 801112, stream_id: 's2_real', position: 1, duration: 10, progress: 10, completed: false, updated_at: new Date(7) });
    await applyTmdbMoves([move('movie', 's1_k', 801112, 43037)]);
    expect((await db.watchProgress.get('movie_s2_real'))?.tmdb_id).toBe(801112);
  });
  it('episode progress of another series row is not re-keyed', async () => {
    await db.watchProgress.put({ id: 'episode_1_S1_E2', type: 'episode', tmdb_id: 1, series_tmdb_id: 1, series_stream_id: 's2_sr', stream_id: 'e2', season_num: 1, episode_num: 2, position: 5, duration: 50, progress: 10, completed: false, updated_at: new Date(7) });
    await applyTmdbMoves([move('series', 's1_sr', 1, 4607)]);
    expect((await db.watchProgress.toArray()).map((p) => p.id)).toEqual(['episode_1_S1_E2']);
  });
  it('a moved episode carries the new series id in both its fields', async () => {
    await db.watchProgress.put({ id: 'episode_1_S1_E2', type: 'episode', tmdb_id: 1, series_tmdb_id: 1, series_stream_id: 's1_sr', stream_id: 'e2', season_num: 1, episode_num: 2, position: 5, duration: 50, progress: 10, completed: false, updated_at: new Date(7) });
    await applyTmdbMoves([move('series', 's1_sr', 1, 4607)]);
    const p = await db.watchProgress.get('episode_4607_S1_E2');
    expect([p?.tmdb_id, p?.series_tmdb_id]).toEqual([4607, 4607]);
  });
});

describe('applyPendingTmdbMoves', () => {
  const answer = (moves: ReturnType<typeof move>[]) => (req: { type: string }) => Promise.resolve(req.type === 'tmdbMoves' ? moves : { accepted: true });
  it('applies, then confirms up to the highest number it applied', async () => {
    await db.watchlist.put({ id: 'movie_801112', type: 'movie', tmdb_id: 801112, stream_id: 's1_k', name: 'Kidnapped', added: new Date(5) });
    query.mockImplementation(answer([move('movie', 's1_k', 801112, 43037, 7), move('movie', 's1_x', 1, 2, 4)]));
    await applyPendingTmdbMoves();
    expect(query.mock.calls.map((c) => c[0])).toEqual([{ type: 'tmdbMoves' }, { type: 'ackTmdbMoves', upTo: 7 }]);
    expect(await db.watchlist.get('movie_43037')).toBeTruthy();
  });
  it('nothing is confirmed when applying fails (the moves come again)', async () => {
    query.mockImplementation(answer([move('movie', 's1_k', 801112, 43037, 1)]));
    const spy = vi.spyOn(db.watchlist, 'get').mockRejectedValueOnce(new Error('disk'));
    await expect(applyPendingTmdbMoves()).rejects.toThrow('disk');
    spy.mockRestore();
    expect(query.mock.calls.map((c) => c[0].type)).toEqual(['tmdbMoves']);
  });
  it('a call while a run is going runs once more after it (moves recorded meanwhile are not left waiting)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let reads = 0;
    query.mockImplementation(async (req: { type: string }) => {
      if (req.type !== 'tmdbMoves') return { accepted: true };
      reads++;
      if (reads === 1) await gate;
      return [];
    });
    const first = applyPendingTmdbMoves();
    const second = applyPendingTmdbMoves();
    const third = applyPendingTmdbMoves();
    release();
    await Promise.all([first, second, third]);
    expect(reads).toBe(2);
  });
});
