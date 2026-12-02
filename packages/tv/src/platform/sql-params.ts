import type { SqlNamed, SqlScalar } from '@sbtltv/data';

export type OpScalar = string | number | null | ArrayBuffer;

// op-sqlite binds by position only. The shared code writes `$name` (node:sqlite's style): each distinct name becomes
// ?N (a repeated name reuses its number). A tokenizer, not a regex, so a `$` in a string literal, a quoted identifier
// or a comment is never touched.
export function compileNamed(sql: string): { sql: string; names: string[] } {
  const names: string[] = []; let out = ''; let positional = false;
  const skipTo = (i: number, close: string, doubled: boolean): number => {
    for (let j = i + 1; j < sql.length; j++) {
      if (sql[j] === close) { if (doubled && sql[j + 1] === close) { j++; continue; } return j + 1; }
    }
    return sql.length;
  };
  for (let i = 0; i < sql.length;) {
    const ch = sql[i];
    let end = -1;
    if (ch === "'" || ch === '"' || ch === '`') end = skipTo(i, ch, true);
    else if (ch === '[') end = skipTo(i, ']', false);
    else if (ch === '-' && sql[i + 1] === '-') { const n = sql.indexOf('\n', i); end = n < 0 ? sql.length : n + 1; }
    else if (ch === '/' && sql[i + 1] === '*') { const n = sql.indexOf('*/', i + 2); end = n < 0 ? sql.length : n + 2; }
    if (end >= 0) { out += sql.slice(i, end); i = end; continue; }
    if (ch === '$') {
      const m = /^\$[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(i));
      if (m) { let k = names.indexOf(m[0]); if (k < 0) { names.push(m[0]); k = names.length - 1; } out += `?${k + 1}`; i += m[0].length; continue; }
    }
    if (ch === '?') positional = true;
    out += ch; i++;
  }
  if (positional && names.length > 0) throw new Error('named and positional parameters in one statement are not supported');
  return { sql: names.length > 0 ? out : sql, names };
}

function toOp(v: SqlScalar): OpScalar {
  if (typeof v === 'bigint') { const n = Number(v); if (!Number.isSafeInteger(n)) throw new RangeError(`integer ${v} is outside the safe range`); return n; }
  if (v instanceof Uint8Array) return v.slice().buffer;   // exactly these bytes, never the whole backing buffer
  return v;
}

export function bindValues(names: string[], params: (SqlScalar | SqlNamed)[]): OpScalar[] {
  const first = params[0];
  const named = params.length > 0 && first !== null && typeof first === 'object' && !(first instanceof Uint8Array);
  if (named) {
    if (params.length > 1) throw new Error('named and positional parameters in one statement are not supported');
    const values = first as SqlNamed;
    return names.map((n) => {
      // `in`, not `??`: a null value is a value (applyTmdbMatches binds $id: null).
      if (n in values) return toOp(values[n]);
      const bare = n.slice(1);
      if (bare in values) return toOp(values[bare]);
      throw new Error(`missing value for ${n}`);
    });
  }
  if (names.length > 0) throw new Error('named and positional parameters in one statement are not supported');
  return (params as SqlScalar[]).map(toOp);
}
