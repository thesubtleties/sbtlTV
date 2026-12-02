import type { DB, PreparedStatement } from '@op-engineering/op-sqlite';
import type { Db, RunResult, SqlNamed, SqlScalar, Statement } from '@sbtltv/data';
import { bindValues, compileNamed } from './sql-params';

type Params = (SqlScalar | SqlNamed)[];
type Native = PreparedStatement & { finalize?: () => void };
type Result = ReturnType<PreparedStatement['executeSync']> & { metadata?: { name: string }[] };

// Statements a connection keeps compiled. The shared code reuses a fairly fixed set of SQL strings; dynamic ones
// (IN lists of varying length) come and go through the cap.
export const STATEMENT_CACHE_MAX = 128;

// What closes left behind: the patched native close() returns how many statements were still unfinalized (each one
// would make sqlite3_close_v2 leave a zombie connection). Always 0 unless a statement escaped the cache; the device
// self-tests check it. Not thrown: closes run inside the data layer's recovery paths.
export const closeReport = { closes: 0, leftOpen: 0 };

// The Db contract over op-sqlite (JSI; it installs into whichever runtime opens it, a worker's included in PR C).
// - all(): db.executeSync, which builds plain JS rows natively and finalizes its statement on return (no host-object
//   rows, no copy in JS: lists are the big results).
// - get()/run(): a prepared statement from the connection's cache (per-row lookups in hot loops stay compiled); get()
//   copies its one row into a plain object (prepared rows are host objects that spread/JSON see as empty).
// - Only the sync op-sqlite calls are used: the patched finalize() must never run while an async bind/execute of
//   the same statement is pending on op-sqlite's own thread.
class OpStatement implements Statement {
  private columns: string[] | null = null;
  constructor(private db: OpDb, private sql: string, private names: string[]) {}
  get(...p: Params): unknown {
    const st = this.db.statement(this.sql);
    st.bindSync(bindValues(this.names, p));
    const r = st.executeSync() as Result;
    const rows = r.rows as unknown as Record<string, unknown>[];
    if (rows.length === 0) return undefined;
    const cols = (this.columns ??= (r.metadata ?? []).map((m) => m.name));
    const row = rows[0]; const o: Record<string, unknown> = {};
    for (const c of cols) o[c] = row[c];
    return o;
  }
  all(...p: Params): unknown[] { return this.db.rows(this.sql, bindValues(this.names, p)); }
  run(...p: Params): RunResult {
    const st = this.db.statement(this.sql);
    st.bindSync(bindValues(this.names, p));
    const r = st.executeSync();
    return { changes: r.rowsAffected, lastInsertRowid: r.insertId ?? 0 };
  }
}

// op-sqlite finalizes a prepared statement only when Hermes collects it, and close() is sqlite3_close_v2: a statement
// still alive keeps the connection as a "zombie", and when it finally closes SQLite deletes the -wal/-shm files BY
// NAME, which may belong to a new file of the same name by then (the data layer's recovery paths delete and recreate
// it). So nothing is left to the GC: every statement lives in this cache and is finalized explicitly, on eviction and
// at close (finalize() comes from patches/@op-engineering+op-sqlite+19.0.5.patch). A holder of an evicted statement
// gets a fresh one on next use.
export class OpDb implements Db {
  private cache = new Map<string, Native>();   // insertion order = least recently used first
  private closed = false;
  constructor(private db: DB) {}

  prepare(sql: string): Statement {
    const c = compileNamed(sql);
    this.statement(c.sql);   // compiled now, so bad SQL throws here, as with node:sqlite
    return new OpStatement(this, c.sql, c.names);
  }
  exec(sql: string): void { this.db.executeSync(sql); }

  statement(sql: string): Native {
    if (this.closed) throw new Error('database is closed');
    const hit = this.cache.get(sql);
    if (hit) { this.cache.delete(sql); this.cache.set(sql, hit); return hit; }
    const st = this.db.prepareStatement(sql) as Native;
    this.cache.set(sql, st);
    if (this.cache.size > STATEMENT_CACHE_MAX) {
      const [oldSql, old] = this.cache.entries().next().value as [string, Native];
      this.cache.delete(oldSql); finalize(old);
    }
    return st;
  }
  rows(sql: string, values: ReturnType<typeof bindValues>): unknown[] {
    if (this.closed) throw new Error('database is closed');
    return this.db.executeSync(sql, values as never).rows;
  }
  close(): void {
    for (const st of this.cache.values()) finalize(st);
    this.cache.clear(); this.closed = true;
    const left = this.db.close() as unknown;
    closeReport.closes++;
    if (typeof left === 'number' && left > 0) { closeReport.leftOpen += left; console.warn(`op-sqlite close left ${left} statements unfinalized`); }
  }
}

function finalize(st: Native): void {
  if (typeof st.finalize !== 'function') throw new Error('op-sqlite is missing the finalize patch (patches/@op-engineering+op-sqlite+19.0.5.patch): run `npm run patch` after installing');
  st.finalize();
}
