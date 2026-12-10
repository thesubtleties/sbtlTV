// What screens read of the lists (owner 2026-12-10): their own read-only connection to the file Sync's worker writes
// (WAL: readers never wait for the writer). Before the worker first made the file there is nothing to read: empty.
import type { Db } from '@sbtltv/data';
import { COUNTS_SQL, ENTRIES_SQL, emptyCounts, entry, type Row } from './store';
import type { ListEntry, ListKind } from './types';

export interface ListsReader {
  /** Not removed, newest first. */
  entries(kind: ListKind): ListEntry[];
  counts(): Record<ListKind, number>;
}

const noTable = (e: unknown) => e instanceof Error && /no such table/i.test(e.message);

export function openListsReader(db: Db): ListsReader {
  return {
    entries: (kind) => {
      try { return (db.prepare(ENTRIES_SQL).all(kind) as Row[]).map(entry); } catch (e) { if (noTable(e)) return []; throw e; }
    },
    counts: () => {
      const c = emptyCounts();
      try { for (const x of db.prepare(COUNTS_SQL).all() as { kind: ListKind; n: number }[]) c[x.kind] = Number(x.n); }
      catch (e) { if (!noTable(e)) throw e; }
      return c;
    },
  };
}
