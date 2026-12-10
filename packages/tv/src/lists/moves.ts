// Rows the data layer moved to another TMDB id (a re-match after a provider rename, or a matcher rule update): what this
// TV saved FROM THAT ROW under the old id moves to the new id, and Sync is told, as desktop's services/tmdb-moves.ts.
// Entries saved from another provider's copy, or that came only through Sync (no local part), stay. Applying a move
// twice changes nothing.
import type { DataEvent, DataRequestBody, ReplyForBody, TmdbMove } from '@sbtltv/core';
import type { DataClient } from '../client/data-client';
import type { ListEntry, ListKind, ListRecord, ListsStore } from './types';

const live = (s: ListsStore, kind: ListKind, key: string): ListEntry | undefined => s.entries(kind).find((e) => e.key === key);
/** The record without its removal mark (the spread loses the union's tag, hence the one cast). */
const without = (r: ListRecord): ListRecord => { const { removed: _, ...rest } = r; return rest as ListRecord; };

/**
 * One entry to its new key. The removal of the old key goes out first and the new key a moment after, so no earlier
 * removal of the new id can beat it elsewhere. Progress already held under the new key that is newer than the moved
 * one is kept (only the old key goes); a watchlist entry already there keeps its own local part; older progress there
 * is replaced, local part included (as desktop puts the moved row). One transaction.
 */
function carry(s: ListsStore, e: ListEntry, to: ListRecord, newKey: string, now: number, out: ListRecord[]): void {
  s.atomically(() => carryNow(s, e, to, newKey, now, out));
}
function carryNow(s: ListsStore, e: ListEntry, to: ListRecord, newKey: string, now: number, out: ListRecord[]): void {
  const gone = { ...without(e.record), at: now, removed: true as const } as ListRecord;
  s.local(gone); out.push(gone);
  const there = live(s, to.k, newKey);
  if (there && to.k !== 'wl' && there.record.at > e.record.at) return;
  const added = { ...to, at: now + 1 } as ListRecord;
  s.local(added); out.push(added);
  if (e.local && (!there || to.k !== 'wl')) s.setLocal(newKey, e.local);
}

/** Carries the moves in the lists; returns the records for Sync. */
export function moveEntries(s: ListsStore, moves: TmdbMove[], now: number): ListRecord[] {
  const out: ListRecord[] = [];
  for (const m of moves) {
    const wl = live(s, 'wl', `wl:${m.kind}:${m.from}`);
    if (wl?.local?.streamId === m.itemId) carry(s, wl, { ...without(wl.record), tmdb: m.to } as ListRecord, `wl:${m.kind}:${m.to}`, now, out);
    if (m.kind === 'movie') {
      const p = live(s, 'pm', `pm:${m.from}`);
      if (p?.local?.streamId === m.itemId) carry(s, p, { ...without(p.record), tmdb: m.to } as ListRecord, `pm:${m.to}`, now, out);
    } else {
      for (const e of s.entries('pe')) {
        if (e.record.k !== 'pe') continue;
        const r = e.record;
        if (r.series === m.from && e.local?.seriesStreamId === m.itemId) carry(s, e, { ...(without(r) as typeof r), series: m.to }, `pe:${m.to}:${r.s}:${r.e}`, now, out);
      }
    }
  }
  return out;
}

type Query = <B extends DataRequestBody>(body: B) => Promise<ReplyForBody<B>>;

/**
 * Reads the pending moves, carries them (in the app: Sync's worker, the lists' only writer, carries them and tells
 * Sync), confirms them. One run at a time; a call during a run gets one more
 * run after it (moves recorded meanwhile aren't left waiting). A failure confirms nothing, so the moves come again.
 */
export function startMovesRunner(d: { query: Query; carry(moves: TmdbMove[]): Promise<void> }): { run(): Promise<void> } {
  let running: Promise<void> | null = null;
  let again = false;
  return {
    run() {
      if (running) { again = true; return running; }
      running = (async () => {
        try {
          do {
            again = false;
            const moves = await d.query({ type: 'tmdbMoves' });
            if (moves.length === 0) continue;
            await d.carry(moves);
            await d.query({ type: 'ackTmdbMoves', upTo: Math.max(...moves.map((m) => m.seq)) });
          } while (again);
        } finally {
          running = null;
        }
      })();
      return running;
    },
  };
}

/**
 * Runs the moves now, when the data worker says ready, and after every TMDB match pass (as desktop's useApplyTmdbMoves).
 * Sync can start before the data worker is ready (app launch): that refusal is retryable and not logged, the 'ready'
 * run picks the moves up. Other failures are logged by kind only. Returns the stop.
 */
export function watchMoves(d: { client: Pick<DataClient, 'query' | 'subscribe' | 'onControl'>; carry(moves: TmdbMove[]): Promise<void>; log(m: string): void }): () => void {
  const runner = startMovesRunner({ query: d.client.query, carry: d.carry });
  const run = () => {
    void runner.run().catch((e: unknown) => {
      if ((e as { retryable?: boolean } | null)?.retryable) return;
      d.log(`TMDB moves not applied (${e instanceof Error ? e.name : 'error'})`);
    });
  };
  const offReady = d.client.onControl((r) => { if (r.type === 'ready') run(); });
  const offEvents = d.client.subscribe((ev: DataEvent) => { if (ev.kind === 'sync' && ev.progress.stage === 'tmdb' && ev.progress.state === 'finished') run(); });
  run();
  return () => { offReady(); offEvents(); };
}
