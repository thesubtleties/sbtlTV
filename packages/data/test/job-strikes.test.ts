import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';
import { nodePlatform } from '../src/node/index.js';
import { jobKey, memoryStrikes, openStrikeStore, STRIKES_TO_PARK, type StrikeStore } from '../src/job-strikes.js';

const dirs: string[] = [];
function tempDir(): string { const d = mkdtempSync(join(tmpdir(), 'strikes-')); dirs.push(d); return d; }
function tempFile(): string { return join(tempDir(), 'job-state.sqlite'); }
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const open = (path: string, version = '1.0.0', log: string[] = []) => openStrikeStore(nodePlatform(), path, version, (m) => log.push(m));

test('job keys use ids only; jobs that carry data have no key', () => {
  assert.equal(jobKey({ kind: 'channels', sourceId: 's1' }), 'channels:s1');
  assert.equal(jobKey({ kind: 'vod', sourceId: 's1' }), 'vod:s1');
  assert.equal(jobKey({ kind: 'rematch', sourceId: 's1' }), 'rematch:s1');
  assert.equal(jobKey({ kind: 'deleteSource', sourceId: 's1' }), 'deleteSource:s1');
  assert.equal(jobKey({ kind: 'episodes', sourceId: 's1', seriesId: 's1_9' }), 'episodes:s1_9');
  assert.equal(jobKey({ kind: 'episodes', sourceId: 's1', seriesId: 's1_9', prefetch: true }), 'episodes:s1_9');
  assert.equal(jobKey({ kind: 'clearAll' }), 'clearAll');
  assert.equal(jobKey({ kind: 'importPlaylist', sourceId: 's1', content: '#EXTM3U' }), null);
  assert.equal(jobKey({ kind: 'vodDetails', itemKind: 'movie', itemId: 'm', fields: {} }), null);
});

for (const [name, make] of [['memory', () => memoryStrikes()], ['file', () => open(tempFile())]] as [string, () => StrikeStore][]) {
  test(`${name}: two crashes in a row park the job; a finish in between resets`, () => {
    const s = make();
    s.started('vod:a'); assert.equal(s.crashed('vod:a'), 1); assert.equal(s.isParked('vod:a'), false);
    s.started('vod:a'); s.finished('vod:a');
    s.started('vod:a'); assert.equal(s.crashed('vod:a'), 1);
    s.started('vod:a'); assert.equal(s.crashed('vod:a'), STRIKES_TO_PARK);
    assert.equal(s.isParked('vod:a'), true);
    s.unpark('vod:a'); assert.equal(s.isParked('vod:a'), false);
    s.close();
  });

  test(`${name}: listParked names only parked jobs`, () => {
    const s = make();
    s.started('vod:a'); s.crashed('vod:a'); s.started('vod:a'); s.crashed('vod:a');   // parked
    s.started('channels:a'); s.crashed('channels:a');                                // one strike: not parked
    assert.deepEqual(s.listParked(), ['vod:a']);
    s.unpark('vod:a');
    assert.deepEqual(s.listParked(), []);
    s.close();
  });

  test(`${name}: abandon clears the running mark without a strike`, () => {
    const s = make();
    s.started('vod:a'); s.abandon('vod:a');
    assert.deepEqual(s.recoverInterrupted(), []);
    assert.equal(s.isParked('vod:a'), false);
    s.close();
  });
}

test('a job running when the process died gets a strike on the next start', () => {
  const path = tempFile();
  let s = open(path); s.started('vod:a'); s.close();
  s = open(path); assert.deepEqual(s.recoverInterrupted(), ['vod:a']); assert.equal(s.isParked('vod:a'), false); s.started('vod:a'); s.close();
  s = open(path); assert.deepEqual(s.recoverInterrupted(), ['vod:a']); assert.equal(s.isParked('vod:a'), true);
  assert.deepEqual(s.recoverInterrupted(), []);
  s.close();
});

test('an app version change clears every strike', () => {
  const path = tempFile();
  let s = open(path, '1.0.0'); s.started('vod:a'); s.crashed('vod:a'); s.started('vod:a'); s.crashed('vod:a');
  assert.equal(s.isParked('vod:a'), true); s.close();
  s = open(path, '1.0.1'); assert.equal(s.isParked('vod:a'), false); assert.deepEqual(s.recoverInterrupted(), []); s.close();
});

test('a corrupt file is recreated', () => {
  const path = tempFile(); writeFileSync(path, 'not a database');
  const log: string[] = [];
  const s = open(path, '1.0.0', log);
  s.started('vod:a'); assert.equal(s.crashed('vod:a'), 1);
  assert.ok(log.some((m) => m.includes('job state file')), log.join('\n'));
  s.close();
});

test('a store that cannot open at all falls back to memory and never throws', () => {
  // The parent "directory" is a regular file, so no SQLite file can ever be created there.
  const dir = tempDir(); writeFileSync(join(dir, 'f'), 'x');
  const log: string[] = [];
  const s = openStrikeStore(nodePlatform(), join(dir, 'f', 'job-state.sqlite'), '1.0.0', (m) => log.push(m));
  assert.doesNotThrow(() => { s.started('vod:a'); s.crashed('vod:a'); s.isParked('vod:a'); s.recoverInterrupted(); s.close(); });
  assert.ok(log.length > 0);
});
