// The TV's watchlist, progress and favorites (spec 2026-12-06 section 8, owner 2026-12-09): a file of its own (never
// the data cache, which a schema bump or rollback wipes), each entry a Sync record plus a part only this TV knows.
// Sync's rule decides every write (isNewer), so what arrives from other computers needs no translation.
import { isNewer, pruneTombstones, recordKey, type SyncRecord } from '@sbtltv/core';
import type { Db } from '@sbtltv/data';
import type { ListEntry, ListKind, ListsStore, LocalPart } from './types';

const SCHEMA = `
create table if not exists entries (
  key text primary key, kind text not null, record text not null, at integer not null,
  removed integer not null, tmdb integer, local text
);
create index if not exists entries_kind on entries(kind, removed, at desc);
create index if not exists entries_tmdb on entries(kind, tmdb);`;

const KINDS: readonly string[] = ['wl', 'pm', 'pe', 'fav'];
const tmdbOf = (r: SyncRecord) => (r.k === 'wl' || r.k === 'pm' ? r.tmdb : r.k === 'pe' ? r.series : null);
const isRemoved = (r: SyncRecord) => 'removed' in r && r.removed === true;
type Row = { key: string; record: string; local: string | null };
const entry = (x: Row): ListEntry => ({ key: x.key, record: JSON.parse(x.record) as SyncRecord, local: x.local ? (JSON.parse(x.local) as LocalPart) : null });

export function openListsStore(db: Db): ListsStore {
  db.exec('pragma journal_mode = wal');
  db.exec(SCHEMA);
  const get = db.prepare('select record, local from entries where key = ?');
  const put = db.prepare(`insert into entries (key, kind, record, at, removed, tmdb, local) values (?, ?, ?, ?, ?, ?, ?)
    on conflict(key) do update set record = excluded.record, at = excluded.at, removed = excluded.removed, tmdb = excluded.tmdb, local = excluded.local`);
  const allRecords = db.prepare('select record from entries');
  const live = db.prepare('select record from entries where removed = 0');
  const ofKind = db.prepare('select key, record, local from entries where kind = ? and removed = 0 order by at desc, key');
  const byKind = db.prepare('select kind, count(*) as n from entries where removed = 0 group by kind');
  const setLocal = db.prepare('update entries set local = ? where key = ? and removed = 0');
  const removals = db.prepare('select key, record from entries where removed = 1');
  const drop = db.prepare('delete from entries where key = ?');
  const dropRemovals = db.prepare('delete from entries where removed = 1');

  const write = (r: SyncRecord): boolean => {
    if (!KINDS.includes(r.k)) throw new Error('not a list record');
    const key = recordKey(r);
    const row = get.get(key) as { record: string; local: string | null } | undefined;
    if (row && !isNewer(r, JSON.parse(row.record) as SyncRecord)) return false;
    const removed = isRemoved(r);
    // A removal takes what only this TV knew with it (as desktop deletes the row); a newer record keeps it
    put.run(key, r.k, JSON.stringify(r), r.at, removed ? 1 : 0, tmdbOf(r), removed ? null : row?.local ?? null);
    return true;
  };
  const tx = <T>(fn: () => T): T => {
    db.exec('begin immediate');
    try { const v = fn(); db.exec('commit'); return v; } catch (e) { db.exec('rollback'); throw e; }
  };
  const recordsOf = (rows: unknown[]) => (rows as { record: string }[]).map((x) => JSON.parse(x.record) as SyncRecord);

  return {
    local: (r) => tx(() => write(r)),
    applyIncoming: (records) => { tx(() => { for (const r of records) write(r); }); return records; },
    records: () => recordsOf(allRecords.all()),
    liveRecords: () => recordsOf(live.all()),
    forgetRemovals: () => Number(dropRemovals.run().changes),
    entries: (kind) => (ofKind.all(kind) as Row[]).map(entry),
    counts: () => {
      const c: Record<ListKind, number> = { wl: 0, pm: 0, pe: 0, fav: 0 };
      for (const x of byKind.all() as { kind: ListKind; n: number }[]) c[x.kind] = Number(x.n);
      return c;
    },
    setLocal: (key, part) => { setLocal.run(JSON.stringify(part), key); },
    prune: (now) => {
      // Sync's own rule and age (core pruneTombstones), not a copy of it
      const held = new Map((removals.all() as { key: string; record: string }[]).map((x) => [x.key, JSON.parse(x.record) as SyncRecord]));
      const kept = pruneTombstones(held, now);
      const gone = [...held.keys()].filter((k) => !kept.has(k));
      if (gone.length) tx(() => { for (const k of gone) drop.run(k); });
      return gone.length;
    },
    close: () => db.close(),
  };
}
