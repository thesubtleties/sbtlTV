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
});
