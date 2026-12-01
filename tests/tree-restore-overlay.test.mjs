import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../lib/host/memory.js';

test('A-01: overwrite snapshot keys, preserve later assignments and directed links', (t) => {
  const store = new MemoryStore(':memory:');
  t.after(() => store.close());
  const a = store.createBranch({ name: 'A' });
  const b = store.createBranch({ name: 'B' });
  assert.ok(store.setConvBranch('dsweb', 'same-id', a).ok);
  assert.ok(store.linkVeins(a, b, { kind: 'prerequisite', note: 'snapshot' }).ok);
  const snapshot = store.snapshotTree();
  assert.ok(snapshot.ok);
  assert.ok(store.setConvBranch('dsweb', 'same-id', b).ok);
  assert.ok(store.setConvBranch('import', 'same-id', b).ok);
  assert.ok(store.linkVeins(a, b, { kind: 'prerequisite', note: 'changed' }).ok);
  assert.ok(store.linkVeins(b, a, { kind: 'prerequisite', note: 'later' }).ok);
  const result = store.restoreTree(snapshot.id);
  assert.ok(result.ok);
  assert.deepEqual({
    overwritten: store.branchOfConv('dsweb', 'same-id') === a,
    preserved: store.branchOfConv('import', 'same-id') === b,
    notes: store.listVeinLinks().map((l) => l.note).sort(),
    kept: result.affected.keptOutsideSnapshot,
  }, { overwritten: true, preserved: true, notes: ['later', 'snapshot'], kept: { convBranch: 1, links: 1 } });
});

test('A-04: failed auto-backup aborts before restoring', (t) => {
  const store = new MemoryStore(':memory:');
  t.after(() => store.close());
  const branch = store.createBranch({ name: 'snapshot' });
  const snapshot = store.snapshotTree();
  assert.ok(snapshot.ok);
  assert.ok(store.renameBranch(branch, 'current').ok);
  store.db.exec(`CREATE TRIGGER block_backup BEFORE INSERT ON tree_snapshot WHEN NEW.kind='auto'
    BEGIN SELECT RAISE(ABORT, 'fixture backup failure'); END`);
  const result = store.restoreTree(snapshot.id);
  assert.deepEqual({ ok: result.ok, reason: result.reason, error: result.error,
    name: store.listBranches().find((b) => b.id === branch).name },
  { ok: false, reason: 'backup-failed', error: 'fixture backup failure', name: 'current' });
});
