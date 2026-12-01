import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryStore } from '../lib/host/memory.js';

for (const [segment, handled, invalid] of [
  ['feedbackQueue', ['applied', 'dismissed'], 'adopted'],
  ['suggestions', ['adopted', 'dismissed'], 'rejected'],
]) {
  test(`A-05 ${segment}: preserve handled rows; default missing/invalid status`, (t) => {
    const src = new MemoryStore(':memory:');
    const dst = new MemoryStore(':memory:');
    t.after(() => { src.db.close(); dst.db.close(); });
    const feedback = segment === 'feedbackQueue';
    const row = (key) => feedback ? { session_id: 's', message_id: key } : { kind: 'hardrule', value: key };
    const old = '2001-02-03T04:05:06Z';
    for (const status of handled) {
      if (feedback) {
        src.addFeedback({ ...row(status), created_at: old });
        src.setFeedbackStatus(src.listFeedback()[0].id, status);
      } else {
        src.addPersonaSuggestion(row(status));
        src.setPersonaSuggestionStatus(src.listPersonaSuggestions()[0].id, status);
        src.db.prepare('UPDATE persona_suggestions SET created_at=? WHERE value=?').run(old, status);
      }
    }
    const bundle = src.exportBundle();
    bundle[segment].push(row('legacy'), { ...row('invalid'), status: invalid, created_at: old });
    const start = Math.floor(Date.now() / 1000) * 1000;
    dst.importBundle(bundle);
    const list = (opts) => feedback ? dst.listFeedback(opts) : dst.listPersonaSuggestions(opts);
    const key = (r) => feedback ? r.message_id : r.value;
    for (const status of handled) {
      const r = list().find((r) => key(r) === status);
      assert.equal(r.status, status);
      assert.equal(r.created_at, old);
    }
    assert.ok(Date.parse(list().find((r) => key(r) === 'legacy').created_at) >= start);
    assert.equal(list().find((r) => key(r) === 'invalid').created_at, old);
    assert.deepEqual(list({ status: 'new' }).map(key).sort(), ['invalid', 'legacy']);
  });
}

test('A-08: a skipped KV insert is not a saved retirement trace', (t) => {
  const m = new MemoryStore(':memory:');
  t.after(() => m.db.close());
  const { id } = m.addDeepItem({ kind: 'fact', text: 'obsolete' });
  m.db.exec("CREATE TRIGGER skip_trace BEFORE INSERT ON kv WHEN NEW.key LIKE 'deep.retract:%' BEGIN SELECT RAISE(IGNORE); END");
  const receipt = m.retractDeepItem(id, { reason: 'corrected' });
  assert.equal(m.kvGet('deep.retract:' + id), undefined);
  assert.equal(m.deepItemById(id).superseded_by, 'retracted');
  assert.equal(receipt.ok, true);
  assert.equal(receipt.traceSaved, false);
  assert.ok(receipt.traceError);
});
