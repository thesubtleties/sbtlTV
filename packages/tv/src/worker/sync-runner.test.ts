import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DataSettings, Source } from '@sbtltv/core';
import { openDatabase, readTmdbMoves, recordTmdbMoves, setRedactor } from '@sbtltv/data';
import { nodePlatform } from '@sbtltv/data/node';
import { cleanErrorText } from '../../../electron/src/log-redact';
import { createSyncRunner } from './sync-runner';
import type { FromSync, SyncInit } from './protocol';

const settings: DataSettings = { epgRefreshHours: 6, vodRefreshHours: 24, allowLanSources: true, debugLoggingEnabled: false };
let dirs: string[] = [];
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });
beforeAll(() => setRedactor(cleanErrorText));

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'sbtl-sync-')); dirs.push(root);
  const dataDir = join(root, 'docs'); const tempDir = join(root, 'cache', 'sbtl-tmp'); mkdirSync(dataDir); mkdirSync(tempDir, { recursive: true });
  const dbPath = join(dataDir, 'sbtltv-data.sqlite');
  openDatabase(nodePlatform(), dbPath, { readOnly: false }).close();   // the data worker created it first
  const out: FromSync[] = []; let exited = false; const applied: DataSettings[] = [];
  const r = createSyncRunner({ platform: nodePlatform(), mkdirs: (p) => mkdirSync(p, { recursive: true }), post: (m) => out.push(m), exit: () => { exited = true; }, applySettings: (s) => applied.push(s) });
  const init = (sources: Source[] = []): SyncInit => ({ dbPath, tempDir, tmdbPath: join(dataDir, 'tmdb-titles.sqlite'), stagingDir: dataDir, settings, sources });
  const finished = () => out.filter((m) => m.type === 'job-finished').length;
  const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((res) => setTimeout(res, 10)); };
  return { r, out, init, dbPath, tempDir, finished, until, applied, get exited() { return exited; } };
}

describe('sync worker runner', () => {
  it('a job before init is logged and finished (the lane never hangs)', () => {
    const s = setup();
    s.r.handle({ type: 'job', job: { kind: 'ackTmdbMoves', upTo: 0 } });
    expect(s.out).toEqual([{ type: 'log', category: 'data', message: 'sync worker got a job before init' }, { type: 'job-finished' }]);
  });

  it('init opens the data file and says ready; settings are applied', () => {
    const s = setup();
    s.r.handle({ type: 'init', ...s.init() });
    expect(s.out).toEqual([{ type: 'ready' }]);
    expect(s.applied).toEqual([settings]);
  });

  it('a data file newer than this build is fatal, never ready', () => {
    const s = setup();
    const w = openDatabase(nodePlatform(), s.dbPath, { readOnly: false });
    w.prepare("update meta set value = '99' where key = 'schema_version'").run(); w.close();
    s.r.handle({ type: 'init', ...s.init() });
    expect(s.out.map((m) => m.type)).toEqual(['fatal']);
  });

  it('runs a job on its own writer and says when it finished', async () => {
    const s = setup();
    const w = openDatabase(nodePlatform(), s.dbPath, { readOnly: false });
    recordTmdbMoves(w, [{ kind: 'movie', itemId: 'a', from: 1, to: 2 }]);
    s.r.handle({ type: 'init', ...s.init() });
    s.r.handle({ type: 'job', job: { kind: 'ackTmdbMoves', upTo: 1 } });
    await s.until(() => s.finished() === 1);
    expect(s.finished()).toBe(1); expect(readTmdbMoves(w)).toEqual([]);
    w.close();
  });

  it('a job that throws is logged and still finished', async () => {
    const s = setup();
    const broken = { id: 'src-1', get type(): string { throw new Error('boom'); } } as unknown as Source;
    s.r.handle({ type: 'init', ...s.init([broken]) });
    s.r.handle({ type: 'job', job: { kind: 'channels', sourceId: 'src-1' } });
    await s.until(() => s.finished() === 1);
    expect(s.out).toContainEqual(expect.objectContaining({ type: 'log', message: expect.stringContaining('Job channels crashed') }));
    expect(s.finished()).toBe(1);
  });

  it('the temp folder is made again before a job if the system emptied the cache', async () => {
    const s = setup();
    s.r.handle({ type: 'init', ...s.init() });
    rmSync(s.tempDir, { recursive: true });
    s.r.handle({ type: 'job', job: { kind: 'ackTmdbMoves', upTo: 0 } });
    await s.until(() => s.finished() === 1);
    expect(existsSync(s.tempDir)).toBe(true);
  });

  it('logins never leave in log messages: a crash whose error holds one is cleaned', async () => {
    const s = setup();
    const leaky = { id: 'src-1', get type(): string { throw new Error('GET http://someone:sekrit-pw@provider.example/player_api.php?username=someone&password=sekrit-pw failed'); } } as unknown as Source;
    s.r.handle({ type: 'init', ...s.init([leaky]) });
    s.r.handle({ type: 'job', job: { kind: 'channels', sourceId: 'src-1' } });
    await s.until(() => s.finished() === 1);
    expect(s.out).toContainEqual(expect.objectContaining({ type: 'log', message: expect.stringContaining('Job channels crashed') }));
    expect(JSON.stringify(s.out)).not.toContain('sekrit-pw');
  });

  it("opening skips the file check (the data worker's first writer did it at start)", () => {
    const s = setup();
    let checks = 0;
    const base = nodePlatform();
    const counting = { ...base, openDb: (path: string, o: never) => {
      const db = base.openDb(path, o);
      return new Proxy(db as object, { get(t, k) { const v = Reflect.get(t, k); if (k === 'prepare') return (sql: string) => { if (/quick_check/.test(sql)) checks++; return (v as (q: string) => unknown).call(t, sql); }; return typeof v === 'function' ? v.bind(t) : v; } });
    } } as typeof base;
    const r = createSyncRunner({ platform: counting, mkdirs: () => {}, post: () => {}, exit: () => {}, applySettings: () => {} });
    r.handle({ type: 'init', ...s.init() });
    expect(checks).toBe(0);
    openDatabase(counting, s.dbPath, { readOnly: false }).close();   // a first writer still checks
    expect(checks).toBe(1);
  });

  it('settings messages are applied; shutdown closes the writer and exits', () => {
    const s = setup();
    s.r.handle({ type: 'init', ...s.init() });
    s.r.handle({ type: 'settings', settings: { ...settings, allowLanSources: false } });
    expect(s.applied.at(-1)?.allowLanSources).toBe(false);
    s.r.handle({ type: 'shutdown' });
    expect(s.exited).toBe(true);
  });
  it('says it is alive every 30 s while a job runs, and stops when it ends', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const s = setup();
      let release: () => void = () => {};
      const out: FromSync[] = [];
      const r = createSyncRunner({ platform: nodePlatform(), mkdirs: (p) => mkdirSync(p, { recursive: true }), post: (m) => out.push(m), exit: () => {}, applySettings: () => {},
        run: () => new Promise<void>((res) => { release = res; }) });
      r.handle({ type: 'init', ...s.init() });
      r.handle({ type: 'job', job: { kind: 'ackTmdbMoves', upTo: 0 } });
      vi.advanceTimersByTime(95_000);
      expect(out.filter((m) => m.type === 'alive')).toHaveLength(3);
      release();
      for (let i = 0; i < 50 && !out.some((m) => m.type === 'job-finished'); i++) await Promise.resolve();
      vi.advanceTimersByTime(120_000);
      expect(out.filter((m) => m.type === 'alive')).toHaveLength(3);   // none after the job ended
    } finally { vi.useRealTimers(); }
  });
});
