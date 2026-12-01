import assert from 'node:assert/strict';
import { test } from 'vitest';
import { JobLanes, laneFor, PREFETCH_EXPIRY_MS, type LaneName } from '../src/lanes.js';
import type { SyncJob } from '../src/router.js';

function harness() {
  const sent: [LaneName, SyncJob][] = [];
  const failed: SyncJob[] = [];
  const lanes = new JobLanes({ send: (lane, job) => sent.push([lane, job]), failed: (job) => failed.push(job), parked: () => {} });
  return { lanes, sent, failed };
}

test('on-demand jobs go to the quick lane, bulk syncs to the sync lane', () => {
  assert.equal(laneFor({ kind: 'channels', sourceId: 'a' }), 'sync');
  assert.equal(laneFor({ kind: 'vod', sourceId: 'a' }), 'sync');
  assert.equal(laneFor({ kind: 'deleteSource', sourceId: 'a' }), 'sync');
  assert.equal(laneFor({ kind: 'episodes', sourceId: 'a', seriesId: 'a_1' }), 'quick');
  assert.equal(laneFor({ kind: 'vodDetails', itemKind: 'movie', itemId: 'a_m', fields: {} }), 'quick');
  assert.equal(laneFor({ kind: 'importPlaylist', sourceId: 'a', content: '#EXTM3U' }), 'quick');
});

test('jobs wait until the lane is ready and run one at a time', () => {
  const { lanes, sent } = harness();
  lanes.enqueue({ kind: 'channels', sourceId: 'a' });
  lanes.enqueue({ kind: 'vod', sourceId: 'a' });
  assert.equal(sent.length, 0);
  lanes.setReady('sync');
  assert.deepEqual(sent.map(([, j]) => j.kind), ['channels']);
  lanes.finished('sync');
  assert.deepEqual(sent.map(([, j]) => j.kind), ['channels', 'vod']);
});

test('identical jobs collapse against the queue and the job in flight', () => {
  const { lanes, sent } = harness();
  lanes.setReady('sync');
  assert.equal(lanes.enqueue({ kind: 'channels', sourceId: 'a' }), true);   // in flight now
  assert.equal(lanes.enqueue({ kind: 'channels', sourceId: 'a' }), false);  // same as in flight
  assert.equal(lanes.enqueue({ kind: 'vod', sourceId: 'a' }), true);        // queued
  assert.equal(lanes.enqueue({ kind: 'vod', sourceId: 'a' }), false);       // same as queued
  assert.equal(sent.length, 1);
});

test('an opened series jumps ahead of hover prefetches and takes over a queued prefetch of itself', () => {
  const { lanes, sent } = harness();
  lanes.setReady('quick');
  const ep = (seriesId: string, prefetch?: true): SyncJob => ({ kind: 'episodes', sourceId: 'a', seriesId, ...(prefetch ? { prefetch } : {}) });
  lanes.enqueue({ kind: 'vodDetails', itemKind: 'movie', itemId: 'a_m', fields: {} }); // in flight
  assert.equal(lanes.enqueue(ep('a_1', true)), true);
  assert.equal(lanes.enqueue(ep('a_2', true)), true);   // replaces the waiting a_1 prefetch
  assert.equal(lanes.enqueue(ep('a_2', true)), false);  // already waiting
  assert.equal(lanes.enqueue(ep('a_3')), true);         // opened: front
  assert.equal(lanes.enqueue(ep('a_2')), true);         // opened while its prefetch waits: takes it over, front
  assert.equal(lanes.enqueue(ep('a_2')), false);
  assert.deepEqual(lanes.pending('quick').slice(1), [ep('a_2'), ep('a_3')]);
  lanes.finished('quick'); lanes.finished('quick');
  assert.deepEqual(sent.map(([, j]) => (j.kind === 'episodes' ? j.seriesId : j.kind)), ['vodDetails', 'a_2', 'a_3']);
});

test('opening a series whose prefetch is already running waits for that job (same series, one fetch)', () => {
  const { lanes, sent } = harness();
  lanes.setReady('quick');
  assert.equal(lanes.enqueue({ kind: 'episodes', sourceId: 'a', seriesId: 'a_1', prefetch: true }), true); // in flight
  assert.equal(lanes.enqueue({ kind: 'episodes', sourceId: 'a', seriesId: 'a_1' }), false);
  assert.equal(sent.length, 1);
  assert.deepEqual(lanes.pending('quick').length, 1);
});

test('a prefetch that waited past the expiry is dropped; one that crashed retries behind opens', () => {
  let now = 0;
  const sent: SyncJob[] = [];
  const failed: SyncJob[] = [];
  const lanes = new JobLanes({ send: (_l, j) => sent.push(j), failed: (j) => failed.push(j), parked: () => {}, now: () => now });
  lanes.setReady('quick');
  lanes.enqueue({ kind: 'vodDetails', itemKind: 'movie', itemId: 'a_m', fields: {} });          // in flight
  lanes.enqueue({ kind: 'episodes', sourceId: 'a', seriesId: 'a_1', prefetch: true });          // waits
  now = PREFETCH_EXPIRY_MS;
  lanes.finished('quick');
  assert.deepEqual(sent.map((j) => j.kind), ['vodDetails'], 'stale prefetch dropped');
  lanes.enqueue({ kind: 'episodes', sourceId: 'a', seriesId: 'a_2', prefetch: true });          // in flight
  lanes.enqueue({ kind: 'episodes', sourceId: 'a', seriesId: 'a_3' });                          // opened, waits
  lanes.crashed('quick');
  assert.equal(failed.length, 1);
  lanes.setReady('quick');
  assert.equal((sent[sent.length - 1] as { seriesId: string }).seriesId, 'a_3', 'the open runs first');
  lanes.finished('quick');
  assert.equal((sent[sent.length - 1] as { seriesId: string }).seriesId, 'a_2', 'then the prefetch retry');
});

test('a crash reports the in-flight job as failed and runs it again first once the lane is back', () => {
  const { lanes, sent, failed } = harness();
  lanes.setReady('sync');
  lanes.enqueue({ kind: 'channels', sourceId: 'a' });
  lanes.enqueue({ kind: 'vod', sourceId: 'a' });
  lanes.crashed('sync');
  assert.deepEqual(failed, [{ kind: 'channels', sourceId: 'a' }]);
  assert.equal(sent.length, 1);
  lanes.setReady('sync');
  assert.deepEqual(sent.map(([, j]) => j.kind), ['channels', 'channels']);
  lanes.finished('sync');
  assert.deepEqual(sent.map(([, j]) => j.kind), ['channels', 'channels', 'vod']);
});

test('a dead quick lane hands its jobs to the sync lane', () => {
  const { lanes, sent } = harness();
  lanes.setReady('sync');
  lanes.dead('quick');
  lanes.enqueue({ kind: 'episodes', sourceId: 'a', seriesId: 'a_1' });
  assert.deepEqual(sent, [['sync', { kind: 'episodes', sourceId: 'a', seriesId: 'a_1' }]]);
});

test('drain returns every job that has not finished, in-flight first', () => {
  const { lanes } = harness();
  lanes.setReady('sync');
  lanes.enqueue({ kind: 'channels', sourceId: 'a' });
  lanes.enqueue({ kind: 'vod', sourceId: 'a' });
  assert.deepEqual(lanes.pending('sync').map((j) => j.kind), ['channels', 'vod']);
});

import { memoryStrikes } from '../src/job-strikes.js';

function strikeHarness() {
  const sent: [LaneName, SyncJob][] = [];
  const failed: SyncJob[] = [];
  const parked: SyncJob[] = [];
  const store = memoryStrikes();
  const lanes = new JobLanes({ send: (lane, job) => sent.push([lane, job]), failed: (job) => failed.push(job), parked: (job) => parked.push(job) });
  lanes.useStrikes(store);
  lanes.setReady('sync'); lanes.setReady('quick');
  return { lanes, sent, failed, parked, store };
}

test('a job that crashes its worker twice in a row is parked, not requeued', () => {
  const { lanes, sent, failed, parked } = strikeHarness();
  lanes.enqueue({ kind: 'vod', sourceId: 'a' });
  lanes.crashed('sync');
  assert.equal(failed.length, 1); assert.equal(parked.length, 0);
  lanes.setReady('sync');
  assert.equal(sent.length, 2);
  lanes.crashed('sync');
  assert.equal(parked.length, 1); assert.equal(failed.length, 1);
  lanes.setReady('sync');
  assert.equal(sent.length, 2);
});

test('a finish between crashes resets the count', () => {
  const { lanes, parked } = strikeHarness();
  lanes.enqueue({ kind: 'vod', sourceId: 'a' }); lanes.crashed('sync'); lanes.setReady('sync');
  lanes.finished('sync');
  lanes.enqueue({ kind: 'vod', sourceId: 'a' }); lanes.crashed('sync');
  assert.equal(parked.length, 0);
});

test('automatic enqueue of a parked job is skipped without a report; manual enqueue unparks', () => {
  const { lanes, sent, parked, store } = strikeHarness();
  lanes.enqueue({ kind: 'vod', sourceId: 'a' }); lanes.crashed('sync'); lanes.setReady('sync'); lanes.crashed('sync'); lanes.setReady('sync');
  assert.equal(parked.length, 1);
  const before = sent.length;
  assert.equal(lanes.enqueue({ kind: 'vod', sourceId: 'a' }), false);
  assert.equal(sent.length, before); assert.equal(parked.length, 1);
  assert.equal(lanes.enqueue({ kind: 'vod', sourceId: 'a' }, { manual: true }), true);
  assert.equal(sent.length, before + 1);
  assert.equal(store.isParked('vod:a'), false);
  lanes.crashed('sync');
  assert.equal(parked.length, 1);
});

test('jobs without a key (imported playlists, details) are never parked', () => {
  const { lanes, parked, sent } = strikeHarness();
  const job: SyncJob = { kind: 'importPlaylist', sourceId: 'a', content: '#EXTM3U' };
  lanes.enqueue(job); lanes.crashed('quick'); lanes.setReady('quick'); lanes.crashed('quick'); lanes.setReady('quick');
  assert.equal(parked.length, 0);
  assert.equal(sent.filter(([, j]) => j.kind === 'importPlaylist').length, 3);
});

test('a normal shutdown abandons running jobs without a strike', () => {
  const { lanes, store } = strikeHarness();
  lanes.enqueue({ kind: 'vod', sourceId: 'a' });
  lanes.enqueue({ kind: 'episodes', sourceId: 'a', seriesId: 'a_1' });
  lanes.stop();
  assert.deepEqual(store.recoverInterrupted(), []);
});

test('without useStrikes the lanes behave as before (retry forever)', () => {
  const { lanes, sent } = harness();
  lanes.setReady('sync');
  lanes.enqueue({ kind: 'vod', sourceId: 'a' });
  for (let i = 0; i < 5; i++) { lanes.crashed('sync'); lanes.setReady('sync'); }
  assert.equal(sent.length, 6);
});

test('a job is marked running before it is handed to the worker (a process crash then counts it)', () => {
  const { lanes, store } = strikeHarness();
  lanes.enqueue({ kind: 'vod', sourceId: 'a' });
  assert.deepEqual(store.recoverInterrupted(), ['vod:a']);
});

test('after stop() nothing new starts: a late finish does not pump the next job', () => {
  const { lanes, sent, store } = strikeHarness();
  lanes.enqueue({ kind: 'channels', sourceId: 'a' });
  lanes.enqueue({ kind: 'vod', sourceId: 'a' });           // queued behind channels
  lanes.stop();
  lanes.finished('sync');                                   // the running job's late job-finished
  assert.deepEqual(sent.map(([, j]) => j.kind), ['channels']);
  assert.equal(lanes.enqueue({ kind: 'vod', sourceId: 'b' }), false);
  assert.deepEqual(store.recoverInterrupted(), []);         // channels abandoned, vod never started
});
