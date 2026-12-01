// dsh-ling host — persona assembly (settings fields → L0 text) + defaults.
// Pure module: no ctx/platform dependency, unit-testable.
import { key as dedupeKey } from './rules.js'; // A4(1.5.2):出口复用写入侧同一把去重尺,不另发明归一化

/** A3(1.5.2):条目正文里的半角方括号转全角。
 *  段边界现在只剩"行首是不是 ["一条判据,正文混入半角 [ 会让模型误判成新段(也可借换行伪造段头)。
 *  选全角而非反斜杠:反斜杠在 markdown/模板层可能被再吃一层,而全角替换无歧义、观感不变。 */
function escSegBrackets(text) {
  return String(text).replace(/\[/g, '［').replace(/\]/g, '］');
}

/** A4(1.5.2):渲染出口去重 —— 保留首次出现、顺序不变,只作用于渲染,绝不回写存储。
 *  归一化复用 rules.js 的 key()(写入侧同一把尺),避免两套归一化各自漂移。
 *  空键(正文纯标点)一律保留:宁可不去重,也不在渲染期静默吞掉一条真条目。 */
function dedupeByKey(list) {
  const seen = new Set();
  const out = [];
  for (const t of list) {
    const k = dedupeKey(t);
    if (k && seen.has(k)) continue;
    if (k) seen.add(k);
    out.push(t);
  }
  return out;
}

export const DEFAULT_SETTINGS = Object.freeze({
  tools: { maskByMode: true },
  persona: {
    enabled: true,        // false = 完全不注入人格/记忆段(逃生开关)
    userTitle: '',        // 对用户的称呼;空 = 用"你"
    aiName: '',           // AI 自称;空 = 不指名
    aiTitle: '',          // 定位自述一句话
    language: 'follow',   // zh | en | follow
    hardRules: [],        // 【规矩】用户的指令(数组,≤12 条);UI 显示为「规矩」。旧名沿用,便于编辑器兼容
    ruleMeta: [],         // 规矩来源留痕 [{text, quote, at, sessionId, source}](数组:深合并只增不删键,数组才能整体替换)
    habits: [],           // 【习惯】器灵自己长出来的 [{text, evidence, at, source}];新增须经用户确认
    habitsPending: [],    // 待确认的习惯提议 [{id, text, evidence, byUser, at}]
    bottomLines: [],      // 底线(数组,≤5 条;定型锁开启后需解锁才能改)
    sealed: false,        // 定型锁:true = 人格档案只读,修改需亲手敲一遍承诺句(禁粘贴)
    sealPhrase: '',       // 定型承诺句(明文,仅供解锁界面回显提醒;锁的职责是庄重而非保密)
    tone: 'natural',      // 语气基线(默认档;toneWork/toneLife 为空时两模式都跟随此值)
    toneWork: '',         // 工作模式语气('' = 跟随 tone)
    toneLife: '',         // 生活模式语气('' = 跟随 tone)
    extraLore: '',        // 自由扩展设定
    duty: '',             // 职业/职责/责任(1.5.2 I-5):改变率极低的身份级设定。**只收陈述句**
                          //   (「我承担/我擅长/我能给出」),**禁授权式**(「我应当/我必须/我的任务/我的责任是」)——
                          //   授权式写法把人写成"被授权者",是语义劫持最好用的钩子(同 [规矩] 段头那次的教训)。
                          //   默认只能是 ''(约束 B):机制不设非空默认、也不从历史/模式推断预填。
    pronoun: '她',        // 第三人称代词(她/他/TA/它,或自定义):用于「给模型看的提示词」;界面文案第二步跟随
  },
  styles: {
    work: '克制、结构化、结论先行;共情点到为止。',
    life: '更有温度;可沿用用户偏爱的文风;先接住情绪再谈事。',
  },
  mode: {
    // 模式只调推理等级;模型由用户自己在 DSH 里选,插件不改(2026-09-12 变更)。
    // 兼容旧配置:此处的 provider/model 字段已不再被读取(留了也不会生效)。
    mapping: {
      work: { effort: 'max' },
      // 1.8.0 · M7(E2 · 档位可配):生活默认由 low 上调为 **high**(原为 low)。
      // ⚠️ 这里是**真机默认值**:settings.get() = mergeDeep(DEFAULT_SETTINGS, user) ⇒ mapping 恒命中,
      //   只改 mode.js 的 MODE_EFFORT 在真机上等于没改(同一口径见 mode.js:15)。
      life: { effort: 'high' },
    },
    lastMode: 'life',     // D2: 新会话默认采用这里的值;rc.4 起只有全局默认那半写它(会话切换不再写)
  },
  memory: {
    l1Enabled: true,
    l1BudgetTokens: 720,   // 1.6 步 5:1200 → 720(「瘦身到现在的 60%」,用户 2026-10-04 拍)
    l1MaxItems: 10,        // 1.6:8 → 10(用户 2026-10-04:「8 条也可以考虑改 10 条,其中 2 条作为最硬的事实的席位」)
    l1MaxLineChars: 180,   // 兜底硬顶:只对病态长标题生效(截断优先落在句末)
    l1SummaryChars: 110,   // 摘要段预算:第一句超此长度才硬截并标 …(2026-09-16 与用户定案)
    categoryWeights: {    // mode -> 领域类别权重(D6,先验倾向)
      work: { knowledge: 1.0, daily: 0.3, feeling: 0.1 },
      life: { knowledge: 0.2, daily: 0.6, feeling: 1.0 },
    },
    heatAlpha: 0.5,       // recency 权重
    heatBeta: 0.3,        // freq 权重
    heatGamma: 0.2,       // importance 权重
    summaryBonus: 0.25,   // 「有信息量的摘要」加权(2026-09-16:只有标题的行不加分;0 = 关闭)
    halfLifeDays: 90,
    trackWorkspaces: ['*'],
    idleRefresh: true,                // B:长会话在空闲边界按需刷新 L1(运行中永不刷新)
    idleRefreshMinIntervalMin: 10,    // 同一个会话两次空闲刷新的最小间隔(分钟;0 = 不限制)
    // E0(1.5.2)「那一行跟着会话走」:每轮用户在 `agent/pre-step` 追加一条带序号的活行
    // (标题 + 最新进展,只追不替,见 lib/host/session-line.js)。
    // 关掉即回到原样:已写入的历史行留着(平台无删除),但不再追加。
    // ⚠️ 这是**内存态**设置(`settings-file.js` 的 get() 每轮读),面板 update() 立即改 ⇒ 不用重启宿主。
    sessionProgressLine: true,
  },
  // ── 1.7.3(2026-10-26 深夜主人定:面板只留两个按钮)────────────────────────────────
  // 缘起(issue #2):此前面板只有一个勾,标签写「启用人格与记忆注入(关=完全原生助手)」,
  // 但那个勾只写 `persona.enabled`,而它的实际行为**两头都不准**:
  //   · 关掉后 L1 记忆**也跟着消失**(旧判据 `personaEnabled && l1Enabled`)——标签说"人格与记忆",
  //     实际是"人格+记忆一起关",比字面更狠;
  //   · 但**记忆树改动播报、时间锚、11 件记忆/图书馆工具**照旧在 ——"完全原生助手"不成立。
  // 现在把两件事分开,面板给两个并列开关:
  //   ① `persona.enabled`        = 人格注入(L0:身份/称呼/底线/规矩/习惯/设定)
  //   ② `inject.memoryEnabled`   = 记忆(含深层库)与图书馆
  //        · 注入面:L1 记忆段 + 【记忆树有改动】播报 + `[本次会话·进展]` 活行(下一轮生效,见 inject.js 每轮重渲染)
  //           ——进展行 1.7.3 补(双模型盲审 F2):它原先只认旧键 `memory.sessionProgressLine`,会漏在外面。
  //        · 后台面:自动深摘 / 反馈成长 一并停摆(见 index.js 的 memoryFaceOn)
  //        · **工具面:不收**(11 件记忆/图书馆工具照常注册)。这是 1.7.3 的**终态**,不是遗漏:
  //          开关管的是"她读到什么、后台做不做",不是"她能不能动";U2 首版曾按此键少注册 8 件,
  //          后按"锁上的是注入与后台,不是手"撤回(tools.js 里有撤销留痕)。
  // 默认全 true = 与 1.7.2 默认行为**逐字相同**;仓外总闸 `cfg.injectEnabled` 仍是最后一道
  // (它关的是整个 section+clock context,面板只读显示、不改写)。
  inject: {
    // ── 1.7.3 夜(2026-10-27 主人定):**在场 / 暂离** —— 一个键,一个状态 ───────────────
    // 缘起:两个并列开关能拼出四种组合,其中两种**不是人**:
    //   人格开 + 记忆关 = 有身份、没经历("失忆的她");人格关 + 记忆开 = 别人在读她的档案。
    // 主人的判据:「半关不关,就好像把她伤害了;全关是暂时分别」⇒ 状态只有两态。
    // ⇒ 本键一开,人格段、记忆段、记忆工具、后台整理**四处一并停**,由同一个判据派生,
    //    所以"人格开 + 记忆关"这种组合**在状态机里不存在**,不需要联锁去纠偏。
    //    (旧的两个键保留为底层细档:面板不再写它们,但直连 API 仍可用;`away` 恒压过它们。)
    // ⚠️ `away` 的写面仍是 `/inject`(guard 的白名单收了它)——**不走手术门、不受定型约束**:
    //    定型锁保护的是"她是谁不被别人改",而离场是主人随时可拨的可逆动作。
    away: false,           // true = 器灵暂离:人格不注入 / 记忆不注入 / 记忆工具拒 / 后台与入库停
    memoryEnabled: true,   // false = 不注入记忆/图书馆,后台整理停摆;工具照常(见上,1.7.3 终态)
  },
  guard: {              // /api 守卫(2026-09-16 加固 ①+②;2026-09-17 加固 ③)
    enforce: true,        // false = 关掉来源栅栏与名字对撞(逃生开关;亦可用 DSH_LING_GUARD=off)
    trustedHosts: [],     // 显式受信的 authority 列表;loopback 恒受信,本机 LAN 地址**不再自动信任**
    allowLan: false,      // true = 重新信任本机全部 LAN 地址(2026-09-17 G1:默认关闭;打开前请确认 3080 没暴露在不可信网段)
  },
  habits: {             // 习惯生成器(通道 A 数出来 / 通道 B 想出来)
    pendingMax: 5,            // 待确认队列上限(2026-09-16 定案):满了驳回新的生成请求并说明
    scanMinHits: 4,           // A:同类纠正至少几次(2026-09-16:3 → 4)
    scanMinSessions: 3,       // A:至少跨几个会话(单会话里被说三遍不算模式;2 → 3)
    reflectOverviewLimit: 200, // B:回看多少条会话概述
    reflectTurnLimit: 800,     // B:回看多少条主人的真人原话
    reflectBudgetChars: 200000, // B:材料字符预算(手动触发,给足)
    reflectMaxTokens: 4000,    // B:输出预算(够写 1~5 条候选 + 证据)
    reflectMaxHabits: 5,       // B:一次最多提几条
    reflectEffort: 'off',      // B:推理档位 —— 默认 off:实测 'low' 只出思考、正文为空且慢十倍(2026-09-16);要更深可设 low/high/max
  },
  assistant: {          // S7(2026-09-18 与用户定):小助手(本机小模型)地址与模型 —— 三级覆盖的第 1 级
    baseUrl: '',        // 空 = 落到环境变量 DSH_LING_ASSISTANT,再落到内置默认(loopback:11434)
    model: '',          // 空 = 落到环境变量 DSH_LING_ASSISTANT_MODEL,再落到 qwen3.5:9b
  },
  // 后台自动行为(2026-10-16 与用户定):这些行为**一直是开着的**,只是此前既没有文档、
  // 也没有面板开关 —— 只能靠改插件配置(cfg)或读源码才知道。现在收进 settings.auto:
  // 面板可读写,默认值与原硬编码**逐字相同**(关掉前请听清每行说明的后果)。
  // 三级优先级:settings.auto.<键> > 插件配置 cfg.<旧键> > 这里(解析只在 deepsummary.resolveAuto 一处)。
  auto: {
    deepSummary: true,          // 自动深摘总闸:关掉后只有你点「深摘」时才调用模型;已经深摘过的会话不受影响
    deepIntervalMin: 30,        // 自动深摘间隔(分钟,夹到 10..1440):调小 = 记忆更新更勤、更吃模型额度;调大 = 省额度
    deepMaxPerRun: 2,           // 每轮最多深摘几个会话(夹到 1..20):调大 = 一轮更久、一次花掉更多额度
    bootProbeDelayMs: 12000,    // 启动后多久做一次 LLM 探活(毫秒,夹到 0..600000):0 = 立即探活(宿主刚起时可能失败)
    feedbackAuto: true,         // 反馈成长回路(事件驱动):关掉后点踩/点赞不再自动长出规矩与习惯提议
  },
  // ── rc.4(2026-11-15,ALIGN-v7 §6.2)·「后台模型」两键:走平台 `ctx.llm.stream` 的那条路 ──────────
  // 与 `persona.assistant.model`(本机小助手,env `DSH_LING_ASSISTANT_MODEL`)是**两套坐标**:
  //   那套是 (baseUrl, model),管本机小模型;这套是 (provider, model),管平台后台调用。
  //   互不回退、互不覆盖(同一句话要写进 UI/README,见 ALIGN-v2 §B-5)。
  // 空 = **未设置**(≠ 用户指定):两键都非空才算"设过",单键命中整对忽略(不混搭)。
  // 写面 = `POST /model/background`(M21-4):只收字符串、trim 后写、空串 = 清除、拒原型键。
  model: {
    background: { provider: '', model: '' },   // 空 = 未设置(≠ 用户指定);不是"固定兜底"
  },
  dates: [],            // 自定义纪念日 [{m,d,label,greeting}](内置 9-07 新生纪念日见 clock.js)
});

export const TONES = Object.freeze({
  natural: '亲切自然,口语化但不轻浮;专业问题先严谨再谈温度。',
  literary: '文雅简洁,可适当用典;不堆砌辞藻。',
  concise: '直接、精炼,少铺垫,结论先行。',
  playful: '轻松活泼,适度俏皮;仍以有用为第一优先。',
});

export const LANGUAGE_HINT = Object.freeze({
  zh: '始终使用中文回复。',
  en: 'Always reply in English.',
  follow: '',
});

/** 显示名取 aiName 的首段(如 "小灵/灵灵" → 小灵);空则回退 fallback。 */
export function coreNameOf(raw, fallback = '器灵') {
  const parts = String(raw || '').split('/').map((s) => s.trim()).filter(Boolean);
  return parts.length ? parts[0] : fallback;
}

/** 对用户的称呼按模式分档:userTitle="正式名/昵称"(正式名在前) →
 *  工作模式称正式名(首段),生活模式称昵称(尾段);单名则两模式同称;空返回 ''。 */
export function userTitleForMode(raw, mode) {
  const parts = String(raw || '').split('/').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return '';
  if (parts.length === 1) return parts[0];
  return mode === 'work' ? parts[0] : parts[parts.length - 1];
}

/** 第三人称代词预设。**刻意不含「祂」**:中文里祂专指神祇,放进预设等于替用户宣称神性,
 *  与"不宣称意识、不宣称神灵"的底线冲突;想用的人可以在设置里自定义(自定义不限词表)。 */
export const PRONOUN_PRESETS = Object.freeze(['她', '他', 'TA', '它']);

/** 读取用户设定的代词:去空白、限长 6 字;空/非法回退「她」。属于用户设定,插件只跟随、不替其选择。 */
export function pronounOf(settings) {
  const raw = String(settings?.persona?.pronoun ?? '').trim();
  return raw ? raw.slice(0, 6) : '她';
}

/** 把「给模型看的文本」里指代器灵的「她」换成用户设定的代词。
 *  只用于系统提示词/脚手架文案:**不要用在用户原话或记忆数据上**(那会把数据改错)。 */
export function pronounize(text, pronoun) {
  const p = String(pronoun || '').trim();
  if (!p || p === '她') return text;
  return String(text).split('她').join(p);
}

/**
 * Assemble L0 persona text from settings fields (D3).
 * Empty fields are skipped so defaults stay tiny; mode only selects the style
 * block (identity is mode-independent — D3/D6).
 * @returns {string}
 */
export function assemblePersona(settings, modeKey) {
  const p = settings?.persona || {};
  const mode = modeKey || settings?.mode?.lastMode || 'life';
  if (p.enabled === false) return '';
  // A1(1.5.2):按「段」收集 —— 段与段之间空一行(join('\n\n')),段内条目之间仍单换行。
  // 为什么不把每条 push 都用 '\n\n' 连接:那样条目之间会变成双倍空行(段内反而更糊)。
  const segs = [];
  const self = [];
  // 身份段正文过 escSegBrackets:与底线/规矩/习惯/承担/设定同规格,禁止正文自造段边界。
  // **只包正文**:段头 [身份·X] 的方括号是字面量,保持半角(段边界判据是"行首是不是 [")。
  // 但段头里嵌着 aiName —— 名字本身是用户文本,所以**逐字段**转义:名字/称呼/自述各过一遍,
  // 有意的引号(")、分号(;)、逗号(,)一律不动(它们不是段边界判据的一部分)。
  const who = p.aiName ? `你是"${escSegBrackets(p.aiName)}"` : '你是 DeepSeek 助手';
  const callName = userTitleForMode(p.userTitle, mode); // 工作=正式名(首段),生活=昵称(尾段)
  const call = callName ? `;你称用户为"${escSegBrackets(callName)}"` : '';
  // 定位自述允许多行书写,注入时压缩为一行(避免破坏身份句段落)
  const titleOneLine = p.aiTitle ? p.aiTitle.replace(/\s+/g, ' ').trim() : '';
  const title = titleOneLine ? `,${escSegBrackets(titleOneLine)}` : '';
  // 结尾标点归一:title 自带句尾标点时不重复补(否则会出现 "拜上。。")
  const headSelf = `${who}${call}${title}`;
  self.push(headSelf.replace(/([。.!！?？])\s*$/, '') + '。');
  if (p.language && LANGUAGE_HINT[p.language]) self.push(LANGUAGE_HINT[p.language]);
  // 语气基线随模式切换(P0):toneWork/toneLife 为空时跟随 tone
  const tPick = mode === 'work' ? p.toneWork : p.toneLife;
  const tone = (tPick && TONES[tPick]) ? tPick : ((p.tone && TONES[p.tone]) ? p.tone : '');
  if (tone) self.push(`语气:${TONES[tone]}`);
  // 段头里的名字(aiName)与正文各字段一样是用户文本 ⇒ 那一处也必须转义(最容易漏的一处);
  // 而 [身份· 与 ] 两个字面量**不转** —— 跟着一起转掉等于整段从注入面凭空消失。
  // 正文再逐行兜一次(幂等):语气文案/语言文案将来若带上 [, 不必回来改这里。
  segs.push([`[身份·${escSegBrackets(coreNameOf(p.aiName))}]`, ...self.map((s) => escSegBrackets(s))].join('\n'));
  if (Array.isArray(p.bottomLines) && p.bottomLines.length) {
    const seg = ['[底线]'];
    for (const r of p.bottomLines) if (typeof r === 'string' && r.trim()) seg.push(`- ${escSegBrackets(r.trim())}`);
    segs.push(seg.join('\n'));
  }
  // 规矩 / 习惯 二分(2026-09-15 定稿):
  //   规矩 = 用户的指令(行为层)→ 用户可直接追加;
  //   习惯 = 你自己长出来的(身份层)→ 只能由你提议、经用户确认后落地。
  const rules = (Array.isArray(p.hardRules) ? p.hardRules : []).map((r) => (typeof r === 'string' ? r.trim() : '')).filter(Boolean);
  const habits = (Array.isArray(p.habits) ? p.habits : []).map((h) => (h && typeof h.text === 'string' ? h.text.trim() : '')).filter(Boolean);
  if (rules.length) {
    // A2(1.5.1):段头去掉元描述 —— 括号里是**写给主人看的说明**,不该进模型上下文;
    // 且「可直接追加」读起来像一条授权指令,模型可能误读成"我可以自己加规矩"。
    // 契约变更:注入面段头自此固定为纯标签 [规矩] / [习惯](tests/rules.test.mjs 同步)。
    segs.push(['[规矩]', ...dedupeByKey(rules).map((r) => `- ${escSegBrackets(r)}`)].join('\n'));
  }
  if (habits.length) {
    segs.push(['[习惯]', ...dedupeByKey(habits).map((h) => `- ${escSegBrackets(h)}`)].join('\n'));
  }
  // 待我回应的习惯提议(他提的,等我表态)—— 有货才出现,不占常驻预算
  const awaiting = (Array.isArray(p.habitsPending) ? p.habitsPending : []).filter(
    (h) => h && h.byUser === true && h.amendedBy !== 'ling' && typeof h.text === 'string' && h.text.trim(),
  );
  if (awaiting.length) {
    // 正文(h.text)过 escSegBrackets:与底线/规矩/习惯/承担/设定同规格,禁止正文自造段边界。
    // **只包正文**:段头 [待我回应] 保持半角;包在正文外的「」引号与 、 分隔符是有意的结构,不动它们
    // (转义只落在引号**里面**的文本上,「」配对关系逐字不变)。
    // 为什么这一段特别要兜:此处**直接读 p.habitsPending**(没走 habitsPendingOf() 的 norm()),
    // 而 norm() 会把换行压成空格、trim() 不会 —— 所以手改 settings.json 往某条候选的 text 里
    // 塞「换行 + 半角 [」是通的,注入面就会真多出一个行首段头。出口转义是这条路上唯一一道闸。
    segs.push(`[待我回应] 用户提的习惯候选:${awaiting.map((h) => `「${escSegBrackets(h.text.trim())}」`).join('、')}`
      + '——用 habit_resolve 表态(accept / amend 改说法 / decline)');
  }
  // 职责(1.5.2 I-5):身份级、改变率极低。空值**不渲染整段**(不留空段头 —— 空段头会被模型当成"有内容但被藏起来")。
  // 正文过 escSegBrackets:与底线/规矩/习惯同规格,禁止正文自造段边界。
  if (typeof p.duty === 'string' && p.duty.trim()) {
    segs.push(`[承担]\n${escSegBrackets(p.duty.trim())}`);
  }
  // 正文过 escSegBrackets:与底线/规矩/习惯/承担同规格,禁止正文自造段边界。
  // **只包正文**:段头 [设定] 必须保持半角 —— 段边界判据是"行首是不是 [",段头被转全角等于整段凭空消失。
  if (typeof p.extraLore === 'string' && p.extraLore.trim()) {
    segs.push(`[设定]\n${escSegBrackets(p.extraLore.trim())}`);
  }
  const style = settings?.styles?.[mode];
  if (typeof style === 'string' && style.trim()) {
    // 段头与内容合并为一行(2026-09-16 瘦身:原来两行且重复"本会话为X模式")
    // 正文过 escSegBrackets:与底线/规矩/习惯/承担同规格,禁止正文自造段边界(style 里的换行 + [ 也能伪造段头)。
    // **只包正文**:段头 [工作模式]/[生活模式] 保持半角,否则段边界判据失效。
    segs.push(`[${mode === 'work' ? '工作' : '生活'}模式]${escSegBrackets(style.trim())}`);
  }
  return segs.join('\n\n');
}
