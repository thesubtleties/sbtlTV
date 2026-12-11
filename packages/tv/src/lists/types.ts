// The TV's lists (spec 2026-12-06 section 8, owner 2026-12-09): watchlist, progress and favorites, each entry a Sync
// record plus what only this TV knows about it.
import type { SettingRecord, SyncRecord } from '@sbtltv/core';

/** A Sync record the lists keep: everything but a setting. */
export type ListRecord = Exclude<SyncRecord, SettingRecord>;
export type ListKind = ListRecord['k'];
/** What only this TV knows about an entry; never synced. Filled by the player and screens later. */
export interface LocalPart { streamId?: string; sourceId?: string; seriesStreamId?: string; subDelay?: number; subSpeed?: number; subdlFile?: string; poster?: string }
/** Progress of a title without a TMDB match: on this TV only, never synced (as desktop's local rows). */
export interface LocalProgress { pos: number; dur: number; done: boolean; at: number; name: string }
export interface ListEntry { key: string; record: ListRecord; local: LocalPart | null }
export interface ListsStore {
  /** Runs `fn` as one transaction: every write in it lands, or none does. */
  atomically<T>(fn: () => T): T;
  /** A change made on this TV (record at = now): stored when newer; the caller hands it to Sync. */
  local(r: ListRecord): boolean;
  /** Winners from Sync: each kept when newer than what is held (one transaction). Returns them all, to confirm. */
  applyIncoming(records: ListRecord[]): ListRecord[];
  /** Every entry's record, removals included. */
  records(): ListRecord[];
  /** Sync's snapshot: entries that are there now, no removals (as desktop, owner 2026-12-09). */
  liveRecords(): ListRecord[];
  /** Joining a group starts without this TV's old removals, so the group's entries come back as on desktop. */
  forgetRemovals(): number;
  /** Not removed, newest first. */
  entries(kind: ListKind): ListEntry[];
  counts(): Record<ListKind, number>;
  /** How many rows this store changed so far (readers are told only after a real change). */
  writeCount(): number;
  /** Ignored for a missing or removed entry. */
  setLocal(key: string, part: LocalPart): void;
  /** Progress of a title without a TMDB match (key lm:/le:), newest kept; never in records() or Sync. */
  localProgress(key: string): LocalProgress | null;
  saveLocalProgress(key: string, p: LocalProgress): boolean;
  /** Removals older than Sync's tombstone age go (as the engine prunes its own). */
  prune(now: number): number;
  close(): void;
}
