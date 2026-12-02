import { ackTmdbMoves, readTmdbMoves, type Db } from '@sbtltv/data';

// The TV keeps no watchlist or progress yet, so a TMDB-id move has nothing to carry: confirm them all so the list
// doesn't sit at its cap. Replace with a real consumer (as desktop's useApplyTmdbMoves) when the TV saves items.
export function ackAllTmdbMoves(db: Db): number {
  const items = readTmdbMoves(db);
  if (items.length === 0) return 0;
  ackTmdbMoves(db, items[items.length - 1].seq);
  return items.length;
}

/**
 * What the host does with TMDB-id moves; whoever creates the host must say. Only 'ack-all' exists while the TV saves
 * nothing keyed by TMDB id. The first TV feature that saves (or receives through Sync) a watchlist, progress or
 * anything else keyed by TMDB id must add a policy that carries moves to the new id, as desktop's useApplyTmdbMoves
 * does: confirming them unread would quietly orphan those items (gone from My List, resume back at zero).
 */
export type TmdbMovesPolicy = 'ack-all';
export function confirmMoves(db: Db, policy: TmdbMovesPolicy): number {
  if (policy === 'ack-all') return ackAllTmdbMoves(db);
  throw new Error(`unknown TMDB moves policy: ${String(policy)}`);
}

// For the data worker (PR C): which seq to confirm, read from any connection; the quick lane's ackTmdbMoves job
// writes it. null = nothing to confirm.
export function movesUpTo(db: Db, policy: TmdbMovesPolicy): number | null {
  if (policy !== 'ack-all') throw new Error(`unknown TMDB moves policy: ${String(policy)}`);
  const items = readTmdbMoves(db);
  return items.length === 0 ? null : items[items.length - 1].seq;
}
