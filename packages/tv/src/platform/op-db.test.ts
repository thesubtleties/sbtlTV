import { expect, test } from 'vitest';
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
