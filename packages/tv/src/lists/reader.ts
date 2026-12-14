// What screens read of the lists (owner 2026-12-10): their own read-only connection to the file Sync's worker writes
// (WAL: readers never wait for the writer). Before the worker first made the file there is nothing to read: empty.
import type { Db } from '@sbtltv/data';
import { COUNTS_SQL, ENTRIES_SQL, LOCAL_PROGRESS_SQL, emptyCounts, entries, localProgressOf, type Row } from './store';
import type { ListEntry, ListKind, LocalProgress } from './types';

export interface ListsReader {
  /** Not removed, newest first. */
  entries(kind: ListKind): ListEntry[];
  counts(): Record<ListKind, number>;
  /** Progress of a title without a TMDB match (this TV only). */
  localProgress(key: string): LocalProgress | null;
}

const noTable = (e: unknown) => e instanceof Error && /no such table/i.test(e.message);

export function openListsReader(db: Db): ListsReader {
  return {
    entries: (kind) => {
      try { return entries(db.prepare(ENTRIES_SQL).all(kind) as Row[]); } catch (e) { if (noTable(e)) return []; throw e; }
    },
    counts: () => {
      const c = emptyCounts();
      try { for (const x of db.prepare(COUNTS_SQL).all() as { kind: ListKind; n: number }[]) c[x.kind] = Number(x.n); }
      catch (e) { if (!noTable(e)) throw e; }
      return c;
    },
    localProgress: (key) => {
      try { return localProgressOf(db.prepare(LOCAL_PROGRESS_SQL).get(key) as { value: string } | undefined); } catch (e) { if (noTable(e)) return null; throw e; }
    },
  };
}
