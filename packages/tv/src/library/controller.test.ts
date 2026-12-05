import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { createSchema, runQuery } from '@sbtltv/data';
import type { DataRequestBody } from '@sbtltv/core';
import { RetryableError } from '../client/data-client';
import { LibraryData, type LibraryView } from './controller';
import { PAGE, rowAt } from './pages';

function library(names: string[]) {
  const db = new DatabaseSync(':memory:'); createSchema(db as never);
  const ins = db.prepare(`insert into vod_movies(stream_id, source_id, name, direct_url) values (?, 's1', ?, 'u')`);
  names.forEach((n, i) => ins.run(`m${i}`, n));
  return db;
}
const settle = () => new Promise((r) => setTimeout(r, 0));
async function idle(lib: LibraryData) { for (let i = 0; i < 50; i++) await settle(); return lib.view(); }
const names = (n: number) => Array.from({ length: n }, (_, i) => `${'ABCDEFGHIJ'[i % 10]}title ${String(i).padStart(4, '0')}`);

describe('LibraryData', () => {
  it('opens with letters and the first pages, and follows the focus both ways', async () => {
    const db = library(names(1000));
    const views: LibraryView[] = [];
    const lib = new LibraryData((b) => Promise.resolve(runQuery(db as never, { id: 1, ...b } as never)), 'movie', [], (v) => views.push(v));
    await lib.open(); const v0 = await idle(lib);
    expect(v0.total).toBe(1000);
    expect(v0.run!.start).toBe(0);
    expect(v0.run!.rows.length).toBeGreaterThanOrEqual(2 * PAGE);
    lib.focus(500); const v1 = await idle(lib);   // outside the run: a new run at that letter, then filled around
    expect(rowAt(v1.run, 500)).not.toBeNull();
    expect(rowAt(v1.run, 500 + PAGE)).not.toBeNull();
    expect(rowAt(v1.run, 500 - PAGE)).not.toBeNull();
    const order = (db.prepare(`select stream_id from vod_movies order by name collate nocase, stream_id`).all() as { stream_id: string }[]).map((r) => r.stream_id);
    for (let i = v1.run!.start; i < v1.run!.start + v1.run!.rows.length; i++) expect(rowAt(v1.run, i)!.id).toBe(order[i]);
    expect(v1.timings.length).toBeGreaterThan(2);
  });

  it('keeps one request in flight when the focus moves fast (held Down)', async () => {
    const db = library(names(3000));
    let inFlight = 0; let most = 0;
    const lib = new LibraryData(async (b) => { inFlight++; most = Math.max(most, inFlight); await settle(); inFlight--; return runQuery(db as never, { id: 1, ...b } as never); }, 'movie', [], () => {});
    await lib.open(); await idle(lib);
    for (let i = 0; i < 400; i += 5) lib.focus(i);
    const v = await idle(lib);
    expect(most).toBe(1);
    expect(rowAt(v.run, 395)).not.toBeNull();
  });

  it('a retryable failure keeps the rows, records the error, and asks again on the next focus', async () => {
    const db = library(names(500));
    let fail = false;
    const lib = new LibraryData((b) => (fail ? Promise.reject(new RetryableError('data worker restarting')) : Promise.resolve(runQuery(db as never, { id: 1, ...b } as never))), 'movie', [], () => {});
    await lib.open(); await idle(lib);
    fail = true; lib.focus(300); const v = await idle(lib);
    expect(v.error).toMatch(/restarting/);
    fail = false; lib.focus(300); const w = await idle(lib);
    expect(w.error).toBeNull();
    expect(rowAt(w.run, 300)).not.toBeNull();
  });

  it('refresh after a sync keeps the focused title and has no duplicates', async () => {
    const db = library(names(400));
    const lib = new LibraryData((b) => Promise.resolve(runQuery(db as never, { id: 1, ...b } as never)), 'movie', [], () => {});
    await lib.open(); lib.focus(200); await idle(lib);
    const focusId = rowAt(lib.view().run, 200)!.id;
    db.exec(`insert into vod_movies(stream_id, source_id, name, direct_url) values ('new1', 's1', 'Aaa first', 'u')`);
    const at = await lib.refresh(focusId); await idle(lib);
    expect(at).toBe(201);   // one title before it now
    const ids = lib.view().run!.rows.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(lib.view().total).toBe(401);
  });
});
