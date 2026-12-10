// packages/mailbox/src/client/sync-store-node.ts
/** The sync file on desktop: next to the settings, owner-only, replaced by rename. */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { SyncFiles } from './sync-store.js';

export function nodeSyncFiles(file: string): SyncFiles {
  return {
    read: () => (existsSync(file) ? readFileSync(file, 'utf8') : null),
    write: (text) => { const tmp = `${file}.tmp`; writeFileSync(tmp, text, { mode: 0o600 }); renameSync(tmp, file); },
    remove: () => rmSync(file, { force: true }),
    keepAside: () => renameSync(file, `${file}.bad`),
  };
}
