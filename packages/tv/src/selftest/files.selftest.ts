import { native as SbtlNative } from '../native/sbtl-native';
import { rnFiles } from '../platform/files';
import { assertEq, type SelfTestSuite } from './runner';

const files = rnFiles(SbtlNative);
const dir = () => { const d = `${SbtlNative.dirs().cache}/selftest-files-${Date.now()}-${Math.random().toString(16).slice(2)}`; SbtlNative.mkdirs(d); return d; };
const write = async (p: string, text: string) => { SbtlNative.writeText(p, text); };

export const filesSuite: SelfTestSuite = { name: 'files', tests: [
  { name: 'readHead returns the first bytes', run: async () => {
    const d = dir(); await write(`${d}/t.txt`, 'é'.repeat(3000));
    assertEq(Array.from(files.readHead(`${d}/t.txt`, 2)), [0xc3, 0xa9], 'head');
  } },
  { name: 'readText keeps split characters whole at odd chunk sizes', run: async () => {
    const d = dir(); const mixed = 'aé€😀'.repeat(500); await write(`${d}/m.txt`, mixed);
    for (const size of [1, 3, 5, 7, 1021]) {
      const chunks: string[] = []; for await (const c of files.readText(`${d}/m.txt`, size)) chunks.push(c);
      assertEq(chunks.some((c) => c.includes('�')), false, `no U+FFFD at ${size}`);
      assertEq(chunks.join('') === mixed, true, `text at ${size}`);
    }
  } },
  { name: 'remove of a missing file is fine; removeAsync of a missing file rejects', run: async () => {
    const d = dir(); files.remove(`${d}/missing`);
    let rejected = false; try { await files.removeAsync(`${d}/missing`); } catch { rejected = true; }
    assertEq(rejected, true, 'removeAsync rejects');
  } },
  { name: 'list, size, exists, join/dirname/basename', run: async () => {
    const d = dir(); await write(`${d}/a.txt`, 'abc');
    assertEq(files.list(d).includes('a.txt'), true, 'list'); assertEq(files.size(`${d}/a.txt`), 3, 'size');
    assertEq([files.exists(`${d}/a.txt`), files.exists(`${d}/nope`)], [true, false], 'exists');
    assertEq([files.join('/a', 'b', 'c.txt'), files.dirname('/a/b/c.txt'), files.basename('/a/b/c.txt')], ['/a/b/c.txt', '/a/b', 'c.txt'], 'paths');
  } },
  { name: 'rename replaces the target; sha256 matches a known digest; sha256 of a missing file rejects', run: async () => {
    const d = dir(); await write(`${d}/new`, 'abc'); await write(`${d}/old`, 'older text');
    await files.rename(`${d}/new`, `${d}/old`);
    assertEq([files.exists(`${d}/new`), files.size(`${d}/old`)], [false, 3], 'renamed over');
    assertEq(await files.sha256(`${d}/old`), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'sha256(abc)');
    let rejected = false; try { await files.sha256(`${d}/missing`); } catch { rejected = true; }
    assertEq(rejected, true, 'missing rejects');
  } },
  { name: 'mkdirs, writeText and readHead round-trip UTF-8 bytes', run: async () => {
    const d = dir(); SbtlNative.mkdirs(`${d}/a/b`); SbtlNative.writeText(`${d}/a/b/t.txt`, 'é€');
    assertEq(Array.from(SbtlNative.readHead(`${d}/a/b/t.txt`, 5)), [0xc3, 0xa9, 0xe2, 0x82, 0xac], 'utf-8 bytes');
  } },
] };
