import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'ling-library-identity-'));
process.env.DSH_HOME = join(root, 'home');
const { LibraryRuntime } = await import('../lib/host/library-runtime.js');
const src = join(root, 'samples.sqlite');
const db = new DatabaseSync(src);
db.exec(`CREATE TABLE samples(a,b,PRIMARY KEY(a,b)) WITHOUT ROWID;
  INSERT INTO samples VALUES ('north','east|west'),('north|east','west'),('south','ok');
  CREATE TABLE mixed(a,b,PRIMARY KEY(a,b));
  INSERT INTO mixed VALUES (1,'x'),('1','x'),(NULL,'y'),(NULL,'y'),(CAST(x'ff' AS TEXT),'z'),(CAST(x'fe' AS TEXT),'z');
  CREATE TABLE u(__rid TEXT); INSERT INTO u VALUES ('label-R'),('other');
  CREATE TABLE shadowed(ROWID TEXT); INSERT INTO shadowed VALUES ('shadow'),('shadow');`);
const ins = db.prepare('INSERT INTO mixed VALUES (?,?)');
for (const last of [1, 2]) ins.run(Buffer.concat([Buffer.alloc(200), Buffer.from([last])]), 'blob');
db.close();
// 回归 ⑦ 的源库:用户表**字面命名**为 `pragma_table_list`(另有正常业务表)。
// 旧实现 `SELECT wr FROM pragma_table_list WHERE schema=?` 会被这张同名用户表遮蔽 → sqlite_read_failed。
const shadowSrc = join(root, 'shadowed-pragma.sqlite');
{
  const sdb = new DatabaseSync(shadowSrc);
  sdb.exec(`CREATE TABLE pragma_table_list(wr INTEGER);
    INSERT INTO pragma_table_list VALUES (1);
    CREATE TABLE business(id INTEGER PRIMARY KEY, name TEXT);
    INSERT INTO business VALUES (1,'alpha'),(2,'beta');`);
  sdb.close();
}
const open = name => { const dir = join(root, name); mkdirSync(dir); return new LibraryRuntime(dir, { codeRoots: [root] }); };
const rt = open('fresh'), upgraded = open('upgraded');
after(() => { rt.close(); upgraded.close(); });
const analyze = async (table, runtime=rt) => {
  const r = await runtime.analyzeImport({ kind:'sqlite', path:src, name:'fixture', table });
  assert.equal(r.ok, true, r.message); return r;
};
const commit = (rt,r,items=r.candidates) => rt.commitImport({source_hash:r.source_hash, items});
test('composite tuples: all three commit, all three replay as duplicates', async () => {
  const r = await analyze('samples'); const first = await commit(rt,r);
  assert.deepEqual([first.committed,first.skipped,first.rejected], [3,0,[]]);
  assert.ok(r.candidates.every(c => c.locator_verified));
  const replay = await commit(rt, await analyze('samples'));
  assert.deepEqual([replay.committed,replay.skipped,replay.rejected], [0,3,[]]);
});
test('typed values, full blob/text bytes and nullable primary key rows stay distinct', async () => {
  const r = await analyze('mixed'); assert.equal(new Set(r.candidates.map(c=>c.locator)).size, 8);
});
test('real __rid survives; ROWID shadow cannot supply the identity', async () => {
  const r = await analyze('u'); assert.match(r.candidates[0].evidence, /__rid=label-R/);
  assert.match(r.candidates[0].body, /label-R/);
  assert.deepEqual(r.candidates.map(c=>c.locator), ['u#1','u#2']);
  const s = await analyze('shadowed'); assert.equal(new Set(s.candidates.map(c=>c.locator)).size, 2);
});
test('old ambiguous key blocks both claims explicitly without discarding either as a duplicate', async () => {
  const r = await analyze('samples',upgraded);
  const old = await commit(upgraded,r,[{...r.candidates[0],locator:'samples#north|east|west'}]);
  assert.equal(old.committed,1);
  const next = await commit(upgraded,r);
  assert.deepEqual([next.committed,next.skipped,next.rejected.map(x=>x.reason)], [1,0,['legacy_import_conflict','legacy_import_conflict']]);
});
test('user table named pragma_table_list cannot shadow the rowid probe', async () => {
  const r = await rt.analyzeImport({ kind:'sqlite', path:shadowSrc, name:'shadow-fixture', table:'business' });
  assert.equal(r.ok, true, `read must not fail (${r.reason ?? ''}: ${r.message ?? ''})`);
  assert.equal(r.candidates.length, 2);
  const done = await commit(rt, r);
  assert.deepEqual([done.committed, done.skipped, done.rejected], [2, 0, []]);
});
