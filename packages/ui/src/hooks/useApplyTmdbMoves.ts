import { useEffect } from 'react';
import { data } from '../data/client';
import { applyPendingTmdbMoves } from '../services/tmdb-moves';
import { debugLog } from '../utils/debugLog';

// A failure is logged; the moves stay in the data file and come again at the next pass or start.
const logged = (e: unknown) => debugLog(`TMDB moves not applied (${e instanceof Error ? e.name : 'error'})`, 'vod');

/**
 * Titles the data layer moved to another TMDB id take this computer's watchlist entries and watch progress along
 * (services/tmdb-moves.ts): at start, and after every TMDB match pass.
 */
export function useApplyTmdbMoves(apply: () => Promise<void> = applyPendingTmdbMoves): void {
  useEffect(() => { void apply().catch(logged); }, [apply]);
  useEffect(() => data.onSync((p) => { if (p.stage === 'tmdb' && p.state === 'finished') void apply().catch(logged); }), [apply]);
}
