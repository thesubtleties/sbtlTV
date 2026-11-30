import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Source } from '@sbtltv/core';
import { createSchema } from '../src/schema.js';
import { runJob } from '../src/jobs.js';
import { readTmdbMoves, recordTmdbMoves } from '../src/tmdb-moves.js';
import type { StageContext } from '../src/sync-channels.js';
import { nodePlatform } from '../src/node/index.js';

test('a job for a source that is gone is skipped; an open series page still hears that it failed', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  const logs: string[] = []; const progress: unknown[] = [];
  const ctx = { db, platform: nodePlatform(), tempDir: '/tmp', tmdbPath: '/tmp/tmdb-titles.sqlite', stagingDir: '/tmp', allowLanSources: false, log: (_c: string, m: string) => logs.push(m), progress: (p: unknown) => progress.push(p), changed: () => {} } satisfies StageContext;
  await runJob(ctx, [], { kind: 'episodes', sourceId: 'x', seriesId: '7' });
  expect(logs).toEqual(['Job episodes for unknown source x skipped']);
  expect(progress).toEqual([{ sourceId: 'x', stage: 'episodes', state: 'failed', seriesId: '7', message: 'This source is no longer set up' }]);
});

test('a vod job streams the provider lists through the platform and stores them (runJob -> syncVod wiring)', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  const dir = mkdtempSync(path.join(tmpdir(), 'vodjob-'));
  const base = nodePlatform(); const actions: (string | null)[] = [];
  const platform = { ...base, net: {
    async downloadToFile(): Promise<never> { throw new Error('offline'); },   // TMDB titles: unreachable in this test
    async fetchToFile(url: string, dest: string) {
      const action = new URL(url).searchParams.get('action'); actions.push(action);
      writeFileSync(dest, action === 'get_series' ? '[{"series_id":3,"name":"Lost","category_id":"7"}]' : '[{"stream_id":9,"name":"Heat","category_id":"4"}]');
      return { status: 200, statusText: 'OK', bytes: 50 };
    } } };
  // Category lists still come through the client's own fetch.
  vi.stubGlobal('fetch', async (url: string) => new Response(String(url).includes('get_series_categories') ? '[{"category_id":"7","category_name":"Drama"}]' : '[{"category_id":"4","category_name":"Action"}]', { status: 200 }));
  try {
    const source: Source = { id: 's1', name: 'P', type: 'xtream', url: 'http://provider.example', username: 'u', password: 'p', enabled: true };
    const ctx = { db, platform, tempDir: dir, tmdbPath: path.join(dir, 'tmdb-titles.sqlite'), stagingDir: dir, allowLanSources: false, log: () => {}, progress: () => {}, changed: () => {} } satisfies StageContext;
    await runJob(ctx, [source], { kind: 'vod', sourceId: 's1' });
    expect(actions).toEqual(['get_vod_streams', 'get_series']);
    expect(db.prepare('select stream_id, name from vod_movies').all()).toEqual([{ stream_id: 's1_9', name: 'Heat' }]);
    expect(db.prepare('select series_id, name from vod_series').all()).toEqual([{ series_id: 's1_3', name: 'Lost' }]);
    expect(db.prepare('select item_id, item_type, category_id from vod_item_categories order by 1').all()).toEqual([
      { item_id: 's1_3', item_type: 'series', category_id: 's1_series_7' }, { item_id: 's1_9', item_type: 'movie', category_id: 's1_vod_4' }]);
  } finally { vi.unstubAllGlobals(); }
});

test('the ackTmdbMoves job drops the confirmed moves', async () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  recordTmdbMoves(db, [{ kind: 'movie', itemId: 'a', from: 1, to: 2 }, { kind: 'movie', itemId: 'b', from: 3, to: 4 }]);
  const ctx = { db, platform: nodePlatform(), tempDir: '/tmp', tmdbPath: '/nonexistent', stagingDir: '/tmp', allowLanSources: false, log: () => {}, progress: () => {}, changed: () => {} } as StageContext;
  await runJob(ctx, [], { kind: 'ackTmdbMoves', upTo: 1 });
  expect(readTmdbMoves(db).map((m) => m.itemId)).toEqual(['b']);
});
