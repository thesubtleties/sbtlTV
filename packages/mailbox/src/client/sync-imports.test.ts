// The TV bundles these files with Metro (packages/tv/metro.config.js). There, node:crypto and node:zlib resolve to the
// TV's own small shims, which offer only the names listed below (node:zlib's and createHmac arrive with TV PR C2), and
// the TV imports single files, never the indexes. Checked through every file they pull in, @sbtltv/core included.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, '..');
const coreIndex = resolve(src, '../../core/src/index.ts');
const ROOTS = ['client/sync-store.ts', 'client/sync-engine.ts', 'client/sync.ts', 'client/transport.ts', 'client/send.ts', 'client/receive.ts', 'protocol/drop.ts'];
/** What the TV shims provide (types included); a new name here needs the shim to provide it too. */
const SHIM_NAMES: Record<string, string[]> = {
  'node:crypto': ['KeyObject', 'createCipheriv', 'createDecipheriv', 'createHash', 'createHmac', 'createPrivateKey', 'createPublicKey', 'diffieHellman', 'generateKeyPairSync', 'hkdfSync', 'randomBytes', 'randomInt', 'timingSafeEqual'],
  'node:zlib': ['gunzipSync', 'gzipSync'],
};

/** The code without comments (a line comment starts at a line start or after a space, so 'https://' stays). */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
/** Every specifier a file loads: `from '…'`, `import '…'`, `import('…')`, `require('…')`, either quote. */
const specifiers = (text: string) => [...code(text).matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);
/** The names a file imports from one module: `import { a, type B, c as d } from 'm'`. */
const namesFrom = (text: string, mod: string) => [...text.matchAll(new RegExp(`import\\s+(?:type\\s+)?\\{([^}]*)\\}\\s*from\\s*['"]${mod}['"]`, 'g'))]
  .flatMap((m) => m[1].split(',').map((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]).filter(Boolean));

/** Every file reached from `file` through relative imports and @sbtltv/core, with its text. */
function reach(file: string, seen = new Map<string, string>()): Map<string, string> {
  if (seen.has(file)) return seen;
  const text = readFileSync(file, 'utf8');
  seen.set(file, text);
  for (const s of specifiers(text)) {
    if (s.startsWith('.')) reach(resolve(dirname(file), s.endsWith('.js') ? s.replace(/\.js$/, '.ts') : `${s}.ts`), seen);
    else if (s === '@sbtltv/core') reach(coreIndex, seen);
  }
  return seen;
}

/** What the TV bundle can't load: other modules, indexes of this package, and names its shims don't have. */
function problems(rel: string): string[] {
  const bad: string[] = [];
  for (const [file, text] of reach(resolve(src, rel))) {
    const where = file.slice(resolve(src, '../..').length + 1);
    for (const s of specifiers(text)) {
      if (!s.startsWith('.') && !(s in SHIM_NAMES) && s !== '@sbtltv/core') bad.push(`${where}: ${s}`);
      if (s.startsWith('.') && /(^|\/)index(\.js)?$/.test(s) && file !== coreIndex) bad.push(`${where}: ${s}`);
    }
    for (const [mod, allowed] of Object.entries(SHIM_NAMES)) for (const n of namesFrom(text, mod)) if (!allowed.includes(n)) bad.push(`${where}: ${n} from ${mod}`);
  }
  return bad;
}

describe('files the TV bundles', () => {
  it.each(ROOTS)('%s and what it loads: only the shimmed Node names, no index', (rel) => {
    expect(problems(rel)).toEqual([]);
  });

  it('the readers see every import form and every imported name', () => {
    expect(specifiers(`import a from "./x.js";\nimport './side.js';\nexport { b } from '../y.js';\nconst c = await import('node:fs');\nconst d = require('fs');\n// not "a" from "comment"\nBuffer.from('302a', 'hex'); /* from 'x' */`))
      .toEqual(['./x.js', './side.js', '../y.js', 'node:fs', 'fs']);
    expect(namesFrom(`import { randomBytes, type KeyObject,\n  createHash as h } from 'node:crypto';`, 'node:crypto')).toEqual(['randomBytes', 'KeyObject', 'createHash']);
  });
});
