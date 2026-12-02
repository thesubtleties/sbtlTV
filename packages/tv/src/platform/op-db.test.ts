import { expect, test, vi } from 'vitest';
import { OpDb } from './op-db';

// A fake op-sqlite DB: records the order of finalize/close calls.
function fakeDb(withFinalize = true) {
  const calls: string[] = [];
  let n = 0;
  const db = {
    prepareStatement: (sql: string) => {
      const id = ++n;
      const st: Record<string, unknown> = {
        bindSync: () => {}, executeSync: () => ({ rows: [{ id }], rowsAffected: 0 }),
      };
      if (withFinalize) st.finalize = () => { calls.push(`finalize ${id} ${sql}`); };
      return st;
    },
    executeSync: () => ({ rows: [] }),
    close: () => { calls.push('close'); },
  };
  return { db, calls };
}

test('close finalizes every statement it prepared, before closing the connection (no zombie connection)', () => {
  const { db, calls } = fakeDb();
  const d = new OpDb(db as never);
  d.prepare('select 1').get(); d.prepare('select $a').all({ $a: 1 });
  d.close();
  expect(calls).toEqual(['finalize 1 select 1', 'finalize 2 select ?1', 'close']);
});
test('without the op-sqlite finalize patch, close fails loudly instead of leaving a zombie', () => {
  const { db } = fakeDb(false);
  const d = new OpDb(db as never); d.prepare('select 1');
  expect(() => d.close()).toThrow('finalize patch');
});

// op-sqlite's prepared statements return rows as native host objects: fields read fine, but JSON.stringify and the
// object spreads the shared queries use see no keys. A non-enumerable getter object behaves the same way here.
function hostRow(values: Record<string, unknown>) {
  const o = {};
  for (const [k, v] of Object.entries(values)) Object.defineProperty(o, k, { get: () => v, enumerable: false });
  return o;
}
test('get rows come back as plain objects (spreadable, JSON-able) in column order', () => {
  const db = {
    prepareStatement: () => ({ bindSync: () => {}, finalize: () => {},
      executeSync: () => ({ rowsAffected: 0, rows: [hostRow({ b: 2, a: 'x' })], metadata: [{ name: 'a' }, { name: 'b' }] }) }),
    executeSync: () => ({ rows: [] }), close: () => {},
  };
  const st = new OpDb(db as never).prepare('select a, b from t');
  expect(JSON.stringify(st.get())).toBe('{"a":"x","b":2}');
  expect({ ...(st.get() as object) }).toEqual({ a: 'x', b: 2 });
});
test('all runs through db.executeSync (rows built natively, no copy) with the compiled SQL and positional values', () => {
  const calls: unknown[] = []; const rows = [{ a: 'x', b: 2 }, { a: 'y', b: 3 }];
  const db = {
    prepareStatement: () => ({ bindSync: () => { throw new Error('prepared path used'); }, finalize: () => {}, executeSync: () => { throw new Error('prepared path used'); } }),
    executeSync: (sql: string, values: unknown[]) => { calls.push([sql, values]); return { rows, rowsAffected: 0 }; }, close: () => {},
  };
  const st = new OpDb(db as never).prepare('select a, b from t where k = $k and j = $k');
  expect(st.all({ $k: 3 })).toBe(rows);
  expect(calls).toEqual([['select a, b from t where k = ?1 and j = ?1', [3]]]);
});
test('the same SQL shares one native statement; bad SQL still throws at prepare()', () => {
  let made = 0;
  const db = { prepareStatement: (sql: string) => { if (sql === 'bogus') throw new Error('syntax error'); made++; return { bindSync: () => {}, finalize: () => {}, executeSync: () => ({ rows: [], rowsAffected: 0 }) }; }, executeSync: () => ({ rows: [] }), close: () => {} };
  const d = new OpDb(db as never);
  d.prepare('select 1').get(); d.prepare('select 1').run(); d.prepare('select 1');
  expect(made).toBe(1);
  expect(() => d.prepare('bogus')).toThrow('syntax error');
});
test('past the cap the least recently used statement is finalized at once; a holder of it re-prepares on next use', () => {
  const { db, calls } = fakeDb();
  const d = new OpDb(db as never);
  const first = d.prepare('select 0');
  for (let i = 1; i <= 128; i++) d.prepare(`select ${i}`);
  expect(calls).toEqual(['finalize 1 select 0']);        // evicted and finalized now, not left for the GC
  first.get();                                            // re-prepared transparently
  expect(calls.length).toBe(2);                           // ...which evicted the next oldest (select 1)
  expect(calls[1]).toBe('finalize 2 select 1');
  d.close();
  expect(calls.at(-1)).toBe('close');
  expect(calls.filter((c) => c.startsWith('finalize')).length).toBe(2 + 128);   // every live one finalized at close
});
test('after close, prepare and use refuse instead of opening a new statement on a closed connection', () => {
  const { db } = fakeDb(); const d = new OpDb(db as never); const st = d.prepare('select 1'); d.close();
  expect(() => d.prepare('select 2')).toThrow('closed'); expect(() => st.get()).toThrow('closed');
});
test('no rows: get is undefined, all is []', () => {
  const db = { prepareStatement: () => ({ bindSync: () => {}, finalize: () => {}, executeSync: () => ({ rowsAffected: 0, rows: [] }) }), executeSync: () => ({ rows: [] }), close: () => {} };
  const st = new OpDb(db as never).prepare('select 1 where 0');
  expect(st.get()).toBeUndefined(); expect(st.all()).toEqual([]);
});

// Review additions (PR #224 lens 4).
const plainDb = (result: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  prepareStatement: () => ({ bindSync: () => {}, finalize: () => {}, executeSync: () => result }),
  executeSync: () => ({ rows: [] }), close: () => {}, ...extra,
});
test('run reports rowsAffected as changes and insertId as lastInsertRowid (0 when op-sqlite leaves it out)', () => {
  expect(new OpDb(plainDb({ rows: [], rowsAffected: 2, insertId: 9 }) as never).prepare('insert').run()).toEqual({ changes: 2, lastInsertRowid: 9 });
  expect(new OpDb(plainDb({ rows: [], rowsAffected: 0 }) as never).prepare('delete').run()).toEqual({ changes: 0, lastInsertRowid: 0 });
});
test('get copies only the first row', () => {
  const rows = [hostRow({ a: 1 })]; Object.defineProperty(rows, 1, { get: () => { throw new Error('row 2 read'); } });
  Object.defineProperty(rows, 'length', { value: 2 });
  const st = new OpDb(plainDb({ rows, rowsAffected: 0, metadata: [{ name: 'a' }] }) as never).prepare('select a');
  expect(st.get()).toEqual({ a: 1 });
});
test('exec runs the SQL on the connection', () => {
  const ran: string[] = [];
  new OpDb(plainDb({ rows: [] }, { executeSync: (s: string) => { ran.push(s); return { rows: [] }; } }) as never).exec('create table t(a)');
  expect(ran).toEqual(['create table t(a)']);
});

test('close records how many statements the native close found still open (the zombie detector; 0 expected)', async () => {
  const { closeReport } = await import('./op-db');
  const before = { ...closeReport };
  const clean = { prepareStatement: () => ({ bindSync: () => {}, finalize: () => {}, executeSync: () => ({ rows: [], rowsAffected: 0 }) }), executeSync: () => ({ rows: [] }), close: () => 0 };
  new OpDb(clean as never).close();
  const leaky = { ...clean, close: () => 2 };
  new OpDb(leaky as never).close();
  expect(closeReport.closes - before.closes).toBe(2);
  expect(closeReport.leftOpen - before.leftOpen).toBe(2);
});
