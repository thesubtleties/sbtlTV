// packages/mailbox/src/client/sync-store.ts
/**
 * This computer's sync state, in one file (SyncFiles: next to the settings on desktop, app-private on the TV). The group key and the computer's
 * private key are sealed by the OS keyring (Sealer); without one, sync doesn't start. Everything
 * else (own records, other computers' last boxes) is plain: the same data the app already keeps.
 */
import type { SyncRecord } from '@sbtltv/core';
import { exportPrivate, keyPairFromPrivate, type KeyPair } from '../protocol/pairing.js';

export interface Sealer { available(): boolean; seal(plain: string): string; open(sealed: string): string }
/**
 * Where the sync file lives (Node on desktop: sync-store-node.ts; native on the TV). read(): null = no file; throws =
 * there but unreadable now. write(): replaces the file whole (a crash leaves the old or the new one, never half) and
 * readable by this user only. keepAside(): an invalid file is moved aside, never trusted again.
 */
export interface SyncFiles { read(): string | null; write(text: string): void; remove(): void; keepAside(): void }
export class KeyringUnavailable extends Error { constructor() { super('keyring unavailable'); } }

export type Parts = { watchlist: boolean; progress: boolean; settings: boolean; favorites: boolean };
export const DEFAULT_PARTS: Parts = { watchlist: true, progress: true, settings: false, favorites: true };
export type SyncStatus = 'pending' | 'active' | 'removed' | 'ended';
export interface OtherComputer { name: string; pub: string; counter: number; seq: number; records: SyncRecord[]; seenAt: number }
/**
 * A group this computer moved away from (Amendment A). It keeps checking it until every remaining
 * computer has its new key. The remover also knows who it removed and the new key, so it can move a
 * rebuilt old group again without them.
 */
export interface PreviousGroup {
  key: string;          // sealed old group key
  removed: string[];    // computers removed at that move (empty when this computer only followed it)
  at: number;           // when this computer moved away
  /** The remover only: the computers that stayed (id -> public key), for moving a rebuilt old group again */
  members?: Record<string, string>;
  /** The remover only: their names, to say which to add again if someone else took the old group */
  names?: Record<string, string>;
  /** The remover only: the relay database (epoch) in which this computer last put the retired marker */
  markedIn?: string | null;
  /** A follower only: its pick-up proof for that move (base64), until the relay has accepted it */
  ack?: string;
}
export interface SyncFile {
  v: 1; status: SyncStatus;
  key: string; device: string;
  deviceId: string; pub: string; name: string;
  counter: number; parts: Parts;
  own: SyncRecord[];
  others: Record<string, OtherComputer>;
  since: number; lastSync: number | null; pendingUntil: number | null;
  applied: Record<string, number>;
  /** The relay database's id when this computer last reached its group (null = not known yet) */
  epoch: string | null;
  previous: PreviousGroup[];
  /** Computers to add again: an old group was retired by someone else after the relay lost its data */
  interrupted: string[];
  /** Every computer this one has removed: never sealed a key again, whatever old group lists it */
  removedIds: string[];
  /** This computer has changes the relay doesn't have yet (kept across restarts; sent on the next pull) */
  dirty?: boolean;
}

const STATUSES = new Set(['pending', 'active', 'removed', 'ended']);
const looksRight = (f: Partial<SyncFile> | null): f is SyncFile =>
  !!f && f.v === 1 && STATUSES.has(f.status as string) && typeof f.key === 'string' && typeof f.device === 'string'
  && typeof f.deviceId === 'string' && /^[0-9a-f]{32}$/.test(f.deviceId) && typeof f.name === 'string'
  && Number.isSafeInteger(f.counter) && Array.isArray(f.own) && !!f.others && typeof f.others === 'object'
  && Number.isSafeInteger(f.since) && !!f.parts && !!f.applied;

export class SyncStore {
  constructor(private files: SyncFiles, private sealer: Sealer) {}

  load(): SyncFile | null {
    let text: string | null;
    // Can't be read right now (locked, permissions): leave it alone, sync waits for the next start
    try { text = this.files.read(); } catch { return null; }
    if (text === null) return null;
    try {
      const f = JSON.parse(text) as Partial<SyncFile> | null;
      // A part added later (Favorites) starts at its default for computers already in a sync
      if (looksRight(f)) return { ...f, parts: { ...DEFAULT_PARTS, ...f.parts }, epoch: typeof f.epoch === 'string' ? f.epoch : null, previous: Array.isArray(f.previous) ? f.previous : [], interrupted: Array.isArray(f.interrupted) ? f.interrupted : [], removedIds: Array.isArray(f.removedIds) ? f.removedIds : [] };
    } catch { /* not JSON: below */ }
    // Read but not a sync file: kept aside (never trusted), and never a reason not to start
    try { this.files.keepAside(); } catch { /* still not trusted */ }
    return null;
  }

  save(f: SyncFile): void { this.files.write(JSON.stringify(f)); }

  clear(): void { this.files.remove(); }

  seal(K: Buffer, device: KeyPair): { key: string; device: string } {
    if (!this.sealer.available()) throw new KeyringUnavailable();
    return { key: this.sealer.seal(K.toString('base64')), device: this.sealer.seal(exportPrivate(device).toString('base64')) };
  }

  open(f: SyncFile): { K: Buffer; device: KeyPair } {
    if (!this.sealer.available()) throw new KeyringUnavailable();
    try {
      const K = Buffer.from(this.sealer.open(f.key), 'base64');
      if (K.length !== 32) throw new Error('bad key');
      return { K, device: keyPairFromPrivate(Buffer.from(this.sealer.open(f.device), 'base64')) };
    } catch {
      throw new KeyringUnavailable();
    }
  }
}
