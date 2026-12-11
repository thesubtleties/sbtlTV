// The TV's watchlist, progress and favorites (spec 2026-12-06 section 8, owner 2026-12-09): a file of its own (never
// the data cache, which a schema bump or rollback wipes), each entry a Sync record plus a part only this TV knows.
// Sync's rule decides every write (isNewer), so what arrives from other computers needs no translation.
import { isNewer, pruneTombstones, recordKey, type SyncRecord } from '@sbtltv/core';
import type { Db } from '@sbtltv/data';
import type { ListEntry, ListKind, ListRecord, ListsStore, LocalPart, LocalProgress } from './types';

const SCHEMA = `
create table if not exists entries (
  key text primary key, kind text not null, record text not null, at integer not null,
  removed integer not null, tmdb integer, local text
);
create index if not exists entries_kind on entries(kind, removed, at desc);
create index if not exists entries_tmdb on entries(kind, tmdb);
-- Titles without a TMDB match: progress on this TV only, never synced (owner 2026-12-11)
create table if not exists local_progress (key text primary key, at integer not null, value text not null);`;

const KINDS: readonly string[] = ['wl', 'pm', 'pe', 'fav'];
/** Rows per statement: 7 values each stays far under SQLite's variable limit */
const CHUNK = 500;
const tmdbOf = (r: ListRecord) => (r.k === 'wl' || r.k === 'pm' ? r.tmdb : r.k === 'pe' ? r.series : null);
const isRemoved = (r: ListRecord) => r.removed === true;
/** Shared with the screens' reader (reader.ts), so the two can't read the file differently. */
export const ENTRIES_SQL = 'select key, record, local from entries where kind = ? and removed = 0 order by at desc, key';
export const COUNTS_SQL = 'select kind, count(*) as n from entries where removed = 0 group by kind';
/** Shared with the screens' reader. */
export const LOCAL_PROGRESS_SQL = 'select value from local_progress where key = ?';
export const localProgressOf = (row: { value: string } | undefined): LocalProgress | null => (row ? parse<LocalProgress>(row.value) : null);
export const emptyCounts = (): Record<ListKind, number> => ({ wl: 0, pm: 0, pe: 0, fav: 0 });
export type Row = { key: string; record: string; local: string | null };
/** A stored row's JSON; a damaged one reads as nothing (skipped, and replaced by the next newer record) instead of
 *  breaking every read of the file. */
const parse = <T>(text: string | null): T | null => { if (text === null) return null; try { return JSON.parse(text) as T; } catch { return null; } };
export const entry = (x: Row): ListEntry | null => {
  const record = parse<ListRecord>(x.record);
  return record && { key: x.key, record, local: parse<LocalPart>(x.local) };
};
export const entries = (rows: Row[]): ListEntry[] => rows.map(entry).filter((e): e is ListEntry => e !== null);

export function openListsStore(db: Db): ListsStore {
  db.exec('pragma journal_mode = wal');
  // A big join rewrites thousands of rows: the write-ahead log goes back to this size after it
  db.exec('pragma journal_size_limit = 4194304');
  db.exec(SCHEMA);
  const allRecords = db.prepare('select record from entries');
  const live = db.prepare('select record from entries where removed = 0');
  const ofKind = db.prepare(ENTRIES_SQL);
  const byKind = db.prepare(COUNTS_SQL);
  // Adds to what is there (the player's stream ids never wipe subtitle fields; review F6)
  const setLocal = db.prepare("update entries set local = json_patch(coalesce(local, '{}'), ?) where key = ? and removed = 0");
  const removals = db.prepare('select key, record from entries where removed = 1');
  const drop = db.prepare('delete from entries where key = ?');
  const dropRemovals = db.prepare('delete from entries where removed = 1');
  const getLocalProgress = db.prepare(LOCAL_PROGRESS_SQL);
  const putLocalProgress = db.prepare('insert into local_progress (key, at, value) values (?, ?, ?) on conflict(key) do update set at = excluded.at, value = excluded.value where excluded.at > local_progress.at');

  let writes = 0;
  type Held = { record: ListRecord; local: string | null };
  /**
   * Records written in one transaction with few native calls (on the stick 20k single-row calls took ~4 s): the rows
   * they touch read in chunks, Sync's rule applied in memory in order (exactly as one at a time), the changed rows
   * written back in multi-row upserts.
   */
  const writeAll = (records: ListRecord[]): boolean[] => {
    // Records cross from the worker's messages as JSON: a setting (or anything else) never gets in
    for (const r of records) if (!KINDS.includes(r.k)) throw new Error('not a list record');
    const keys = [...new Set(records.map(recordKey))];
    const held = new Map<string, Held>();
    for (let i = 0; i < keys.length; i += CHUNK) {
      const part = keys.slice(i, i + CHUNK);
      for (const x of db.prepare(`select key, record, local from entries where key in (${part.map(() => '?').join(',')})`).all(...part) as Row[]) {
        const record = parse<ListRecord>(x.record);
        if (record) held.set(x.key, { record, local: x.local });
      }
    }
    const changed = new Set<string>();
    const wrote = records.map((r) => {
      const key = recordKey(r), row = held.get(key);
      if (row && !isNewer(r, row.record)) return false;
      // A removal takes what only this TV knew with it (as desktop deletes the row); a newer record keeps it
      held.set(key, { record: r, local: isRemoved(r) ? null : row?.local ?? null });
      changed.add(key);
      return true;
    });
    const rows = [...changed].map((key) => { const h = held.get(key)!; return [key, h.record.k, JSON.stringify(h.record), h.record.at, isRemoved(h.record) ? 1 : 0, tmdbOf(h.record), h.local] as const; });
    for (let i = 0; i < rows.length; i += CHUNK) {
      const part = rows.slice(i, i + CHUNK);
      db.prepare(`insert into entries (key, kind, record, at, removed, tmdb, local) values ${part.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')}
        on conflict(key) do update set record = excluded.record, at = excluded.at, removed = excluded.removed, tmdb = excluded.tmdb, local = excluded.local`).run(...part.flat());
    }
    writes += rows.length;
    return wrote;
  };
  // One transaction; inside another it joins that one (a move's writes land together)
  let depth = 0;
  const tx = <T>(fn: () => T): T => {
    if (depth > 0) { depth++; try { return fn(); } finally { depth--; } }
    db.exec('begin immediate'); depth = 1;
    try { const v = fn(); depth = 0; db.exec('commit'); return v; } catch (e) { depth = 0; db.exec('rollback'); throw e; }
  };
  const recordsOf = (rows: unknown[]) => (rows as { record: string }[]).map((x) => parse<ListRecord>(x.record)).filter((r): r is ListRecord => r !== null);

  return {
    atomically: (fn) => tx(fn),
    local: (r) => tx(() => writeAll([r])[0]),
    applyIncoming: (records) => { if (records.length) tx(() => writeAll(records)); return records; },
    records: () => recordsOf(allRecords.all()),
    liveRecords: () => recordsOf(live.all()),
    forgetRemovals: () => Number(dropRemovals.run().changes),
    localProgress: (key) => localProgressOf(getLocalProgress.get(key) as { value: string } | undefined),
    saveLocalProgress: (key, p) => { const w = Number(putLocalProgress.run(key, p.at, JSON.stringify(p)).changes) > 0; if (w) writes++; return w; },
    entries: (kind) => entries(ofKind.all(kind) as Row[]),
    writeCount: () => writes,
    counts: () => {
      const c = emptyCounts();
      for (const x of byKind.all() as { kind: ListKind; n: number }[]) c[x.kind] = Number(x.n);
      return c;
    },
    setLocal: (key, part) => { tx(() => setLocal.run(JSON.stringify(part), key)); },
    prune: (now) => {
      // Sync's own rule and age (core pruneTombstones), not a copy of it
      const held = new Map((removals.all() as { key: string; record: string }[]).flatMap((x) => { const r = parse<ListRecord>(x.record); return r ? [[x.key, r] as const] : []; }));
      const kept = pruneTombstones(held, now);
      const gone = [...held.keys()].filter((k) => !kept.has(k));
      if (gone.length) tx(() => { for (const k of gone) drop.run(k); });
      return gone.length;
    },
    close: () => db.close(),
  };
}
