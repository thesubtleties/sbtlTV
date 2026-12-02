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
test('rows come back as plain objects (spreadable, JSON-able) in column order', () => {
  const db = {
    prepareStatement: () => ({ bindSync: () => {}, finalize: () => {},
      executeSync: () => ({ rowsAffected: 0, rows: [hostRow({ b: 2, a: 'x' })], metadata: [{ name: 'a' }, { name: 'b' }] }) }),
    executeSync: () => ({ rows: [] }), close: () => {},
  };
  const d = new OpDb(db as never); const st = d.prepare('select a, b from t');
  expect(JSON.stringify(st.get())).toBe('{"a":"x","b":2}');
  expect({ ...(st.all()[0] as object) }).toEqual({ a: 'x', b: 2 });
  expect(st.get()).toEqual({ a: 'x', b: 2 });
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
