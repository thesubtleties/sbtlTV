import { ackTmdbMoves, readTmdbMoves, type Db } from '@sbtltv/data';

// With nothing keyed by TMDB id saved, a move has nothing to carry: confirm them all so the list doesn't sit at its cap.
export function ackAllTmdbMoves(db: Db): number {
  const items = readTmdbMoves(db);
  if (items.length === 0) return 0;
  ackTmdbMoves(db, items[items.length - 1].seq);
  return items.length;
}

/**
 * What the host does with TMDB-id moves; whoever creates the host must say. 'ui' (the app): the UI reads them, Sync's
 * worker carries them in the lists (src/lists/moves.ts, as desktop's useApplyTmdbMoves), and only then the UI confirms
 * them, so the data worker never does; confirming them unread would quietly orphan saved items (gone from My List,
 * resume back at zero). They are carried only while Sync runs; until then they wait, bounded by TMDB_MOVES_MAX. 'ack-all':
 * hosts that save nothing keyed by TMDB id (tests, tools).
 */
export type TmdbMovesPolicy = 'ack-all' | 'ui';
export function confirmMoves(db: Db, policy: TmdbMovesPolicy): number {
  if (policy === 'ui') return 0;
  if (policy === 'ack-all') return ackAllTmdbMoves(db);
  throw new Error(`unknown TMDB moves policy: ${String(policy)}`);
}

// For the data worker (PR C): which seq to confirm, read from any connection; the quick lane's ackTmdbMoves job
// writes it. null = nothing to confirm.
export function movesUpTo(db: Db, policy: TmdbMovesPolicy): number | null {
  if (policy === 'ui') return null;
  if (policy !== 'ack-all') throw new Error(`unknown TMDB moves policy: ${String(policy)}`);
  const items = readTmdbMoves(db);
  return items.length === 0 ? null : items[items.length - 1].seq;
}
