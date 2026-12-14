import { describe, expect, it } from 'vitest';
import { createConnectionGate } from './connections';

describe('provider connection gate', () => {
  it('no known limit: never refuses', () => {
    const g = createConnectionGate(() => null);
    expect([1, 2, 3, 4].map((p) => g.take('s', p))).toEqual([true, true, true, true]);
  });
  it('refuses over the limit per source, and frees on release', () => {
    const g = createConnectionGate((s) => (s === 'a' ? 1 : 2));
    expect(g.take('a', 1)).toBe(true); expect(g.take('a', 2)).toBe(false); expect(g.take('b', 2)).toBe(true);
    g.free(1); expect(g.take('a', 2)).toBe(true); expect(g.inUse('b')).toBe(0);
  });
  it('the same player changing channel keeps its one connection (no double count)', () => {
    const g = createConnectionGate(() => 1);
    expect(g.take('a', 1)).toBe(true); expect(g.take('a', 1)).toBe(true); expect(g.inUse('a')).toBe(1);
  });
  it('a refused move keeps the connection the player already had', () => {
    const g = createConnectionGate((s) => (s === 'b' ? 0 : null));
    g.take('a', 1); expect(g.take('b', 1)).toBe(false); expect(g.inUse('a')).toBe(1);
  });
});
