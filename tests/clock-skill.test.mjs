// clock skill(2026-09-23):精确时间按需查询 —— 随 1.5.0 起内置进器灵包。
// 本案测三件事:① skill 元数据形态合法(注册表按 name 寻址、按 description 路由);
// ② **正文不得含相邻 `{{`** —— 正文会进模型请求,而宿主 renderPrompt 对未注册变量直接抛异常
//    (1.3.1 注入面加固的同一根因),这正是"给内容加断言"的价值;
// ③ 注册函数在 services 缺失/存在两种情形下的行为,以及 disposer 的释放语义。
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ok, eq, section, summary } from './harness.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(join(root, p)).href);

const mod = await imp('lib/host/clock-skill.js');
const {
  CLOCK_SKILL_NAME,
  CLOCK_SKILL_DESCRIPTION,
  CLOCK_SKILL_WHEN_TO_USE,
  CLOCK_SKILL_CONTENT,
  registerClockSkill,
} = mod;

// 宿主变量判据(与 dsh-system-prompt 的正则同形):命中即会被展开或抛异常
const HOST_VAR = /\{\{([^{}]*)\}\}/;
const dangerous = (s) => HOST_VAR.test(String(s ?? ''));

// ---------------- 1) 元数据形态 ----------------
section('1) skill 元数据');
{
  eq(CLOCK_SKILL_NAME, 'clock', '名字是 clock');
  ok(/^[a-z][a-z0-9-]*$/.test(CLOCK_SKILL_NAME), '名字符合 kebab-case 文法');
  ok(CLOCK_SKILL_DESCRIPTION.length > 10, 'description 非空且够路由用');
  ok(CLOCK_SKILL_WHEN_TO_USE.length > 10, 'whenToUse 非空');
  ok(CLOCK_SKILL_CONTENT.length > 400, '正文有实质内容');
}

// ---------------- 2) 注入面安全(本套最重要的断言) ----------------
section('2) 正文不含相邻 {{ (否则会让会话失效)');
{
  // 反证:判据本身有效
  ok(dangerous('{{time}}') === true, '反证:判据能识别危险载荷');
  ok(dangerous(CLOCK_SKILL_CONTENT) === false, '正文无相邻 {{');
  ok(CLOCK_SKILL_CONTENT.indexOf('\u200b') === -1, '正文不含零宽空格(未被中和过,是原始文本)');
  // 正文里刻意演示的命令不应引入模板语法
  ok(CLOCK_SKILL_CONTENT.includes('Get-Date'), '正文给出查询命令');
  ok(CLOCK_SKILL_CONTENT.includes('yyyy-MM-dd'), '正文给出格式串');
  ok(CLOCK_SKILL_CONTENT.includes('UTC+8'), '正文写明本机时区');
  ok(CLOCK_SKILL_CONTENT.includes('[现在]'), '正文说明与时间锚的分工');
}

// ---------------- 3) 无 skills 服务时:不抛错、留下重试 disposer ----------------
section('3) services 缺失时的退化');
{
  const bare = {}; // 没有 ctx.inject,也没有 skills
  let list = null;
  let threw = null;
  try {
    list = registerClockSkill(bare);
  } catch (e) {
    threw = e;
  }
  eq(threw, null, '不抛错');
  ok(Array.isArray(list), '返回数组');
  ok(list.length >= 1, '至少留下定时器 disposer');
  ok(list.every((d) => typeof d === 'function'), 'disposer 均为函数');
  // 立即释放,避免 1.5s 定时器把测试挂住
  for (const d of list) d();
  ok(true, 'disposer 可安全调用');
}

// ---------------- 4) services 就绪时:注册一次且参数完整 ----------------
section('4) skills 服务就绪');
{
  const seen = [];
  const mock = {
    skills: {
      // 2026-11-28 需求变更:注册从 `skills.register()` 改为 `registerProvider()` ——
      //   只有 provider 的 `list(options)` 收得到 `scope: agent`,才能按身份过滤。
      registerProvider(create) {
        const provider = create({});
        seen.push(provider);
        return () => {
          provider.__disposed = true;
        };
      },
    },
  };
  const TOP = { session: { id: 't-top', header: {} } };
  const SUB = { session: { id: 't-sub', header: { origin: 'subagent' } } };

  const disposers = registerClockSkill(mock);
  eq(seen.length, 1, '注册恰好一个 provider');
  const p = seen[0] || {};
  eq(p.name, 'dsh-ling-clock', 'provider 名带 dsh-ling- 前缀(避开宿主 runtime provider)');

  // ⚠️ 2026-11-28 蓝队(blue-zero-inject)抓到的阻断点:宿主 `waitWithAbort`
  //   (dsh-skill/lib/index.js:525-543)在**带 AbortSignal** 时直接调 `promise.then(...)`
  //   ⇒ list/get **必须返回 Promise**。同步返回会导致整条 provider 被 skipped,
  //   那会把 top/fork 的技能也一起滤掉(比"子代理看不见"严重得多)。
  //   下面这条断言就是防它复发 —— 别改成同步返回。
  const topListP = p.list({ scope: TOP });
  ok(typeof topListP?.then === 'function', 'list() 必须返回 Promise(宿主 .then 契约)');
  const topList = await topListP;
  eq(Array.isArray(topList), true, 'list() 解出数组');
  eq(topList.length, 1, '顶层能看到 1 条 clock 候选');
  const c = topList[0] || {};
  eq(c.name, 'clock', '候选名 = clock');
  eq(c.source, 'bundled', '来源标为 bundled');
  eq(c.rank, 250, 'rank 沿用 RUNTIME_RANK(250),与改前同优先级');
  eq(c.provider, 'dsh-ling-clock', '候选 provider 必须与 provider 名一致(宿主校验要求)');
  eq(c.description, CLOCK_SKILL_DESCRIPTION, '描述原样传入');
  eq(c.whenToUse, CLOCK_SKILL_WHEN_TO_USE, 'whenToUse 原样传入');
  eq(c.invocation, { modelInvocable: true, userInvocable: true }, '调用策略与旧 runtime 默认一致');
  ok(!('content' in c), '候选不带正文(目录只常驻 name+description)');

  const topDefP = p.get(c, { scope: TOP });
  ok(typeof topDefP?.then === 'function', 'get() 必须返回 Promise(宿主 .then 契约)');
  const topDef = await topDefP;
  ok(topDef && typeof topDef === 'object', '顶层 get() 拿得到定义');
  eq(topDef.content, CLOCK_SKILL_CONTENT, '正文原样返回');
  eq(topDef.provider, 'runtime', '定义仍标 runtime(与改前逐字相同,正文渲染不变)');

  // ── 核心断言(2026-11-28 需求变更):子代理在目录里看不到它 ────────────────────
  // 蓝队指出:`await` 对**非 Promise** 也照收,所以 sub 分支若错误地返回同步 `[]`/`undefined`,
  //   单靠 await 抓不到 —— 必须在 sub 分支上**单独断言 thenable**。
  const subListP = p.list({ scope: SUB });
  ok(typeof subListP?.then === 'function', '子代理分支 list() 也必须返回 Promise(否则宿主 .then 会炸)');
  eq((await subListP).length, 0, '子代理 list() 为空:看不到 clock 摘要');
  const subGetP = p.get(c, { scope: SUB });
  ok(typeof subGetP?.then === 'function', '子代理分支 get() 也必须返回 Promise');
  eq(await subGetP, undefined, '子代理 get() 为 undefined');

  const unknown = { scope: { session: { id: 'x' } } };
  eq(await p.list(unknown), [], '无 header 不列候选');
  eq(await p.get(c, unknown), undefined, '无 header 即使持有有效候选也不能加载');

  // 两次独立调用 = 两次注册。这是**正确语义**:插件重载时旧的 disposer 先释放,
  // 新的调用必须能重新注册;若做成跨调用幂等,重载后就再也挂不上了。
  const again = registerClockSkill(mock);
  eq(seen.length, 2, '两次调用各自注册(重载后可恢复)');
  ok(Array.isArray(again), '重复挂载仍返回数组');

  // disposer 应包含注册表返回的那个
  ok(disposers.some((d) => typeof d === 'function'), 'disposer 列表非空');
  for (const d of disposers) d();
  for (const d of again) d();
  ok(true, '释放不抛错');
}

// ---------------- 5) 直取失败但 inject 成功 ----------------
section('5) ctx.inject 路径');
{
  const seen2 = [];
  const mock2 = {
    inject(services, cb) {
      eq(Array.isArray(services), true, 'inject 收到服务名数组');
      eq(services[0], 'skills', '注入的正是 skills');
      // 服务必须从回调参数取(走闭包 ctx 会报 without inject)
      // 2026-11-28:注册形态改为 registerProvider(按 scope 过滤)
      cb({ skills: { registerProvider(create) { seen2.push(create({})); return () => {}; } } });
    },
  };
  const list2 = registerClockSkill(mock2);
  eq(seen2.length, 1, 'inject 回调内注册一个 provider');
  ok(list2.length >= 1, '仍留下定时器 disposer 兜底');
  for (const d of list2) d();
  ok(true, '释放不抛错');
}

summary();
