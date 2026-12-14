// Rules the type system can't hold, checked over the source tree:
// - raw op-sqlite stays inside the adapter (its async calls post to whichever runtime installed it last, so only the
//   sync-only Db interface may leave src/platform);
// - the native network calls are made only behind the LAN guard (net.ts, the worker fetch) and in their wrapper; the
//   relay request only in the relay client's fetch;
// - stream URLs (they carry provider logins) reach native only through the Media3 engine, and player code never logs one;
// - nothing on the data side imports Expo (workers must never load it);
// - noble stays inside the node:crypto shim, and the relay is imported file by file (never an index: Metro would bundle
//   all of it; the Sync files are fine now that node:zlib has a shim, and mailbox's sync-imports.test.ts checks them).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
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
  it("the native relay request only in the relay client's fetch (Sync's worker; it checks the relay's origin)", () => {
    expect(where(/\.relayRequest\(/)).toEqual(['native/wrap.ts', 'worker/tvsync-relay-fetch.ts']);
  });
  it('stream URLs reach native one way: only the Media3 engine names playerOpen (and its wrapper), in any form', () => {
    // any mention, so destructuring (const { playerOpen } = native) or native['playerOpen'] is caught too
    expect(where(/\bplayerOpen\b/)).toEqual(['native/wrap.ts', 'player/media3-engine.ts']);
  });
  it('no log line in the player or the debug screens names a URL (stream URLs carry the provider login)', () => {
    const logging = /\b(log|console\.(log|warn|error|info|debug))\s*\(/;
    const urlish = /\burl\b|direct_url|\.url\b/i;
    const bad = sources.filter((f) => f.path.startsWith('player/') || f.path.startsWith('debug/'))
      .flatMap((f) => f.text.split('\n').map((line, i) => ({ f: f.path, i: i + 1, line })))
      .filter((x) => logging.test(x.line) && urlish.test(x.line)).map((x) => `${x.f}:${x.i}`);
    expect(bad).toEqual([]);
  });
  it("Sync's worker loads its globals second, before any relay code (pairing.ts builds Buffers at load)", () => {
    const imports = [...readFileSync(join(root, 'worker/tvsync-worker.ts'), 'utf8').matchAll(/^import\s+(?:[^'"]*from\s+)?['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    expect(imports.slice(0, 2)).toEqual(['./prelude', './tvsync-prelude']);
  });
  it('noble crypto only inside the node:crypto shim', () => {
    expect(where(/from '@noble\//)).toEqual(['shims/node-crypto-core.ts']);
  });
  it('the TV imports single relay files, never an index', () => {
    expect(where(/from '@sbtltv\/mailbox(\/(protocol|client)(\/index)?)?'/)).toEqual([]);
  });
  it('the local test relay and the key reset live in debug code only', () => {
    expect(where(/127\.0\.0\.1:8787|Reset secrets key/).every((p) => p.startsWith('debug/'))).toBe(true);
  });
  // Follows runtime imports (import/export ... from, require, import(), either quote; `import type` / `export type`
  // skipped) from an entry through every file it reaches.
  function reach(entry: string): Set<string> {
    const seen = new Set<string>(); const todo = [resolve(root, entry)];
    const spec = /(?:^|\n)\s*(?:import|export)\s+(?!type\s)(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]|\brequire\(\s*['"]([^'"]+)['"]\s*\)|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
    while (todo.length) {
      const file = todo.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      if (!file.startsWith('/')) continue;   // a package name: recorded, not followed
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(spec)) {
        const name = m[1] ?? m[2] ?? m[3];
        if (!name.startsWith('.')) { seen.add(name); continue; }
        const base = resolve(dirname(file), name);
        const hit = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map((e) => base + e).find((p) => existsSync(p) && statSync(p).isFile());
        if (hit) todo.push(hit);
      }
    }
    return seen;
  }
  const rel = (p: string) => (p.startsWith('/') ? relative(root, p) : p);

  it('a plain release (App -> app-screen) never reaches the data layer, the workers, the self-tests or the debug screen', () => {
    const reached = [...reach('../App.tsx')].map(rel);
    expect(reached).toContain('app-screen.ts');
    const bad = reached.filter((p) => /^(@sbtltv\/data|@sbtltv\/local-adapter|@op-engineering\/op-sqlite|platform\/|host\/|worker\/|selftest\/|debug\/)/.test(p) || p.includes('electron/src'));
    expect(bad).toEqual([]);
  });
  it('the debug screen may run the self-tests in the UI, but never reaches the coordinator, job runner or host', () => {
    const reached = [...reach('app-screen.debug.ts')].map(rel);
    expect(reached).toContain('debug/DebugScreen.tsx');
    expect(reached.filter((p) => /^(host\/|worker\/(coordinator|sync-runner|data-worker|sync-worker|proofs)\.ts|@sbtltv\/data\/node)/.test(p))).toEqual([]);
  });
  // The worker bundles ship in every build: the debug screen's code (test logins over localhost) must never be in them.
  it('the data and sync worker bundles never reach the debug screen', () => {
    for (const entry of ['worker/data-worker.ts', 'worker/sync-worker.ts']) {
      const reached = [...reach(entry)].map(rel);
      expect(reached).toContain(entry);
      expect(reached.filter((p) => p.startsWith('debug/') || p.startsWith('app-screen'))).toEqual([]);
    }
  });
  it('the library never reaches the debug screen or its test logins', () => {
    const reached = [...reach('library/LibraryScreen.tsx')].map(rel);
    expect(reached).toContain('library/controller.ts');
    expect(reached.filter((p) => p.startsWith('debug/'))).toEqual([]);
  });
  it('no Expo on the data side', () => {
    expect(where(/from 'expo/).filter((p) => /^(worker|selftest|native|platform|host)\//.test(p))).toEqual([]);
  });
});
