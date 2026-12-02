import { native as SbtlNative } from '../native/sbtl-native';
import { open } from '@op-engineering/op-sqlite';
import { openOpDb } from '../platform/db';
import { closeReport } from '../platform/op-db';
import { assertEq, type SelfTestSuite } from './runner';

const fresh = () => {
  const p = `${SbtlNative.dirs().cache}/selftest-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`;
  return openOpDb(p, { readOnly: false, busyTimeoutMs: 5000 });
};

export const dbSuite: SelfTestSuite = { name: 'db', tests: [
  { name: 'named and positional params', run: () => {
    const db = fresh(); db.exec('create table t(a text, b integer)');
    db.prepare('insert into t values (?, ?)').run('x', 1);
    db.prepare('insert into t values ($a, $b)').run({ $a: 'y', $b: 2 });
    assertEq(db.prepare('select a, b from t order by b').all(), [{ a: 'x', b: 1 }, { a: 'y', b: 2 }], 'rows');
    assertEq(db.prepare('select a from t where b = $b').get({ $b: 2 }), { a: 'y' }, 'named get'); db.close();
  } },
  { name: 'missing row is undefined', run: () => {
    const db = fresh(); db.exec('create table t(a)');
    assertEq(db.prepare('select a from t').get() === undefined, true, 'undefined'); db.close();
  } },
  { name: 'run reports changes; a statement is reusable', run: () => {
    const db = fresh(); db.exec('create table t(a)'); const ins = db.prepare('insert into t values (?)');
    for (let i = 0; i < 3; i++) ins.run(i);
    assertEq(Number(db.prepare('delete from t where a < 2').run().changes), 2, 'changes'); db.close();
  } },
  { name: 'transactions commit and roll back', run: () => {
    const db = fresh(); db.exec('create table t(a)');
    db.exec('begin immediate'); db.prepare('insert into t values (1)').run(); db.exec('rollback');
    db.exec('begin'); db.prepare('insert into t values (2)').run(); db.exec('commit');
    assertEq(db.prepare('select a from t').all(), [{ a: 2 }], 'rows'); db.close();
  } },
  { name: 'FTS5, JSON1 and temp_store = file', run: () => {
    const db = fresh();
    db.exec("create virtual table f using fts5(x); insert into f values ('hello world')");
    assertEq(db.prepare("select count(*) c from f where f match 'hello'").get(), { c: 1 }, 'fts5');
    assertEq(db.prepare("select json_array_length('[1,2]') n").get(), { n: 2 }, 'json1');
    assertEq(db.prepare('pragma temp_store').get(), { temp_store: 1 }, 'temp_store'); db.close();
  } },
  { name: 'ATTACH of a scratch file', run: () => {
    const db = fresh(); const scratch = `${SbtlNative.dirs().cache}/selftest-attach-${Date.now()}.sqlite`;
    db.prepare('attach database ? as s1').run(scratch);
    db.exec('create table s1.x(a); insert into s1.x values (7)');
    assertEq(db.prepare('select a from s1.x').get(), { a: 7 }, 'attached'); db.exec('detach database s1'); db.close();
  } },
  { name: 'URL is WHATWG (the LAN guard needs normalised hosts)', run: () => {
    assertEq(['http://0x7f000001/', 'http://2130706433/', 'http://[::1]/', 'http://192.168.000.001/'].map((u) => new URL(u).hostname), ['127.0.0.1', '127.0.0.1', '[::1]', '192.168.0.1'], 'hosts');
  } },
  { name: 'a reader and a writer on one file are separate connections', run: () => {
    const p = `${SbtlNative.dirs().cache}/selftest-rw-${Date.now()}.sqlite`;
    const w = openOpDb(p, { readOnly: false, busyTimeoutMs: 5000 }); w.exec('create table t(a)');
    const r = openOpDb(p, { readOnly: true, busyTimeoutMs: 5000 });
    w.prepare('insert into t values (1)').run();
    assertEq(r.prepare('select count(*) c from t').get(), { c: 1 }, 'reader sees the write');
    let refused = ''; try { r.exec('insert into t values (2)'); } catch (e) { refused = (e as Error).message; }
    assertEq(refused !== '', true, 'the reader refuses writes (query_only)'); r.close(); w.close();
  } },
  { name: 'a repeated non-null $name binds the same value, a null named value binds NULL, blobs and bigints bind', run: () => {
    const db = fresh(); db.exec('create table t(k text, a integer, b blob, c integer)');
    db.prepare('insert into t values ($k, $a, $b, $a)').run({ $k: 'x', $a: 5n, $b: new Uint8Array([1, 2]) });
    db.prepare('update t set c = coalesce($id, 9) where k = $k').run({ $id: null, $k: 'x' });
    assertEq(db.prepare('select a, length(b) n, c from t').get(), { a: 5, n: 2, c: 9 }, 'row'); db.close();
  } },
  { name: 'close leaves no statement unfinalized (no zombie connection), and the native check counts', run: () => {
    const before = closeReport.leftOpen;
    const db = fresh(); db.exec('create table t(a)');
    const held = db.prepare('select a from t'); held.get();           // still referenced at close
    db.prepare('insert into t values ($a)').run({ $a: 1 }); db.prepare('select a from t').all();
    db.close();
    assertEq(closeReport.leftOpen - before, 0, 'statements left unfinalized at close');
    // The detector itself: a raw op-sqlite statement outside the adapter is reported by the patched close().
    const p = `${SbtlNative.dirs().cache}/selftest-raw-${Date.now()}.sqlite`; const slash = p.lastIndexOf('/');
    const raw = open({ name: p.slice(slash + 1), location: p.slice(0, slash) }); raw.prepareStatement('select 1');
    assertEq(raw.close() as unknown, 1, 'native close counts an unfinalized statement');
  } },
  { name: 'extension loading is off (op-sqlite patch)', run: () => {
    const db = fresh(); let msg = '';
    try { db.prepare("select load_extension('/nonexistent/x.so')").get(); } catch (e) { msg = (e as Error).message; }
    assertEq(/not authorized/i.test(msg), true, `refused (${msg})`); db.close();
  } },
] };
