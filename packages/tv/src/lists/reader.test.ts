import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { nodePlatform } from '@sbtltv/data/node';
import { openListsReader } from './reader';
import { openListsStore } from './store';
import { pm, wl } from './test-records';

const db = (file: string, readOnly: boolean) => nodePlatform().openDb(file, { readOnly, busyTimeoutMs: 1000 });

describe("screens' lists reader (the worker writes)", () => {
  it("reads what the worker's connection wrote, newest first, removals left out", () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'lr-')), 'lists.sqlite');
    const w = openListsStore(db(file, false));
    w.applyIncoming([wl(1), wl(5, true, 'movie', 604), pm(3, 40)]);
    const r = openListsReader(db(file, true));
    expect(r.counts()).toEqual({ wl: 1, pm: 1, pe: 0, fav: 0 });
    expect(r.entries('pm')[0].record).toEqual(pm(3, 40));
    w.local(wl(2, false, 'movie', 605));
    expect(r.entries('wl').map((e) => e.key)).toEqual(['wl:movie:605', 'wl:movie:603']);
    expect(Object.keys(r).sort()).toEqual(['counts', 'entries', 'localProgress']);
    w.saveLocalProgress('lm:s:1', { pos: 9, dur: 99, done: false, at: 1, name: 'x' });
    expect(r.localProgress('lm:s:1')).toEqual({ pos: 9, dur: 99, done: false, at: 1, name: 'x' }); expect(r.localProgress('lm:s:2')).toBeNull();
  });

  it('before the worker made the file: empty, no error', () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'lr-')), 'lists.sqlite');
    db(file, false).close();   // an empty database, no table yet
    const r = openListsReader(db(file, true));
    expect([r.counts(), r.entries('wl')]).toEqual([{ wl: 0, pm: 0, pe: 0, fav: 0 }, []]);
  });
  it('any other read error is not hidden', () => {
    const r = openListsReader({ prepare: () => { throw new Error('disk I/O error'); } } as never);
    expect(() => r.counts()).toThrow('disk I/O error');
    expect(() => r.entries('wl')).toThrow('disk I/O error');
  });
});
