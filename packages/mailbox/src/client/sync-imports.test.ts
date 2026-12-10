// The TV bundles these files with Metro, where only node:crypto and node:zlib have shims (packages/tv/metro.config.js),
// and it imports single files, never the indexes.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const files = ['sync-store.ts', 'sync-engine.ts', 'sync.ts', 'transport.ts', 'send.ts', 'receive.ts'];
describe('files the TV bundles', () => {
  it.each(files)('%s imports no Node module but crypto/zlib, and no index', (f) => {
    const src = readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');
    const specs = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    expect(specs.filter((s) => s.startsWith('node:') && s !== 'node:crypto' && s !== 'node:zlib')).toEqual([]);
    expect(specs.filter((s) => /\/index(\.js)?$/.test(s))).toEqual([]);
  });
});
