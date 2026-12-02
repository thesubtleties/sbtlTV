import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DataSettings, Source } from '@sbtltv/core';
import { openDatabase, readTmdbMoves, recordTmdbMoves } from '@sbtltv/data';
import { nodePlatform } from '@sbtltv/data/node';
import { createCoordinator, SYNC_IDLE_MS, type SyncLink, type Timers } from './coordinator';
import type { FromData, FromSync, ToData, ToSync } from './protocol';

// Timers the test drives: tick(ms) advances the clock and runs what is due (including 0 ms timers added meanwhile).
class FakeTimers implements Timers {
  now = 0; private next = 1; private items = new Map<number, { at: number; f: () => void; every?: number }>();
  setTimeout(f: () => void, ms: number) { const id = this.next++; this.items.set(id, { at: this.now + ms, f }); return id; }
  clearTimeout(h: unknown) { this.items.delete(h as number); }
  setInterval(f: () => void, ms: number) { const id = this.next++; this.items.set(id, { at: this.now + ms, f, every: ms }); return id; }
  clearInterval(h: unknown) { this.items.delete(h as number); }
  tick(ms: number) {
    const end = this.now + ms;
    for (;;) {
      const due = [...this.items.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      const [id, t] = due; this.now = Math.max(this.now, t.at);
      if (t.every) t.at += t.every; else this.items.delete(id);
      t.f();
    }
    this.now = end;
  }
  get pending() { return this.items.size; }
}

const settings: DataSettings = { epgRefreshHours: 6, vodRefreshHours: 24, allowLanSources: false, debugLoggingEnabled: false };
const source = (enabled = false): Source => ({ id: 'src-1', name: 'Test', type: 'xtream', url: 'http://provider.example', username: 'u', password: 'p', enabled });

let dirs: string[] = [];
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });

function setup(opts: { enabled?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sbtl-coord-')); dirs.push(root);
  const dataDir = join(root, 'docs'); const cacheDir = join(root, 'cache'); mkdirSync(dataDir); mkdirSync(cacheDir);
  const timers = new FakeTimers();
  const out: FromData[] = []; const links: { posts: ToSync[]; terminated: boolean; send(m: FromSync): void; exit(why: string): void }[] = [];
  const applied: DataSettings[] = [];
  const c = createCoordinator({
    platform: nodePlatform(), dataDir, cacheDir, timers, tmdbMoves: 'ack-all', mkdirs: (p) => mkdirSync(p, { recursive: true }),
    post: (m) => out.push(m), applySettings: (s) => applied.push(s),
    startSync: (onMessage, onExit): SyncLink => {
      const l = { posts: [] as ToSync[], terminated: false, send: onMessage, exit: onExit };
      links.push(l);
      return { post: (m) => l.posts.push(m), terminate: () => { l.terminated = true; } };
    },
  });
  let id = 1;
  const req = (r: Record<string, unknown>) => { const rid = id++; c.handle({ t: 'req', req: { id: rid, ...r } } as ToData); return out.find((m) => m.t === 'reply' && m.reply.id === rid) as Extract<FromData, { t: 'reply' }> | undefined; };
  const init = (sources: Source[] = [source(opts.enabled)]) => c.handle({ t: 'ctl', msg: { type: 'init', sources, settings, appVersion: '0.0.1' } });
  // Real async work (the quick lane's runJob) needs the event loop as well as the fake clock.
  const settle = async () => { for (let i = 0; i < 20; i++) { timers.tick(0); await new Promise((r) => setImmediate(r)); } };
  return { c, out, links, applied, timers, dataDir, cacheDir, req, init, settle };
}
const jobsOf = (posts: ToSync[]) => posts.filter((p) => p.type === 'job').map((p) => (p as { job: { kind: string } }).job.kind);

describe('coordinator', () => {
  it('a request before init is answered "still starting", not dropped', () => {
    const s = setup();
    expect(s.req({ type: 'syncStatus' })?.reply).toEqual({ id: 1, ok: false, error: 'data worker is still starting' });
  });

  it('init clears the temp folder and a half-unpacked titles file, opens the data file, says ready, applies settings', () => {
    const s = setup();
    mkdirSync(join(s.cacheDir, 'sbtl-tmp')); writeFileSync(join(s.cacheDir, 'sbtl-tmp', 'epg-xml-1.tmp'), 'x');
    writeFileSync(join(s.dataDir, 'tmdb-titles.sqlite.part'), 'x');
    s.init();
    expect(existsSync(join(s.cacheDir, 'sbtl-tmp', 'epg-xml-1.tmp'))).toBe(false);
    expect(existsSync(join(s.cacheDir, 'sbtl-tmp'))).toBe(true);
    expect(existsSync(join(s.dataDir, 'tmdb-titles.sqlite.part'))).toBe(false);
    expect(existsSync(join(s.dataDir, 'sbtltv-data.sqlite'))).toBe(true);
    expect(s.out).toContainEqual({ t: 'ctl', reply: { type: 'ready' } });
    expect(s.out).toContainEqual({ t: 'event', ev: { kind: 'ready' } });
    expect(s.applied).toEqual([settings]);
  });

  it('after init a read is answered from the data file', () => {
    const s = setup(); s.init();
    expect(s.req({ type: 'channelCount', sourceIds: ['src-1'] })?.reply).toEqual({ id: 1, ok: true, data: 0 });
  });

  it('a bulk job starts one sync worker, inits it, and posts the job only once it is ready', () => {
    const s = setup(); s.init();
    expect(s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' })?.reply).toMatchObject({ ok: true });
    expect(s.links).toHaveLength(1);
    const init = s.links[0].posts[0] as Extract<ToSync, { type: 'init' }>;
    expect(init).toMatchObject({ type: 'init', dbPath: join(s.dataDir, 'sbtltv-data.sqlite'), tmdbPath: join(s.dataDir, 'tmdb-titles.sqlite'),
      tempDir: join(s.cacheDir, 'sbtl-tmp'), stagingDir: s.dataDir, settings });
    expect(init.sources.map((x) => x.id)).toEqual(['src-1']);
    expect(jobsOf(s.links[0].posts)).toEqual([]);
    s.links[0].send({ type: 'ready' });
    expect(jobsOf(s.links[0].posts)).toEqual(['channels']);
  });

  it('two bulk jobs run in order on one sync worker; the idle close waits for the last', () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' }); s.req({ type: 'syncNow', sourceId: 'src-1', what: 'vod' });
    s.links[0].send({ type: 'ready' });
    expect(jobsOf(s.links[0].posts)).toEqual(['channels']);
    s.links[0].send({ type: 'job-finished' });
    expect(jobsOf(s.links[0].posts)).toEqual(['channels', 'vod']);
    s.timers.tick(SYNC_IDLE_MS + 5000);
    expect(s.links[0].posts.some((p) => p.type === 'shutdown')).toBe(false);   // vod still running
    s.links[0].send({ type: 'job-finished' });
    expect(s.links).toHaveLength(1);
  });

  it('after the idle time the sync worker is asked to shut down, then terminated; that is not a failure', () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
    s.links[0].send({ type: 'ready' }); s.links[0].send({ type: 'job-finished' });
    s.timers.tick(SYNC_IDLE_MS - 1);
    expect(s.links[0].posts.some((p) => p.type === 'shutdown')).toBe(false);
    s.timers.tick(1);
    expect(s.links[0].posts.at(-1)).toEqual({ type: 'shutdown' });
    s.timers.tick(2000);
    expect(s.links[0].terminated).toBe(true);
    s.links[0].exit('terminated');
    expect(s.out.some((m) => m.t === 'event' && m.ev.kind === 'sync' && m.ev.progress.state === 'failed')).toBe(false);
  });

  it('a bulk job queued while the old sync worker closes starts a new one and runs there', () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
    s.links[0].send({ type: 'ready' }); s.links[0].send({ type: 'job-finished' });
    s.timers.tick(SYNC_IDLE_MS);
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'vod' });
    expect(s.links).toHaveLength(2);
    s.links[0].exit('closed');   // the old one going away doesn't touch the new lane
    s.links[1].send({ type: 'ready' });
    expect(jobsOf(s.links[1].posts)).toEqual(['vod']);
  });

  it('a sync worker dying mid-job fails that stage and is not restarted until the next bulk job', () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
    s.links[0].send({ type: 'ready' });
    s.links[0].exit('crashed');
    expect(s.out).toContainEqual(expect.objectContaining({ t: 'event', ev: expect.objectContaining({ kind: 'sync', progress: expect.objectContaining({ sourceId: 'src-1', stage: 'channels', state: 'failed' }) }) }));
    s.timers.tick(60_000);
    expect(s.links).toHaveLength(1);
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'vod' });
    expect(s.links).toHaveLength(2);
    s.links[1].send({ type: 'ready' });
    expect(jobsOf(s.links[1].posts)).toEqual(['channels']);   // the failed job runs first on the new worker
    s.links[1].send({ type: 'job-finished' });
    expect(jobsOf(s.links[1].posts)).toEqual(['channels', 'vod']);
  });

  it('progress, changed tables, logs and resets from the sync worker reach the UI', () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
    const progress = { sourceId: 'src-1', stage: 'channels' as const, state: 'started' as const };
    s.links[0].send({ type: 'progress', progress });
    s.links[0].send({ type: 'changed', tables: ['channels', 'categories'], sourceId: 'src-1' });
    s.links[0].send({ type: 'log', category: 'sync', message: 'hello' });
    s.links[0].send({ type: 'reset', reason: 'damaged' });
    expect(s.out).toEqual(expect.arrayContaining([
      { t: 'event', ev: { kind: 'sync', progress } }, { t: 'ctl', reply: { type: 'sync', progress } },
      { t: 'event', ev: { kind: 'changed', table: 'channels', sourceId: 'src-1' } }, { t: 'event', ev: { kind: 'changed', table: 'categories', sourceId: 'src-1' } },
      { t: 'ctl', reply: { type: 'log', category: 'sync', message: 'hello' } }, { t: 'ctl', reply: { type: 'reset', reason: 'damaged' } },
    ]));
  });

  it('quick jobs run here, never starting the sync worker; TMDB moves are confirmed by a quick job after each job', async () => {
    const s = setup(); s.init();
    const w = openDatabase(nodePlatform(), join(s.dataDir, 'sbtltv-data.sqlite'), { readOnly: false });
    recordTmdbMoves(w, [{ kind: 'movie', itemId: 'a', from: 1, to: 2 }]);
    // A quick job (episodes of a source that isn't configured: ends without any network); when it ends the
    // coordinator queues the moves confirmation, also on the quick lane.
    s.c.handle({ t: 'ctl', msg: { type: 'debug-job', job: { kind: 'episodes', sourceId: 'not-configured', seriesId: 'x' }, tag: 1 } });
    await s.settle();
    expect(s.links).toHaveLength(0);
    expect(readTmdbMoves(w)).toEqual([]);
    w.close();
  });

  it('a finished bulk job also leads to the moves confirmation on the quick lane', async () => {
    const s = setup(); s.init();
    const w = openDatabase(nodePlatform(), join(s.dataDir, 'sbtltv-data.sqlite'), { readOnly: false });
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'vod' });
    s.links[0].send({ type: 'ready' });
    recordTmdbMoves(w, [{ kind: 'series', itemId: 'b', from: 3, to: 4 }]);   // as the vod job's matching would
    s.links[0].send({ type: 'job-finished' });
    await s.settle();
    expect(readTmdbMoves(w)).toEqual([]);
    expect(s.links).toHaveLength(1);
    w.close();
  });

  it('sources control: forwarded to the sync worker; a removed source is deleted on the bulk lane', () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' }); s.links[0].send({ type: 'ready' }); s.links[0].send({ type: 'job-finished' });
    s.c.handle({ t: 'ctl', msg: { type: 'sources', sources: [] } });
    expect(s.links[0].posts).toContainEqual({ type: 'sources', sources: [] });
    expect(jobsOf(s.links[0].posts)).toEqual(['channels', 'deleteSource']);
  });

  it('settings control: forwarded to the sync worker and applied here', () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
    const next = { ...settings, allowLanSources: true };
    s.c.handle({ t: 'ctl', msg: { type: 'settings', settings: next } });
    expect(s.links[0].posts).toContainEqual({ type: 'settings', settings: next });
    expect(s.applied.at(-1)).toEqual(next);
  });

  it('an enabled source that never synced is scheduled at init', () => {
    const s = setup({ enabled: true }); s.init();
    expect(s.links).toHaveLength(1);
  });

  it('debug-job answers with its tag when that job ended; debug-counts reports row counts', async () => {
    const s = setup(); s.init();
    s.c.handle({ t: 'ctl', msg: { type: 'debug-job', job: { kind: 'channels', sourceId: 'src-1' }, tag: 7 } });
    s.links[0].send({ type: 'ready' });
    expect(s.out).not.toContainEqual({ t: 'ctl', reply: { type: 'debug-job-done', tag: 7 } });
    s.links[0].send({ type: 'job-finished' });
    expect(s.out).toContainEqual({ t: 'ctl', reply: { type: 'debug-job-done', tag: 7 } });
    s.c.handle({ t: 'ctl', msg: { type: 'debug-job', job: { kind: 'ackTmdbMoves', upTo: 0 }, tag: 8 } });
    await s.settle();
    expect(s.out).toContainEqual({ t: 'ctl', reply: { type: 'debug-job-done', tag: 8 } });
    s.c.handle({ t: 'ctl', msg: { type: 'debug-counts', tag: 9 } });
    expect(s.out).toContainEqual({ t: 'ctl', reply: { type: 'debug-counts', tag: 9, counts: { channels: 0, programmes: 0, links: 0, movies: 0, series: 0, moviesMatched: 0, seriesMatched: 0 } } });
  });

  it('a quick job that crashes is logged without the login in its error', async () => {
    const s = setup();
    const leaky = { id: 'src-1', get type(): string { throw new Error('GET http://someone:sekrit-pw@provider.example/player_api.php?username=someone&password=sekrit-pw failed'); } } as unknown as Source;
    s.init([leaky]);
    s.c.handle({ t: 'ctl', msg: { type: 'debug-job', job: { kind: 'episodes', sourceId: 'src-1', seriesId: 'x' }, tag: 1 } });
    await s.settle();
    expect(s.out).toContainEqual(expect.objectContaining({ t: 'ctl', reply: expect.objectContaining({ type: 'log', message: expect.stringContaining('Job episodes crashed') }) }));
    expect(JSON.stringify(s.out)).not.toContain('sekrit-pw');
  });

  it('shutdown stops the sync worker and the timers; later requests are told the worker stopped', () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
    s.c.handle({ t: 'ctl', msg: { type: 'shutdown' } });
    expect(s.links[0].posts.at(-1)).toEqual({ type: 'shutdown' });
    expect(s.req({ type: 'syncStatus' })?.reply).toMatchObject({ ok: false, error: 'data worker stopped' });
    s.timers.tick(10 * SYNC_IDLE_MS);
    expect(s.links).toHaveLength(1);
  });
});
