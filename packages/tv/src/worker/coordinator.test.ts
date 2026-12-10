import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DataSettings, Source } from '@sbtltv/core';
import { openDatabase, readTmdbMoves, recordTmdbMoves } from '@sbtltv/data';
import { nodePlatform } from '@sbtltv/data/node';
import { createCoordinator, SCHEDULER_INTERVAL_MS, SYNC_IDLE_MS, type SyncLink, type Timers } from './coordinator';
import type { LaneName } from '@sbtltv/data';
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
  // Device sleep: the wall clock jumps, timers (monotonic on Android) don't move closer to firing.
  suspend(ms: number) { this.now += ms; for (const t of this.items.values()) t.at += ms; }
}

const settings: DataSettings = { epgRefreshHours: 6, vodRefreshHours: 24, allowLanSources: false, debugLoggingEnabled: false };
const source = (enabled = false): Source => ({ id: 'src-1', name: 'Test', type: 'xtream', url: 'http://provider.example', username: 'u', password: 'p', enabled });

let dirs: string[] = [];
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });

type FakeLink = { lane: LaneName; posts: ToSync[]; terminated: boolean; send(m: FromSync): void; exit(why: string): void };

function setup(opts: { enabled?: boolean; dataDirIsFile?: boolean; root?: string; tmdbMoves?: 'ack-all' | 'ui' } = {}) {
  // root: reuse an earlier setup's folders (the app started again after dying).
  const root = opts.root ?? mkdtempSync(join(tmpdir(), 'sbtl-coord-')); if (!opts.root) dirs.push(root);
  const dataDir = join(root, 'docs'); const cacheDir = join(root, 'cache'); mkdirSync(cacheDir, { recursive: true });
  if (opts.dataDirIsFile) writeFileSync(dataDir, 'not a folder'); else mkdirSync(dataDir, { recursive: true });
  const timers = new FakeTimers();
  const out: FromData[] = []; const links: FakeLink[] = [];
  const applied: DataSettings[] = [];
  const c = createCoordinator({
    platform: nodePlatform(), dataDir, cacheDir, timers, now: () => timers.now, tmdbMoves: opts.tmdbMoves ?? 'ack-all', mkdirs: (p) => mkdirSync(p, { recursive: true }),
    post: (m) => out.push(m), applySettings: (s) => applied.push(s),
    startWorker: (lane, onMessage, onExit): SyncLink => {
      const l: FakeLink = { lane, posts: [], terminated: false, send: onMessage, exit: onExit };
      links.push(l);
      return { post: (m) => l.posts.push(m), terminate: () => { l.terminated = true; } };
    },
  });
  let id = 1;
  const req = (r: Record<string, unknown>) => { const rid = id++; c.handle({ t: 'req', req: { id: rid, ...r } } as ToData); return out.find((m) => m.t === 'reply' && m.reply.id === rid) as Extract<FromData, { t: 'reply' }> | undefined; };
  const init = (sources: Source[] = [source(opts.enabled)]) => c.handle({ t: 'ctl', msg: { type: 'init', sources, settings, appVersion: '0.0.1' } });
  const of = (lane: LaneName) => links.filter((l) => l.lane === lane);
  return { c, out, links, of, applied, timers, root, dataDir, cacheDir, req, init };
}
const jobsOf = (posts: ToSync[]) => posts.filter((p) => p.type === 'job').map((p) => (p as { job: { kind: string } }).job.kind);
const failedStage = (out: FromData[]) => out.some((m) => m.t === 'event' && m.ev.kind === 'sync' && m.ev.progress.state === 'failed');

describe('coordinator', () => {
  it('a request before init is answered "still starting", not dropped', () => {
    const s = setup();
    expect(s.req({ type: 'syncStatus' })?.reply).toEqual({ id: 1, ok: false, error: 'data worker is still starting' });
  });

  it('init clears the temp folder and a half-unpacked titles file, opens the data file, says ready, applies settings; no worker yet', () => {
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
    expect(s.links).toHaveLength(0);
  });

  it('a start that fails is reported as fatal, and requests are told so (never stuck "starting")', () => {
    const s = setup({ dataDirIsFile: true });
    s.init();
    expect(s.out).toContainEqual(expect.objectContaining({ t: 'ctl', reply: expect.objectContaining({ type: 'fatal' }) }));
    expect(s.req({ type: 'syncStatus' })?.reply).toMatchObject({ ok: false, error: 'data worker could not start' });
  });

  it('after init a read is answered from the data file', () => {
    const s = setup(); s.init();
    expect(s.req({ type: 'channelCount', sourceIds: ['src-1'] })?.reply).toEqual({ id: 1, ok: true, data: 0 });
  });

  it('a bulk job starts one sync worker, inits it, and posts the job only once it is ready', () => {
    const s = setup(); s.init();
    expect(s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' })?.reply).toMatchObject({ ok: true });
    expect(s.links.map((l) => l.lane)).toEqual(['sync']);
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
    expect(s.of('sync')).toHaveLength(1);
  });

  it('after the idle time a worker is asked to shut down, then terminated; that is not a failure, and its late messages are ignored', () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
    s.links[0].send({ type: 'ready' }); s.links[0].send({ type: 'job-finished' });
    s.timers.tick(SYNC_IDLE_MS - 1);
    expect(s.links[0].posts.some((p) => p.type === 'shutdown')).toBe(false);
    s.timers.tick(1);
    expect(s.links[0].posts.at(-1)).toEqual({ type: 'shutdown' });
    s.timers.tick(2000);
    expect(s.links[0].terminated).toBe(true);
    // A late message from the closed worker must not touch the lane: the next bulk job waits for a NEW worker.
    s.links[0].send({ type: 'ready' }); s.links[0].exit('terminated');
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'vod' });
    expect(jobsOf(s.links[0].posts)).toEqual(['channels']);
    expect(s.of('sync')).toHaveLength(2);
    expect(failedStage(s.out)).toBe(false);
  });

  it('a bulk job queued while the old sync worker closes starts a new one and runs there', () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
    s.links[0].send({ type: 'ready' }); s.links[0].send({ type: 'job-finished' });
    s.timers.tick(SYNC_IDLE_MS);
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'vod' });
    expect(s.of('sync')).toHaveLength(2);
    s.links[0].exit('closed');
    s.links[1].send({ type: 'ready' });
    expect(jobsOf(s.links[1].posts)).toEqual(['vod']);
  });

  it('a sync worker dying mid-job fails that stage; its job runs on a new worker at the next scheduler tick', () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
    s.links[0].send({ type: 'ready' });
    s.links[0].exit('crashed');
    expect(s.out).toContainEqual(expect.objectContaining({ t: 'event', ev: expect.objectContaining({ kind: 'sync', progress: expect.objectContaining({ sourceId: 'src-1', stage: 'channels', state: 'failed' }) }) }));
    expect(s.of('sync')).toHaveLength(1);
    s.timers.tick(SCHEDULER_INTERVAL_MS);
    expect(s.of('sync')).toHaveLength(2);
    s.links[1].send({ type: 'ready' });
    expect(jobsOf(s.links[1].posts)).toEqual(['channels']);
  });

  it("a worker's fatal error fails its job and drops that worker; a new one comes after the backoff", () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
    s.links[0].send({ type: 'ready' });
    s.links[0].send({ type: 'fatal', error: 'could not open' });
    expect(s.links[0].terminated).toBe(true);
    expect(failedStage(s.out)).toBe(true);
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'vod' });
    expect(s.of('sync')).toHaveLength(1);
    s.timers.tick(1000);
    expect(s.of('sync')).toHaveLength(2);
  });

  it('progress, changed tables, logs and resets from a worker reach the UI; forwarded text is cleaned of logins', () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
    const progress = { sourceId: 'src-1', stage: 'channels' as const, state: 'started' as const };
    s.links[0].send({ type: 'progress', progress });
    s.links[0].send({ type: 'changed', tables: ['channels', 'categories'], sourceId: 'src-1' });
    s.links[0].send({ type: 'log', category: 'sync', message: 'hello' });
    s.links[0].send({ type: 'reset', reason: 'damaged' });
    s.links[0].send({ type: 'log', category: 'sync', message: 'GET http://someone:sekrit-pw@provider.example/x?username=someone&password=sekrit-pw' });
    expect(s.out).toEqual(expect.arrayContaining([
      { t: 'event', ev: { kind: 'sync', progress } }, { t: 'ctl', reply: { type: 'sync', progress } },
      { t: 'event', ev: { kind: 'changed', table: 'channels', sourceId: 'src-1' } }, { t: 'event', ev: { kind: 'changed', table: 'categories', sourceId: 'src-1' } },
      { t: 'ctl', reply: { type: 'log', category: 'sync', message: 'hello' } }, { t: 'ctl', reply: { type: 'reset', reason: 'damaged' } },
    ]));
    expect(JSON.stringify(s.out)).not.toContain('sekrit-pw');
  });

  it('a quick job starts its own quick worker (never the sync worker) and runs beside a running bulk job', () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'vod' });
    s.of('sync')[0].send({ type: 'ready' });
    s.req({ type: 'syncEpisodes', seriesId: '42' });
    expect(s.links.map((l) => l.lane)).toEqual(['sync', 'quick']);
    s.of('quick')[0].send({ type: 'ready' });
    expect(jobsOf(s.of('quick')[0].posts)).toEqual(['episodes']);   // not held behind the vod job
    expect(jobsOf(s.of('sync')[0].posts)).toEqual(['vod']);
  });

  it("policy 'ui': after a job, recorded TMDB moves are left for the UI (no ack job)", () => {
    const s = setup({ tmdbMoves: 'ui' }); s.init();
    const w = openDatabase(nodePlatform(), join(s.dataDir, 'sbtltv-data.sqlite'), { readOnly: false });
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'vod' });
    s.of('sync')[0].send({ type: 'ready' });
    recordTmdbMoves(w, [{ kind: 'series', itemId: 'b', from: 3, to: 4 }]);
    s.of('sync')[0].send({ type: 'job-finished' });
    expect(s.of('quick')).toEqual([]);
    w.close();
  });

  it('after a job finishes, recorded TMDB moves are confirmed by a quick job', () => {
    const s = setup(); s.init();
    const w = openDatabase(nodePlatform(), join(s.dataDir, 'sbtltv-data.sqlite'), { readOnly: false });
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'vod' });
    s.of('sync')[0].send({ type: 'ready' });
    recordTmdbMoves(w, [{ kind: 'series', itemId: 'b', from: 3, to: 4 }]);   // as the vod job's matching would
    s.of('sync')[0].send({ type: 'job-finished' });
    s.of('quick')[0].send({ type: 'ready' });
    const ack = s.of('quick')[0].posts.find((p) => p.type === 'job') as { job: { kind: string; upTo: number } };
    expect(ack.job).toEqual({ kind: 'ackTmdbMoves', upTo: 1 });
    s.of('quick')[0].send({ type: 'job-finished' });   // the ack itself leads to no further ack
    expect(jobsOf(s.of('quick')[0].posts)).toEqual(['ackTmdbMoves']);
    expect(readTmdbMoves(w)).toHaveLength(1);   // the quick worker writes it, not the coordinator
    w.close();
  });

  it('sources and settings go to every live worker; a removed source is deleted on the bulk lane', () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' }); s.req({ type: 'syncEpisodes', seriesId: '42' });
    for (const l of s.links) l.send({ type: 'ready' });
    s.of('sync')[0].send({ type: 'job-finished' });
    const next = { ...settings, allowLanSources: true };
    s.c.handle({ t: 'ctl', msg: { type: 'settings', settings: next } });
    s.c.handle({ t: 'ctl', msg: { type: 'sources', sources: [] } });
    for (const l of s.links) { expect(l.posts).toContainEqual({ type: 'settings', settings: next }); expect(l.posts).toContainEqual({ type: 'sources', sources: [] }); }
    expect(s.applied.at(-1)).toEqual(next);
    expect(jobsOf(s.of('sync')[0].posts)).toEqual(['channels', 'deleteSource']);
  });

  it('an enabled source that never synced is scheduled at init', () => {
    const s = setup({ enabled: true }); s.init();
    expect(s.of('sync')).toHaveLength(1);
  });

  it('debug-job answers with its tag when that job ended, also when it joined an equal job already queued', () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });   // e.g. queued by the scheduler
    s.c.handle({ t: 'ctl', msg: { type: 'debug-job', job: { kind: 'channels', sourceId: 'src-1' }, tag: 7 } });
    s.links[0].send({ type: 'ready' });
    expect(s.out).not.toContainEqual({ t: 'ctl', reply: { type: 'debug-job-done', tag: 7 } });
    s.links[0].send({ type: 'job-finished' });
    expect(s.out).toContainEqual({ t: 'ctl', reply: { type: 'debug-job-done', tag: 7 } });
    s.c.handle({ t: 'ctl', msg: { type: 'debug-job', job: { kind: 'episodes', sourceId: 'src-1', seriesId: 'x' }, tag: 8 } });
    s.of('quick')[0].send({ type: 'ready' }); s.of('quick')[0].send({ type: 'job-finished' });
    expect(s.out).toContainEqual({ t: 'ctl', reply: { type: 'debug-job-done', tag: 8 } });
  });

  it('debug-counts reports row counts', () => {
    const s = setup(); s.init();
    s.c.handle({ t: 'ctl', msg: { type: 'debug-counts', tag: 9 } });
    expect(s.out).toContainEqual({ t: 'ctl', reply: { type: 'debug-counts', tag: 9, counts: { channels: 0, programmes: 0, links: 0, movies: 0, series: 0, moviesMatched: 0, seriesMatched: 0 } } });
  });

  it('debug-search-profile times the guide search parts on the read connection (stick profiling)', () => {
    const s = setup(); s.init();
    s.c.handle({ t: 'ctl', msg: { type: 'debug-search-profile', tag: 4, request: { query: 'news', sourceIds: [], nowMs: Date.now(), hideAdult: true } } });
    const reply = s.out.map((o) => ('reply' in o ? o.reply : null)).find((r) => r !== null && 'type' in r && r.type === 'debug-search-profile');
    if (!reply || !('type' in reply) || reply.type !== 'debug-search-profile' || !reply.profile) throw new Error(`no profile: ${JSON.stringify(reply)}`);
    expect(reply.profile.runs).toHaveLength(3);
    expect(reply.profile.runs[0].parts.map((p) => p.name)).toEqual([
      'adult categories', 'channels: match folded names (SQL)', 'channels: sort matches (JS)',
      'programmes: on now (FTS)', 'programmes: later, title (FTS)', 'programmes: later, mentions (FTS)', 'programmes: group airings (JS)',
    ]);
  });

  it('debug-status says which job workers are up and whether the app is in the background (stick idle windows)', () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
    s.of('sync')[0].send({ type: 'ready' });
    s.c.handle({ t: 'ctl', msg: { type: 'debug-status', tag: 1 } });
    expect(s.out).toContainEqual({ t: 'ctl', reply: { type: 'debug-status', tag: 1, workers: { sync: true, quick: false }, background: false } });
    s.c.handle({ t: 'ctl', msg: { type: 'lifecycle', state: 'background' } });
    s.c.handle({ t: 'ctl', msg: { type: 'debug-status', tag: 2 } });
    expect(s.out).toContainEqual(expect.objectContaining({ reply: expect.objectContaining({ tag: 2, background: true }) }));
  });

  it('shutdown stops every worker and the timers; later requests are told the worker stopped', () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' }); s.req({ type: 'syncEpisodes', seriesId: '42' });
    s.c.handle({ t: 'ctl', msg: { type: 'shutdown' } });
    for (const l of s.links) expect(l.posts.at(-1)).toEqual({ type: 'shutdown' });
    expect(s.req({ type: 'syncStatus' })?.reply).toMatchObject({ ok: false, error: 'data worker stopped' });
    s.timers.tick(10 * SCHEDULER_INTERVAL_MS);
    expect(s.links).toHaveLength(2);
  });

  describe('two strikes', () => {
    const parkedEvents = (out: FromData[]) => out.filter((m) => m.t === 'event' && m.ev.kind === 'sync' && m.ev.progress.parked);
    // A worker death with the job in flight: the job comes back first on the lane's next worker.
    const crashRunning = (s: ReturnType<typeof setup>) => { const l = s.of('sync').at(-1)!; l.send({ type: 'ready' }); l.exit('crashed'); };

    it('a job that takes its worker down twice in a row is parked and reported, not run again', () => {
      const s = setup(); s.init();
      s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
      crashRunning(s);
      s.timers.tick(SCHEDULER_INTERVAL_MS);   // the lane gets a new worker, the job first
      crashRunning(s);
      expect(parkedEvents(s.out)).toHaveLength(1);
      expect(parkedEvents(s.out)[0]).toMatchObject({ ev: { progress: { sourceId: 'src-1', stage: 'channels', state: 'failed', parked: true } } });
      const workers = s.of('sync').length;
      s.timers.tick(10 * SCHEDULER_INTERVAL_MS);
      expect(s.of('sync')).toHaveLength(workers);   // nothing left to run: no new worker, the job is not retried
    });

    it('the whole app dying mid-job counts too (the next start finds it marked running); the parked job is reported at start', () => {
      const a = setup(); a.init();
      a.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
      a.of('sync')[0].send({ type: 'ready' });   // running; then the app dies (no shutdown, no exit)
      const b = setup({ root: a.root }); b.init();
      b.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
      b.of('sync')[0].send({ type: 'ready' });   // dies again
      const c = setup({ root: a.root }); c.init();
      expect(parkedEvents(c.out)).toHaveLength(1);
      expect(c.out).toContainEqual(expect.objectContaining({ t: 'ctl', reply: expect.objectContaining({ type: 'log', message: expect.stringContaining('parked') }) }));
    });

    it('a manual sync unparks; editing the source forgets its strikes', () => {
      const s = setup(); s.init();
      s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
      crashRunning(s); s.timers.tick(SCHEDULER_INTERVAL_MS); crashRunning(s);
      expect(s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' })?.reply).toMatchObject({ ok: true });
      s.timers.tick(SCHEDULER_INTERVAL_MS);
      const l = s.of('sync').at(-1)!; l.send({ type: 'ready' });
      expect(jobsOf(l.posts)).toEqual(['channels']);
      crashRunning(s); s.timers.tick(SCHEDULER_INTERVAL_MS); crashRunning(s);   // parked again
      s.c.handle({ t: 'ctl', msg: { type: 'sources', sources: [{ ...source(), url: 'http://other.example' }] } });
      s.c.handle({ t: 'ctl', msg: { type: 'debug-job', job: { kind: 'channels', sourceId: 'src-1' }, tag: 3 } });
      s.timers.tick(SCHEDULER_INTERVAL_MS);
      const m = s.of('sync').at(-1)!; m.send({ type: 'ready' });
      expect(jobsOf(m.posts)).toContain('channels');
    });

    it('a normal stop is not a strike', () => {
      const a = setup(); a.init();
      a.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
      a.of('sync')[0].send({ type: 'ready' });
      a.c.handle({ t: 'ctl', msg: { type: 'shutdown' } });
      const b = setup({ root: a.root }); b.init();
      b.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
      b.of('sync')[0].send({ type: 'ready' });
      const c = setup({ root: a.root }); c.init();
      expect(parkedEvents(c.out)).toHaveLength(0);
    });
  });

  describe('restart backoff', () => {
    // A worker that dies with work left: started again after 1 s, 2 s, 4 s ... at most 30 s; ready resets it.
    const dieRunning = (s: ReturnType<typeof setup>, lane: LaneName = 'sync') => { const l = s.of(lane).at(-1)!; l.exit('crashed'); };
    it('a dead lane with work comes back after 1, 2, 4 ... s, capped at 30 s, and a ready worker resets it', () => {
      const s = setup(); s.init();
      s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });   // never ready: dies before it can run anything
      const delays: number[] = [];
      for (let i = 0; i < 7; i++) {
        const before = s.of('sync').length; dieRunning(s);
        let waited = 0; while (s.of('sync').length === before && waited < 60_000) { s.timers.tick(500); waited += 500; }
        delays.push(waited);
      }
      expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
      s.of('sync').at(-1)!.send({ type: 'ready' });
      const before = s.of('sync').length; dieRunning(s);
      s.timers.tick(999); expect(s.of('sync')).toHaveLength(before);
      s.timers.tick(1); expect(s.of('sync')).toHaveLength(before + 1);
    });
    it('a lane with nothing to do is not restarted; a new job during the backoff waits for it', () => {
      const s = setup(); s.init();
      s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
      const l = s.of('sync')[0]; l.send({ type: 'ready' }); l.send({ type: 'job-finished' });
      l.exit('crashed');   // idle, nothing queued
      s.timers.tick(60_000);
      expect(s.of('sync')).toHaveLength(1);
      s.req({ type: 'syncNow', sourceId: 'src-1', what: 'vod' });
      expect(s.of('sync')).toHaveLength(2);   // no backoff owed: started at once
      s.of('sync')[1].exit('crashed');        // dies with vod queued
      s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
      expect(s.of('sync')).toHaveLength(2);   // the new job doesn't jump the backoff
      s.timers.tick(1999); expect(s.of('sync')).toHaveLength(2);   // second death in a row: 2 s
      s.timers.tick(1);
      expect(s.of('sync')).toHaveLength(3);
    });
  });

  describe('hang watchdog', () => {
    it('a job worker with no progress for 20 minutes is stopped; that is a crash (stage failed, strike)', () => {
      const s = setup(); s.init();
      s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
      const l = s.of('sync')[0]; l.send({ type: 'ready' });
      s.timers.tick(19 * 60_000);
      expect(l.terminated).toBe(false);
      s.timers.tick(2 * 60_000);
      expect(l.terminated).toBe(true);
      expect(failedStage(s.out)).toBe(true);
    });
    it("the job's own progress and log lines keep it alive; an idle worker is never stopped by the watchdog", () => {
      const s = setup(); s.init();
      s.req({ type: 'syncNow', sourceId: 'src-1', what: 'vod' });
      const l = s.of('sync')[0]; l.send({ type: 'ready' });
      for (let i = 0; i < 8; i++) { s.timers.tick(5 * 60_000); l.send({ type: 'log', category: 'vod', message: `step ${i}` }); }   // 40 min of work
      expect(l.terminated).toBe(false);
      l.send({ type: 'job-finished' });
      s.timers.tick(SYNC_IDLE_MS - 1);
      expect(l.terminated).toBe(false);
    });
    it('the stick sleeping mid-job is not silence: the job carries on after wake', () => {
      const s = setup(); s.init();
      s.req({ type: 'syncNow', sourceId: 'src-1', what: 'vod' });
      const l = s.of('sync')[0]; l.send({ type: 'ready' });
      s.timers.tick(5 * 60_000);
      s.timers.suspend(60 * 60_000);   // an hour in standby
      s.timers.tick(2 * 60_000);
      expect(l.terminated).toBe(false);
      expect(failedStage(s.out)).toBe(false);
    });
    it('a worker that never gets ready is stopped after 20 minutes, so its lane can start again', () => {
      const s = setup(); s.init();
      s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
      s.timers.tick(21 * 60_000);
      expect(s.of('sync')[0].terminated).toBe(true);
      s.timers.tick(1000);
      expect(s.of('sync')).toHaveLength(2);
    });
  });

  describe('background', () => {
    const lifecycle = (s: ReturnType<typeof setup>, state: 'background' | 'active') => s.c.handle({ t: 'ctl', msg: { type: 'lifecycle', state } });
    const parked = (out: FromData[]) => out.filter((m) => m.t === 'event' && m.ev.kind === 'sync' && m.ev.progress.parked).length;

    it('the running job finishes and its worker closes; nothing new starts until the app is back, then it runs', () => {
      const s = setup(); s.init();
      s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' }); s.req({ type: 'syncNow', sourceId: 'src-1', what: 'vod' });
      const l = s.of('sync')[0]; l.send({ type: 'ready' });
      lifecycle(s, 'background');
      l.send({ type: 'job-finished' });
      expect(jobsOf(l.posts)).toEqual(['channels']);
      expect(l.posts.at(-1)).toEqual({ type: 'shutdown' });
      s.timers.tick(30 * 60_000);   // restart timers, scheduler ticks: still nothing starts in the background
      expect(s.of('sync')).toHaveLength(1);
      lifecycle(s, 'active');
      expect(s.of('sync')).toHaveLength(2);
      s.of('sync')[1].send({ type: 'ready' });
      expect(jobsOf(s.of('sync')[1].posts)).toEqual(['vod']);
    });

    it('Android killing the app while it is in the background is not a strike', () => {
      const a = setup(); a.init();
      a.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
      a.of('sync')[0].send({ type: 'ready' });
      lifecycle(a, 'background');
      const b = setup({ root: a.root }); b.init();
      b.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
      b.of('sync')[0].send({ type: 'ready' });
      lifecycle(b, 'background');
      const c = setup({ root: a.root }); c.init();
      expect(parked(c.out)).toBe(0);
    });

    it('after a trip to the background, a job still running is marked running again: an app death then is a strike', () => {
      const a = setup(); a.init();
      a.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
      a.of('sync')[0].send({ type: 'ready' });
      lifecycle(a, 'background'); lifecycle(a, 'active');   // then the app dies in front
      const b = setup({ root: a.root }); b.init();
      b.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
      b.of('sync')[0].send({ type: 'ready' });
      lifecycle(b, 'background'); lifecycle(b, 'active');
      const c = setup({ root: a.root }); c.init();
      expect(parked(c.out)).toBe(1);
    });

    it('the app in the background before init: due jobs wait until it is in front', () => {
      const s = setup({ enabled: true });
      lifecycle(s, 'background');
      s.init();
      expect(s.links).toHaveLength(0);
      lifecycle(s, 'active');
      expect(s.of('sync')).toHaveLength(1);
    });

    it('low memory in the background: an idle worker closes, and the end of the hold starts nothing', () => {
      const s = setup(); s.init();
      s.req({ type: 'syncEpisodes', seriesId: '42' });
      const q = s.of('quick')[0]; q.send({ type: 'ready' }); q.send({ type: 'job-finished' });
      lifecycle(s, 'background');
      s.c.handle({ t: 'ctl', msg: { type: 'trim', level: 40 } });
      expect(q.posts.at(-1)).toEqual({ type: 'shutdown' });
      s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
      s.timers.tick(2 * 60_000);
      expect(s.of('sync')).toHaveLength(0);
    });
  });

  describe('strikes go with their source', () => {
    const parkChannels = (s: ReturnType<typeof setup>) => {
      s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
      for (let i = 0; i < 2; i++) { const l = s.of('sync').at(-1)!; l.send({ type: 'ready' }); l.exit('crashed'); s.timers.tick(SCHEDULER_INTERVAL_MS); }
    };
    const reportedAfterRestart = (root: string, sources: Source[]) => {
      const n = setup({ root }); n.init(sources);
      return n.out.filter((m) => m.t === 'event' && m.ev.kind === 'sync' && m.ev.progress.parked).length;
    };
    it('removed from the sources: forgotten', () => {
      const s = setup(); s.init(); parkChannels(s);
      s.c.handle({ t: 'ctl', msg: { type: 'sources', sources: [{ ...source(), id: 'src-2' }] } });
      expect(reportedAfterRestart(s.root, [source(), { ...source(), id: 'src-2' }])).toBe(0);
    });
    it('deleted with the deleteSource control: forgotten', () => {
      const s = setup(); s.init(); parkChannels(s);
      s.c.handle({ t: 'ctl', msg: { type: 'deleteSource', sourceId: 'src-1' } });
      expect(reportedAfterRestart(s.root, [source()])).toBe(0);
    });
    it('gone while the app was closed: forgotten at the next start', () => {
      const s = setup(); s.init(); parkChannels(s);
      const n = setup({ root: s.root }); n.init([{ ...source(), id: 'src-2' }]);
      expect(reportedAfterRestart(s.root, [source(), { ...source(), id: 'src-2' }])).toBe(0);
    });
  });

  it("a low-memory close mark doesn't outlive a crash: the next worker runs its queue", () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' }); s.req({ type: 'syncNow', sourceId: 'src-1', what: 'vod' });
    s.of('sync')[0].send({ type: 'ready' });
    s.c.handle({ t: 'ctl', msg: { type: 'trim', level: 15 } });
    s.of('sync')[0].exit('crashed');
    s.timers.tick(2 * 60_000);   // hold over, backoff over
    const l = s.of('sync').at(-1)!; l.send({ type: 'ready' }); l.send({ type: 'job-finished' });
    expect(jobsOf(l.posts)).toEqual(['channels', 'vod']);
  });

  describe('low memory', () => {
    const trim = (s: ReturnType<typeof setup>) => s.c.handle({ t: 'ctl', msg: { type: 'trim', level: 15 } });
    it('a worker closes as soon as its running job ends (not after the idle minutes); queued jobs wait, no failure', () => {
      const s = setup(); s.init();
      s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' }); s.req({ type: 'syncNow', sourceId: 'src-1', what: 'vod' });
      const l = s.of('sync')[0]; l.send({ type: 'ready' });
      trim(s);
      expect(l.posts.some((p) => p.type === 'shutdown')).toBe(false);   // the running job finishes first
      l.send({ type: 'job-finished' });
      expect(l.posts.at(-1)).toEqual({ type: 'shutdown' });
      expect(jobsOf(l.posts)).toEqual(['channels']);
      expect(failedStage(s.out)).toBe(false);
      s.timers.tick(59_000); expect(s.of('sync')).toHaveLength(1);
      s.timers.tick(1_000);   // 60 s later the queued job gets a new worker
      expect(s.of('sync')).toHaveLength(2);
      s.of('sync')[1].send({ type: 'ready' });
      expect(jobsOf(s.of('sync')[1].posts)).toEqual(['vod']);
    });
    it('a job still running when the hold ends: its worker still closes when it ends, and a fresh one takes the queue', () => {
      const s = setup(); s.init();
      s.req({ type: 'syncNow', sourceId: 'src-1', what: 'vod' }); s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
      const l = s.of('sync')[0]; l.send({ type: 'ready' });
      trim(s);
      s.timers.tick(90_000); l.send({ type: 'log', category: 'vod', message: 'still going' });   // the vod job runs past the 60 s hold
      l.send({ type: 'job-finished' });
      expect(l.posts.at(-1)).toEqual({ type: 'shutdown' });
      expect(jobsOf(l.posts)).toEqual(['vod']);
      expect(s.of('sync')).toHaveLength(2);   // hold over: the queued job gets a fresh worker
      s.of('sync')[1].send({ type: 'ready' });
      expect(jobsOf(s.of('sync')[1].posts)).toEqual(['channels']);
    });
    it('an idle worker closes at once; coming back in front ends the wait early', () => {
      const s = setup(); s.init();
      s.req({ type: 'syncEpisodes', seriesId: '42' });
      const q = s.of('quick')[0]; q.send({ type: 'ready' }); q.send({ type: 'job-finished' });
      trim(s);
      expect(q.posts.at(-1)).toEqual({ type: 'shutdown' });
      s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
      expect(s.of('sync')).toHaveLength(0);   // held during the low-memory wait
      s.c.handle({ t: 'ctl', msg: { type: 'lifecycle', state: 'active' } });
      expect(s.of('sync')).toHaveLength(1);
    });
  });

  it('debug-kill kills a lane worker as a crash would (stick test): stage failed, back after the backoff', () => {
    const s = setup(); s.init();
    s.req({ type: 'syncNow', sourceId: 'src-1', what: 'channels' });
    const l = s.of('sync')[0]; l.send({ type: 'ready' });
    s.c.handle({ t: 'ctl', msg: { type: 'debug-kill', lane: 'sync' } });
    expect(l.terminated).toBe(true);
    expect(failedStage(s.out)).toBe(true);
    s.timers.tick(1000);
    expect(s.of('sync')).toHaveLength(2);
  });
});
