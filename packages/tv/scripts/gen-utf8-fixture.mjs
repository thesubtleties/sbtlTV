// Writes android/app/src/test/resources/utf8-fixture.tsv: random byte strings (valid, truncated and invalid UTF-8)
// and what Node's WHATWG TextDecoder makes of them, as UTF-16 code units. The Kotlin decoder must match every line,
// whole and split at every position. Run: node scripts/gen-utf8-fixture.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const out = fileURLToPath(new URL('../android/app/src/test/resources/utf8-fixture.tsv', import.meta.url));
// High bits of a 32-bit LCG (the low bits of `x % m` repeat on short cycles: an earlier version made 159 distinct lines).
let x = 20261201 >>> 0;
const r = (m) => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return (x >>> 16) % m; };
// TextDecoder strips a leading BOM by default; the decoders keep it (as desktop's createReadStream does), so compare
// against ignoreBOM: true.
const dec = new TextDecoder('utf-8', { ignoreBOM: true });
const lines = new Set();
const add = (bytes) => {
  const text = dec.decode(new Uint8Array(bytes));
  const units = []; for (let i = 0; i < text.length; i++) units.push(text.charCodeAt(i).toString(16));
  lines.add(`${Buffer.from(bytes).toString('hex')}\t${units.join(',')}`);
};
// Every lead byte from 0x80 up, with second bytes on both sides of each lead's valid range (surrogates ED A0..BF, above
// U+10FFFF F4 90+, overlongs E0 80..9F / F0 80..8F), then a continuation, an ASCII byte or nothing, and a tail.
const seconds = [0x00, 0x41, 0x7f, 0x80, 0x8f, 0x90, 0x9f, 0xa0, 0xbf, 0xc0, 0xc2, 0xe0, 0xf0, 0xff];
const thirds = [[], [0x80], [0xbf], [0x41], [0x80, 0x80], [0x80, 0x41], [0xbf, 0xbf]];
for (let lead = 0x80; lead <= 0xff; lead++) for (const b2 of seconds) for (const t of thirds) add([lead, b2, ...t]);
// The BOM, and random strings mixing valid characters with every kind of bad byte.
add([0xef, 0xbb, 0xbf, 0x41]); add([0xef, 0xbb, 0xbf]);
const valid = ['é', '€', '😀', '中', 'a', '\u{10FFFF}', '\uFFFD', '\u{1F1EF}\u{1F1F5}', '\uFEFF'].map((s) => [...new TextEncoder().encode(s)]);
while (lines.size < 9000) {
  const bytes = []; const len = 1 + r(20);
  while (bytes.length < len) { if (r(3) === 0) bytes.push(...valid[r(valid.length)]); else bytes.push(r(256)); }
  add(bytes);
}
writeFileSync(out, [...lines].join('\n') + '\n');
console.log(`${lines.size} distinct cases -> ${out}`);
