import assert from 'node:assert/strict';
import { test } from 'vitest';
import { scanJsonArray } from '../src/json-items.js';

async function* chunked(text: string, size: number) { for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size); }
async function scan(text: string, size: number) {
  const items: unknown[] = [];
  const r = await scanJsonArray(chunked(text, size), (t) => items.push(JSON.parse(t)));
  return { r, items };
}
const SIZES = [1, 2, 3, 5, 7, 64, 1 << 16];

test('elements come out exactly as JSON.parse of the whole array, at every chunk size', async () => {
  const body = ` [ {"a":"x]y","b":[1,{"c":"}"}]} , "s\\"q,[", 12.5e-3, true, null, [], {}, {"u":"\\u00e9 é 😀"} ] `;
  for (const size of SIZES) {
    const { r, items } = await scan(body, size);
    assert.deepEqual(r, { kind: 'array', items: 8 });
    assert.deepEqual(items, JSON.parse(body));
  }
});

test('random arrays: same as JSON.parse (fuzz)', async () => {
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const strs = ['', ',', ']', '[', '{', '}', '"', '\\', 'é', '😀', '\n', 'a b'];
  const value = (d: number): unknown => {
    const k = Math.floor(rnd() * (d > 2 ? 4 : 6));
    if (k === 0) return Math.floor(rnd() * 1e6) / 7;
    if (k === 1) return strs[Math.floor(rnd() * strs.length)] + String(Math.floor(rnd() * 99));
    if (k === 2) return rnd() < 0.5 ? null : rnd() < 0.5;
    if (k === 3) return {};
    if (k === 4) return Array.from({ length: Math.floor(rnd() * 4) }, () => value(d + 1));
    return Object.fromEntries(Array.from({ length: Math.floor(rnd() * 4) }, (_, i) => [`k${i}${strs[i % strs.length]}`, value(d + 1)]));
  };
  for (let n = 0; n < 300; n++) {
    const arr = Array.from({ length: Math.floor(rnd() * 6) }, () => value(0));
    const body = rnd() < 0.5 ? JSON.stringify(arr) : JSON.stringify(arr, null, 2);
    const size = SIZES[n % SIZES.length];
    const { r, items } = await scan(body, size);
    assert.equal(r.kind, 'array');
    assert.deepEqual(items, arr, `case ${n} size ${size}`);
  }
});

test('an empty array has no elements', async () => {
  for (const body of ['[]', ' [ ] ', '[\n]']) assert.deepEqual((await scan(body, 1)).r, { kind: 'array', items: 0 });
});

test('a body that is not an array comes back whole', async () => {
  for (const body of ['{"user_info":{"auth":0}}', 'null', '<html>error</html>', '  "x"']) {
    const { r, items } = await scan(body, 3);
    assert.deepEqual(r, { kind: 'other', text: body });
    assert.deepEqual(items, []);
  }
});

test('malformed arrays throw like JSON.parse would (nothing is accepted that JSON.parse refuses)', async () => {
  for (const body of ['[1,2', '[{"a":1}', '[1,]', '[1 2]', '[1]x', '["a]', '[,1]']) {
    assert.throws(() => JSON.parse(body));
    await assert.rejects(scan(body, 2), SyntaxError, body);
  }
});

test('a non-array body larger than the cap is refused', async () => {
  await assert.rejects(scanJsonArray(chunked('{"a":"' + 'x'.repeat(100) + '"}', 10), () => {}, 50), /too large/);
});

test('a leading byte-order mark is skipped, as response.text() did (list and non-list bodies)', async () => {
  for (const size of [1, 2, 64]) {
    assert.deepEqual(await scan('﻿[{"a":1}]', size), { r: { kind: 'array', items: 1 }, items: [{ a: 1 }] });
    assert.deepEqual((await scan('﻿{"x":1}', size)).r, { kind: 'other', text: '{"x":1}' });
  }
});

test('up to two leading byte-order marks are skipped, as response.text() does', async () => {
  assert.deepEqual((await scan('﻿﻿[1]', 1)).r, { kind: 'array', items: 1 });
});

test('a tab before the opening bracket is whitespace', async () => {
  assert.deepEqual((await scan('\t[1,2]', 1)).r, { kind: 'array', items: 2 });
});
