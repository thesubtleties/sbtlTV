// Sync's file on the TV (spec 2026-12-06 section 8). The shared engine reads and saves synchronously, and native file
// calls are asynchronous (off the JS thread), so the file is read once before the engine starts and every save goes to
// a queue: one native write at a time, each replacing the file whole (FileOps.writeAtomic), and a save made while one
// is writing replaces any save still waiting (only the latest matters). A save that fails is logged; the engine's
// `dirty` flag sends the changes again and the next save writes them.
import type { Sealer, SyncFiles } from '@sbtltv/mailbox/client/sync-store';

export interface NativeFileOps {
  read(path: string): Promise<string | null>;
  writeAtomic(path: string, text: string): Promise<void>;
  remove(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
}
type Op = { op: 'write'; text: string } | { op: 'remove' } | { op: 'aside' };

export async function openTvSyncFiles(path: string, ops: NativeFileOps, log: (m: string) => void): Promise<SyncFiles & { idle(): Promise<void> }> {
  let text: string | null = null;
  let unreadable: unknown = null;
  try { text = await ops.read(path); } catch (e) { unreadable = e; }
  let waiting: Op | null = null;
  let draining: Promise<void> | null = null;

  const run = (o: Op): Promise<void> => (o.op === 'write' ? ops.writeAtomic(path, o.text) : o.op === 'remove' ? ops.remove(path) : ops.rename(path, `${path}.bad`));
  const drain = () => {
    draining ??= (async () => {
      while (waiting) {
        const o = waiting; waiting = null;
        try { await run(o); } catch { log(o.op === 'write' ? 'Sync: saving the sync file failed' : 'Sync: clearing the sync file failed'); }
      }
      draining = null;
    })();
  };
  const queue = (o: Op) => { waiting = o; unreadable = null; drain(); };

  return {
    read: () => { if (unreadable) throw unreadable; return text; },
    write: (t) => { text = t; queue({ op: 'write', text: t }); },
    remove: () => { text = null; queue({ op: 'remove' }); },
    keepAside: () => { text = null; queue({ op: 'aside' }); },
    idle: async () => { while (draining) await draining; },
  };
}

/** The Keystore box, synchronous (the engine seals and opens synchronously). Any failure to open = "keyring". */
export function keystoreSealer(n: { sealSecretSync(text: string): string; openSecretSync(sealed: string): string }): Sealer {
  return { available: () => true, seal: (t) => n.sealSecretSync(t), open: (s) => n.openSecretSync(s) };
}
