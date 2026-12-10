// A row the data layer moved to another TMDB id: what this TV saved from that row follows it, and Sync is told (as
// desktop's services/tmdb-moves.ts).
import { describe, expect, it, vi } from 'vitest';
import type { TmdbMove } from '@sbtltv/core';
import type { ListRecord } from './types';
import { moveEntries, startMovesRunner, watchMoves } from './moves';
import { RetryableError } from '../client/data-client';
import { open, pe, pm, wl } from './test-records';

const move = (kind: 'movie' | 'series', itemId: string, from: number, to: number, seq = 1): TmdbMove => ({ seq, kind, itemId, from, to });

describe('a moved title takes its entries along', () => {
  it('a watchlist entry from the moved row moves with its local part; removal then add go out', () => {
    const s = open(); s.local(wl(1)); s.setLocal('wl:movie:603', { streamId: 'src_7' });
    const out = moveEntries(s, [move('movie', 'src_7', 603, 604)], 10_000);
    expect(out).toEqual([wl(10_000, true), wl(10_001, false, 'movie', 604)]);
    expect(s.entries('wl')).toEqual([{ key: 'wl:movie:604', record: wl(10_001, false, 'movie', 604), local: { streamId: 'src_7' } }]);
  });

  it("an entry from another copy, or synced only (no local part), stays", () => {
    const s = open(); s.local(wl(1)); s.local(wl(1, false, 'movie', 700)); s.setLocal('wl:movie:603', { streamId: 'other' });
    expect(moveEntries(s, [move('movie', 'src_7', 603, 604), move('movie', 'src_7', 700, 701, 2)], 10_000)).toEqual([]);
    expect(s.entries('wl').map((e) => e.key).sort()).toEqual(['wl:movie:603', 'wl:movie:700']);
  });

  it('when the new id is already on the list, the old entry just goes (one entry, its own local part)', () => {
    const s = open(); s.local(wl(1)); s.setLocal('wl:movie:603', { streamId: 'src_7' });
    s.local(wl(5, false, 'movie', 604)); s.setLocal('wl:movie:604', { poster: 'p' });
    moveEntries(s, [move('movie', 'src_7', 603, 604)], 10_000);
    expect(s.entries('wl').map((e) => [e.key, e.local])).toEqual([['wl:movie:604', { poster: 'p' }]]);
  });

  it('movie progress moves with its position', () => {
    const s = open(); s.local(pm(1, 40)); s.setLocal('pm:9', { streamId: 'm1' });
    expect(moveEntries(s, [move('movie', 'm1', 9, 10)], 5_000)).toEqual([pm(5_000, 40, true), pm(5_001, 40, false, 10)]);
    expect(s.entries('pm')).toEqual([{ key: 'pm:10', record: pm(5_001, 40, false, 10), local: { streamId: 'm1' } }]);
  });

  it('a series move re-keys every episode of that row; another row of the old series stays', () => {
    const s = open();
    s.local(pe(1, 10)); s.setLocal('pe:1399:1:3', { seriesStreamId: 's1' });
    s.local({ ...pe(1, 20), e: 4 } as ListRecord); s.setLocal('pe:1399:1:4', { seriesStreamId: 's1' });
    const other = { k: 'pe', series: 1399, s: 2, e: 1, name: 'E', pos: 5, dur: 3000, done: false, at: 1 } as const;
    s.local(other); s.setLocal('pe:1399:2:1', { seriesStreamId: 's2' });
    const out = moveEntries(s, [move('series', 's1', 1399, 1400)], 5_000);
    expect(out.filter((r) => !('removed' in r)).map((r) => (r as { series: number; e: number }).e).sort()).toEqual([3, 4]);
    expect(s.entries('pe').map((e) => e.key).sort()).toEqual(['pe:1399:2:1', 'pe:1400:1:3', 'pe:1400:1:4']);
  });

  it('a move onto newer progress keeps the newer one; only the old id is removed', () => {
    const s = open(); s.local(pe(1, 10)); s.setLocal('pe:1399:1:3', { seriesStreamId: 's1' });
    s.local({ ...pe(9, 99), series: 1400 } as ListRecord);
    const out = moveEntries(s, [move('series', 's1', 1399, 1400)], 5_000);
    expect(out).toEqual([pe(5_000, 10, true)]);
    expect(s.entries('pe').map((e) => [e.key, (e.record as { pos: number }).pos])).toEqual([['pe:1400:1:3', 99]]);
  });

  it('the same move twice changes nothing the second time; nothing saved means nothing sent', () => {
    const s = open(); s.local(wl(1)); s.setLocal('wl:movie:603', { streamId: 'src_7' });
    const m = [move('movie', 'src_7', 603, 604)];
    moveEntries(s, m, 10_000);
    expect(moveEntries(s, m, 20_000)).toEqual([]);
    expect(moveEntries(open(), m, 1)).toEqual([]);
  });
});

describe('moves runner', () => {
  type Q = (req: { type: string; upTo?: number }) => Promise<unknown>;
  const answer = (moves: TmdbMove[]): Q => async (req) => (req.type === 'tmdbMoves' ? moves : { accepted: true });

  it('carries, tells Sync, then confirms up to the highest number', async () => {
    const query = vi.fn(answer([move('movie', 'src_7', 603, 604, 7), move('movie', 'x', 1, 2, 4)]));
    const carried: TmdbMove[][] = [];
    await startMovesRunner({ query: query as never, carry: async (m) => { carried.push(m); } }).run();
    expect(query.mock.calls.map((c) => c[0])).toEqual([{ type: 'tmdbMoves' }, { type: 'ackTmdbMoves', upTo: 7 }]);
    expect(carried.map((m) => m.map((x) => x.seq))).toEqual([[7, 4]]);
  });

  it('nothing is confirmed when carrying fails (the moves come again)', async () => {
    const query = vi.fn(answer([move('movie', 'src_7', 603, 604, 1)]));
    await expect(startMovesRunner({ query: query as never, carry: async () => { throw new Error('Sync worker stopped'); } }).run()).rejects.toThrow();
    expect(query.mock.calls.map((c) => c[0].type)).toEqual(['tmdbMoves']);
  });

  it('a call while a run is going runs once more after it', async () => {
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; }); let reads = 0;
    const query = vi.fn(async (req: { type: string }) => { if (req.type !== 'tmdbMoves') return { accepted: true }; reads++; if (reads === 1) await gate; return []; });
    const r = startMovesRunner({ query: query as never, carry: async () => {} });
    const first = r.run(); const second = r.run();
    release(); await first; await second;
    expect(reads).toBe(2);
  });
  it('a move onto older progress already under the new id carries the moved local part (as desktop puts the moved row) (review)', () => {
    const s = open(); s.local(pm(1, 40)); s.setLocal('pm:9', { streamId: 'm1' });
    s.local(pm(0, 5, false, 10));   // an older entry that came only through Sync: no local part
    moveEntries(s, [{ seq: 1, kind: 'movie', itemId: 'm1', from: 9, to: 10 }], 5_000);
    expect(s.entries('pm')).toEqual([{ key: 'pm:10', record: pm(5_001, 40, false, 10), local: { streamId: 'm1' } }]);
  });

  it('a move is one write: if it fails partway, nothing of it is kept (review)', () => {
    const s = open(); s.local(wl(1)); s.setLocal('wl:movie:603', { streamId: 'src_7' });
    const real = s.setLocal; s.setLocal = () => { throw new Error('disk'); };
    expect(() => moveEntries(s, [{ seq: 1, kind: 'movie', itemId: 'src_7', from: 603, to: 604 }], 10_000)).toThrow('disk');
    s.setLocal = real;
    expect(s.entries('wl').map((e) => [e.key, e.local])).toEqual([['wl:movie:603', { streamId: 'src_7' }]]);
  });
});

describe('watching for moves (stick: moves waited for the next match pass when Sync started before the data worker)', () => {
  type Ev = { kind: string; progress?: { stage: string; state: string } };
  const fakeClient = (query: (req: { type: string }) => Promise<unknown>) => {
    const events = new Set<(e: Ev) => void>(); const controls = new Set<(r: { type: string }) => void>();
    return {
      client: {
        query: vi.fn(query),
        subscribe: (f: (e: Ev) => void) => { events.add(f); return () => { events.delete(f); }; },
        onControl: (f: (r: { type: string }) => void) => { controls.add(f); return () => { controls.delete(f); }; },
      },
      ready: () => { for (const f of [...controls]) f({ type: 'ready' }); },
      tmdbDone: () => { for (const f of [...events]) f({ kind: 'sync', progress: { stage: 'tmdb', state: 'finished' } }); },
    };
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('a data worker not ready yet is not an error: the moves run when it says ready', async () => {
    let up = false;
    const f = fakeClient(async (req) => { if (!up) throw new RetryableError('data worker is starting'); return req.type === 'tmdbMoves' ? [move('movie', 'src_7', 603, 604, 3)] : { accepted: true }; });
    const carried: TmdbMove[][] = []; const log = vi.fn();
    watchMoves({ client: f.client as never, carry: async (m) => { carried.push(m); }, log });
    await settle();
    expect(carried).toEqual([]);
    expect(log).not.toHaveBeenCalled();
    up = true; f.ready(); await settle();
    expect(carried.map((m) => m.map((x) => x.seq))).toEqual([[3]]);
  });

  it('runs again after every TMDB match pass, and stops listening when closed', async () => {
    const f = fakeClient(async (req) => (req.type === 'tmdbMoves' ? [] : { accepted: true }));
    const off = watchMoves({ client: f.client as never, carry: async () => {}, log: vi.fn() });
    await settle(); f.tmdbDone(); await settle();
    expect(f.client.query).toHaveBeenCalledTimes(2);
    off(); f.tmdbDone(); f.ready(); await settle();
    expect(f.client.query).toHaveBeenCalledTimes(2);
  });

  it('any other failure is logged by kind only (no message text)', async () => {
    const f = fakeClient(async () => { throw new TypeError('secret detail'); });
    const log = vi.fn();
    watchMoves({ client: f.client as never, carry: async () => {}, log });
    await settle();
    expect(log.mock.calls).toEqual([['TMDB moves not applied (TypeError)']]);
  });
});
