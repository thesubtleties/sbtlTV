import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeNodeCrypto } from './node-crypto-core';

describe('node:crypto shim pieces', () => {
  it('randomInt stays in [min, max)', () => {
    let n = 0;
    const c = makeNodeCrypto((len) => Uint8Array.from({ length: len }, () => (n += 37) & 0xff));
    for (let i = 0; i < 2000; i++) { const v = c.randomInt(5, 9); expect(v >= 5 && v < 9).toBe(true); }
    const all = makeNodeCrypto((len) => new Uint8Array(len).fill(0xff));
    expect(all.randomInt(0, 2 ** 47)).toBeLessThan(2 ** 47);
  });

  it('offers every name the relay protocol may import (the list in mailbox sync-imports.test.ts), and so does node:zlib', () => {
    const guard = readFileSync(path.resolve(__dirname, '../../../mailbox/src/client/sync-imports.test.ts'), 'utf8');
    const listed = (mod: string) => JSON.parse(`[${new RegExp(`'${mod}': \\[([^\\]]*)\\]`).exec(guard)![1].replace(/'/g, '"')}]`) as string[];
    const types = new Set(['KeyObject']);   // types only: nothing to provide at runtime
    const crypto = makeNodeCrypto((n) => new Uint8Array(n));
    expect(listed('node:crypto').filter((n) => !types.has(n) && !(n in crypto))).toEqual([]);
    const zlib = readFileSync(path.resolve(__dirname, 'node-zlib.ts'), 'utf8');
    expect(listed('node:zlib').filter((n) => !new RegExp(`export function ${n}\\b`).test(zlib))).toEqual([]);
  });
});
