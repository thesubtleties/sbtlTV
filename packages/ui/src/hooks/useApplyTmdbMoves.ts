import { useEffect } from 'react';
import { data } from '../data/client';
import { applyPendingTmdbMoves } from '../services/tmdb-moves';

/**
 * Titles the data layer moved to another TMDB id take this computer's watchlist entries and watch progress along
 * (services/tmdb-moves.ts): at start, and after every TMDB match pass.
 */
export function useApplyTmdbMoves(apply: () => Promise<void> = applyPendingTmdbMoves): void {
  useEffect(() => { void apply().catch(() => {}); }, [apply]);
  useEffect(() => data.onSync((p) => { if (p.stage === 'tmdb' && p.state === 'finished') void apply().catch(() => {}); }), [apply]);
}
