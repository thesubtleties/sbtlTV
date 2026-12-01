import type { DB, PreparedStatement } from '@op-engineering/op-sqlite';
import type { Db, RunResult, SqlNamed, SqlScalar, Statement } from '@sbtltv/data';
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

// op-sqlite finalizes a statement only when Hermes collects it, and close() is sqlite3_close_v2: with a statement
// still alive the connection lives on as a "zombie", and when it finally closes SQLite deletes the -wal/-shm files BY
// NAME, which by then may belong to a new file of the same name (the data layer's recovery paths delete and recreate
// it). So close() finalizes every statement first, with the finalize() our op-sqlite patch adds
// (patches/@op-engineering+op-sqlite+19.0.5.patch). Statements are tracked weakly: the reader prepares one per query
// for the app's lifetime, and those must stay collectable.
type Finalizable = PreparedStatement & { finalize?: () => void };
type Ref = { deref(): Finalizable | undefined };
const ref = (st: Finalizable): Ref => (typeof WeakRef === 'function' ? new WeakRef(st) : { deref: () => st });

export class OpDb implements Db {
  private statements: Ref[] = [];
  constructor(private db: DB) {}
  prepare(sql: string): Statement {
    const c = compileNamed(sql);
    const st = this.db.prepareStatement(c.sql) as Finalizable;
    // Forget collected ones now and then, so the list stays as long as the live statements.
    if (this.statements.length >= 256) this.statements = this.statements.filter((r) => r.deref() !== undefined);
    this.statements.push(ref(st));
    return new OpStatement(st, c.names);
  }
  exec(sql: string): void { this.db.executeSync(sql); }
  close(): void {
    for (const r of this.statements) {
      const st = r.deref();
      if (!st) continue;
      if (typeof st.finalize !== 'function') throw new Error('op-sqlite is missing the finalize patch (patches/@op-engineering+op-sqlite+19.0.5.patch): install with `npm ci` (scripts on)');
      st.finalize();
    }
    this.statements = [];
    this.db.close();
  }
}
