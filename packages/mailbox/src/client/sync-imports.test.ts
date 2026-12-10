// The TV bundles these files with Metro, where only node:crypto and node:zlib have shims (packages/tv/metro.config.js),
// and it imports single files, never the indexes. Checked through every relative import they pull in.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const roots = ['client/sync-store.ts', 'client/sync-engine.ts', 'client/sync.ts', 'client/transport.ts', 'client/send.ts', 'client/receive.ts', 'protocol/drop.ts']
  .map((f) => resolve(here, '..', f));

/** Every specifier a file imports: `from '…'`, `import '…'`, `import('…')`, either quote. */
const specifiers = (src: string) => [...src.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);

/** The files reached from `file` through relative imports, with each one's own specifiers. */
function reach(file: string, seen = new Map<string, string[]>()): Map<string, string[]> {
  if (seen.has(file)) return seen;
  const specs = specifiers(readFileSync(file, 'utf8'));
  seen.set(file, specs);
  for (const s of specs) if (s.startsWith('.')) reach(resolve(dirname(file), s.replace(/\.js$/, '.ts')), seen);
  return seen;
}

describe('files the TV bundles', () => {
  it.each(roots.map((r) => [r.slice(here.length - 'client'.length)]))('%s and what it imports: no Node module but crypto/zlib, no index', (rel) => {
    const bad: string[] = [];
    for (const [file, specs] of reach(resolve(here, '..', rel))) {
      for (const s of specs) {
        if (s.startsWith('node:') && s !== 'node:crypto' && s !== 'node:zlib') bad.push(`${file}: ${s}`);
        if (/(^|\/)index(\.js)?$/.test(s)) bad.push(`${file}: ${s}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('the specifier reader sees every import form', () => {
    expect(specifiers(`import a from "./x.js";\nimport './side.js';\nexport { b } from '../y.js';\nconst c = await import('node:fs');`)).toEqual(['./x.js', './side.js', '../y.js', 'node:fs']);
  });
});
