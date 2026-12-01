import { ackTmdbMoves, readTmdbMoves, type Db } from '@sbtltv/data';

// The TV keeps no watchlist or progress yet, so a TMDB-id move has nothing to carry: confirm them all so the list
// doesn't sit at its cap. Replace with a real consumer (as desktop's useApplyTmdbMoves) when the TV saves items.
export function ackAllTmdbMoves(db: Db): number {
  const items = readTmdbMoves(db);
  if (items.length === 0) return 0;
  ackTmdbMoves(db, items[items.length - 1].seq);
  return items.length;
}
