import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { MemoryStore, DEEP_RETRACTED } from '../lib/host/memory.js';
import { archiveBefore, readArchive } from '../lib/host/archive.js';

function store(t, path = ':memory:') {
  const m = new MemoryStore(path);
  t.after(() => m.close());
  return m;
}
const item = text => ({ kind: 'fact', text, convId: 'session', seqFrom: 1, seqTo: 1 });

for (const overwrite of [false, true]) test(`M1 two generations survive empty restore (overwrite=${overwrite})`, t => {
  const src = store(t), dst = store(t);
  const a = src.addDeepItem(item('same')).id;
  assert.equal(src.retractDeepItem(a, { reason: 'old' }).ok, true);
  const b = src.addDeepItem({ ...item('same'), allowRetiredDuplicate: true }).id;
  assert.notEqual(a, b);
  const bundle = src.exportBundle();
  for (let i = 0; i < 2; i++) {
    assert.equal(dst.importBundle(bundle, { overwrite }).errors, 0);
    assert.equal(dst.exportBundle().deepItems.length, 2);
    assert.equal(dst.deepItemById(a).superseded_by, DEEP_RETRACTED);
    assert.equal(dst.deepItemById(b).superseded_by, '');
    assert.equal(dst.kvGet('deep.retract:' + a), src.kvGet('deep.retract:' + a));
  }
});

test('M2 backfill archive explains the observed merge, not undo', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ling-merge-'));
  const m = new MemoryStore(join(dir, 'm.db'));
  t.after(() => { m.close(); rmSync(dir, { recursive: true, force: true }); });
  const entry = { source: 'dsh', convId: 'session' };
  m.appendRawTurn('session', { seq: 1, text: 'before' });
  const archive = archiveBefore(m, { ...entry, kind: 'backfill' });
  assert.equal(archive.ok, true);
  const old = readArchive(m, basename(archive.dir));
  assert.equal(m.restoreEntry({ ...entry, turns: [{ seq: 1, text: 'changed' }, { seq: 2, text: 'extra' }] }).ok, true);
  assert.equal(m.restoreEntry({ ...entry, turns: old.turns }).ok, true);
  assert.deepEqual(m.exportEntry('dsh', 'session').turns.map(r => r.text), ['before', 'extra']);
  const instructions = readFileSync(join(archive.dir, 'README.md'), 'utf8');
  assert.ok(/合并/.test(instructions) && /不会删除/.test(instructions) && !/要退回去/.test(instructions), 'archive must explain retained target-only turns');
});

for (const overwrite of [false, true]) for (const reverse of [false, true]) test(`M3 successor resolves (overwrite=${overwrite}, reverse=${reverse})`, t => {
  const src = store(t), dst = store(t);
  const a = src.addDeepItem(item('A')).id, b = src.addDeepItem(item('B')).id;
  assert.equal(src.supersedeDeepItem(a, b).ok, true);
  const local = dst.addDeepItem(item('B')).id;
  const bundle = src.exportBundle();
  bundle.deepItems = (reverse ? [b, a] : [a, b]).map(id => bundle.deepItems.find(r => r.id === id));
  assert.equal(dst.importBundle(bundle, { overwrite }).errors, 0);
  const successor = dst.deepItemById(dst.deepItemById(a).superseded_by);
  assert.equal(successor?.id, overwrite ? local : b, 'missing/wrong successor');
  assert.equal(dst.exportBundle().deepItems.length, overwrite ? 2 : 3);
});

test('M3 missing successor never commits as a dangling link', t => {
  const m = store(t);
  const report = m.importBundle({ format: 'dsh-ling-memory', deepItems: [{ id: 'di:a', text: 'A', superseded_by: 'di:absent' }] });
  assert.ok(report.errors > 0, 'missing successor must be reported');
  assert.notEqual(m.deepItemById('di:a')?.superseded_by, 'di:absent');
});

test('M4 split-package successor resolves through the persisted deep-id alias', t => {
  const src = store(t), dst = store(t);
  const local = dst.addDeepItem(item('B')).id;
  const sourceId = src.addDeepItem(item('B')).id;
  assert.notEqual(sourceId, local);
  // 第一次导入:源 ID 按同正文四元组合并到本地 ID ⇒ 持久别名 `import.deep-alias:<源 ID>` 落进 kv。
  assert.equal(dst.importBundle(src.exportBundle(), { overwrite: true }).errors, 0);
  assert.equal(dst.kvGet('import.deep-alias:' + sourceId), local, 'first import must persist the cross-package alias');
  // 第二次导入**另一个包**:承接行用第一包的源 ID 指代继任者,而目标库里它已改名为本地 ID。
  const report = dst.importBundle({
    format: 'dsh-ling-memory',
    deepItems: [{ id: 'di:older', kind: 'fact', text: 'older', conv_id: 'session', seq_from: 2, seq_to: 2, superseded_by: sourceId }],
  });
  assert.equal(report.errors, 0, 'a resolvable split-package successor must not be rejected');
  assert.ok(!report.v3.warnings.includes('missing-deep-successor'), 'must not warn missing-deep-successor');
  assert.equal(report.v3.perTable.deep_item.added, 1, 'the linking row must be accepted');
  assert.equal(dst.deepItemById('di:older')?.superseded_by, local, 'superseded_by must land on the resolved local id');
});

test('M5 split-package retract trace resolves through the persisted deep-id alias', t => {
  const src = store(t), dst = store(t);
  const local = dst.addDeepItem(item('B')).id;
  const sourceId = src.addDeepItem(item('B')).id;
  assert.notEqual(sourceId, local);
  assert.equal(src.retractDeepItem(sourceId, { reason: '作废留痕随分包晚到' }).ok, true);
  const trace = src.kvGet('deep.retract:' + sourceId);
  assert.ok(trace, 'source retract trace must exist');
  // 分包 A:只带 deep_item 行(不带 kv 留痕)⇒ 源 ID 按同正文四元组合并到本地 ID,
  // 持久别名 `import.deep-alias:<源 ID>` 落进 kv。
  const rows = src.exportBundle();
  rows.deep = [];
  assert.equal(dst.importBundle(rows, { overwrite: true }).errors, 0);
  assert.equal(dst.deepItemById(local).superseded_by, DEEP_RETRACTED);
  assert.equal(dst.kvGet('import.deep-alias:' + sourceId), local, 'first package must persist the cross-package alias');
  // 分包 B:只带 kv 段(没有 deepItems ⇒ 本次包的 deepIdAliases 里没有该源 ID),
  // 留痕键仍以源 ID 命名 ⇒ 必须经持久别名解析到本地行,而不是判成不可恢复。
  const report = dst.importBundle({
    format: 'dsh-ling-memory',
    deep: [{ key: 'deep.retract:' + sourceId, value: trace }],
  });
  assert.equal(report.errors, 0);
  assert.equal(report.deepSkipped, 0, 'a resolvable split-package retract trace must not be counted as unrestorable');
  assert.equal(report.deepRestored, 1, 'the retract trace must be restored');
  assert.equal(dst.kvGet('deep.retract:' + local), trace, 'the trace must land under the resolved local deep id');
});
