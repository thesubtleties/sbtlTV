import { describe, expect, it } from 'vitest';
import { SyncEngine } from '@sbtltv/mailbox/client/sync-engine';
import { SyncStore, type Sealer } from '@sbtltv/mailbox/client/sync-store';
import { keystoreSealer, openTvSyncFiles, type NativeFileOps } from './tv-files';

const tick = () => new Promise((r) => setTimeout(r, 0));
/** Native file calls on a fake disk; writes wait for a gate (one per write), the rest finish at once. */
function gated() {
  const disk = new Map<string, string>(); const gates: (() => void)[] = []; const state = { fail: false };
  const ops: NativeFileOps = {
    read: async (p) => disk.get(p) ?? null,
    writeAtomic: (p, t) => new Promise<void>((res, rej) => gates.push(() => { if (state.fail) rej(new Error('EIO')); else { disk.set(p, t); res(); } })),
    remove: async (p) => { disk.delete(p); },
    rename: async (a, b) => { const v = disk.get(a); if (v === undefined) throw new Error('ENOENT'); disk.set(b, v); disk.delete(a); },
  };
  return { ops, disk, gates, state };
}

describe('the TV sync file', () => {
  it('is read once at open; read() answers from memory', async () => {
    const g = gated(); g.disk.set('/s.json', 'old');
    const f = await openTvSyncFiles('/s.json', g.ops, () => {});
    g.disk.set('/s.json', 'changed behind its back');
    expect(f.read()).toBe('old');
  });

  it('writes are serialized and the last one wins; a failed write leaves the previous file (Review Focus 2)', async () => {
    const g = gated(); const logs: string[] = [];
    const f = await openTvSyncFiles('/s.json', g.ops, (m) => logs.push(m));
    f.write('1'); f.write('2'); f.write('3');
    expect(g.gates).toHaveLength(1);   // one native write at a time
    g.gates.shift()!();                // '1' lands
    await tick();
    expect(g.gates).toHaveLength(1);   // then only the latest ('2' skipped)
    g.gates.shift()!(); await f.idle();
    expect(g.disk.get('/s.json')).toBe('3');
    g.state.fail = true; f.write('4'); await tick(); g.gates.shift()!(); await f.idle();
    expect(g.disk.get('/s.json')).toBe('3');
    expect(f.read()).toBe('4');        // memory is what the engine last saved; the disk catches up on the next write
    expect(logs).toEqual(['Sync: saving the sync file failed']);
  });

  it('remove after a queued write: no file, and the write does not bring it back', async () => {
    const g = gated();
    const f = await openTvSyncFiles('/s.json', g.ops, () => {});
    f.write('1'); f.remove();
    g.gates.shift()!(); await f.idle();
    expect(g.disk.has('/s.json')).toBe(false);
    expect(f.read()).toBeNull();
  });

  it('keepAside moves the file to .bad', async () => {
    const g = gated(); g.disk.set('/s.json', 'junk');
    const f = await openTvSyncFiles('/s.json', g.ops, () => {});
    f.keepAside(); await f.idle();
    expect([g.disk.get('/s.json.bad'), g.disk.has('/s.json'), f.read()]).toEqual(['junk', false, null]);
  });

  it('a file that cannot be read at open: read() throws, so the engine leaves it alone', async () => {
    const g = gated(); g.ops.read = async () => { throw new Error('EACCES'); };
    const f = await openTvSyncFiles('/s.json', g.ops, () => {});
    expect(() => f.read()).toThrow('EACCES');
  });
});

describe('the Keystore sealer', () => {
  it('seals and opens through the native box; always available', () => {
    const s = keystoreSealer({ sealSecretSync: (t) => `K:${t}`, openSecretSync: (x) => { if (!x.startsWith('K:')) throw new Error('ERR_SECRET_LOST'); return x.slice(2); } });
    expect([s.available(), s.open(s.seal('k'))]).toEqual([true, 'k']);
  });

  it('a sealer that throws gives the engine status keyring; leave() clears (Review Focus 3)', async () => {
    const g = gated(); g.gates.push = function (fn) { fn(); return 0; };   // writes land at once here
    const good: Sealer = { available: () => true, seal: (t) => `K:${t}`, open: (x) => x.slice(2) };
    const deps = (sealer: Sealer, files: Awaited<ReturnType<typeof openTvSyncFiles>>) => ({
      store: new SyncStore(files, sealer), transport: () => ({}) as never, defaultName: 'TV', log: () => {}, onApply: () => {},
      onSettings: () => {}, onSnapshotNeeded: () => {}, onChange: () => {}, timers: false,
    });
    const f1 = await openTvSyncFiles('/s.json', g.ops, () => {});
    await new SyncEngine(deps(good, f1)).joinPayload();   // a pending group: a sealed file on disk
    await f1.idle();
    const lost: Sealer = { available: () => true, seal: good.seal, open: () => { throw new Error('ERR_SECRET_LOST'); } };
    const f2 = await openTvSyncFiles('/s.json', g.ops, () => {});
    const e = new SyncEngine(deps(lost, f2));
    e.start();
    expect(e.view().status).toBe('keyring');
    await e.leave(); await f2.idle();
    expect([e.view().status, g.disk.has('/s.json')]).toEqual(['off', false]);
  });
  it('a failed write does not drop the save queued behind it (review)', async () => {
    const g = gated();
    const f = await openTvSyncFiles('/s.json', g.ops, () => {});
    g.state.fail = true; f.write('4'); f.write('5');
    g.gates.shift()!(); g.state.fail = false;
    await tick(); g.gates.shift()!(); await f.idle();
    expect(g.disk.get('/s.json')).toBe('5');
  });

  it('a file unreadable at open: once Sync writes a new one, read() answers it', async () => {
    const g = gated(); g.ops.read = async () => { throw new Error('EACCES'); };
    g.gates.push = function (fn) { fn(); return 0; };
    const f = await openTvSyncFiles('/s.json', g.ops, () => {});
    f.write('x');
    expect(f.read()).toBe('x');
  });
});
