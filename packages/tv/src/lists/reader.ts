// What screens read of the lists (owner 2026-12-10): their own read-only connection to the file Sync's worker writes
// (WAL: readers never wait for the writer). Before the worker first made the file there is nothing to read: empty.
import type { SyncRecord } from '@sbtltv/core';
import type { Db } from '@sbtltv/data';
import type { ListEntry, ListKind, LocalPart } from './types';

export interface ListsReader {
  /** Not removed, newest first. */
  entries(kind: ListKind): ListEntry[];
  counts(): Record<ListKind, number>;
}

const empty = (): Record<ListKind, number> => ({ wl: 0, pm: 0, pe: 0, fav: 0 });
const noTable = (e: unknown) => e instanceof Error && /no such table/i.test(e.message);

export function openListsReader(db: Db): ListsReader {
  return {
    entries: (kind) => {
      try {
        return (db.prepare('select key, record, local from entries where kind = ? and removed = 0 order by at desc, key').all(kind) as { key: string; record: string; local: string | null }[])
          .map((x) => ({ key: x.key, record: JSON.parse(x.record) as SyncRecord, local: x.local ? (JSON.parse(x.local) as LocalPart) : null }));
      } catch (e) { if (noTable(e)) return []; throw e; }
    },
    counts: () => {
      const c = empty();
      try { for (const x of db.prepare('select kind, count(*) as n from entries where removed = 0 group by kind').all() as { kind: ListKind; n: number }[]) c[x.kind] = Number(x.n); }
      catch (e) { if (!noTable(e)) throw e; }
      return c;
    },
  };
}
