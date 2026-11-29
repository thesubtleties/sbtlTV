import assert from 'node:assert/strict';
import { test } from 'vitest';
import { XtreamClient } from '@sbtltv/local-adapter';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { nodePlatform } from '../src/node/index.js';
import { streamXtreamList, type ListFetch } from '../src/vod-lists.js';
import type { Platform } from '../src/platform.js';

const client = new XtreamClient({ baseUrl: 'http://panel.example/', username: 'u s', password: 'p&q' }, 's1');

test('the client exposes its list URLs and maps one item at a time as before', () => {
  assert.equal(client.vodStreamsUrl(), 'http://panel.example/player_api.php?username=u%20s&password=p%26q&action=get_vod_streams');
  assert.equal(client.seriesUrl(), 'http://panel.example/player_api.php?username=u%20s&password=p%26q&action=get_series');
  assert.deepEqual(client.toMovie({ stream_id: 9, name: 'Heat', category_id: '4', container_extension: 'mkv', stream_icon: '', year: '1995' } as never), {
    stream_id: 's1_9', name: 'Heat', title: undefined, year: '1995', stream_icon: '', category_ids: ['s1_vod_4'],
    direct_url: 'http://panel.example/movie/u%20s/p%26q/9.mkv', source_id: 's1', plot: undefined, cast: undefined, director: undefined,
    genre: undefined, release_date: undefined, rating: undefined,
  });
  assert.deepEqual(client.toSeries({ series_id: 3, name: 'Lost', category_id: null, cover: null } as never), {
    series_id: 's1_3', name: 'Lost', title: undefined, year: undefined, cover: '', category_ids: [], source_id: 's1',
    plot: undefined, cast: undefined, genre: undefined, release_date: undefined, rating: undefined,
  });
});

// A platform whose fetchToFile answers from a script: each call takes the next { status, body }.
function scripted(answers: { status: number; statusText?: string; body?: string }[]): { f: ListFetch; slept: number[] } {
  const base = nodePlatform(); const state = { calls: 0, slept: [] as number[] };
  const platform: Platform = { ...base, net: { ...base.net, async fetchToFile(_url, dest) {
    const a = answers[Math.min(state.calls++, answers.length - 1)];
    if (a.status < 200 || a.status >= 300) return { status: a.status, statusText: a.statusText ?? '', bytes: 0 };
    writeFileSync(dest, a.body ?? ''); return { status: a.status, statusText: a.statusText ?? 'OK', bytes: Buffer.byteLength(a.body ?? '') };
  } } };
  const f: ListFetch = { platform, tempDir: mkdtempSync(path.join(tmpdir(), 'list-')), allowLan: false, sleep: async (ms) => { state.slept.push(ms); } };
  return { f, slept: state.slept };
}
const collect = async (f: ListFetch) => { const items: unknown[] = []; const n = await streamXtreamList(f, 'http://x/api', (v) => items.push(v)); return { n, items }; };

test('items stream through one at a time and the temp file is removed', async () => {
  const s = scripted([{ status: 200, body: '[{"a":1},{"a":2}]' }]);
  assert.deepEqual(await collect(s.f), { n: 2, items: [{ a: 1 }, { a: 2 }] });
  assert.deepEqual(nodePlatform().files.list(s.f.tempDir), []);
});

test('an empty 200 is retried once after 1.5 s (as fetchJson did)', async () => {
  const s = scripted([{ status: 200, body: '' }, { status: 200, body: '[1]' }]);
  assert.deepEqual(await collect(s.f), { n: 1, items: [1] });
  assert.deepEqual(s.slept, [1500]);
});

test('a non-2xx answer throws today\'s message', async () => {
  const s = scripted([{ status: 502, statusText: 'Bad Gateway' }]);
  await assert.rejects(collect(s.f), /^Error: Xtream API error: 502 Bad Gateway$/);
});

test('a body that is not a list counts as an empty list (object, null), as data.map on a non-array did', async () => {
  for (const body of ['{"user_info":{"auth":0}}', 'null']) assert.deepEqual(await collect(scripted([{ status: 200, body }]).f), { n: 0, items: [] });
});

test('unparseable bodies throw the diagnostic message without login details', async () => {
  const s = scripted([{ status: 200, body: '<html>username=bob&password=x</html>' }]);
  await assert.rejects(collect(s.f), (e: Error) => /^Xtream API returned unparseable JSON \(HTTP 200, \d+ bytes, starts with "<html>…"\): /.test(e.message) && !e.message.includes('bob'));
  const t = scripted([{ status: 200, body: '[{"a":1},{"a":' }]);
  await assert.rejects(collect(t.f), /unparseable JSON/);
});

test('an error thrown by the item callback is not reported as unparseable JSON', async () => {
  const s = scripted([{ status: 200, body: '[1,2]' }]);
  await assert.rejects(streamXtreamList(s.f, 'http://x/api', () => { throw new Error('disk full'); }), /^Error: disk full$/);
});

test('a list that starts with a UTF-8 byte-order mark streams like any other', async () => {
  assert.deepEqual(await collect(scripted([{ status: 200, body: '﻿[{"a":1}]' }]).f), { n: 1, items: [{ a: 1 }] });
});

test('a 200 whose body is only a byte-order mark counts as empty and is retried, as response.text() made it', async () => {
  const s = scripted([{ status: 200, body: '﻿' }, { status: 200, body: '[7]' }]);
  assert.deepEqual(await collect(s.f), { n: 1, items: [7] });
  assert.deepEqual(s.slept, [1500]);
});

test('two empty answers in a row: one retry, then the unparseable error, as before', async () => {
  const s = scripted([{ status: 200, body: '' }, { status: 200, body: '' }, { status: 200, body: '[1]' }]);
  await assert.rejects(collect(s.f), /unparseable JSON \(HTTP 200, 0 bytes\)/);
  assert.deepEqual(s.slept, [1500]);
});

test('the list is downloaded next to the staging file under the swept prefix, and a failed delete does not fail the list', async () => {
  const base = nodePlatform(); const dests: string[] = [];
  const dir = mkdtempSync(path.join(tmpdir(), 'list-'));
  const platform: Platform = { ...base,
    files: { ...base.files, remove: () => { throw new Error('EBUSY'); } },
    net: { ...base.net, async fetchToFile(_url, dest) { dests.push(dest); writeFileSync(dest, '[1]'); return { status: 200, statusText: 'OK', bytes: 3 }; } } };
  assert.equal(await streamXtreamList({ platform, tempDir: dir, allowLan: false }, 'http://x/api', () => {}), 1);
  assert.equal(path.dirname(dests[0]), dir);
  assert.match(path.basename(dests[0]), /^vod-staging-list-.+\.json$/);
});
