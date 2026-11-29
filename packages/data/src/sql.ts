import type { Db } from './platform.js';

// Rolls back the open transaction. SQLite has sometimes rolled back already (a full disk does), and then `rollback`
// itself throws "no transaction is active", which would hide the real error: the caller rethrows that one.
// Providers occasionally send an entry without a name (Xtream returns null).
// Every name column is NOT NULL, so one such row used to abort the whole sync,
// retried and failed every few minutes; store it with an empty name instead.
// Any value the provider did send is kept as text (some panels send numeric
// names such as 24, which SQLite used to store as '24').
export const named = (...candidates: Array<string | number | null | undefined>): string => {
  const value = candidates.find((candidate) => candidate !== null && candidate !== undefined);
  return value === undefined ? '' : String(value);
};

export function rollbackQuietly(db: Db): void {
  try { db.exec('rollback'); } catch { /* already rolled back */ }
}
