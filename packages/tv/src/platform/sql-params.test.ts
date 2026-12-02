import { expect, test } from 'vitest';
import { bindValues, compileNamed } from './sql-params';

test('named params become ?N; a repeated name binds once (applyTmdbMatches repeats $id)', () => {
  const c = compileNamed('update t set a = coalesce($id, a) where $id is not null and k = $key');
  expect(c).toEqual({ sql: 'update t set a = coalesce(?1, a) where ?1 is not null and k = ?2', names: ['$id', '$key'] });
  expect(bindValues(c.names, [{ $id: 5, $key: 'x' }])).toEqual([5, 'x']);
});
test('a null named value binds NULL (it is not a missing value)', () => {
  expect(bindValues(['$id'], [{ $id: null }])).toEqual([null]);
});
test('a missing named value is an error naming it', () => {
  expect(() => bindValues(['$id', '$key'], [{ $id: 1 }])).toThrow('missing value for $key');
});
test('$ inside strings, quoted identifiers and comments is left alone', () => {
  const sql = `select '$a', 'it''s $b', "$c", [$d], \`$e\` from t -- $f\n where x = $g /* $h */`;
  expect(compileNamed(sql)).toEqual({ sql: sql.replace('$g', '?1'), names: ['$g'] });
});
test('positional SQL passes through untouched', () => {
  expect(compileNamed('select ? , ? where a = \'$x\'')).toEqual({ sql: 'select ? , ? where a = \'$x\'', names: [] });
  expect(bindValues([], ['a', 2, null])).toEqual(['a', 2, null]);
});
test('named and positional in one statement are refused', () => {
  expect(() => compileNamed('select ? where a = $a')).toThrow('named and positional');
  expect(() => bindValues(['$a'], [{ $a: 1 }, 2])).toThrow('named and positional');
});
test('bigint within the safe range becomes a number; beyond it is an error', () => {
  expect(bindValues([], [12n])).toEqual([12]);
  expect(() => bindValues([], [2n ** 60n])).toThrow(RangeError);
});
test('blobs bind as their own bytes (a view into a larger buffer is copied)', () => {
  const big = new Uint8Array([9, 1, 2, 3, 9]); const v = bindValues([], [big.subarray(1, 4)])[0] as ArrayBuffer;
  expect(Array.from(new Uint8Array(v))).toEqual([1, 2, 3]);
});
test('keys may be given without the $ prefix (node:sqlite accepts both)', () => {
  expect(bindValues(['$a'], [{ a: 1 }])).toEqual([1]);
});

// Review additions (PR #224 lens 4).
test('names may contain digits ($s1 is one name, not $s then 1)', () => {
  expect(compileNamed('select $s1, $s10, $s1')).toEqual({ sql: 'select ?1, ?2, ?1', names: ['$s1', '$s10'] });
});
test('a /* */ comment ends at */: a parameter after it is still compiled', () => {
  expect(compileNamed('select /* $x */ $y')).toEqual({ sql: 'select /* $x */ ?1', names: ['$y'] });
});
test('positional values for named SQL are refused (never bound by position by accident)', () => {
  expect(() => bindValues(['$a'], [1])).toThrow('named and positional');
});
