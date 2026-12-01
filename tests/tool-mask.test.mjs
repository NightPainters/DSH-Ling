import assert from 'node:assert/strict';
import { registerLingTools } from '../lib/host/tools.js';
import { createAgentToolBinder } from '../lib/host/agent-tools.js';

const work = ['recall', 'library_search', 'library_check', 'rule_add', 'deep_item', 'tree_read', 'ling_anchor', 'ling_veto'].sort();
const all = [...work, 'branch_edit', 'memory_forget', 'memory_backfill', 'habit_propose', 'habit_resolve'].sort();
function scope() {
  const names = [];
  return { names, ctx: { tools: { register({ name }) { names.push(name); return () => {}; } } } };
}
for (const [opts, visible] of [
  [{ modeKey: 'work', maskOn: true }, work], [{ modeKey: 'life', maskOn: true }, all],
  [{ modeKey: 'work', maskOn: false }, all], [{ modeKey: 'life', maskOn: false }, all],
  [{ modeKey: 'work' }, all], [{}, all],
]) {
  const { names, ctx } = scope();
  const result = registerLingTools(ctx, opts);
  assert.deepEqual(names.sort(), visible);
  assert.deepEqual(result.registeredNames.sort(), visible);
  assert.equal(result.disposers.length, visible.length);
}
console.log('PASS registration: work 8, life 13, disabled/default 13');

for (const [header, mode, reason, visible] of [
  [{}, 'work', 'bound', work], [{}, 'life', 'bound', all],
  [{ parentSession: 'top' }, 'life', 'bound', all],
  [{ origin: 'subagent' }, 'life', 'subagent-skip', []],
  [undefined, 'life', 'unknown-identity-refused', []],
]) {
  const { names, ctx } = scope();
  const binder = createAgentToolBinder({ register: registerLingTools, expectedToolCount: 13,
    modeOf: () => mode, maskOn: () => true });
  const result = binder.bindOne({ session: { id: 'test', header }, ctx }, 'test');
  assert.equal(result.reason, reason);
  assert.deepEqual(names.sort(), visible);
  if (reason === 'bound') assert.equal(result.partial, false);
  if (reason === 'unknown-identity-refused') assert.equal(result.ok, false);
}
console.log('PASS binder: work 8/8 not partial; life top/fork 13; subagent/unknown 0');
