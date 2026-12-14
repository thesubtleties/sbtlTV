import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fav, open, pe, pm, wl } from './test-records';
import { openListsStore } from './store';
import { nodePlatform } from '@sbtltv/data/node';

const D = 86_400_000;

describe('local-only progress (titles without a TMDB match, never synced: owner 2026-12-11, spec 2026-12-06 s8)', () => {
  it('keeps the newest per key and stays out of Sync and the counts', () => {
    const s = open();
    s.saveLocalProgress('lm:src1:77', { pos: 40, dur: 100, done: false, at: 10, name: 'M' });
    s.saveLocalProgress('lm:src1:77', { pos: 20, dur: 100, done: false, at: 5, name: 'M' });   // older: ignored
    expect(s.localProgress('lm:src1:77')).toEqual({ pos: 40, dur: 100, done: false, at: 10, name: 'M' });
    expect(s.localProgress('lm:src1:78')).toBeNull();
    expect(s.records()).toEqual([]); expect(s.liveRecords()).toEqual([]); expect(s.counts()).toEqual({ wl: 0, pm: 0, pe: 0, fav: 0 });
  });
  it('a damaged row reads as nothing', () => {
    const db = nodePlatform().openDb(':memory:', { readOnly: false, busyTimeoutMs: 1000 }); const s = openListsStore(db);
    s.saveLocalProgress('lm:a:1', { pos: 1, dur: 2, done: false, at: 1, name: 'x' });
    db.prepare("update local_progress set value = '{bad'").run();
    expect(s.localProgress('lm:a:1')).toBeNull();
  });
});

describe('lists store', () => {
  it('stores a newer record and keeps it against an older one; an older one is still confirmed', () => {
    const s = open();
    expect(s.local(pm(9_000, 99))).toBe(true);
    expect(s.applyIncoming([pm(5_000, 1)])).toEqual([pm(5_000, 1)]);
    expect(s.entries('pm')[0].record).toEqual(pm(9_000, 99));
    expect(s.local(pm(8_000, 5))).toBe(false);
  });

  it('an older record after a newer removal stays removed (Review Focus 1)', () => {
    const s = open();
    s.applyIncoming([wl(3, true)]); s.applyIncoming([wl(2)]);
    expect(s.counts().wl).toBe(0);
    expect(s.records()).toEqual([wl(3, true)]);
  });

  it('a removal drops the local part; a later re-add starts without one', () => {
    const s = open(); s.local(wl(1)); s.setLocal('wl:movie:603', { streamId: 'x' });
    s.applyIncoming([wl(2, true)]); s.applyIncoming([wl(3)]);
    expect(s.entries('wl')[0].local).toBeNull();
  });

  it('a batch ends exactly as the same records one at a time (random sequences, local parts included)', () => {
    let seed = 7; const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n; };
    for (let round = 0; round < 200; round++) {
      const recs = Array.from({ length: 1 + rnd(12) }, () => {
        const at = 1 + rnd(6), removed = rnd(3) === 0, tmdb = 600 + rnd(3);
        return rnd(2) ? wl(at, removed, 'movie', tmdb) : pm(at, rnd(100), removed, tmdb);
      });
      const [a, b] = [open(), open()];
      for (const s of [a, b]) { s.local(wl(2, false, 'movie', 600)); s.setLocal('wl:movie:600', { streamId: 'x' }); s.local(pm(2, 5, false, 601)); s.setLocal('pm:601', { subDelay: 1 }); }
      a.applyIncoming(recs);
      for (const r of recs) b.applyIncoming([r]);
      for (const k of ['wl', 'pm'] as const) expect(a.entries(k)).toEqual(b.entries(k));
      expect(a.records().length).toBe(b.records().length);
    }
  });

  it('the local part survives a newer record for the same title', () => {
    const s = open(); s.local(pm(1, 10)); s.setLocal('pm:9', { streamId: 'x', subDelay: 2 });
    s.applyIncoming([pm(5, 20)]);
    expect(s.entries('pm')[0]).toMatchObject({ record: pm(5, 20), local: { streamId: 'x', subDelay: 2 } });
  });

  it('setLocal on a removed or missing entry does nothing', () => {
    const s = open(); s.applyIncoming([wl(2, true)]);
    s.setLocal('wl:movie:603', { streamId: 'x' }); s.setLocal('wl:movie:1', { streamId: 'y' });
    s.applyIncoming([wl(3)]);
    expect(s.entries('wl')[0].local).toBeNull();
  });

  it('settings records are not lists: refused, nothing written', () => {
    const s = open();
    // @ts-expect-error a setting is not a list record: the type refuses it, and so does the store at runtime
    expect(() => s.local({ k: 'set', key: 'theme', value: 'dark', at: 1 })).toThrow('not a list record');
    // @ts-expect-error as above, inside a batch
    expect(() => s.applyIncoming([wl(1), { k: 'set', key: 'theme', value: 'dark', at: 1 }])).toThrow('not a list record');
    expect(s.records()).toEqual([]);
  });

  it('entries are newest first; counts leave removals out; kinds stay apart', () => {
    const s = open();
    s.applyIncoming([wl(1), wl(5, false, 'movie', 604), wl(2, true, 'series', 1), pe(3, 10), fav(4)]);
    expect(s.entries('wl').map((e) => e.key)).toEqual(['wl:movie:604', 'wl:movie:603']);
    expect(s.counts()).toEqual({ wl: 2, pm: 0, pe: 1, fav: 1 });
  });

  it("Sync's snapshot has live entries only; joining forgets old removals so the group's older add comes back (owner 2026-12-09)", () => {
    const s = open();
    s.applyIncoming([wl(5, true), pm(3, 40)]);
    expect(s.liveRecords()).toEqual([pm(3, 40)]);
    expect(s.forgetRemovals()).toBe(1);
    s.applyIncoming([wl(2)]);   // the group's older add, as on a fresh desktop join
    expect(s.counts().wl).toBe(1);
  });

  it("prunes removals older than Sync's tombstone age only", () => {
    const s = open();
    s.applyIncoming([wl(1, true), wl(100 * D, true, 'movie', 604), wl(2, false, 'movie', 605)]);
    expect(s.prune(100 * D + 1)).toBe(1);
    expect(s.records().map((r) => (r as { tmdb: number }).tmdb).sort()).toEqual([604, 605]);
  });

  it('20k records apply in one transaction (Review Focus 5)', () => {
    const s = open();
    const many = Array.from({ length: 20_000 }, (_, i) => pm(1_000 + i, i, false, i + 1));
    const t = performance.now();
    s.applyIncoming(many);
    expect(s.counts().pm).toBe(20_000);
    expect(performance.now() - t).toBeLessThan(2_000);   // host bound; the stick number comes from the stick run
  });

  it('a failed write in a batch leaves nothing of it', () => {
    const s = open();
    expect(() => s.applyIncoming([wl(1), { ...wl(2), k: 'zz' } as never])).toThrow();
    expect(s.records()).toEqual([]);
  });

  it('survives reopening (it is a file)', () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'lists-')), 'lists.sqlite');
    const a = open(file); a.local(wl(1)); a.setLocal('wl:movie:603', { poster: 'p' }); a.close();
    const b = open(file);
    expect(b.entries('wl')).toEqual([{ key: 'wl:movie:603', record: wl(1), local: { poster: 'p' } }]);
  });
  it('atomically: writes inside it land together or not at all, and it can be nested', () => {
    const s = open();
    expect(() => s.atomically(() => { s.local(wl(1)); s.atomically(() => s.local(pm(1, 1))); throw new Error('x'); })).toThrow('x');
    expect(s.records()).toEqual([]);
    s.atomically(() => { s.local(wl(1)); s.local(pm(1, 1)); });
    expect(s.records()).toHaveLength(2);
  });
  it('held rows across chunk boundaries are read: 1,200 newer entries are not beaten by older ones (review)', () => {
    const s = open();
    s.applyIncoming(Array.from({ length: 1200 }, (_, i) => wl(10, false, 'movie', i + 1)));
    s.applyIncoming(Array.from({ length: 1200 }, (_, i) => wl(5, true, 'movie', i + 1)));
    expect(s.counts().wl).toBe(1200);
    expect(new Set(s.liveRecords().map((r) => r.at))).toEqual(new Set([10]));
  });

  it('a batch that fails partway leaves nothing of itself (one transaction) (review)', () => {
    const real = nodePlatform().openDb(':memory:', { readOnly: false, busyTimeoutMs: 1000 });
    let inserts = 0;
    const db = { exec: (q: string) => real.exec(q), close: () => real.close(), prepare: (q: string) => {
      const st = real.prepare(q);
      if (!q.trimStart().startsWith('insert')) return st;
      return { ...st, get: st.get.bind(st), all: st.all.bind(st), run: (...a: never[]) => { if (++inserts === 2) throw new Error('disk'); return st.run(...a); } } as typeof st;
    } } as typeof real;
    const s = openListsStore(db);
    expect(() => s.applyIncoming(Array.from({ length: 1200 }, (_, i) => wl(1, false, 'movie', i + 1)))).toThrow('disk');
    expect(s.records()).toEqual([]);
  });
  it("a damaged row is skipped by reads and replaced by the next newer record, instead of breaking every read (review)", () => {
    const db = nodePlatform().openDb(':memory:', { readOnly: false, busyTimeoutMs: 1000 });
    const s = openListsStore(db);
    s.local(wl(1, false, 'movie', 700));
    db.exec(`insert into entries (key, kind, record, at, removed, tmdb, local) values ('wl:movie:603', 'wl', '{not json', 5, 0, 603, null)`);
    expect(s.entries('wl').map((e) => e.key)).toEqual(['wl:movie:700']);
    expect(s.records()).toEqual([wl(1, false, 'movie', 700)]);
    s.applyIncoming([wl(9)]);
    expect(s.entries('wl').map((e) => e.key)).toEqual(['wl:movie:603', 'wl:movie:700']);
    expect(s.prune(Date.now())).toBe(0);
  });

  it("the write-ahead log is kept small after a big write, and the store counts the rows it changed", () => {
    const db = nodePlatform().openDb(':memory:', { readOnly: false, busyTimeoutMs: 1000 });
    const s = openListsStore(db);
    expect(Number((db.prepare('pragma journal_size_limit').get() as Record<string, unknown>).journal_size_limit)).toBe(4 * 1024 * 1024);
    const n0 = s.writeCount(); s.applyIncoming([wl(1), wl(0, true)]); expect(s.writeCount() - n0).toBe(1);
  });
});
