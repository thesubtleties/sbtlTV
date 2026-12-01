import type { SyncProgress } from '@sbtltv/core';

export const SYNC_FAILED_HINT = 'Check the source and your connection — details are in the debug log.';

// The error toast for a failed sync stage. A parked stage (it crashed its worker twice; the data process stopped
// retrying it) carries its own message saying how to retry. Episodes and TMDB report failures elsewhere.
export function syncFailureToast(p: SyncProgress): { title: string; message: string } | null {
  if (p.state !== 'failed') return null;
  const title = p.stage === 'channels' ? 'Sync failed' : p.stage === 'epg' ? 'Guide sync failed' : p.stage === 'vod' ? 'Library sync failed' : null;
  if (!title) return null;
  return { title, message: p.parked && p.message ? p.message : SYNC_FAILED_HINT };
}
