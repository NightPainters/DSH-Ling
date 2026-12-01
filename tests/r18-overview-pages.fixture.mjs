import assert from 'node:assert/strict';
import { MemoryStore } from '../lib/host/memory.js';

const db = new MemoryStore(':memory:');
try {
  const expected = ['dsh/a', 'dsh/z', 'import/a'];
  for (const key of expected) {
    const [source, conv_id] = key.split('/');
    db.upsertOverview({ source, conv_id, summary: key, overview_ok: true });
  }
  db.db.exec('UPDATE conv_overview SET started_at=1, updated_at=1, hit_count=1, importance=1');
  for (const [sort, prefix] of [['updated', 'updated_at DESC'], ['created', 'started_at DESC'], ['heat', 'hit_count DESC, importance DESC, updated_at DESC']]) {
    const page = offset => db.queryOverviews({ sort, offset, limit: 1 }).items.map(r => `${r.source}/${r.conv_id}`);
    db.db.exec(`CREATE INDEX page_plan ON conv_overview(${prefix}, source ASC, conv_id ASC)`);
    const first = page(0);
    // 换一种同样满足业务排序的扫描计划，数据不变，仅同分行的物理顺序倒转。
    db.db.exec(`DROP INDEX page_plan; CREATE INDEX page_plan ON conv_overview(${prefix}, source DESC, conv_id DESC)`);
    assert.deepEqual([...first, ...page(1), ...page(2)], expected, `${sort} 跨页不应重复或遗漏`);
    db.db.exec('DROP INDEX page_plan');
  }
  console.log('PASS R-18: updated/created/heat 三档切换查询计划后跨页无重漏');
} finally { db.close(); }
