import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';
import { nodePlatform } from '../src/node/index.js';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { jobFromKey, jobKey, memoryStrikes, noStrikes, openStrikeStore, STRIKES_TO_PARK, type StrikeStore } from '../src/job-strikes.js';

const dirs: string[] = [];
function tempDir(): string { const d = mkdtempSync(join(tmpdir(), 'strikes-')); dirs.push(d); return d; }
function tempFile(): string { return join(tempDir(), 'job-state.sqlite'); }
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const open = (path: string, version = '1.0.0', log: string[] = []) => openStrikeStore(nodePlatform(), path, version, (m) => log.push(m));

test('job keys use ids only; jobs that carry data have no key', () => {
  assert.equal(jobKey({ kind: 'channels', sourceId: 's1' }), 'channels:s1');
  assert.equal(jobKey({ kind: 'vod', sourceId: 's1' }), 'vod:s1');
  assert.equal(jobKey({ kind: 'rematch', sourceId: 's1' }), 'rematch:s1');
  assert.equal(jobKey({ kind: 'deleteSource', sourceId: 's1' }), null);   // cleanup is tiny and must never be parked
  assert.equal(jobKey({ kind: 'episodes', sourceId: 's1', seriesId: 's1_9' }), 'episodes:s1_9');
  assert.equal(jobKey({ kind: 'episodes', sourceId: 's1', seriesId: 's1_9', prefetch: true }), 'episodes:s1_9');
  assert.equal(jobKey({ kind: 'clearAll' }), null);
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

test('a key turns back into the job it came from', () => {
  for (const job of [{ kind: 'channels', sourceId: 's1' }, { kind: 'vod', sourceId: 's1' }, { kind: 'rematch', sourceId: 's1' }] as const) {
    assert.deepEqual(jobFromKey(jobKey(job)!), job);
  }
  assert.deepEqual(jobFromKey('episodes:s1_9'), { kind: 'episodes', sourceId: 's1', seriesId: 's1_9' });
  assert.equal(jobFromKey('nonsense'), null);
  assert.equal(jobFromKey('deleteSource:s1'), null);
});

test('noStrikes never parks', () => {
  assert.equal(noStrikes.crashed('vod:a'), 0);
  assert.equal(noStrikes.isParked('vod:a'), false);
});

for (const [name, make] of [['memory', () => memoryStrikes()], ['file', () => open(tempFile())]] as [string, () => StrikeStore][]) {
  test(`${name}: a crash clears the running mark (no second strike at the next start)`, () => {
    const s = make();
    s.started('vod:a'); s.crashed('vod:a');
    assert.deepEqual(s.recoverInterrupted(), []);
    assert.equal(s.isParked('vod:a'), false);
    s.close();
  });

  test(`${name}: clearSource forgets a deleted source's jobs, episodes included`, () => {
    const s = make();
    for (const k of ['vod:s1', 'channels:s1', 'episodes:s1_7', 'vod:s10', 'episodes:s10_7']) { s.started(k); s.crashed(k); s.started(k); s.crashed(k); }
    s.clearSource('s1');
    assert.deepEqual(s.listParked(), ['episodes:s10_7', 'vod:s10']);
    s.close();
  });
}

test('a process crash with two jobs running strikes neither (the culprit is unknown)', () => {
  const path = tempFile();
  let s = open(path); s.started('vod:a'); s.started('episodes:a_1'); s.close();
  s = open(path);
  assert.deepEqual(s.recoverInterrupted(), []);
  assert.equal(s.isParked('vod:a'), false);
  s.started('vod:a'); s.close();
  s = open(path); assert.deepEqual(s.recoverInterrupted(), ['vod:a']); s.close();   // alone: struck once
  s = open(path); assert.equal(s.listParked().length, 0); s.close();
});

test('a recreated corrupt file really persists strikes (not just the memory fallback)', () => {
  const path = tempFile(); writeFileSync(path, 'not a database'); writeFileSync(`${path}-journal`, 'stale journal');
  let s = open(path); s.started('vod:a'); s.crashed('vod:a'); s.close();
  s = open(path); s.started('vod:a'); assert.equal(s.crashed('vod:a'), STRIKES_TO_PARK); s.close();
  assert.equal(existsSync(`${path}-journal`), false);
});

test('the strike file uses WAL (no fsync per strike write on the data process thread)', () => {
  const path = tempFile(); const s = open(path); s.started('vod:a'); s.close();
  const db = new DatabaseSync(path); const mode = (db.prepare('pragma journal_mode').get() as { journal_mode: string }).journal_mode; db.close();
  assert.equal(mode, 'wal');
});
