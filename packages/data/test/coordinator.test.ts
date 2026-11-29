import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import type { DataSettings, Source } from '@sbtltv/core';
import { createSchema } from '../src/schema.js';
import { deletedSourceIds, dueJobs, stageOf, workerStoppedProgress } from '../src/coordinator.js';

const src = (id: string): Source => ({ id, name: `n${id}`, type: 'xtream', url: 'http://p.example', username: 'u', password: 'p', enabled: true } as Source);
const settings: DataSettings = { epgRefreshHours: 6, vodRefreshHours: 24, allowLanSources: false, debugLoggingEnabled: false };

test('stages and the stopped-worker progress match the jobs that report them', () => {
  expect(stageOf({ kind: 'channels', sourceId: 's' })).toBe('channels');
  expect(stageOf({ kind: 'deleteSource', sourceId: 's' })).toBeNull();
  expect(workerStoppedProgress({ kind: 'episodes', sourceId: 's', seriesId: '9' })).toEqual({ sourceId: 's', stage: 'episodes', state: 'failed', message: 'sync worker stopped unexpectedly; retrying', seriesId: '9' });
  expect(workerStoppedProgress({ kind: 'clearAll' } as never)).toBeNull();
});

test('a never-synced source is due for channels and VOD, with the usual log lines', () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  const due = dueJobs(db, [src('s1')], settings, Date.now());
  expect(due.map((d) => d.job)).toEqual([{ kind: 'channels', sourceId: 's1' }, { kind: 'vod', sourceId: 's1' }]);
  expect(due.map((d) => d.message)).toEqual(['Source s1 is stale, syncing...', 'Source s1 is stale, syncing VOD...']);
});

test('rows of a source that is no longer set up are found; an empty source list removes nothing', () => {
  const db = new DatabaseSync(':memory:'); createSchema(db);
  db.prepare(`insert into sources_meta (source_id) values (?)`).run('gone');
  expect(deletedSourceIds(db, [src('s1')])).toEqual(['gone']);
  expect(deletedSourceIds(db, [])).toEqual([]);
});

import { PARKED_MESSAGE, PARKED_EPISODES_MESSAGE, parkedProgress, parkedProgressForKey, parkedReports, recoverStrikes, changedSourceIds, orphanStrikeSources } from '../src/coordinator.js';
import { memoryStrikes } from '../src/job-strikes.js';

test('a parked job is reported as a failed stage with the parked message', () => {
  expect(parkedProgress({ kind: 'vod', sourceId: 's1' })).toEqual({ sourceId: 's1', stage: 'vod', state: 'failed', message: PARKED_MESSAGE, parked: true });
  expect(parkedProgress({ kind: 'episodes', sourceId: 's1', seriesId: 's1_4' })).toEqual({ sourceId: 's1', stage: 'episodes', state: 'failed', message: PARKED_EPISODES_MESSAGE, parked: true, seriesId: 's1_4' });
  expect(parkedProgress({ kind: 'clearAll' })).toBeNull();
});

test('keys parked at start-up map back to a stage when they name a source', () => {
  expect(parkedProgressForKey('vod:s1')).toEqual({ sourceId: 's1', stage: 'vod', state: 'failed', message: PARKED_MESSAGE, parked: true });
  expect(parkedProgressForKey('channels:s1')?.stage).toBe('channels');
  expect(parkedProgressForKey('rematch:s1')?.stage).toBe('epg');
  expect(parkedProgressForKey('episodes:s1_4')?.seriesId).toBe('s1_4');
  expect(parkedProgressForKey('clearAll')).toBeNull();
});

function parkedStore(keys: string[]) {
  const s = memoryStrikes();
  for (const k of keys) { s.started(k); s.crashed(k); s.started(k); s.crashed(k); }
  return s;
}

test('parked reports come from the store, only for sources still configured', () => {
  const s = parkedStore(['vod:s1', 'channels:gone', 'episodes:s1_4']);
  expect(parkedReports(s, ['s1']).map((p) => [p.stage, p.sourceId, p.seriesId ?? null])).toEqual([['episodes', 's1', 's1_4'], ['vod', 's1', null]]);
  expect(parkedReports(s, [])).toEqual([]);
});

test('recoverStrikes logs each job struck by a process crash', () => {
  const s = memoryStrikes(); s.started('vod:s1');
  const log: string[] = [];
  recoverStrikes(s, (m) => log.push(m));
  expect(log).toEqual(['job vod:s1 was running when the data process stopped']);
});

test('changedSourceIds names sources whose settings changed, not new or removed ones', () => {
  const a = { id: 'a', name: 'A', type: 'xtream', url: 'u1', enabled: true } as never;
  const b = { id: 'b', name: 'B', type: 'xtream', url: 'u2', enabled: true } as never;
  expect(changedSourceIds([a, b], [{ ...(a as object), url: 'u9' } as never, b])).toEqual(['a']);
  expect(changedSourceIds([a], [a, b])).toEqual([]);
  expect(changedSourceIds([a, b], [b])).toEqual([]);
});

test('strikes of sources that are no longer configured are orphans; an empty source list orphans nothing', () => {
  const s = parkedStore(['vod:s1', 'vod:gone', 'episodes:gone_3']);
  expect(orphanStrikeSources(s, ['s1'])).toEqual(['gone']);
  expect(orphanStrikeSources(s, [])).toEqual([]);
});
