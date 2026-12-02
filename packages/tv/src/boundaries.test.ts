// Rules the type system can't hold, checked over the source tree:
// - raw op-sqlite stays inside the adapter (its async calls post to whichever runtime installed it last, so only the
//   sync-only Db interface may leave src/platform);
// - the native network calls are made only behind the LAN guard (net.ts, the worker fetch) and in their wrapper;
// - nothing on the data side imports Expo (workers must never load it).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname);
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return files(p);
    return /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f) ? [p] : [];
  });
}
const sources = files(root).map((p) => ({ path: relative(root, p), text: readFileSync(p, 'utf8') }));
const where = (re: RegExp) => sources.filter((s) => re.test(s.text)).map((s) => s.path).sort();

describe('source boundaries', () => {
  it('only the SQLite adapter (and its self-test) touches raw op-sqlite', () => {
    expect(where(/from '@op-engineering\/op-sqlite'/)).toEqual(['platform/db.ts', 'platform/op-db.ts', 'selftest/db.selftest.ts']);
  });
  it('native network calls only behind the LAN guard (and in their wrapper)', () => {
    expect(where(/\b(native|n|SbtlNative)\.fetch(Text|ToFile)\(/)).toEqual(['native/wrap.ts', 'platform/net.ts', 'worker/globals.ts']);
  });
  it('the UI (debug screen, client) never touches the data layer: no runtime @sbtltv/data, host or platform import', () => {
    const ui = sources.filter((s) => /^(debug|client|home)\//.test(s.path));
    const bad = ui.filter((s) => /^import (?!type )[^;]*from '(@sbtltv\/data|\.\.\/host\/[^']*|\.\.\/platform[^']*)'/m.test(s.text)).map((s) => s.path);
    expect(bad).toEqual([]);
  });
  it('no Expo on the data side', () => {
    expect(where(/from 'expo/).filter((p) => /^(worker|selftest|native|platform|host)\//.test(p))).toEqual([]);
  });
});
