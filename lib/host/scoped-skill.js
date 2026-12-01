import { canInject, kindOfAgent } from './inject.js';

// Discovery and lookup both receive the viewing agent as scope. Preserve the
// old runtime skill's rank, invocation defaults and loaded definition.
export function registerScopedSkill(skills, skill) {
  const name = `dsh-ling-${skill.name}`;
  const invocation = { modelInvocable: true, userInvocable: true };
  const definition = { ...skill, invocation, provider: 'runtime' };
  const { content, ...summary } = skill;
  const candidate = { ...summary, invocation, provider: name, rank: 250, locator: skill.name };
  return skills.registerProvider(() => ({
    name,
    // ⚠️ 2026-11-28 蓝队复核(blue-zero-inject)抓到的阻断性缺陷,已修:
    //   宿主 `waitWithAbort`(dsh-skill/lib/index.js:525-543)在**带 AbortSignal** 时
    //   直接调用 `promise.then(...)`。所以 list/get **必须返回 Promise**:
    //   同步返回数组/对象 ⇒ `TypeError: promise.then is not a function`
    //   ⇒ 发现阶段捕获后**跳过整个 provider** ⇒ 顶层与 fork 也会一起丢掉这两份 skill。
    //   这比"子代理看不见"严重得多,so:两个方法一律 async。
    list: async ({ scope }) => (canInject(kindOfAgent(scope)) ? [candidate] : []),
    get: async (entry, { scope }) =>
      canInject(kindOfAgent(scope)) && entry.locator === skill.name ? definition : undefined,
  }));
}
