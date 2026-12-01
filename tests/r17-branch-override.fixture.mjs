import assert from 'node:assert/strict';
import { MemoryStore, TRUNK_ID } from '../lib/host/memory.js';

const db = new MemoryStore(':memory:');
try {
  const old = db.createBranch({ name: '旧枝' });
  const next = db.createBranch({ name: '新枝' });
  const cid = 'moved';
  db.upsertOverview({ source: 'dsh', conv_id: cid, summary: '重归枝', overview_ok: true });
  db.setSessionBranch(cid, old);
  const counts = () => [old, next, TRUNK_ID].map(branch => db.queryOverviews({ branch }).total);
  assert.deepEqual(counts(), [1, 0, 0]);
  assert.ok(db.setConvBranch('dsh', cid, next).ok);
  assert.deepEqual(counts(), [0, 1, 0], '显式改枝后旧枝不可见');
  assert.ok(db.setConvBranch('dsh', cid, TRUNK_ID).ok);
  assert.deepEqual(counts(), [0, 0, 1], '显式回主干也应覆盖旧枝');
  db.clearConvBranch('dsh', cid);
  assert.deepEqual(counts(), [1, 0, 0], '撤销覆盖才回退到会话归属');
  console.log('PASS R-17: 旧枝隐藏、显式回主干、撤销覆盖回退');
} finally { db.close(); }
