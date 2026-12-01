import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { MemoryStore } from '../lib/host/memory.js';
import { registerLingTools, TOOL_MEMORY_FORGET, TOOL_MEMORY_BACKFILL } from '../lib/host/tools.js';

const dir = mkdtempSync(join(tmpdir(), 'ling-r16-'));
const mem = new MemoryStore(join(dir, 'm.db'));
try {
  const handlers = {};
  registerLingTools({ tools: { register(spec) {
    handlers[spec.name] = args => spec.execute(args, { agent: { session: { id: 'r16', header: {} } } });
    return () => {};
  } } }, { gate: {}, memory: mem, settings: {} });
  const source = 'dsh', convId = 'only-overview', summary = '只有概述，没有原文。';
  mem.upsertOverview({ source, conv_id: convId, summary, overview_ok: true });
  const arc = await handlers[TOOL_MEMORY_FORGET]({ action: 'forget', source, convId, reason: '保存纯概述归档' });
  assert.equal(arc.ok, true); assert.equal(arc.turns, 0);
  assert.ok(mem.forgottenConvIdSet().has(`${source}|${convId}`));
  mem.deleteOverview(source, convId);
  const restore = () => handlers[TOOL_MEMORY_BACKFILL]({ action: 'restore', name: basename(arc.dir), reason: '从磁盘恢复概述' });
  const restored = await restore();
  assert.equal(restored.ok, true, `R-16 restore: ${restored.reason}`);
  assert.equal(restored.turns, 0); assert.equal(mem.rawTurnCount(convId), 0);
  assert.equal(mem.overviewById(source, convId).summary, summary);
  assert.ok(!mem.forgottenConvIdSet().has(`${source}|${convId}`));
  writeFileSync(join(arc.dir, 'turns.jsonl'), '{broken\n');
  assert.equal((await restore()).reason, 'empty-archive'); // 损坏的原文不是合法零轮
  writeFileSync(join(arc.dir, 'turns.jsonl'), '');
  writeFileSync(join(arc.dir, 'overview.json'), JSON.stringify({ source, conv_id: convId, summary: '  ' }));
  assert.equal((await restore()).reason, 'empty-archive');
  console.log('PASS R-16: 纯概述恢复、零轮、解除遗忘；损坏原文与空正文仍拒绝');
} finally { mem.close(); rmSync(dir, { recursive: true, force: true }); }
