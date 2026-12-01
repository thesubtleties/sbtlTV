import { describe, expect, test } from 'vitest';
import { syncFailureToast, SYNC_FAILED_HINT } from './sync-toast';

describe('syncFailureToast', () => {
  test('a failed stage gets its title and the generic hint', () => {
    expect(syncFailureToast({ sourceId: 's', stage: 'channels', state: 'failed' })).toEqual({ title: 'Sync failed', message: SYNC_FAILED_HINT });
    expect(syncFailureToast({ sourceId: 's', stage: 'epg', state: 'failed', message: 'HTTP 500' })).toEqual({ title: 'Guide sync failed', message: SYNC_FAILED_HINT });
    expect(syncFailureToast({ sourceId: 's', stage: 'vod', state: 'failed' })).toEqual({ title: 'Library sync failed', message: SYNC_FAILED_HINT });
  });

  test('a parked stage says how to retry instead of the generic hint', () => {
    expect(syncFailureToast({ sourceId: 's', stage: 'vod', state: 'failed', parked: true, message: 'Stopped after crashing twice. Sync again to retry.' }))
      .toEqual({ title: 'Library sync failed', message: 'Stopped after crashing twice. Sync again to retry.' });
  });

  test('no toast for stages that did not fail, or that report failures elsewhere', () => {
    expect(syncFailureToast({ sourceId: 's', stage: 'vod', state: 'started' })).toBeNull();
    expect(syncFailureToast({ sourceId: 's', stage: 'channels', state: 'finished' })).toBeNull();
    expect(syncFailureToast({ sourceId: 's', stage: 'episodes', state: 'failed', seriesId: 'x' })).toBeNull();
    expect(syncFailureToast({ sourceId: 's', stage: 'tmdb', state: 'failed' })).toBeNull();
  });
});
