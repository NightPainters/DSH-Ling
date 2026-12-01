import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryStore } from '../lib/host/memory.js';

function store(t) {
  const db = new MemoryStore(':memory:');
  t.after(() => db.close());
  return db;
}

test('A-05: processed rows keep status and creation time across export/import', t => {
  const from = store(t), to = store(t);
  const created = '2021-02-03T04:05:06.000Z';
  from.addFeedback({ session_id: 's', message_id: 'm', created_at: created });
  from.setFeedbackStatus(from.listFeedback()[0].id, 'applied');
  from.addPersonaSuggestion({ kind: 'name', value: 'Ling', evidence: { count: 3 } });
  from.db.prepare('UPDATE persona_suggestions SET status=?, created_at=?').run('dismissed', created);
  const bundle = from.exportBundle();
  assert.equal(to.importBundle(bundle).errors, 0);
  const restored = to.exportBundle();
  assert.deepEqual([restored.feedbackQueue, restored.suggestions], [bundle.feedbackQueue, bundle.suggestions]);
  const again = to.importBundle(bundle);
  assert.deepEqual([again.queueSkipped, again.suggSkipped], [1, 1]);
});

test('A-05: missing legacy metadata defaults to new and import time', t => {
  const to = store(t), before = Date.now();
  const report = to.importBundle({ format: 'dsh-ling-memory', feedbackQueue: [{ session_id: 's', message_id: 'm' }], suggestions: [{ kind: 'name', value: 'Ling' }] });
  assert.equal(report.errors, 0);
  for (const row of [to.listFeedback()[0], to.listPersonaSuggestions()[0]]) {
    assert.equal(row.status, 'new');
    // utcIso() 只存到秒，比较导入窗口时也将起点截到同一秒。
    assert.ok(Date.parse(row.created_at) >= Math.floor(before / 1000) * 1000 && Date.parse(row.created_at) <= Date.now());
  }
});

for (const remap of [false, true]) test(`A-08: retract reason follows ${remap ? 'deduplicated local' : 'original'} item ID`, t => {
  const from = store(t), to = store(t);
  const input = { kind: 'fact', text: 'superseded observation', convId: 's1' };
  const { id } = from.addDeepItem(input);
  const target = remap ? to.addDeepItem(input).id : id;
  if (remap) assert.notEqual(id, target);
  from.retractDeepItem(id, { reason: 'disproved', by: 'reviewer' });
  const key = 'deep.retract:' + id, targetKey = 'deep.retract:' + target;
  const bundle = from.exportBundle();
  // A coincident session ID must never authorize an orphan retract reason.
  to.upsertOverview({ source: 'dsh', conv_id: 'di:missing', title: 'session' });
  bundle.deep.push({ key: 'deep.retract:di:missing', value: 'orphan' });
  const report = to.importBundle(bundle, { overwrite: true });
  assert.equal(report.errors, 0);
  assert.equal(to.deepItemById(target).superseded_by, 'retracted');
  assert.equal(to.kvGet(targetKey), from.kvGet(key));
  assert.equal(to.kvGet('deep.retract:di:missing'), undefined);
  if (remap) assert.equal(to.kvGet(key), undefined);
  assert.deepEqual([report.deepRestored, report.deepSkipped], [1, 1]);
  to.kvSet(targetKey, 'local reason');
  assert.equal(to.importBundle(bundle).deepRestored, 0);
  assert.equal(to.kvGet(targetKey), 'local reason');
});

test('A-08: receipt distinguishes committed retirement from failed KV trace', t => {
  const m = store(t);
  const { id } = m.addDeepItem({ kind: 'fact', text: 'old' });
  m.db.exec("CREATE TRIGGER fail_trace BEFORE INSERT ON kv WHEN NEW.key LIKE 'deep.retract:%' BEGIN SELECT RAISE(ABORT,'trace disk failure'); END");
  const receipt = m.retractDeepItem(id, { reason: 'disproved' });
  assert.equal(m.deepItemById(id).superseded_by, 'retracted');
  assert.equal(m.kvGet('deep.retract:' + id), undefined);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.traceSaved, false);
  assert.match(receipt.traceError, /trace disk failure/);
});
