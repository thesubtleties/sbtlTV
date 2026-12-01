import { open, type DB, type PreparedStatement } from '@op-engineering/op-sqlite';
import type { Db, OpenDbOptions, RunResult, SqlNamed, SqlScalar, Statement } from '@sbtltv/data';
import { bindValues, compileNamed } from './sql-params';

type Params = (SqlScalar | SqlNamed)[];

// The Db contract over op-sqlite (JSI; it installs into whichever runtime opens it, a worker's included in PR C).
// The shared code never reads blobs back, so rows are passed through as op-sqlite returns them.
class OpStatement implements Statement {
  constructor(private st: PreparedStatement, private names: string[]) {}
  private exec(p: Params) { this.st.bindSync(bindValues(this.names, p)); return this.st.executeSync(); }
  get(...p: Params): unknown { return this.exec(p).rows[0] ?? undefined; }
  all(...p: Params): unknown[] { return this.exec(p).rows; }
  run(...p: Params): RunResult { const r = this.exec(p); return { changes: r.rowsAffected, lastInsertRowid: r.insertId ?? 0 }; }
}

class OpDb implements Db {
  constructor(private db: DB) {}
  prepare(sql: string): Statement { const c = compileNamed(sql); return new OpStatement(this.db.prepareStatement(c.sql), c.names); }
  exec(sql: string): void { this.db.executeSync(sql); }
  close(): void { this.db.close(); }
}

export function openOpDb(path: string, opts: OpenDbOptions): Db {
  const slash = path.lastIndexOf('/');
  // Its own connection every time: the reader's query_only and the writers' transactions never leak into each other.
  const db = open({ name: path.slice(slash + 1), location: path.slice(0, slash) });
  db.executeSync(`pragma busy_timeout = ${opts.busyTimeoutMs}`);
  db.executeSync('pragma temp_store = file');   // sorts, index builds and scratch files on disk, never RAM (spec)
  if (opts.readOnly) db.executeSync('pragma query_only = 1');
  return new OpDb(db);
}
