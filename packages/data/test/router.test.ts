import assert from 'node:assert/strict';
import { test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { seedFixture } from './fixtures.js';
import { routeRendererMessage, isSameJob, type SyncJob } from '../src/router.js';
import { recordTmdbMoves } from '../src/tmdb-moves.js';
import type { DataReply } from '@sbtltv/core';

test('a read request is answered from the database', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const replies: DataReply[] = []; const jobs: SyncJob[] = [];
  routeRendererMessage(db, { id: 7, type: 'channelCount', sourceIds: [] }, (r) => replies.push(r), (j) => jobs.push(j));
  assert.deepEqual(replies, [{ id: 7, ok: true, data: 3 }]);
  assert.deepEqual(jobs, []);
});

test('channels may be asked for in provider order; an unknown order is refused', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const replies: DataReply[] = [];
  routeRendererMessage(db, { id: 1, type: 'channels', categoryId: null, sourceIds: [], sort: 'provider' }, (r) => replies.push(r), () => {});
  routeRendererMessage(db, { id: 2, type: 'channels', categoryId: null, sourceIds: [], sort: 'random' } as never, (r) => replies.push(r), () => {});
  assert.deepEqual(replies.map((r) => r.ok), [true, false]);
});

test('a control request is acknowledged and queued', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const replies: DataReply[] = []; const jobs: SyncJob[] = [];
  routeRendererMessage(db, { id: 8, type: 'syncNow', what: 'all', sourceId: 's1' }, (r) => replies.push(r), (j) => jobs.push(j));
  assert.deepEqual(replies, [{ id: 8, ok: true, data: { accepted: true } }]);
  assert.deepEqual(jobs, [{ kind: 'channels', sourceId: 's1' }, { kind: 'vod', sourceId: 's1' }]);
});

test('syncNow without a source fans out to every enabled source', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const jobs: SyncJob[] = [];
  routeRendererMessage(db, { id: 10, type: 'syncNow', what: 'channels' }, () => {}, (j) => jobs.push(j), () => ['s1', 's2']);
  assert.deepEqual(jobs, [{ kind: 'channels', sourceId: 's1' }, { kind: 'channels', sourceId: 's2' }]);
});

test('garbage is refused without throwing', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const replies: DataReply[] = [];
  routeRendererMessage(db, { id: 9, type: 'drop table' }, (r) => replies.push(r), () => {});
  assert.equal(replies[0].ok, false);
  routeRendererMessage(db, 'nonsense', (r) => replies.push(r), () => {});
  assert.equal(replies.length, 1, 'no id means no reply');
});

test('syncEpisodes resolves the source from the stored series', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const jobs: SyncJob[] = [];
  routeRendererMessage(db, { id: 11, type: 'syncEpisodes', seriesId: 's1_sr1' }, () => {}, (j) => jobs.push(j));
  assert.deepEqual(jobs, [{ kind: 'episodes', sourceId: 's1', seriesId: 's1_sr1' }]);
});

test('syncEpisodes with maxAgeMs skips a list fetched recently and refreshes an old or unstamped one', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const jobs: SyncJob[] = []; const replies: DataReply[] = [];
  const now = () => 100 * 3_600_000;
  const ask = (id: number, extra: Record<string, unknown> = {}) => routeRendererMessage(db, { id, type: 'syncEpisodes', seriesId: 's1_sr1', ...extra }, (r) => replies.push(r), (j) => jobs.push(j), undefined, now);
  ask(1, { maxAgeMs: 86_400_000 });                     // never stamped: fetch
  db.prepare(`update vod_series set episodes_fetched = ? where series_id = 's1_sr1'`).run(now() - 3_600_000);
  ask(2, { maxAgeMs: 86_400_000 });                     // an hour old: fresh, skipped
  ask(3);                                               // no maxAgeMs (Try again): always
  db.prepare(`update vod_series set episodes_fetched = ? where series_id = 's1_sr1'`).run(now() - 25 * 3_600_000);
  ask(4, { maxAgeMs: 86_400_000, prefetch: true });     // a day old: refresh, marked as prefetch
  assert.deepEqual(jobs, [
    { kind: 'episodes', sourceId: 's1', seriesId: 's1_sr1' },
    { kind: 'episodes', sourceId: 's1', seriesId: 's1_sr1' },
    { kind: 'episodes', sourceId: 's1', seriesId: 's1_sr1', prefetch: true },
  ]);
  assert.deepEqual(replies.map((r) => r.ok && (r.data as { queued: boolean }).queued), [true, false, true, true], 'a skipped request is acknowledged as not queued');
});

test('syncEpisodes refuses a bad maxAgeMs or prefetch', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const replies: DataReply[] = []; const jobs: SyncJob[] = [];
  routeRendererMessage(db, { id: 1, type: 'syncEpisodes', seriesId: 's1_sr1', maxAgeMs: 'soon' }, (r) => replies.push(r), (j) => jobs.push(j));
  routeRendererMessage(db, { id: 2, type: 'syncEpisodes', seriesId: 's1_sr1', maxAgeMs: -1 }, (r) => replies.push(r), (j) => jobs.push(j));
  routeRendererMessage(db, { id: 3, type: 'syncEpisodes', seriesId: 's1_sr1', prefetch: 'yes' }, (r) => replies.push(r), (j) => jobs.push(j));
  assert.deepEqual(replies.map((r) => r.ok), [false, false, false]);
  assert.deepEqual(jobs, []);
});

test('updateVodDetails is acknowledged and queued', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const replies: DataReply[] = []; const jobs: SyncJob[] = [];
  routeRendererMessage(db, { id: 12, type: 'updateVodDetails', kind: 'movie', itemId: 's1_m1', fields: { plot: 'p' } }, (r) => replies.push(r), (j) => jobs.push(j));
  assert.deepEqual(replies, [{ id: 12, ok: true, data: { accepted: true } }]);
  assert.deepEqual(jobs, [{ kind: 'vodDetails', itemKind: 'movie', itemId: 's1_m1', fields: { plot: 'p' } }]);
});

test('importPlaylist is acknowledged and queued with its content', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const replies: DataReply[] = []; const jobs: SyncJob[] = [];
  routeRendererMessage(db, { id: 13, type: 'importPlaylist', sourceId: 's9', content: '#EXTM3U' }, (r) => replies.push(r), (j) => jobs.push(j));
  assert.deepEqual(replies, [{ id: 13, ok: true, data: { accepted: true } }]);
  assert.deepEqual(jobs, [{ kind: 'importPlaylist', sourceId: 's9', content: '#EXTM3U' }]);
});

test('isSameJob matches jobs that would do identical work', () => {
  assert.ok(isSameJob({ kind: 'vod', sourceId: 's1' }, { kind: 'vod', sourceId: 's1' }));
  assert.ok(!isSameJob({ kind: 'vod', sourceId: 's1' }, { kind: 'channels', sourceId: 's1' }));
  assert.ok(!isSameJob({ kind: 'episodes', sourceId: 's1', seriesId: 'a' }, { kind: 'episodes', sourceId: 's1', seriesId: 'b' }));
  assert.ok(isSameJob({ kind: 'clearAll' }, { kind: 'clearAll' }));
  // Content-bearing jobs are never collapsed: two imports may carry different playlists.
  assert.ok(!isSameJob({ kind: 'importPlaylist', sourceId: 's1', content: 'a' }, { kind: 'importPlaylist', sourceId: 's1', content: 'b' }));
});

test('malformed but well-typed requests are refused before they reach the database', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const replies: DataReply[] = [];
  routeRendererMessage(db, { id: 20, type: 'channels', categoryId: null, sourceIds: 'oops', sort: 'alphabetical' }, (r) => replies.push(r), () => {});
  routeRendererMessage(db, { id: 21, type: 'channelSearch', query: 'a', sourceIds: [], limit: -1 }, (r) => replies.push(r), () => {});
  routeRendererMessage(db, { id: 22, type: 'channelsByIds', streamIds: new Array(100_001).fill('x') }, (r) => replies.push(r), () => {});
  routeRendererMessage(db, { id: 23, type: 'programsInRange', streamIds: ['s1_10'], windowStartMs: 'now', windowEndMs: 1 }, (r) => replies.push(r), () => {});
  routeRendererMessage(db, { id: 24, type: 'channelsByGuideIds', guideIds: new Array(100_001).fill('x'), sourceIds: [] }, (r) => replies.push(r), () => {});
  routeRendererMessage(db, { id: 25, type: 'channelsByGuideIds', guideIds: ['x'], sourceIds: 'm1' }, (r) => replies.push(r), () => {});
  assert.deepEqual(replies.map((r) => [r.id, r.ok]), [[20, false], [21, false], [22, false], [23, false], [24, false], [25, false]]);
  assert.ok(replies.every((r) => !r.ok && /invalid request/.test(r.error)));
});

test('a limit above the cap is clamped rather than refused', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const replies: DataReply[] = [];
  routeRendererMessage(db, { id: 24, type: 'movies', by: { kind: 'popular' }, sourceIds: [], limit: 1_000_000 }, (r) => replies.push(r), () => {});
  assert.equal(replies[0].ok, true);
});

test('playlistRows needs a source id and is answered from the database', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const replies: DataReply[] = [];
  routeRendererMessage(db, { id: 30, type: 'playlistRows', sourceId: 's1' }, (r) => replies.push(r), () => {});
  routeRendererMessage(db, { id: 31, type: 'playlistRows', sourceId: 5 }, (r) => replies.push(r), () => {});
  assert.deepEqual(replies.map((r) => [r.id, r.ok]), [[30, true], [31, false]]);
  assert.equal(((replies[0] as { data: unknown[] }).data).length, 3);
});

test('guideSearch is routed and its fields are checked', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const replies: DataReply[] = [];
  routeRendererMessage(db, { id: 1, type: 'guideSearch', query: 'noon', sourceIds: [], nowMs: 2500, hideAdult: false }, (r) => replies.push(r), () => {});
  assert.equal(replies[0].ok, true);
  routeRendererMessage(db, { id: 2, type: 'guideSearch', query: 'noon', sourceIds: 's1', nowMs: 2500, hideAdult: false }, (r) => replies.push(r), () => {});
  assert.equal(replies[1].ok, false);
});

test('guideSearch refuses each wrong field', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const good = { type: 'guideSearch', query: 'noon', sourceIds: [], nowMs: 2500, hideAdult: false };
  for (const [i, bad] of [{ query: 1 }, { nowMs: 'soon' }, { hideAdult: 'yes' }].entries()) {
    const replies: DataReply[] = [];
    routeRendererMessage(db, { ...good, ...bad, id: i + 1 }, (r) => replies.push(r), () => {});
    assert.equal(replies[0].ok, false, JSON.stringify(bad));
  }
});

test('guideSearch refuses a query far longer than anyone types', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const replies: DataReply[] = [];
  routeRendererMessage(db, { id: 1, type: 'guideSearch', query: 'x'.repeat(201), sourceIds: [], nowMs: 1, hideAdult: false }, (r) => replies.push(r), () => {});
  assert.equal(replies[0].ok, false);
});

test('jobs the user asked for are manual; hover prefetches are not', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const calls: [SyncJob, { manual?: boolean } | undefined][] = [];
  const enqueue = (job: SyncJob, opts?: { manual?: boolean }) => { calls.push([job, opts]); };
  const send = () => {};
  routeRendererMessage(db, { id: 1, type: 'syncNow', what: 'all', sourceId: 's1' }, send, enqueue);
  routeRendererMessage(db, { id: 2, type: 'syncEpisodes', seriesId: 's1_5' }, send, enqueue);
  routeRendererMessage(db, { id: 3, type: 'syncEpisodes', seriesId: 's1_6', prefetch: true }, send, enqueue);
  routeRendererMessage(db, { id: 4, type: 'rematchEpg', sourceId: 's1' }, send, enqueue);
  assert.deepEqual(calls.map(([j, o]) => [j.kind, o?.manual ?? false]), [
    ['channels', true], ['vod', true], ['episodes', true], ['episodes', false], ['rematch', true],
  ]);
});

test('an automatic episodes fetch (Continue Watching) is not manual and does not unpark', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const calls: [SyncJob, { manual?: boolean } | undefined][] = [];
  routeRendererMessage(db, { id: 1, type: 'syncEpisodes', seriesId: 's1_5', auto: true }, () => {}, (job, opts) => { calls.push([job, opts]); });
  assert.deepEqual(calls.map(([j, o]) => [j.kind, o?.manual ?? false]), [['episodes', false]]);
});

test('a non-boolean auto flag is refused', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const replies: DataReply[] = [];
  routeRendererMessage(db, { id: 2, type: 'syncEpisodes', seriesId: 's1_5', auto: 'yes' } as never, (r) => replies.push(r), () => {});
  assert.equal(replies[0].ok, false);
});

test('updateVodDetails carries the TMDB id the details were fetched for; a non-number id is refused', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const jobs: unknown[] = []; const replies: unknown[] = [];
  routeRendererMessage(db, { id: 13, type: 'updateVodDetails', kind: 'movie', itemId: 's1_m1', fields: { plot: 'p' }, tmdbId: 949 }, (r) => replies.push(r), (j) => jobs.push(j));
  assert.deepEqual(jobs, [{ kind: 'vodDetails', itemKind: 'movie', itemId: 's1_m1', fields: { plot: 'p' }, tmdbId: 949 }]);
  const refused: unknown[] = [];
  routeRendererMessage(db, { id: 14, type: 'updateVodDetails', kind: 'movie', itemId: 's1_m1', fields: { plot: 'p' }, tmdbId: '949' as unknown as number }, (r) => replies.push(r), (j) => refused.push(j));
  assert.equal(refused.length, 0);
  assert.equal((replies.at(-1) as { ok: boolean }).ok, false);
});

test('tmdbMoves is read on the read connection; ackTmdbMoves is queued as a write', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  recordTmdbMoves(db, [{ kind: 'movie', itemId: 's1_m1', from: 1, to: 2 }]);
  const replies: DataReply[] = []; const jobs: SyncJob[] = [];
  routeRendererMessage(db, { id: 20, type: 'tmdbMoves' }, (r) => replies.push(r), (j) => jobs.push(j));
  assert.deepEqual(replies, [{ id: 20, ok: true, data: [{ seq: 1, kind: 'movie', itemId: 's1_m1', from: 1, to: 2 }] }]);
  routeRendererMessage(db, { id: 21, type: 'ackTmdbMoves', upTo: 1 }, (r) => replies.push(r), (j) => jobs.push(j));
  assert.deepEqual(replies.at(-1), { id: 21, ok: true, data: { accepted: true } });
  assert.deepEqual(jobs, [{ kind: 'ackTmdbMoves', upTo: 1 }]);
  const before = replies.length;
  routeRendererMessage(db, { id: 22, type: 'ackTmdbMoves', upTo: 'x' as unknown as number }, (r) => replies.push(r), () => {});
  assert.equal((replies[before] as { ok: boolean }).ok, false);
  for (const upTo of [1.5, NaN, Infinity]) {
    const n: number = replies.length;
    routeRendererMessage(db, { id: 23, type: 'ackTmdbMoves', upTo }, (r) => replies.push(r), () => {});
    assert.equal((replies[n] as { ok: boolean }).ok, false, String(upTo));
  }
});

test('vodPage and vodLetters are answered; malformed ones are refused', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const send = (req: Record<string, unknown>) => { const out: DataReply[] = []; routeRendererMessage(db, { id: 1, ...req }, (r) => out.push(r), () => {}); return out[0]; };
  const page = { type: 'vodPage', kind: 'movie', by: { kind: 'all' }, sourceIds: [], at: { kind: 'letter', letter: 'A' } };
  const ok = [
    page, { ...page, at: { kind: 'after', key: { name: 'x', id: 'y' } } }, { ...page, at: { kind: 'before', key: { name: 'x', id: 'y' } } }, { ...page, at: { kind: 'letter', letter: '#' } },
    { ...page, limit: 200 }, { ...page, limit: 500 }, { ...page, kind: 'series' }, { ...page, by: { kind: 'categories', categoryIds: ['c'] } },
    { type: 'vodLetters', kind: 'series', by: { kind: 'all' }, sourceIds: ['s1'] },
  ];
  for (const req of ok) assert.equal(send(req).ok, true, JSON.stringify(req));
  assert.deepEqual((send(page) as { data: { name: string }[] }).data.map((r) => r.name), ['Alien', 'Heat']);   // a letter page starts at A and continues
  const refused = [
    { ...page, kind: 'film' }, { ...page, by: { kind: 'popular' } }, { ...page, by: { kind: 'search', text: 'x' } }, { ...page, at: {} },
    { ...page, at: { kind: 'letter', letter: 'AB' } }, { ...page, at: { kind: 'letter', letter: 'a' } }, { ...page, at: { kind: 'after', key: { name: 1, id: 'y' } } },
    { ...page, at: { kind: 'after', letter: 'A' } }, { ...page, at: { kind: 'end' } }, { ...page, limit: 1.5 }, { ...page, limit: 0 }, { ...page, sourceIds: 's1' },
    { type: 'vodLetters', kind: 'movie', by: { kind: 'all' }, sourceIds: 's1' },
  ];
  for (const req of refused) { const r = send(req); assert.ok(!r.ok && /invalid request/.test(r.error), `${JSON.stringify(req)} -> ${JSON.stringify(r)}`); }
});

test('vodPage pages past a title longer than any search text (a cursor is a whole stored name)', () => {
  const db = new DatabaseSync(':memory:'); seedFixture(db);
  const long = `A${'x'.repeat(1500)}`;
  const out: DataReply[] = [];
  routeRendererMessage(db, { id: 1, type: 'vodPage', kind: 'movie', by: { kind: 'all' }, sourceIds: [], at: { kind: 'after', key: { name: long, id: 's1_m9' } } }, (r) => out.push(r), () => {});
  assert.equal(out[0].ok, true, JSON.stringify(out[0]));
  assert.deepEqual((out[0] as { data: { name: string }[] }).data.map((r) => r.name), ['Heat']);
});
