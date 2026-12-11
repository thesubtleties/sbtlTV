import { expect, test } from 'vitest';
import { wrapNative } from './wrap';

const fake = (over: Record<string, unknown> = {}) => {
  const closed: number[] = [];
  const chunks = [{ text: 'ab', done: false }, { text: '', done: false }, { text: 'c', done: false }, { text: '', done: true }];
  const n = {
    readHead: () => 'AQID', closed,
    openText: async () => 7, readText: async () => chunks.shift()!, closeText: async (id: number) => { closed.push(id); },
    fetchToFile: async () => ({ status: 302, statusText: '', location: '', bytes: 0 }),
    fetchText: async () => ({ status: 200, statusText: 'OK', location: '', text: 'x' }),
    ...over,
  };
  return n;
};

test('readHead decodes base64 to bytes', () => {
  expect(Array.from(wrapNative(fake() as never).readHead('/p', 3))).toEqual([1, 2, 3]);
});
test('readText yields non-empty chunks until done and always closes', async () => {
  const f = fake(); const out: string[] = [];
  for await (const c of wrapNative(f as never).readText('/p', 4)) out.push(c);
  expect(out).toEqual(['ab', 'c']); expect(f.closed).toEqual([7]);
});
test('readText closes when the consumer stops early', async () => {
  const f = fake();
  for await (const c of wrapNative(f as never).readText('/p', 4)) { expect(c).toBe('ab'); break; }
  expect(f.closed).toEqual([7]);
});
test('an empty location becomes null', async () => {
  const w = wrapNative(fake() as never);
  expect((await w.fetchToFile('u', '/d', 1, true)).location).toBeNull();
  expect((await w.fetchText('u', 1)).location).toBeNull();
});

// Review additions (PR #224 lens 4).
test('readHead decodes padded base64 (Android pads: 2 bytes are "w6k=")', () => {
  expect(Array.from(wrapNative(fake({ readHead: () => 'w6k=' }) as never).readHead('/p', 2))).toEqual([0xc3, 0xa9]);
  expect(Array.from(wrapNative(fake({ readHead: () => 'AQ==' }) as never).readHead('/p', 1))).toEqual([1]);
  expect(Array.from(wrapNative(fake({ readHead: () => '' }) as never).readHead('/p', 0))).toEqual([]);
});
test('calls reach the module with their arguments (decoded flag, chunk size, remove) and results come back', async () => {
  const seen: unknown[][] = [];
  const rec = (name: string, ret: unknown) => (...a: unknown[]) => { seen.push([name, ...a]); return ret; };
  const w = wrapNative(fake({
    remove: rec('remove', true), mkdirs: rec('mkdirs', true), writeText: rec('writeText', true),
    openText: rec('openText', Promise.resolve(3)), readText: async () => ({ text: '', done: true }), closeText: async () => {},
    fetchToFile: rec('fetchToFile', Promise.resolve({ status: 200, statusText: 'OK', location: '', bytes: 5 })),
    fetchText: rec('fetchText', Promise.resolve({ status: 200, statusText: 'OK', location: 'l', text: 'body' })),
    gunzipFile: rec('gunzipFile', Promise.resolve()), rename: rec('rename', Promise.resolve()),
  }) as never);
  w.remove('/r'); w.mkdirs('/m'); w.writeText('/w', 't');
  for await (const _ of w.readText('/t', 17)) { /* none */ }
  expect(await w.fetchToFile('u', '/d', 9, true)).toEqual({ status: 200, statusText: 'OK', location: null, bytes: 5 });
  await w.fetchToFile('u', '/d', 9, false);
  expect(await w.fetchText('u2', 8)).toEqual({ status: 200, statusText: 'OK', location: 'l', text: 'body' });
  await w.gunzipFile('/s', '/g', 7); await w.rename('/a', '/b');
  expect(seen).toEqual([['remove', '/r'], ['mkdirs', '/m'], ['writeText', '/w', 't'], ['openText', '/t', 17],
    ['fetchToFile', 'u', '/d', 9, true], ['fetchToFile', 'u', '/d', 9, false], ['fetchText', 'u2', 8], ['gunzipFile', '/s', '/g', 7], ['rename', '/a', '/b']]);
});

test('player calls pass through; the event subscription is removed by the returned function', () => {
  const opened: unknown[] = []; let removed = 0; let listener: ((e: unknown) => void) | null = null;
  const w = wrapNative(fake({
    playerOpen: (...a: unknown[]) => { opened.push(a); return true; },
    onPlayerEvent: (fn: (e: unknown) => void) => { listener = fn; return { remove: () => { removed++; } }; },
  }) as never);
  expect(w.playerOpen(3, 'http://h/1.ts', true, 0, 7, false)).toBe(true);
  expect(opened).toEqual([[3, 'http://h/1.ts', true, 0, 7, false]]);
  const got: unknown[] = []; const off = w.onPlayerEvent((e) => got.push(e));
  listener!({ id: 3, kind: 'state' }); off();
  expect(got).toEqual([{ id: 3, kind: 'state' }]); expect(removed).toBe(1);
});
