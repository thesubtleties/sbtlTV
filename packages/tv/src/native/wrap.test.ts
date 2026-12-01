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
