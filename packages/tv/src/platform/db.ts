import { open } from '@op-engineering/op-sqlite';
import type { Db, OpenDbOptions } from '@sbtltv/data';
import { OpDb } from './op-db';

export function openOpDb(path: string, opts: OpenDbOptions): Db {
  const slash = path.lastIndexOf('/');
  // Its own connection every time: the reader's query_only and the writers' transactions never leak into each other.
  const db = open({ name: path.slice(slash + 1), location: path.slice(0, slash) });
  db.executeSync(`pragma busy_timeout = ${opts.busyTimeoutMs}`);
  db.executeSync('pragma temp_store = file');   // sorts, index builds and scratch files on disk, never RAM (spec)
  if (opts.readOnly) db.executeSync('pragma query_only = 1');
  return new OpDb(db);
}
