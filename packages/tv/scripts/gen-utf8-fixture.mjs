// Writes android/app/src/test/resources/utf8-fixture.tsv: random byte strings (valid, truncated and invalid UTF-8)
// and what Node's WHATWG TextDecoder makes of them, as UTF-16 code units. The Kotlin decoder must match every line,
// whole and split at every position. Run: node scripts/gen-utf8-fixture.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const out = fileURLToPath(new URL('../android/app/src/test/resources/utf8-fixture.tsv', import.meta.url));
let x = 20261201; const r = (m) => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x % m; };
const pool = [0x41, 0x7f, 0x80, 0x8f, 0x90, 0x9f, 0xa0, 0xbf, 0xc0, 0xc1, 0xc2, 0xdf, 0xe0, 0xe2, 0xed, 0xef, 0xf0, 0xf4, 0xf5, 0xff];
const valid = ['é', '€', '😀', '中', 'a', '\u{10FFFF}', '�'].map((s) => [...new TextEncoder().encode(s)]);
const dec = new TextDecoder();
const lines = [];
for (let n = 0; n < 4000; n++) {
  const bytes = [];
  const len = 1 + r(16);
  while (bytes.length < len) { if (r(3) === 0) bytes.push(...valid[r(valid.length)]); else bytes.push(pool[r(pool.length)]); }
  const text = dec.decode(new Uint8Array(bytes));
  const units = []; for (let i = 0; i < text.length; i++) units.push(text.charCodeAt(i).toString(16));
  lines.push(`${Buffer.from(bytes).toString('hex')}\t${units.join(',')}`);
}
writeFileSync(out, lines.join('\n') + '\n');
console.log(`${lines.length} cases -> ${out}`);
