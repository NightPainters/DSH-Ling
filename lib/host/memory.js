// dsh-ling host — memory store (node:sqlite, zero deps).
// Schema per DESIGN §7. All access single-process (host).
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import { join } from 'node:path';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { ensureDir, sha256Text, utcIso, mergeDeep, toIso, toEpochMs } from './util.js';
import { wellFormed } from './rawlog.js'; // 1.7.1 F4 闭环:留痕摘要会进注入面
// A-01(1.5.1):主脉记忆被覆盖前**必须先归档**。archive.js 只依赖 node:fs / node:path,
// 且把 memory 当参数传(依赖注入)⇒ memory.js 引它**不成环**。
import { archiveBefore } from './archive.js';
// P4(2026-11-11):对外变更通知 `dsh-ling/presence` 的写点接头。
// 为什么在 memory.js 实现层接:本文件是树 / 遗忘 / 挡位三类写点的**唯一物理落点**
// (上层 tree-ops / api / lifecycle 只调这里),一处覆盖 N 个入口;`emitChange` 永不抛。
import { emitChange } from './presence-bus.js';

const SCHEMA_VERSION = 17;
/** 作废哨兵(`deep_item.superseded_by` 的第三个取值,2026-10-15)。
 *  为什么用哨兵而不是新列:所有"排除已被取代"的读路径(开场选择 / recall / 面板)
 *  判的都是 `superseded_by != ''` —— 哨兵让**那些路径一处都不用改**就自动不再挑它;
 *  而"为什么作废"落在 kv `deep.retract:<id>`(人可读、可审计),不污染表语义。 */
export const DEEP_RETRACTED = 'retracted'; // v17:deep_item.durability(条目「硬度」,1.6,2026-10-04 —— 主人原话「同会话使用硬数量上限来卡吗,这可能有点机械,能不能做成从根源上判断这些条目到底是临时的还是永久的」⇒ 病根不是"同一会话进了太多条",而是**临时的东西被判成了长期记忆**);v16:deep_item(深层库条目,1.6 步 2,2026-10-04 —— 纯新增表,DDL 的 IF NOT EXISTS 即迁移;与记忆树并立、条目不被枝隶属);v15:inject_log(投递留痕,1.6-A,2026-10-03 —— 纯新增表,DDL 的 IF NOT EXISTS 即迁移);v14:dsh_turns_raw.source(来源从"推断"变"记录",2026-10-01 主人定「来源也加个列吧」—— 旧判据是"裸 id = DSH 会话",边界是"将来若出现不带冒号的新来源名,物理上分不出来");v13:forgotten(软遗忘标记 —— 永远不彻底删除,先归档再打标记);v12:branch_log.actor(G4 器灵侧通道 —— 工具改的树必须记在"器灵"名下,不再一律记成主人);v11:vein_suggestions(主脉提炼审核队列 R7 —— 设计稿 §5:提炼必须走审核,不直接进记忆);
// v10:tree_snapshot.kind('manual'|'auto',审计 A#9 —— 自动备份与手动快照此前外表完全一致,删错了就没有撤回路径);v9:tree_snapshot(树的保存/恢复 R1);v8:conv_branch(非会话源的枝归属覆盖层,方案 A);v7:branch_log(复盘留痕);v6:vein_link + memory_conflict(D9-b 树的生长);v5:branch(记忆分枝 D9-a);v4:title_by(定名者:user/ai);v3:title_locked;v2:conv_overview.source 放开 CHECK

/** 主干枝 id(D9-a 记忆分枝,2026-09-18):存量会话与记忆天然属于主干。 */
export const TRUNK_ID = 'trunk';

/** 血缘档位(用户 2026-09-18 定档 1.0/0.7/0.4)。
 *  取"最弱环"单值,不做连乘 —— `0.7^5=0.168`、`0.4^5=0.010`,连乘会让深枝等于从记忆里消失,
 *  且每层舍入都会乘进后面。单值 + 有界,权重才可解释、可复现。 */
export const LINEAGE_SAME = 1.0; // 同枝
export const LINEAGE_ANCESTOR = 0.7; // 枝读其祖先(直系血缘:主干就是这条枝的历史)
export const LINEAGE_SIDE = 0.4; // 旁系 / 祖先读后代(枝的内容不构成主干的记忆)
export const CONFLICT_DOWNWEIGHT = 0.3; // 矛盾败方降权系数(D9-b:未复盘时以最新为准,旧的一方乘此值)

/** B3(1.5.2):树改动播报的**两条全局水位** —— 与按会话水位并存,语义各自独立:
 *   · `announced`:全局"**已示人**"边界 —— 只推进到**真正渲染过**的行(branchLogDigest 的
 *     shownMaxId)。它的职责是"已经给谁看过的不再重播"(修 B3-1:新会话从 0 起把最新 5 条又播一遍)。
 *   · `retired`  :全局"**已按时间窗计数式处置**"的边界 —— 超窗老改动只计数、不展开,
 *     **不算已示人**,所以必须独立成键。为什么不能复用它(1.5.2 定案:两条路都堵死):
 *      (a) 不给独立游标 ⇒ 某一轮"可展开行 = 0"时 `shownMaxId=0`,**水位永不前进、每轮重播同一行**(死锁);
 *      (b) 把它并进 `announced` ⇒ 把**从没展开过的**老账标成"已示人" = B3-2 的"没看就清"换个马甲。
 *     回归:死锁构造(`id` 更大但 `at` 为 30 天前)见 tests/tree.test.mjs 第 9-4b / 9-4c 条。
 *  另两个**本版一字未动**:`branch_log_wm.<sessionId>`(会话水位)与 `branch_log_wm.last`
 *  (全表最大 id —— 复盘模式的退出判据,消费点见 branchLogPending)。 */
export const BRANCH_LOG_WM_ANNOUNCED = 'branch_log_wm.announced';
export const BRANCH_LOG_WM_RETIRED = 'branch_log_wm.retired';

/** §2 时间窗默认天数(1.5.2):只**展开**最近这么多天的树改动,更老的只计数不展开。
 *  取 3 的依据(实测 live 库,394 笔留痕):92% 是 ≥3 天前的程序批量(单日最高 243 笔),
 *  近 3 天只占 32 笔 —— 3 天正好把"刚改的树"与"很久以前那批"分开;
 *  改小(1 天)会把 09-24 那批 24 笔也算老账,改大(7 天)会把 09-23 的 243 笔重新拉回明细。
 *  `<= 0` = 关闭时间窗(全部按近期展开)。 */
export const BRANCH_LOG_WINDOW_DAYS = 3;

/** 命名空间分隔符(原文 id 的 `<ns>:<id>` 形态)。**唯一定义处**在本模块:
 *  summarizer.js 从这里取并再导出(既有导入面不变),免得"分隔符"出现两份定义。 */
export const RAW_NS_SEP = ':';

/** 原文命名空间(G4/2026-09-17):dsh_turns_raw 曾无 source 维,DSH 会话与导入原文共表。
 *  若不隔离,概述器会把导入内容当成 DSH 会话重建(GROUP BY session_id 认领)→ 跨源双份;
 *  同 id 时更会互相覆盖原文(不可恢复)。故导入原文一律落 'import:<conv_id>'。
 *  历史数据(1.2.2 之前)的导入原文仍是裸 id —— 读取侧保留回退,写入侧一律带前缀。 */
export const RAW_IMPORT_PREFIX = 'import' + RAW_NS_SEP;

/* ── v14(2026-10-01)来源列:把"来源"从**推断**变成**记录** ─────────────────────────
 *  为什么加(主人原话:「来源也加个列吧」):在此之前的范围判据全建在 id 文本的形状上
 *  ("有没有冒号")—— 它是**推断**,边界很硬:将来出现一个**不带冒号**的新来源名,物理上
 *  分不出来(会被当成主人的 DSH 会话认领)。有了这一列,写入者当场把来源记下来,读者照读。
 *  取值口径(三方共用,不许各写一份):
 *    · 'dsh'  —— DSH 宿主会话轮次(lifecycle.js 捕获)。**读者唯一认作"自己人"的来源**;
 *    · 命名空间名(去尾冒号),如 'import' —— 一切外来来源(别人的对话);
 *    · NULL/'' —— **只可能来自本列落地之前的存量行**(半迁移态)。读者对这类行回落到旧判据
 *      "裸 id = DSH 会话"(见 summarizer 的整行判据),免得同一份库里两种行为并存。
 *  ⚠️ 写侧一律落**非空**来源,故**新行永远不靠猜**;靠猜的只有历史行与"写入者没给来源"的缺省。 */
export const RAW_SOURCE_DSH = 'dsh';

/** 枝名的**唯一**长度上限(2026-10-04,蓝队抓到 rename 库侧 60 / 上层 80 两套数)。
 *  ⚠️ 三处必须共用它:`memory.renameBranch`、`tree-ops.opBranchRename`、`tree-ops.opBranchCreate` ——
 *  只要有一处自己写数,回执/留痕就会与库里那条不一致(违反 D-T03「回执的名字必须来自库」)。 */
export const BRANCH_NAME_MAX = 80;

/** **有向** kind 的连边:反向边是**不同语义**(「A 是 B 的前提」≠「B 是 A 的前提」)⇒ **不与反向合并**。
 *  无向 kind(`related`/`example`/`contrast`)的两端互换是同一条边 ⇒ 合并成一行。
 *  ⚠️ 2026-10-04(蓝队抓到"主代理引入的方向翻转"):上一版对**所有** kind 都做反向合并 ⇒
 *  请求 `link B→A(prerequisite)` 会被落成 `A→B`,且原 `note` 被覆盖消失 —— 在有向边上是真错误。
 *  ⚠️ 必须定义在**顶层**(它曾被误插进 class 体内 ⇒ 语法错)。 */
export const DIRECTED_LINK_KINDS = new Set(['prerequisite', 'supersede']);

/** 来源名归一:只做 TRIM(与读取侧 SQL 的 `TRIM(source)` **同解**,两形态必须逐字同判)。
 *  ⚠️ 刻意不做别的花样(不去尾冒号、不转小写):归一每多一条规则,SQL 形态就得跟着模仿一条,
 *  两处一旦漂移就会出现"JS 说在范围内、SQL 说不在"这种最难查的分歧。写侧本来就不会给出
 *  带冒号的来源名(rawSourceOf 已去尾冒号),所以这里没有需要补救的畸形输入。 */
export function normalizeRawSource(source) {
  return String(source ?? '').trim();
}

/** 写入侧/回填侧:按 session_id 得出该行应落的来源名(裸 id ⇒ 'dsh';`<ns>:<id>` ⇒ 'ns')。
 *  ⚠️ 注意这是**按 id 形状推导**、不是"记录" —— 它只用于两处:
 *    ① 写入者没显式给 source 时的缺省(与读者回落判据同解 ⇒ 老裁决一个字都不变);
 *    ② 存量行回填(显式动作,见 backfillRawSource)。
 *  真来源应当由写入方**显式给**(lifecycle 给 'dsh'、导入给 'import'),那才是这一列的意义。 */
export function rawSourceOf(sessionId) {
  const id = String(sessionId ?? '');
  const i = id.indexOf(RAW_NS_SEP);
  return i < 0 ? RAW_SOURCE_DSH : id.slice(0, i);
}

/** 写入侧:按来源得出该会话原文应落的 session_id。 */
export function rawSessionId(source, convId) {
  const id = String(convId ?? '');
  if (String(source) === 'import' && id && !id.startsWith(RAW_IMPORT_PREFIX)) return RAW_IMPORT_PREFIX + id;
  return id;
}

/** 读取侧:候选 id 链(新前缀优先,旧裸 id 回退)。 */
export function rawSessionCandidates(source, convId) {
  const id = String(convId ?? '');
  if (id.startsWith(RAW_IMPORT_PREFIX)) return [id, id.slice(RAW_IMPORT_PREFIX.length)];
  return String(source) === 'import' ? [RAW_IMPORT_PREFIX + id, id] : [id];
}

/** 本地时间戳(MM-DD HH:mm)。快照默认命名用它 —— utcIso 是 UTC,给主人看的名字应走本地时间。 */
function localStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const DDL = `
CREATE TABLE IF NOT EXISTS conv_overview (
  conv_id TEXT NOT NULL,
  source TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  started_at TEXT,
  updated_at TEXT,
  domain_tags TEXT NOT NULL DEFAULT '[]',
  category TEXT NOT NULL DEFAULT 'daily',
  keywords TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL DEFAULT '',
  heat REAL NOT NULL DEFAULT 0,
  importance INTEGER NOT NULL DEFAULT 0,
  last_hit_at TEXT,
  hit_count INTEGER NOT NULL DEFAULT 0,
  overview_ok INTEGER NOT NULL DEFAULT 0,
  origin TEXT NOT NULL DEFAULT 'local',
  title_locked INTEGER NOT NULL DEFAULT 0,
  title_by TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (source, conv_id)
);
CREATE TABLE IF NOT EXISTS dsh_turns_raw (
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  ts TEXT,
  model TEXT,
  text TEXT NOT NULL DEFAULT '',
  -- v14(2026-10-01):**真实来源标记**(dsh | import | … 见 RAW_SOURCE_DSH 段口径)。
  -- 可空:NULL 只代表"本列落地之前的存量行"(半迁移态),读者对它回落到旧的"裸 id"判据。
  -- ⚠️ 列尾追加(不换主键、不重建表、不动既有列)⇒ 老库上是一条秒级 ALTER。
  source TEXT,
  PRIMARY KEY (session_id, seq)
);
CREATE TABLE IF NOT EXISTS session_meta (
  session_id TEXT PRIMARY KEY,
  mode TEXT,
  mode_updated_at TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  raw_seq INTEGER NOT NULL DEFAULT 0,
  branch_id TEXT NOT NULL DEFAULT 'trunk',
  -- 1.8.0(T② 时间感知):会话**首见时刻**(UTC ISO)。由 lifecycle 的会话起始写点写入,
  -- 供「[本场] 已持续 N 天」读;列尾追加,老库由 migrateSessionStartedAt 的 ALTER 补。
  started_at TEXT,
  -- 1.8.0(MF-4,ALIGN §4「started_at 回填写进存量行」不可逆项):**这个值是怎么来的**。
  --   'seen'     = lifecycle 真实首见时写入(可信);
  --   'backfill' = 存量一次性回填的 **MIN(ts) 猜测值**(不是真实首见时刻,审计/回退时按"猜的"看待);
  --   NULL       = 本列落地之前的旧值(上一版回填或更早的写入)—— **来源不可知**,不冒充任何一种。
  -- 没有它,回填值与真实值在库里完全同形,「哪些 [本场] 天数是真看出来的」就没有数据层答案。
  started_at_src TEXT
);
CREATE TABLE IF NOT EXISTS branch (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL DEFAULT '',
  kind         TEXT NOT NULL DEFAULT 'branch',
  parent_id    TEXT,
  fork_at      TEXT,
  fork_seq     INTEGER,
  name_locked  INTEGER NOT NULL DEFAULT 0,
  -- weight_scale 自 1.6.2 起**参与检索打分**(见 setBranchWeight);visibility 仍是预留字段(只存与显示),
  -- **不参与任何打分**(L1 的 score 只看血缘档位 × 矛盾系数)。让它们真正生效会改变检索排序语义,
  -- 须主人拍板后再动;在那之前返回体里带 applied=false 标记,免得界面把"存了"当成"生效了"。
  weight_scale REAL NOT NULL DEFAULT 1.0,
  visibility   TEXT NOT NULL DEFAULT 'lineage',
  status       TEXT NOT NULL DEFAULT 'active',
  created_at   TEXT NOT NULL,
  updated_at   TEXT
);
-- v6(D9-b 树的生长,2026-09-19):横向连边。刻意不叫"合并" —— 任何树操作都不改写记忆内容。
CREATE TABLE IF NOT EXISTS vein_link (
  from_branch  TEXT NOT NULL,
  to_branch    TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'related',   -- related | prerequisite | contrast
  note         TEXT NOT NULL DEFAULT '',          -- 为什么连(复盘时写)
  created_at   TEXT NOT NULL,
  PRIMARY KEY (from_branch, to_branch)
);
-- v6:矛盾标记层。检出矛盾但**不改写任何内容**;未复盘时以"最新为准"(检索侧降权旧的一方)。
CREATE TABLE IF NOT EXISTS memory_conflict (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at   TEXT NOT NULL,
  a_source     TEXT NOT NULL,
  a_conv_id    TEXT NOT NULL,
  b_source     TEXT NOT NULL,
  b_conv_id    TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'contradict', -- contradict | duplicate | supersede
  detected_by  TEXT NOT NULL DEFAULT 'heuristic',  -- heuristic | llm | user
  score        REAL,                               -- 相似度(检出时)
  reason       TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'pending',    -- pending | confirmed | dismissed
  winner_side  TEXT,                               -- 'a' | 'b' | NULL=未裁定(以最新为准)
  resolved_at  TEXT,
  UNIQUE(a_source, a_conv_id, b_source, b_conv_id)
);
CREATE TABLE IF NOT EXISTS feedback_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  session_id TEXT NOT NULL DEFAULT '',
  message_id TEXT NOT NULL DEFAULT '',
  rating TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new'
);
CREATE TABLE IF NOT EXISTS persona_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL,
  value TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  evidence TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'new'
);
CREATE TABLE IF NOT EXISTS branch_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         TEXT NOT NULL,
  branch_id  TEXT NOT NULL,
  action     TEXT NOT NULL,
  before_val TEXT NOT NULL DEFAULT '',
  after_val  TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  actor      TEXT NOT NULL DEFAULT 'user'   -- v12:'user' | 'ling'(G4:谁改的树)
);
CREATE TABLE IF NOT EXISTS conv_branch (
  source     TEXT NOT NULL,
  conv_id    TEXT NOT NULL,
  branch_id  TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (source, conv_id)
);
CREATE TABLE IF NOT EXISTS tree_snapshot (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         TEXT NOT NULL,
  name       TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  data       TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'manual'   -- v10:'manual' | 'auto'(审计 A#9)
);
CREATE TABLE IF NOT EXISTS vein_suggestions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL,
  vein_id     TEXT NOT NULL,
  text        TEXT NOT NULL DEFAULT '',
  sources     TEXT NOT NULL DEFAULT '[]',
  model       TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'new',
  note        TEXT NOT NULL DEFAULT '',
  resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS forgotten (
  source       TEXT NOT NULL,
  conv_id      TEXT NOT NULL,
  at           TEXT NOT NULL,
  reason       TEXT NOT NULL DEFAULT '',
  archive_path TEXT NOT NULL DEFAULT '',
  actor        TEXT NOT NULL DEFAULT 'user',
  PRIMARY KEY (source, conv_id)
);
-- v15(2026-10-03,1.6-A 投递留痕):**每一次真正定稿的注入**落一条 —— 回答「注入了谁 / 为什么是它 / 多少字」。
--   与 tree_snapshot(树的结构快照)、branch_log(树的改动)都不同:它记的是**上下文投放这一动作**本身。
--   动机(主人 2026-10-03 定的调子「目的不是省钱,是防止注意力稀释」):判据是**行为** ⇒ 行为必须先有仪表;
--   此前"选得准不准 / 有没有漏用 / 面板读数是否等于实际注入"三问全无底账。
--   ⚠️ **只写不读**:本轮不加工具、不进注入面、不占"工具面最多 +1"的预算(主人拍板前的形态选择见交接 §4)。
CREATE TABLE IF NOT EXISTS inject_log (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  at           TEXT NOT NULL,
  session_id   TEXT NOT NULL DEFAULT '',
  reason       TEXT NOT NULL DEFAULT '',    -- first(首次定稿=真注入) | rebuild | refresh | manual
  mode         TEXT NOT NULL DEFAULT '',    -- work | life
  text_hash    TEXT NOT NULL DEFAULT '',    -- 定稿全文 sha256 前 16 位(校验「面板读数 ≠ 实际注入」)
  text_chars   INTEGER NOT NULL DEFAULT 0,  -- 定稿全文**字符数**(口径同面板 cliChars,**不是** token)
  l0_chars     INTEGER NOT NULL DEFAULT 0,  -- 人格段字数
  l1_chars     INTEGER NOT NULL DEFAULT 0,  -- 记忆开场段字数(含视角框)
  budget_chars INTEGER NOT NULL DEFAULT 0,  -- L1 条目预算(= l1BudgetTokens × 1.4)
  keywords     TEXT NOT NULL DEFAULT '[]',  -- 触发本轮选取的关键词(「为什么是它」的一半答案在问句里)
  items        TEXT NOT NULL DEFAULT '[]',  -- 入选明细(含分数分解与 why 中文理由)
  runner_ups   TEXT NOT NULL DEFAULT '[]',  -- **差一步落选**的若干条(含 budget/max 两种原因)
  excluded     TEXT NOT NULL DEFAULT '{}',  -- 主动排除的计数(archived/forgotten/zero)
  dropped      INTEGER NOT NULL DEFAULT 0,  -- 落选总数(= scored - items)
  note         TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS inject_log_at ON inject_log(at);
CREATE INDEX IF NOT EXISTS inject_log_session ON inject_log(session_id);
-- v16(2026-10-04,1.6 深层库 · 步 2):**结论层**的落点。
--   浅层库(dsh_turns_raw / conv_overview)存的是**过程与会话流水**;深层库装的是从原文里提炼出的、
--   可独立读懂的**结论** —— 承诺 / 决定 / 事实 / 偏好 / 关系。
--   主人 2026-10-04 给的架构口径(逐字):「从浅层记忆库落入深层库的时候,就是从浅层库中提取关键的东西,
--   落入深层库,把浅层库的那些什么工具调用,还有过时历史,比如反复调节UI之类的东西剥离掉,重要的东西
--   比如我答应过你要尽快做完记忆库然后做主动开口层。然后在召回的时候再重新装配。」
--   为什么 kind 是必需列(它不只是分类标签):**它是主动召回的钩子** —— 「承诺」该在相关事情被提起时
--   冒出来,「事实」不该主动冒头。而主动召回(push)的判据 = **反复加固 + 置顶**,主人 2026-10-04 拍板
--   明确「面向的对象不是某条记忆的浅层库原文,而是深层库的条目」—— 即这张表的行。
--   与记忆树的分工(D1 已拍,主人原话「相当于记忆树的根须或者榕树类气根」):**两者并立** ——
--   条目**不隶属**任何枝(记忆树是空间维度、深层库是内容维度),但 branch_id 可留空亦可填,
--   且**枝侧可反向引用条目**(气根供养树):一条枝能列出供养过它的条目,而条目的增删**不改动树结构**。
CREATE TABLE IF NOT EXISTS deep_item (
  id            TEXT PRIMARY KEY,              -- 'di:' + uuid(与记忆树 br: 同风格;带前缀便于眼认)
  kind          TEXT NOT NULL,                 -- 承诺 | 决定 | 事实 | 偏好 | 关系 | 纪律(中文,1.6 实存值)
                                               --   ⚠️ **纪律**是 2026-10-05 夜主人裁决新增的第六类(见 §D 的裁定):
                                               --   与"决定"的区别是**决定管一次、纪律管以后每一次**。进库三条判据
                                               --   (缺一条就退回收 kv / plans,不许进库):① 来源是**主人授权的一句指令**;
                                               --   ② 作用对象是**行为**(与 README R-3 的"规矩"同族);③ **违反时能被判据红出来**
                                               --   —— 答不出"哪条判据会红"就不是纪律,只是一句话(与 F-26 同一条线)。
                                               --   注:列本身**无 CHECK 约束**(TEXT NOT NULL),故加这一类**不需要改 schema**。
  text          TEXT NOT NULL,                 -- 一句话 ≤80 字:它是**装配单元**(开场要从里面挑),必须独立读懂
  at            TEXT NOT NULL DEFAULT '',      -- 发生时间(取自原文那一轮;UTC ISO —— 与 dsh_turns_raw.ts 同口径)
  conv_id       TEXT NOT NULL DEFAULT '',      -- 来源会话(裸 id 或带命名空间前缀,与 conv_overview.conv_id 同口径)
  seq_from      INTEGER NOT NULL DEFAULT 0,    -- 原文区间起点(**可下钻验证** —— 这是"可审计"的落点)
  seq_to        INTEGER NOT NULL DEFAULT 0,    -- 原文区间终点(= seq_from 表示单轮)
  src           TEXT NOT NULL DEFAULT '',      -- 来源域:dsh | dsweb | import | vein(口径见 RAW_SOURCE_DSH 段)
  hit_count     INTEGER NOT NULL DEFAULT 0,    -- 加固次数。⚠️ **只该由"真被采用"推进,不由"被注入"推进** ——
                                               --   注入就加分会造成自我强化(注入越多→分越高→越易被注入);
                                               --   采用信号 = **recall 取过它指向的原文**(肯下钻读原话才算在用)。
  pinned        INTEGER NOT NULL DEFAULT 0,    -- 主人置顶(主动召回的第二个判据)
  durability    TEXT NOT NULL DEFAULT 'long',  -- 硬度(1.6 v17):durable(永久) | long(长期) | ephemeral(当次)。
                                               --   判的是「**这条结论本身能活多久**」,不是它当时多重要 ——
                                               --   主人拍板选了一个插件版本是 ephemeral,拍板"效果优先于成本"是 durable。
                                               --   ⚠️ ephemeral **不进开场**(选择侧过滤掉),但**照旧留在库里、recall 搜得到**:
                                               --   判严的代价远小于判松了(判松 = 每次开口都在推一条早失效的临时决定)。
  superseded_by TEXT NOT NULL DEFAULT '',      -- 被哪条取代 —— 沿用老规矩「只追不替」:旧的留痕、不删
                                               --   取值三态:'' = 在役 / 'di:…' = 被这条取代 /
                                               --   'retracted' = **作废**(无接替者,2026-10-15 用户拍板;
                                               --   理由落 kv「deep.retract:<id>」,见 DEEP_RETRACTED)
  origin        TEXT NOT NULL DEFAULT 'auto',  -- auto(提炼) | user(主人手写);origin='user' 的不许被自动覆盖
  branch_id     TEXT NOT NULL DEFAULT '',      -- 气根:空 = 未挂枝;非空 = 被这条枝反向引用(不参与树的层级计算)
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS deep_item_kind ON deep_item(kind);
CREATE INDEX IF NOT EXISTS deep_item_conv ON deep_item(conv_id);
CREATE INDEX IF NOT EXISTS deep_item_branch ON deep_item(branch_id);
CREATE INDEX IF NOT EXISTS deep_item_rank ON deep_item(pinned DESC, hit_count DESC);
-- 注意:deep_item_durability 索引故意不在这里建 —— DDL 先于迁移执行,而老库的 deep_item 表已存在
--   ⇒ CREATE INDEX ON deep_item(durability) 会因列还不存在而失败,且它与其他语句同在一个 db.exec(DDL) 里
--   ⇒ 整条 DDL 失败 ⇒ 插件加载失败(2026-10-04 实测,全链 44 套全绿却没抓到 —— 因为测试库全是新建的,
--   只有"老库 + 新代码"这一组合会炸,而生产库正是这个组合)。
--   它的落点在 migrateDeepDurability 里(ALTER 之后建),新库与老库两条路都覆盖。
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

/** v1→v2 迁移:conv_overview.source 曾带 CHECK(source IN ('dsweb','dsh')),
 *  文件导入需第三来源 → 检测旧 SQL 后整表重建(保留全部行与主键)。 */
function migrateSourceCheck(db) {
  try {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='conv_overview'").get();
    const sql = row && typeof row.sql === 'string' ? row.sql : '';
    if (!sql.includes('source IN') || !sql.includes('CHECK')) return; // 已是新表
    db.exec('BEGIN');
    db.exec(`CREATE TABLE conv_overview_v2 (
      conv_id TEXT NOT NULL,
      source TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      started_at TEXT,
      updated_at TEXT,
      domain_tags TEXT NOT NULL DEFAULT '[]',
      category TEXT NOT NULL DEFAULT 'daily',
      keywords TEXT NOT NULL DEFAULT '[]',
      summary TEXT NOT NULL DEFAULT '',
      heat REAL NOT NULL DEFAULT 0,
      importance INTEGER NOT NULL DEFAULT 0,
      last_hit_at TEXT,
      hit_count INTEGER NOT NULL DEFAULT 0,
      overview_ok INTEGER NOT NULL DEFAULT 0,
      origin TEXT NOT NULL DEFAULT 'local',
      PRIMARY KEY (source, conv_id)
    )`);
    db.exec(`INSERT INTO conv_overview_v2
      (conv_id, source, title, started_at, updated_at, domain_tags, category, keywords,
       summary, heat, importance, last_hit_at, hit_count, overview_ok, origin)
      SELECT conv_id, source, title, started_at, updated_at, domain_tags, category, keywords,
       summary, heat, importance, last_hit_at, hit_count, overview_ok, origin
      FROM conv_overview`);
    db.exec('DROP TABLE conv_overview');
    db.exec('ALTER TABLE conv_overview_v2 RENAME TO conv_overview');
    db.exec('COMMIT');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    console.warn('[dsh-ling] conv_overview 迁移失败(忽略,以 IF NOT EXISTS 语义为准):', String(e?.message ?? e).slice(0, 200));
  }
}

/** v2→v3/v4:conv_overview 增列 title_locked + title_by(D2 2026-09-17 与用户定)。
 *  记忆的"名字"是这个系统的核心资产之一:概述器每轮重建与批量重命名都会覆盖 title,
 *  主人手改过的标题必须不被机器覆盖 —— 故加锁列,由 renameTitle() 置 1。
 *  title_by 记录"这个名字是谁定的":'user'=主人手改、'ai'=机器起名。
 *  界面(2026-09-17 用户定稿):三条路径统一显示「🔒 已定名」,归属只藏在水下的悬浮说明里 ——
 *  标题层是器灵"修枝剪叶"式的自我复盘,器灵与主人同级,不该在标记上分等级。 */
function migrateTitleCols(db) {
  try {
    const cols = db.prepare('PRAGMA table_info(conv_overview)').all().map((c) => String(c.name));
    if (!cols.includes('title_locked')) db.exec('ALTER TABLE conv_overview ADD COLUMN title_locked INTEGER NOT NULL DEFAULT 0');
    if (!cols.includes('title_by')) db.exec("ALTER TABLE conv_overview ADD COLUMN title_by TEXT NOT NULL DEFAULT ''");
  } catch (e) {
    console.warn('[dsh-ling] title 列迁移失败(忽略):', String(e?.message ?? e).slice(0, 200));
  }
}

/** v4→v5:记忆分枝(D9-a,2026-09-18 用户定方向)。
 *  session_meta 加 branch_id(默认 'trunk' —— 存量会话天然属主干,迁移只填一列);
 *  建 branch 表并保证主干行存在。**记忆行不冗余存 branch**,靠 session → branch 推导:
 *  迁移成本最低,且枝归属变化时无需回写海量记忆行。 */
function migrateBranchCols(db) {
  try {
    const cols = db.prepare('PRAGMA table_info(session_meta)').all().map((c) => String(c.name));
    if (!cols.includes('branch_id')) {
      db.exec("ALTER TABLE session_meta ADD COLUMN branch_id TEXT NOT NULL DEFAULT 'trunk'");
    }
    const now = utcIso();
    db.prepare(`INSERT INTO branch (id,name,kind,parent_id,created_at,updated_at)
      VALUES (?,?,?,NULL,?,?) ON CONFLICT(id) DO NOTHING`).run(TRUNK_ID, '主干', 'trunk', now, now);
  } catch (e) {
    console.warn('[dsh-ling] branch 迁移失败(忽略):', String(e?.message ?? e).slice(0, 200));
  }
}

/** 1.8.0(T② 时间感知):`session_meta` 加 `started_at`(会话首见时刻)+ 存量**一次性**回填。
 *
 *  形态照 `migrateBranchCols`:`PRAGMA table_info` 探列 → 缺则 `ALTER TABLE … ADD COLUMN` →
 *  **失败只 `console.warn`,不抛**(库锁/只读不应该阻断插件启动)。
 *
 *  回填三条硬规则(PLAN §5:MIN(ts) **只当存量兜底,不当新会话主路**):
 *   ① **只填空值**:`WHERE started_at IS NULL`。已有非空值一个字节都不改 —— 存量行里记的是
 *      真实的"首见时刻",用 `MIN(ts)` 覆盖会把它改成"第一轮原文的时间"(更早/更晚都不对),
 *      而且二次启动会把改过的值再改一遍。
 *   ② **只回填有 `dsh` 原始轮的会话**:`MIN(ts)` 取自 `dsh_turns_raw WHERE source='dsh'`。
 *      导入会话(只有 `source<>'dsh'` 的轮)保持 `NULL`,读侧降级成"只出 `[现在]`" ——
 *      否则导入的历史会话会凭空说出「已持续 N 百天」这句新假话。
 *   ③ **幂等**:仍是 `NULL` 的行(导入会话 / 无 ts 的轮)下次启动会被重新判一次,但结果照旧
 *      是 `NULL`(EXISTS 要求存在 `source='dsh'` 且有 ts 的轮)⇒ 不会反复改非空行。
 *   ④ **来源可查**(MF-4,ALIGN §4 点名的不可逆项):回填同时写 `started_at_src='backfill'`。
 *      lifecycle 真实首见写的是 `'seen'`(见 `markSessionStarted`)⇒ "猜的"与"看出来的"在数据层
 *      可区分,不必重放 SQL;上一版(无本列)回填过的行该列是 `NULL` = 来源不可知,不追认。
 *
 *  @returns {{ok:boolean,colOk:boolean,rawSrcCol:boolean,before:number,after:number,filled:number}}
 *    `before`/`after` = 回填前后 `SELECT COUNT(*) … WHERE started_at IS NOT NULL` 两个数 */
function migrateSessionStartedAt(db) {
  const out = { ok: true, colOk: false, rawSrcCol: false, before: 0, after: 0, filled: 0 };
  try {
    const cols = db.prepare('PRAGMA table_info(session_meta)').all().map((c) => String(c.name));
    if (!cols.includes('started_at')) {
      db.exec('ALTER TABLE session_meta ADD COLUMN started_at TEXT');
    }
    // MF-4(review 选项 a):来源标记列。与 started_at 同一条迁移补 —— 老库上一版回填过的行
    // 该列是 NULL(来源不可知),**不**追认成 'backfill'(那是猜的猜);本版起的回填写 'backfill'。
    if (!cols.includes('started_at_src')) {
      db.exec('ALTER TABLE session_meta ADD COLUMN started_at_src TEXT');
    }
    out.colOk = true;
    const nonNull = () => Number(
      db.prepare('SELECT COUNT(*) AS n FROM session_meta WHERE started_at IS NOT NULL').get()?.n || 0,
    );
    out.before = nonNull();
    // ⚠️ 判据 ② 成立的前提是 `dsh_turns_raw.source` 存在。老库(v13 及更早)上该列可能还没补
    //    (migrateRawSource 在自己的 ALTER 失败时会把列留空;只读库上也补不上)⇒ 这时**不做回填、
    //    也不告警**:分不出"dsh 轮"与"导入轮"就不能瞎填(那正是本迁移要避免的假话),
    //    而 `migrateRawSource` 自己已经为"列缺失"留过告警,这里再喊一遍只是重复噪音。
    //    下一次启动(列补上之后)会照常回填 —— 回填条件始终是 `started_at IS NULL`。
    const rawCols = db.prepare('PRAGMA table_info(dsh_turns_raw)').all().map((c) => String(c.name));
    out.rawSrcCol = rawCols.includes('source');
    if (out.rawSrcCol) {
      const res = db.prepare(`
        UPDATE session_meta
           SET started_at = (SELECT MIN(t.ts) FROM dsh_turns_raw t
                              WHERE t.session_id = session_meta.session_id
                                AND t.source = 'dsh'
                                AND t.ts IS NOT NULL AND TRIM(t.ts) <> ''),
               started_at_src = 'backfill'
         WHERE started_at IS NULL
           AND EXISTS (SELECT 1 FROM dsh_turns_raw t
                        WHERE t.session_id = session_meta.session_id
                          AND t.source = 'dsh'
                          AND t.ts IS NOT NULL AND TRIM(t.ts) <> '')
      `).run();
      out.filled = Number(res?.changes || 0);
    }
    out.after = nonNull();
    // 回填前后两个数留一条可查痕迹(只走 console,不写 kv —— 免得污染"干净库 kv 键集合"的既有断言)。
    // MF-4 起**数据层也留痕**:被本语句填过的行 `started_at_src='backfill'`,与 lifecycle 写的
    // `'seen'` 可区分 ⇒ 审计/回退不必重放 SQL 才能回答"这个天数是看出来的还是猜的"。
    if (out.filled > 0 || out.before !== out.after) {
      console.debug(`[dsh-ling] session_meta.started_at 回填: before=${out.before} after=${out.after} filled=${out.filled}`);
    }
  } catch (e) {
    out.ok = false;
    console.warn('[dsh-ling] session_meta.started_at 迁移失败(忽略):', String(e?.message ?? e).slice(0, 200));
  }
  return out;
}

/** v9→v10:tree_snapshot 增列 kind(审计 A#9,2026-09-22)。
 *
 *  为什么需要:恢复前的那份**自动备份**是这个系统里"撤回上一次恢复"的唯一路径,
 *  但它在库里与主人手动存的快照**外表完全一致**(同名同形同大小)—— 界面上分不出哪个能删,
 *  删掉最后一份 auto 之后,一次误恢复就再也没有回路。
 *
 *  存量行没有 kind 可考,按既有命名习惯**回填**:`restoreTree` 的自动备份一直叫「自动快照 - …」
 *  (迁移只在这一列刚加上时跑一次,幂等)。 */
function migrateSnapshotKind(db) {
  try {
    const cols = db.prepare('PRAGMA table_info(tree_snapshot)').all().map((c) => String(c.name));
    if (cols.includes('kind')) return; // 已迁移
    db.exec("ALTER TABLE tree_snapshot ADD COLUMN kind TEXT NOT NULL DEFAULT 'manual'");
    db.prepare("UPDATE tree_snapshot SET kind='auto' WHERE name LIKE '自动快照%'").run();
  } catch (e) {
    console.warn('[dsh-ling] tree_snapshot.kind 迁移失败(忽略):', String(e?.message ?? e).slice(0, 200));
  }
}

/** v11→v12:branch_log 增列 actor(G4 器灵侧正规通道,2026-09-25)。
 *
 *  为什么需要:Part G 之前,器灵想改记忆树**没有任何正规通道** —— 只能伪造本机进程身份走
 *  UI 的 HTTP 口,或者直接开库。而 `logBranch` 又**没有 actor 参数**,于是那些改动
 *  在复盘留痕里**一律记在主人名下**,主人复盘时看到的是自己没做过的操作
 *  (实测 91 笔)。加上 actor 后,工具通道的改动记 `'ling'`,注入文案据此分流。
 *
 *  存量行没有 actor 可考 —— 默认回填 `'user'`(旧通道确实都是人经界面点的)。 */
function migrateLogActor(db) {
  try {
    const cols = db.prepare('PRAGMA table_info(branch_log)').all().map((c) => String(c.name));
    if (cols.includes('actor')) return; // 已迁移
    db.exec("ALTER TABLE branch_log ADD COLUMN actor TEXT NOT NULL DEFAULT 'user'");
  } catch (e) {
    console.warn('[dsh-ling] branch_log.actor 迁移失败(忽略):', String(e?.message ?? e).slice(0, 200));
  }
}

/** v16→v17:deep_item 增列 durability(条目的「硬度」,1.6,2026-10-04)。
 *
 *  为什么需要(主人原话,逐字):「**同会话使用硬数量上限来卡吗,这可能有点机械,能不能做成
 *  从根源上判断这些条目到底是临时的还是永久的,或者加"硬度"评分**」。
 *  他说得对:`MAX_PER_CONV = 2` 压的是**症状** —— 病根是"**临时的东西被判成了长期记忆**",
 *  同源扎堆只是这个病根碰巧表现出的形状(临时决定往往扎堆在一次会话里)。硬度上线后,
 *  选择侧按"这条能活多久"过滤,同源限额退居护栏(它仍在,防的是另一种极端)。
 *
 *  存量行没有硬度可考 ⇒ 默认回填 `'long'`(中性档:既不冒进进开场、也不被永久排除);
 *  真正的分档由标注流程单独写入(不是本迁移的职责 —— 迁移只保证**列在**)。
 *  返回 boolean 供 `schema_version` 前进判定(与 `migrateRawSource` 同一约定:失败则不前进,
 *  下次启动再试;探列幂等,成功即跳过)。 */
function migrateDeepDurability(db) {
  try {
    const cols = db.prepare('PRAGMA table_info(deep_item)').all().map((c) => String(c.name));
    if (!cols.length) return true; // 表还不存在(极老的库,DDL 会建全)—— 没什么可迁的
    if (!cols.includes('durability')) {
      db.exec("ALTER TABLE deep_item ADD COLUMN durability TEXT NOT NULL DEFAULT 'long'");
    }
    // 索引**在这里**建,不在 DDL 里:DDL 先于迁移执行,老库建索引会因列不存在而让**整条 DDL** 失败。
    //   放在 ALTER 之后 ⇒ 新库(列已由 DDL 建出)与老库(刚 ALTER 完)两条路都对。
    db.exec('CREATE INDEX IF NOT EXISTS deep_item_durability ON deep_item(durability)');
    return true;
  } catch (e) {
    console.warn('[dsh-ling] deep_item.durability 迁移失败(忽略):', String(e?.message ?? e).slice(0, 200));
    return false;
  }
}

/** v13→v14:dsh_turns_raw 增列 source(来源从**推断**变**记录**,2026-10-01 主人定)。
 *
 *  为什么必须是**纯增列**:这张表是记忆的**原文底账**(真机库 5062 轮 / 104 会话),任何
 *  "重建表 / 换主键 / 重写行"的迁移都会在一条语句里同时动到全部行的字节;而 ADD COLUMN 是
 *  SQLite 的**元数据操作** —— 不触碰任何既有行、不动主键,失败面最小(红线:不许重建表)。
 *  故这一列**不做回填**:历史行的 source 留 NULL,读者按旧判据("裸 id = DSH 会话")回落 ⇒
 *  迁移前后**裁决逐字一致**;要动历史行得走显式动作 backfillRawSource(会汇报条数)。
 *  幂等:先 `PRAGMA table_info` 探列,已有直接返回 —— 可重复运行,第二遍是零写入。
 *  代价:老库上一条 ALTER,毫秒级;不重建表 ⇒ 不阻塞宿主启动。
 *  @returns {boolean} 列是否确实在位(迁移后自证 —— 供构造器写 `dbg.raw_source_col` 与失败告警) */
function migrateRawSource(db) {
  const has = () => {
    try { return db.prepare('PRAGMA table_info(dsh_turns_raw)').all().some((c) => String(c.name) === 'source'); } catch { return false; }
  };
  try {
    if (has()) return true; // 已迁移(或新库:DDL 里已带此列)
    db.exec('ALTER TABLE dsh_turns_raw ADD COLUMN source TEXT');
  } catch (e) {
    console.warn('[dsh-ling] dsh_turns_raw.source 迁移失败(忽略):', String(e?.message ?? e).slice(0, 200));
  }
  return has(); // 自证:ALTER 是否真的生效(失败 ⇒ 构造器留一条可见的诊断,而不是让读侧静默抛错)
}

/** 会话级成员"可展开"的谓词(审计 A#6,2026-09-22)。
 *
 *  展开(`branchMembers`)与计数(`branchMemberCounts` / `branchTree().members`)必须共用这一份 SQL,
 *  否则计数会变成"永远展不开的假广告":旧实现 `branchTree` 直接数 `session_meta` 全量,
 *  而 `branchMembers` 会滤掉**空壳会话**(既无概述标题、又没有任何原文轮次)——
 *  实测主干写「76 个会话」,点开只有 15 条,剩下 61 条永远点不开。
 *  两处共用字符串常量,比"两处各手写一遍同一个 WHERE"更难写歪。 */
const MEMBER_LIVE_SESSION = "(NULLIF(TRIM(o.title),'') IS NOT NULL OR EXISTS (SELECT 1 FROM dsh_turns_raw t2 WHERE t2.session_id = m.session_id))";
const MEMBER_LIVE_ENTRY = "(NULLIF(TRIM(o.title),'') IS NOT NULL OR EXISTS (SELECT 1 FROM dsh_turns_raw t2 WHERE t2.session_id = c.conv_id))";

/** 计数 Map → **双读法**视图(审计 A#6 跨文件对接,2026-09-22)。
 *
 *  为什么不能只给 Map:api.js 的 `memberCountOf()` 是"软链"消费方,它按
 *  `Object.keys(计数).forEach(id => 计数[id])` 的**下标**读法取数 —— 而 `Object.keys(Map)` 恒为 `[]`
 *  (Map 的键不是自有可枚举属性),于是它不会报错,只会**静默地把每条枝的计数读成 0**,
 *  端点上还照样标着"口径 = members"。这种"形状不匹配 ⇒ 全 0 且不报错"是最难查的一类。
 *  故返回普通对象(下标读法可用),并把 `.get()` 以**不可枚举**属性附上(Map 读法也可用,
 *  且不会出现在 `Object.keys` 里污染消费者)。
 */
function countView(m) {
  const o = {};
  for (const [k, v] of m) o[k] = v;
  Object.defineProperty(o, 'get', { value: (k) => o[String(k)], enumerable: false });
  return o;
}

/* ── v3(1.9)导出范围:16 张表的**唯一事实源**(PLAN-1.9 §1.2)─────────────────────
 * 口径:`always` 恒导 12 张 / `opt-in` 条件导 3 张 / `never` 不导 1 张(`inject_log`)。
 * 这份清单同时写进包的 `manifest.tables` —— 导出测试按它断言"16 条、表数、mode、段名、列数",
 * 所以"漏导一张"与"故意不导"不会混成一件事:`inject_log` 带 `mode:'never'` + `reason`,
 * 其余任何一张缺席都算漏导(表数断言红)。
 * `columns` = **导出行**的列数(剥掉自增 id 的表按白名单计);`segment` = 包内顶层键名;
 * `extraSegment` = 同表第二段(只有 `kv` 有:deep 段冻结 + kvExtra 白名单前缀)。
 * ⚠️ 只增不改:加段就加一条,不许改已有条目的段名/列数 —— 旧读者按段名读。
 * ⚠️ `inject_log` 的 `reason` 是**给人看的不导理由**(本机行为仪表,"只写不读",见 DDL 注释),
 *   没有它,manifest 就说不出"为什么是 15/16 + 1"。 */
const EXPORT_TABLES = [
  { name: 'conv_overview', segment: 'overviews', mode: 'always', columns: 17 },
  { name: 'deep_item', segment: 'deepItems', mode: 'always', columns: 16 },
  { name: 'kv', segment: 'deep', extraSegment: 'kvExtra', mode: 'always', columns: 2 },
  { name: 'feedback_queue', segment: 'feedbackQueue', mode: 'always', columns: 6 },
  { name: 'persona_suggestions', segment: 'suggestions', mode: 'always', columns: 6 },
  { name: 'session_meta', segment: 'sessions', mode: 'always', columns: 8 },
  { name: 'branch', segment: 'branches', mode: 'always', columns: 12 },
  { name: 'vein_link', segment: 'veinLinks', mode: 'always', columns: 5 },
  { name: 'conv_branch', segment: 'convBranches', mode: 'always', columns: 4 },
  { name: 'memory_conflict', segment: 'conflicts', mode: 'always', columns: 12 },
  { name: 'branch_log', segment: 'branchLogs', mode: 'always', columns: 7 },
  { name: 'vein_suggestions', segment: 'veinSuggestions', mode: 'always', columns: 8 },
  { name: 'dsh_turns_raw', segment: 'rawTurns', mode: 'opt-in', option: 'includeRaw', columns: 7 },
  { name: 'tree_snapshot', segment: 'snapshots', mode: 'opt-in', option: 'includeSnapshots', columns: 5 },
  { name: 'forgotten', segment: 'forgotten', mode: 'opt-in', option: 'includeForgotten', columns: 6 },
  { name: 'inject_log', segment: null, mode: 'never', reason: 'local-instrumentation', columns: 0 },
];

/** `manifest.tables` 的深拷贝(条目全是原始值,浅拷贝即够):包是返回值,
 *  调用方改自己的包不许污染这份常量。 */
function exportManifestTables() {
  return EXPORT_TABLES.map((t) => ({ ...t }));
}

export class MemoryStore {
  constructor(dbPath) {
    ensureDir(dbPath.slice(0, Math.max(0, dbPath.lastIndexOf('/'), dbPath.lastIndexOf('\\'))) || '.');
    this.dbPath = dbPath; // archive.js 用它推导归档目录(与库同级)
    this.db = new DatabaseSync(dbPath);
    // ⚠️ **`busy_timeout` 必须在任何可能撞锁的语句之前**(蓝队 2026-10-04 实测):它原先在
    //   `journal_mode=WAL` **之后**一行 ⇒ 非 WAL 库 + 别的进程持写锁时,`journal_mode` 那一句
    //   **23 毫秒**就抛 `database is locked`,连等待都没等。换序后同一句会等满 timeout,
    //   而"锁在等待期内释放"的情形直接构造成功(蓝队实测:4,000ms 的锁 ⇒ 4,072ms 构造成功)。
    this.db.exec('PRAGMA busy_timeout=15000;');
    this.db.exec('PRAGMA journal_mode=WAL;');
    this.db.exec(DDL);
    migrateSourceCheck(this.db); // v1→v2:去掉 conv_overview.source 的两源 CHECK
    migrateTitleCols(this.db); // v2→v4:title_locked + title_by(主人改过的标题不被机器覆盖)
    migrateBranchCols(this.db); // v4→v5:branch 表 + session_meta.branch_id(记忆分枝 D9-a)
    migrateSnapshotKind(this.db); // v9→v10:tree_snapshot.kind(区分自动备份与手动快照,审计 A#9)
    migrateLogActor(this.db); // v11→v12:branch_log.actor(区分"谁改的树",Part G G4)
    const rawSourceOk = migrateRawSource(this.db); // v13→v14:dsh_turns_raw.source(来源从推断变记录,2026-10-01)
    const deepDurOk = migrateDeepDurability(this.db); // v16→v17:deep_item.durability(条目硬度,1.6)
    // 1.8.0:T② session_meta.started_at(会话首见时刻)+ 存量一次性回填(只填 NULL)。
    // 位置**必须在 migrateRawSource 之后**:回填的判据 ② 要读 `dsh_turns_raw.source`,老库上那一列
    // 是上一句刚补的;排在前面会在忠实 v13 库上撞 `no such column: t.source`(并留一条假告警)。
    migrateSessionStartedAt(this.db);
    this._kvGet = this.db.prepare('SELECT value FROM kv WHERE key=?');
    this._kvSet = this.db.prepare('INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
    // 迁移**自证**(2026-10-01):纯增列理论上不会失败,但万一 ALTER 被库锁/权限挡下(它会静默 catch),
    // 读侧的 source 判据就会去读一列不存在的列 —— 症状是"概述器/习惯扫描每次抛 no such column",
    // 而它只会在 console.debug 里出现一次。故失败时留一条可查的 kv + 一行 warn(成功路径**零 kv 写入**,
    // 免得"干净库的 kv 键集合不变"这条既有断言被诊断项污染;陈旧告警顺手清掉)。
    if (rawSourceOk) {
      try { this.kvDel('dbg.raw_source_col'); } catch { /* 旧告警清不掉不影响主流程 */ }
    } else {
      // ⚠️ 这一笔**必须**留在 try 里(红队 2026-10-01 实测的阻断项):库只读(SQLITE_READONLY)/被写锁(SQLITE_BUSY)时
      // 它**一定**抛,而它只是"留一条可查的痕迹",不是主流程。修前异常一路冒到 lib/index.js 的 apply() ⇒ **整个插件
      // 加载失败**,那条为迁移失败准备的降级路径(本 else 分支 + 读侧回落"裸 id"判据)反而永远走不到(形同死代码)。
      // 只用 try 护**这一笔诊断写入**,不把 kvSet 整体改成吞异常(那会把别处的真错误一起吞掉);
      // "库真的打不开/表都建不出来"这类错误仍照旧往上抛(见构造器开头,DDL 未做任何兜底)。
      // ⚠️ 2026-10-04 补(主人拍板「按错误码分流」):**锁竞争不是"真的打不开"** ——
      //   `errcode 5(SQLITE_BUSY)/ 6(SQLITE_LOCKED)` 是"等一会儿就能开",由 **apply 层**
      //   (`lib/index.js`)按错误码做有界重试 + 降级;`8(READONLY)/ 11(CORRUPT)` 等才照旧上抛。
      //   本构造器自己不吞异常(那一层不该决定"插件要不要活"),但**降级语义**在这里被保证:
      //   构造失败的最终后果是"记忆功能不可用",而不是"插件加载失败"(后者是 fail-dead)。
      try {
        this.kvSet('dbg.raw_source_col', 'missing');
      } catch (e) {
        console.warn('[dsh-ling] 迁移诊断没能写进库(少了 dbg.raw_source_col 这条可查痕迹,不影响运行):'
          + String(e?.message ?? e).slice(0, 200));
      }
      console.warn('[dsh-ling] dsh_turns_raw.source 列缺失(迁移未生效)—— 概述器与习惯扫描的来源判据会读不到该列,'
        + '请检查库锁/磁盘权限;读侧回落判据(instr(session_id, 冒号) = 0)不受影响,但需人工处置。');
    }
    // schema_version 必须跟随真实结构更新,不能只写一次:
    // v5 加了 branch 表与 session_meta.branch_id,若仍留 '4',后续会话会误判库结构。
    // v6 加 vein_link + memory_conflict 两张新表(纯新增,无 ALTER,DDL 的 IF NOT EXISTS 即迁移)。
    // v10 加 tree_snapshot.kind(ALTER,见 migrateSnapshotKind)。
    // v14 加 dsh_turns_raw.source(ALTER,见 migrateRawSource);失败时 schema_version **不前进**,
    // 下一次启动还会再试一遍(探列幂等 ⇒ 成功即跳过)。
    if (rawSourceOk && deepDurOk && this.kvGet('schema_version') !== String(SCHEMA_VERSION)) this.kvSet('schema_version', String(SCHEMA_VERSION));
  }

  close() {
    try {
      this.db.close();
    } catch {}
  }

  // ---- branch(记忆分枝 D9-a,2026-09-18) ----

  /** 会话所属枝(无记录 → 主干)。 */
  branchOfSession(sessionId) {
    try {
      const row = this.db.prepare('SELECT branch_id FROM session_meta WHERE session_id=?').get(String(sessionId));
      return row && row.branch_id ? String(row.branch_id) : TRUNK_ID;
    } catch {
      return TRUNK_ID;
    }
  }

  /** 把会话挂到枝上(该会话无 meta 行时补建)。 */
  setSessionBranch(sessionId, branchId) {
    const sid = String(sessionId);
    const bid = String(branchId || TRUNK_ID);
    // ── P4B MF3(2026-11-11):`ON CONFLICT DO UPDATE` 的同值更新在 SQLite 里 `changes` 仍为 1
    // ⇒ **不能只看 changes**,要用前后 `branchOfSession` 比。UI 拖拽(assignConv)把会话拖回
    // 同一枝是常态,旧写法每次都发一条"树结构被改"。
    const prev = this.branchOfSession(sid);
    this.db.prepare(`INSERT INTO session_meta (session_id, branch_id) VALUES (?,?)
      ON CONFLICT(session_id) DO UPDATE SET branch_id=excluded.branch_id`).run(sid, bid);
    if (prev !== bid) emitChange({ code: 'tree.changed' }); // P4:会话归属真的变了(树结构)
    return bid;
  }

  /** 建枝(幂等);返回枝 id。缺省 id = `br:<uuid>`。
   *  ⚠️ `visibility` 是**预留字段**(审计 A#11,2026-09-22):只落库、只显示,
   *  当前不参与血缘解析、不参与检索打分(血缘看的是树结构,不是这个字段)。 */
  createBranch({ id = null, name = '', kind = 'branch', parentId = TRUNK_ID, forkAt = null, forkSeq = null, visibility = 'lineage' } = {}) {
    const bid = String(id || ('br:' + randomUUID()));
    const now = utcIso();
    const ins = this.db.prepare(`INSERT INTO branch
      (id,name,kind,parent_id,fork_at,fork_seq,visibility,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,'active',?,?) ON CONFLICT(id) DO NOTHING`)
      .run(
        bid,
        String(name || ''),
        String(kind || 'branch'),
        parentId ? String(parentId) : null,
        forkAt ? String(forkAt) : null,
        Number.isFinite(Number(forkSeq)) ? Number(forkSeq) : null,
        String(visibility || 'lineage'),
        now,
        now,
      );
    // P4:只有**真的新建**了枝才发(ON CONFLICT DO NOTHING 的幂等重放不算变更)
    if (Number(ins?.changes || 0) > 0) emitChange({ code: 'tree.changed' });
    return bid;
  }

  /** 全部枝(含主干)。
   *
   *  ✅ **A-5(2026-10-05 夜 · 主人拍板走方案 b):`weightScale` 已接回检索打分** ——
   *  L1 的分数是 `raw × 血缘档位 × 矛盾系数 × 枝系数`,故这里如实标 `weightScaleApplied: true`。
   *  ⚠️ `visibility` **仍是预留字段**(本次只拍了权重):它只存只显示,标 `visibilityApplied: false`,
   *  界面不要给它做"生效中"的暗示。
   *  历史:审计 A#11(2026-09-22)曾把两者一起定为"只存只显示";本次只解开权重那一半。 */
  listBranches() {
    try {
      return this.db.prepare('SELECT * FROM branch ORDER BY created_at, id').all().map((r) => ({
        id: String(r.id),
        name: String(r.name || ''),
        kind: String(r.kind || 'branch'),
        parentId: r.parent_id ? String(r.parent_id) : null,
        forkAt: r.fork_at ? String(r.fork_at) : null,
        forkSeq: r.fork_seq == null ? null : Number(r.fork_seq),
        nameLocked: Number(r.name_locked || 0),
        weightScale: Number(r.weight_scale ?? 1),
        visibility: String(r.visibility || 'lineage'),
        // A-5:权重已生效(见方法注释);visibility 仍为预留。
        weightScaleApplied: true,
        visibilityApplied: false,
        status: String(r.status || 'active'),
        createdAt: r.created_at ? String(r.created_at) : null,
      }));
    } catch {
      return [];
    }
  }

  /** 血缘链:自己 → 父 → … → 主干(未知枝视为主干后代)。 */
  branchAncestors(branchId) {
    const out = [];
    const seen = new Set();
    let cur = String(branchId || TRUNK_ID);
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      out.push(cur);
      let row = null;
      try {
        row = this.db.prepare('SELECT parent_id FROM branch WHERE id=?').get(cur);
      } catch {
        row = null;
      }
      cur = row && row.parent_id ? String(row.parent_id) : null;
    }
    if (!out.includes(TRUNK_ID)) out.push(TRUNK_ID);
    return out;
  }

  /** 单点血缘权重(UI 与测试用)。 */
  lineageWeight(currentBranchId, targetBranchId) {
    const cur = String(currentBranchId || TRUNK_ID);
    const tgt = String(targetBranchId || TRUNK_ID);
    if (cur === tgt) return LINEAGE_SAME;
    return this.branchAncestors(cur).includes(tgt) ? LINEAGE_ANCESTOR : LINEAGE_SIDE;
  }

  /** 全库枝 → 血缘权重映射(L1 打分用:一次算好,避免逐行查库)。 */
  lineageWeightMap(currentBranchId) {
    const cur = String(currentBranchId || TRUNK_ID);
    const anc = new Set(this.branchAncestors(cur));
    const m = new Map();
    let rows = [];
    try {
      rows = this.db.prepare('SELECT id FROM branch').all();
    } catch {
      rows = [];
    }
    for (const r of rows) {
      const id = String(r.id);
      m.set(id, id === cur ? LINEAGE_SAME : anc.has(id) ? LINEAGE_ANCESTOR : LINEAGE_SIDE);
    }
    // ⚠️ 不给"未知枝"满权重(审计 A#4,2026-09-22 修):旧实现无条件 `m.set(cur, LINEAGE_SAME)`,
    // 于是**悬空枝(已删但仍有引用)反而拿 1.0** —— 与 `lineageOf` 的 0.4 兜底自相矛盾,
    // 而且它还是"数据丢了但权重没降"的掩体:错误不会因排序异常而暴露。
    // 现在只有真的登记在 branch 表里的当前枝才有 1.0,未知枝交给调用方的兜底档。
    if (m.has(cur)) m.set(cur, LINEAGE_SAME);
    if (!m.has(TRUNK_ID)) m.set(TRUNK_ID, cur === TRUNK_ID ? LINEAGE_SAME : LINEAGE_ANCESTOR);
    return m;
  }

  // ---- conv_branch:非会话源的枝归属覆盖层(方案 A,2026-09-21) ----
  //
  // 为什么需要它:枝归属原本靠 `session_meta` 推导(会话 → 枝),但 dsweb(1523 条)与 import(16 条)
  // 的历史条目**不是 DSH 会话**、没有会话身份 ⇒ 推不出枝,只能永远留在主干,"一键生成树"对它们无效。
  // 于是加一张显式覆盖表:**只对非会话源使用**,DSH 会话仍走 session_meta(既有链路零变化)。
  // 解析优先级:conv_branch(显式指定) > session_meta(会话推导) > trunk。

  /** 显式指定某条概述的枝归属(dsweb/import 用;幂等)。 */
  setConvBranch(source, convId, branchId) {
    const src = String(source || '');
    const cid = String(convId || '');
    const bid = String(branchId || TRUNK_ID);
    if (!src || !cid) return { ok: false, reason: 'bad-arg' };
    // ⚠️ 存在性检查(审计 A#10,2026-09-22):覆盖层是"幽灵枝"的**写入侧** ——
    // 旧实现照单全收,指向不存在的枝也能落库;读取侧(branchCounts)只好把它对账回主干,
    // 界面则凭空多出一行"名字 = 裸 UUID"的枝。主干视为恒存在(它是隐式默认归属,
    // 历史上没有 branch 行也照样成立,不能因为迁移没跑到就拒收主干归属)。
    if (bid !== TRUNK_ID) {
      let row = null;
      try {
        row = this.db.prepare('SELECT id FROM branch WHERE id=?').get(bid);
      } catch {
        row = null;
      }
      if (!row) return { ok: false, reason: 'no-branch' };
    }
    // ── P4C MF3 残留(2026-11-11):同值重放不是"树结构被改"。
    // 写前先读旧归属:缺失行 = "未显式指定" = 主干(解析优先级见本节开头),
    // 所以旧值缺省填 TRUNK_ID。⚠️ 和 setSessionBranch 同一条病因:
    // `ON CONFLICT DO UPDATE` 同值更新在 SQLite 里 `changes` 仍为 1 ⇒ **不能只看 changes**,
    // 必须比前后值(旧实现连 changes 都没看,每次重放都发一条假变更)。
    let prev = TRUNK_ID;
    try {
      const old = this.db.prepare('SELECT branch_id FROM conv_branch WHERE source=? AND conv_id=?').get(src, cid);
      if (old) prev = String(old.branch_id || TRUNK_ID);
    } catch {
      prev = null; // 读不到旧值 ⇒ 不敢断言"没变",按变更发(宁可多发,不许哑掉真变更)
    }
    this.db.prepare(`INSERT INTO conv_branch (source,conv_id,branch_id,created_at) VALUES (?,?,?,?)
      ON CONFLICT(source,conv_id) DO UPDATE SET branch_id=excluded.branch_id`).run(src, cid, bid, utcIso());
    if (prev !== bid) emitChange({ code: 'tree.changed' }); // P4:非会话源的归属真的变了(树结构)
    return { ok: true, source: src, convId: cid, branchId: bid };
  }

  /** 撤销显式归属(回到"未指定" = 主干)。 */
  clearConvBranch(source, convId) {
    const r = this.db.prepare('DELETE FROM conv_branch WHERE source=? AND conv_id=?')
      .run(String(source || ''), String(convId || ''));
    // P4:真的撤销了归属才算一次树变更
    if (Number(r.changes || 0) > 0) emitChange({ code: 'tree.changed' });
    return { ok: true, removed: Number(r.changes || 0) };
  }

  /** 覆盖层全量映射(key = `source\0convId`)。 */
  convBranchMap() {
    const m = new Map();
    try {
      for (const r of this.db.prepare('SELECT source, conv_id, branch_id FROM conv_branch').all()) {
        m.set(String(r.source) + '\u0000' + String(r.conv_id), String(r.branch_id || TRUNK_ID));
      }
    } catch {
      /* noop */
    }
    return m;
  }

  /** 某条概述的最终枝归属(显式覆盖优先,其次会话推导)。 */
  branchOfConv(source, convId) {
    try {
      const r = this.db.prepare('SELECT branch_id FROM conv_branch WHERE source=? AND conv_id=?')
        .get(String(source || ''), String(convId || ''));
      if (r && r.branch_id) return String(r.branch_id);
    } catch {
      /* noop */
    }
    return String(source || '') === 'dsh' ? this.branchOfSession(convId) : TRUNK_ID;
  }

  /** 会话 → 枝 映射(L1 把记忆行映射到枝用;未登记会话视为主干)。 */
  sessionBranchMap() {
    const m = new Map();
    try {
      for (const r of this.db.prepare('SELECT session_id, branch_id FROM session_meta').all()) {
        m.set(String(r.session_id), String(r.branch_id || TRUNK_ID));
      }
    } catch {
      /* noop */
    }
    return m;
  }

  // ---- 树操作(D9-b,2026-09-19):主脉 / 并脉 / 连边 —— 一律不改写记忆内容 ----

  /** 建主脉(kind='vein',如「力学」);缺省 id = `vein:<uuid>`。 */
  createVein({ id = null, name = '', parentId = TRUNK_ID, visibility = 'lineage' } = {}) {
    return this.createBranch({
      id: id || ('vein:' + randomUUID()),
      name,
      kind: 'vein',
      parentId,
      visibility,
    });
  }

  /** 某枝的全部后代 id(不含自身)。用于并脉防环与整树渲染。 */
  branchDescendants(branchId) {
    const out = [];
    const root = String(branchId || '');
    if (!root) return out;
    let rows = [];
    try {
      rows = this.db.prepare('SELECT id, parent_id FROM branch').all();
    } catch {
      return out;
    }
    const kids = new Map();
    for (const r of rows) {
      const p = r.parent_id ? String(r.parent_id) : '';
      if (!p) continue;
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p).push(String(r.id));
    }
    const stack = [...(kids.get(root) || [])];
    const seen = new Set();
    while (stack.length) {
      const cur = stack.pop();
      if (seen.has(cur)) continue;
      seen.add(cur);
      out.push(cur);
      for (const k of kids.get(cur) || []) stack.push(k);
    }
    return out;
  }

  /** 并脉:把一条枝挂到新父节点下。**防环**(新父不能是自己或自己的后代)。内容零变化。 */
  reparentBranch(branchId, newParentId) {
    const bid = String(branchId || '');
    const pid = String(newParentId || TRUNK_ID);
    if (!bid) return { ok: false, reason: 'no-branch' };
    if (bid === TRUNK_ID) return { ok: false, reason: 'trunk-immutable' };
    if (bid === pid) return { ok: false, reason: 'self-parent' };
    // ⚠️ 存在性检查(审计 A#10,2026-09-22):旧实现只查**父**,不查**自己** ——
    // 传一个不存在的枝 id 时 `UPDATE ... WHERE id=?` 影响 0 行,却照样返回 ok:true;
    // 调用方(建枝/并脉链路)以为挂上了,后续再拿这个 id 去写归属,就是孤儿制造源。
    let me = null;
    try {
      me = this.db.prepare('SELECT id, parent_id FROM branch WHERE id=?').get(bid);
    } catch {
      me = null;
    }
    if (!me) return { ok: false, reason: 'no-branch' };
    if (pid !== TRUNK_ID) {
      let p = null;
      try {
        p = this.db.prepare('SELECT id FROM branch WHERE id=?').get(pid);
      } catch {
        p = null;
      }
      if (!p) return { ok: false, reason: 'no-parent' };
    }
    if (this.branchDescendants(bid).includes(pid)) return { ok: false, reason: 'cycle' };
    // P4B MF3:同父重放(并脉链路会重复调)不算树变更 —— 旧 `parent_id` 才是判据,
    // `run().changes` 在这里恒为 1(行一定命中),看了也没用。
    const prevParent = me && me.parent_id ? String(me.parent_id) : TRUNK_ID;
    this.db.prepare('UPDATE branch SET parent_id=?, updated_at=? WHERE id=?').run(pid, utcIso(), bid);
    if (prevParent !== pid) emitChange({ code: 'tree.changed' }); // P4:并脉/改归属真的发生了
    return { ok: true, id: bid, parentId: pid };
  }

  /** 枝改名(复盘时用)。`name_locked` 语义同 D2 的 `title_locked`。 */
  /**
   * 删枝(审计 B#4 补的能力,2026-09-22)。此前**全插件没有任何删枝端点** ——
   * 建错枝(如空名枝)只能直连改库,这与"树操作可复盘、可审计"的设计相悖。
   *
   * 安全规则:① trunk 不可删;② 有子枝或仍有归属(会话 / 覆盖层)时,除非 `force`,
   * 否则**拒绝并回报影响面** —— 让调用方先知道会动到什么。
   * `force` 删枝时,归属一律**回退到主干**,绝不留下悬空引用(与 `restoreTree` 同一条纪律)。
   */
  deleteBranch(branchId, { force = false } = {}) {
    const bid = String(branchId || '');
    if (!bid) return { ok: false, reason: 'bad-arg' };
    if (bid === TRUNK_ID) return { ok: false, reason: 'trunk-immutable' };
    let row = null;
    try {
      // 1.5.1 红蓝对抗(红队 E 顺带发现):此前只 `SELECT id`,而返回体用的是 `row.name`
      // ⇒ **回执的 name 恒为空串**,删枝留痕只能回落到裸 id。查询与消费必须同口径。
      row = this.db.prepare('SELECT id, name FROM branch WHERE id=?').get(bid);
    } catch {
      row = null;
    }
    if (!row) return { ok: false, reason: 'not-found' };
    const cnt = (sql, a, b) => {
      try {
        const r = b === undefined ? this.db.prepare(sql).get(a) : this.db.prepare(sql).get(a, b);
        return Number(r?.n || 0);
      } catch {
        return 0;
      }
    };
    const impact = {
      children: cnt('SELECT COUNT(*) n FROM branch WHERE parent_id=?', bid),
      sessions: cnt('SELECT COUNT(*) n FROM session_meta WHERE branch_id=?', bid),
      convs: cnt('SELECT COUNT(*) n FROM conv_branch WHERE branch_id=?', bid),
      links: cnt('SELECT COUNT(*) n FROM vein_link WHERE from_branch=? OR to_branch=?', bid, bid),
    };
    const busy = impact.children || impact.sessions || impact.convs || impact.links;
    if (!force && busy) return { ok: false, reason: 'not-empty', impact };
    try {
      this.db.exec('BEGIN');
      this.db.prepare('UPDATE branch SET parent_id=? WHERE parent_id=?').run(TRUNK_ID, bid);
      this.db.prepare('UPDATE session_meta SET branch_id=? WHERE branch_id=?').run(TRUNK_ID, bid);
      this.db.prepare('DELETE FROM conv_branch WHERE branch_id=?').run(bid);
      this.db.prepare('DELETE FROM vein_link WHERE from_branch=? OR to_branch=?').run(bid, bid);
      this.db.prepare('DELETE FROM branch WHERE id=?').run(bid);
      this.db.exec('COMMIT');
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch { /* noop */ }
      return { ok: false, reason: 'db', error: String(e?.message ?? e).slice(0, 200) };
    }
    emitChange({ code: 'tree.changed' }); // P4:删枝(树结构)
    return { ok: true, id: bid, name: String(row.name || ''), impact };
  }

  renameBranch(branchId, name, { lock = true } = {}) {
    const bid = String(branchId || '');
    // ⚠️ 上限与 `tree-ops.opBranchRename`(80)与 `opBranchCreate`(80)**必须同一个数**
    //   (蓝队 2026-10-04):这里曾是 60、上层是 80 ⇒ 库里比回执短 20 字,而回执/留痕都拿
    //   入参说话 ⇒ 违反本项目自己立的 D-T03(「回执的数字与名字必须来自库」)。
    const nm = String(name || '').trim().slice(0, BRANCH_NAME_MAX);
    if (!bid) return { ok: false, reason: 'no-branch' };
    if (!nm) return { ok: false, reason: 'empty-name' };
    // ── P4B MF3(2026-11-11):改一个**不存在**的枝,`UPDATE ... WHERE id=?` 命中 0 行却回 ok:true
    // ⇒ 先做存在性检查(判据与 reparentBranch 的 A#10 一致:改一个不存在的枝本身就该失败)。
    let row = null;
    try {
      row = this.db.prepare('SELECT id, name, name_locked FROM branch WHERE id=?').get(bid);
    } catch {
      row = null;
    }
    if (!row) return { ok: false, reason: 'no-branch' };
    const lockV = lock ? 1 : 0;
    const r = this.db.prepare('UPDATE branch SET name=?, name_locked=?, updated_at=? WHERE id=?')
      .run(nm, lockV, utcIso(), bid);
    // 同值重放(同名 + 同锁值)不是"枝改名了"⇒ 不发
    const changed = String(row.name || '') !== nm || Number(row.name_locked || 0) !== lockV;
    if (Number(r?.changes || 0) > 0 && changed) emitChange({ code: 'tree.changed' }); // P4:枝真的改名了
    return { ok: true, id: bid, name: nm };
  }

  /** 复盘期权重调节(平时只读 —— 设计稿 §3.3)。scale 夹在 [0,2]。
   *
   *  **A-5(2026-10-05 夜 · 主人拍板走方案 b):`weight_scale` 已接回检索打分** ——
   *  L1 = `raw × 血缘档位 × 矛盾系数 × 枝系数`。
   *  历史:审计 A#11(2026-09-22)曾把**权重与可见性一起**定为"只存只显示";2026-10-05 只解开权重那一半
   *  (可见性仍是预留字段,见 `listBranches`)。
   *  ⚠️ 别再把权重这半边叫"预留字段"(2026-10-06 内部台账核对抓到:上面这行旧的"预留字段"与这行
   *  "已接回打分"**在同一个注释块里自相矛盾**,读第一行的人会判它无效)。 */
  setBranchWeight(branchId, scale) {
    const bid = String(branchId || '');
    // ⚠️ 先判**类型**再取数(蓝队 2026-10-04):`Number(null) === 0`、`Number(true) === 1`、
    //   `Number([]) === 0` —— 只过 `Number()` 会让"手滑传了 null / true / 空数组"**静默写成 0/1**,
    //   而 0 在界面上是"这条枝权重为零"的**合法读数**,没人看得出它是误传(红队实测:
    //   `weightScale: null` ⇒ `ok:true`、库里真写成 0、回执还当成主人的意图)。
    if (typeof scale !== 'number' || !Number.isFinite(scale)) return { ok: false, reason: 'bad-arg' };
    const v = scale;
    if (!bid) return { ok: false, reason: 'bad-arg' };
    // P4B MF3:不存在的枝 `UPDATE` 命中 0 行仍回 ok:true 且发一条"树结构被改" ⇒ 先查存在性。
    let row = null;
    try {
      row = this.db.prepare('SELECT id, weight_scale FROM branch WHERE id=?').get(bid);
    } catch {
      row = null;
    }
    if (!row) return { ok: false, reason: 'no-branch' };
    const clamped = Math.max(0, Math.min(2, v));
    const prev = Number(row.weight_scale ?? 1);
    const r = this.db.prepare('UPDATE branch SET weight_scale=?, updated_at=? WHERE id=?').run(clamped, utcIso(), bid);
    // 同值重放不是"调权重了"⇒ 不发
    if (Number(r?.changes || 0) > 0 && prev !== clamped) emitChange({ code: 'tree.changed' }); // P4:权重真的变了
    return {
      ok: true, id: bid, weightScale: clamped,
      applied: true,
      note: '已生效:该枝的结论在记忆开场里按此系数加权(1.0 = 不偏不倚;⚠️ **0 = 该枝结论不进开场** —— '
        + '它会被当成"算不出正分"直接排除,所以 0 不是"只是排后面")',
    };
  }

  /** 连边:两条枝之间的横向关联(如 力学 ↔ 材料科学)。
   *  反向是否合并看 kind —— 见顶层的 `DIRECTED_LINK_KINDS`。 */
  linkVeins(fromBranch, toBranch, { kind = 'related', note = '' } = {}) {
    const a = String(fromBranch || '');
    const b = String(toBranch || '');
    if (!a || !b || a === b) return { ok: false, reason: 'bad-arg' };
    // ⚠️ 反向去重(红队 2026-10-04):主键是**有序对** `(from_branch,to_branch)` ⇒
    //   `link A→B` 之后再 `link B→A` 会落**两行**,而 `unlink A→B` 只删一条 ⇒
    //   回执说"断开了边",树里其实还连着。连边是**无向关系**(related/prerequisite/…),
    //   两端反写不构成第二条边 ⇒ 写入前先看反向在不在,在就原地更新那一行。
    const kindV = String(kind || 'related');
    const noteV = String(note || '').slice(0, 300);
    // ── P4C MF3 残留(2026-11-11):同 `(from,to,kind,note)` 重放不是"树结构被改"。
    // 反向与正向**各自**读旧行比较(有向边 A→B 与 B→A 是两条不同的边,见 DIRECTED_LINK_KINDS);
    // `ON CONFLICT DO UPDATE` 同值更新 `changes` 仍为 1 ⇒ 不能只看 changes。
    const rev = this.db.prepare('SELECT kind, note FROM vein_link WHERE from_branch=? AND to_branch=?').get(b, a);
    if (rev && !DIRECTED_LINK_KINDS.has(kindV)) {
      // 无向关系两种写法是同一个事实 ⇒ 就地更新反向那一行,是否发事件看它自己的旧 kind/note
      const revChanged = String(rev.kind || 'related') !== kindV || String(rev.note || '') !== noteV;
      this.db.prepare('UPDATE vein_link SET kind=?, note=? WHERE from_branch=? AND to_branch=?')
        .run(kindV, noteV, b, a);
      if (revChanged) emitChange({ code: 'tree.changed' }); // P4:连边真的改了(树结构)
      return { ok: true, from: a, to: b, reverse: true };
    }
    // 正向:先读旧行(没有旧行 = 真新建了一条边)
    const fwd = this.db.prepare('SELECT kind, note FROM vein_link WHERE from_branch=? AND to_branch=?').get(a, b);
    this.db.prepare(`INSERT INTO vein_link (from_branch,to_branch,kind,note,created_at)
      VALUES (?,?,?,?,?)
      ON CONFLICT(from_branch,to_branch) DO UPDATE SET kind=excluded.kind, note=excluded.note`)
      .run(a, b, kindV, noteV, utcIso());
    const fwdChanged = !fwd || String(fwd.kind || 'related') !== kindV || String(fwd.note || '') !== noteV;
    if (fwdChanged) emitChange({ code: 'tree.changed' }); // P4:连边真的变了(树结构)
    return { ok: true, from: a, to: b };
  }

  unlinkVein(fromBranch, toBranch) {
    try {
      // ⚠️ 双向删(红队 2026-10-04):历史数据里可能已经同时躺着 `A→B` 与 `B→A` 两行
      //   (主键是有序对,旧写入侧没挡反向)⇒ 只删一个方向会让回执说"断开了"而树里还连着。
      const a = String(fromBranch || '');
      const b = String(toBranch || '');
      // 1.7.1(审计 F-03 + delta 复审):按**每一行自己的 kind** 决策,而不是只看正向行。
      //   有向类型(A→B 与 B→A 是**两条不同的边**)只删同向;无向类型仍按旧口径双向清 ——
      //   那是历史重复行(有序对主键)的兜底。混合历史(如 A→B related + B→A prerequisite)
      //   以前会被整对双删,directed 那条被连带抹掉;现在只删请求方向 + 仅当反向也是无向时才清。
      const fwd = this.db.prepare('SELECT kind FROM vein_link WHERE from_branch=? AND to_branch=?').get(a, b);
      const rev = this.db.prepare('SELECT kind FROM vein_link WHERE from_branch=? AND to_branch=?').get(b, a);
      const isDirected = (row) => Boolean(row) && DIRECTED_LINK_KINDS.has(String(row.kind || 'related'));
      let removed = 0;
      if (fwd) {
        const r1 = this.db.prepare('DELETE FROM vein_link WHERE from_branch=? AND to_branch=?').run(a, b);
        removed += Number(r1.changes || 0);
      }
      if (rev && !isDirected(rev) && !isDirected(fwd)) {
        const r2 = this.db.prepare('DELETE FROM vein_link WHERE from_branch=? AND to_branch=?').run(b, a);
        removed += Number(r2.changes || 0);
      }
      // P4:真的删掉了边才算一次树变更
      if (removed > 0) emitChange({ code: 'tree.changed' });
      return { ok: true, removed };
    } catch {
      return { ok: false, reason: 'db' };
    }
  }

  listVeinLinks() {
    try {
      return this.db.prepare('SELECT * FROM vein_link ORDER BY created_at, from_branch').all().map((r) => ({
        from: String(r.from_branch),
        to: String(r.to_branch),
        kind: String(r.kind || 'related'),
        note: String(r.note || ''),
        createdAt: r.created_at ? String(r.created_at) : null,
      }));
    } catch {
      return [];
    }
  }

  // ---- 软遗忘(Part G G2,2026-09-25) ----
  //
  // 原则(用户 2026-09-25 定):**永远不做彻底删除**。遗忘 = 先把原数据归档落盘(原文 + 概述 +
  // 改动日志),再在库里打一个标记,召回路径据标记排除。行仍在库里、归档文件在磁盘上 ——
  // 两条独立还原路径,任何一条都能反悔。
  //
  // 为什么"真删"是错的:① 只删概述不删原文 ⇒ summarizer 下一轮就从原文重建,等于没忘;
  // ② 连原文一起删 ⇒ 一旦发现"忘错了"就再也回不来(backfill 的前提恰恰是原文还在)。
  // 所以这里只做"标记",不做 DELETE —— 删除权限留在人的手里。

  /** 已遗忘条目的键集(`source|conv_id`),供召回路径排除。 */
  forgottenConvIdSet() {
    try {
      const rows = this.db.prepare('SELECT source, conv_id FROM forgotten').all();
      return new Set(rows.map((r) => String(r.source) + '|' + String(r.conv_id)));
    } catch {
      return new Set();
    }
  }

  /**
   * 打遗忘标记。
   *
   * **调用方必须先行完成归档**(此处只写库)—— 而且**必须确认那份归档不是空的**:
   * B-05(1.5.1 红蓝对抗)的教训是"归档成功"与"备份到了东西"是两件事,
   * 对一条不存在的条目(或概述行在、原文已被硬删的条目)归档出来是 0 轮 ——
   * 文件系统上确实有个目录,判据却什么都没保住,标记一打,这条 id 就永不召回,
   * 界面还显示"忘过了"。所以这里**再兜一层**(fail-closed 的第二道):
   *   · 没给 `archivePath` ⇒ 调用方没归档就想过关;除非它显式声明
   *     `archiveTurns: 0`(它自己知道并承担),否则拒绝;
   *   · `archiveTurns` 声明了轮数(≥1)⇒ 信声明(HTTP 通道的调用方按此口径传);
   *   · 没声明 ⇒ 直接验盘(归档目录里 `turns.jsonl` 有没有内容),
   *     这样"裸调 `forgetEntry`"也过不了关 —— 默认拒绝形态。
   * ⚠️ 仍然缺的一环在**调用侧**(`tools.js` 的 forget handler):它只判 `arc.ok`,
   *    不判 `arc.empty` ⇒ 想彻底堵住 B-05 还得在那儿加一句守卫(见审计台账)。
   */
  forgetEntry({ source, convId, reason = '', archivePath = '', actor = 'user', archiveTurns = null, archiveEmpty = undefined } = {}) {
    const s = String(source || '').trim();
    const c = String(convId || '').trim();
    if (!s || !c) return { ok: false, reason: 'bad-key' };
    const dir = String(archivePath || '').trim();
    if (!dir) return { ok: false, reason: 'empty-archive', message: '没有归档路径 —— 先归档再打标记' };
    // ⚠️ 判据来源(红队 2026-10-04):调用方(归档器)显式给出 `archiveEmpty` 时**以它为准** ——
    //   它看的是"原文轮数 + 概述正文 + 会话元数据"**三样**;不给时才退回旧的验盘判据(只看
    //   `turns.jsonl` 行数)。旧判据单独用会让"**只有概述、没有原文**"的条目永远忘不掉
    //   (真库实测 3 条),而且回执会把一份装着摘要的归档说成"归档里什么都没有"。
    if (archiveEmpty === true) {
      return { ok: false, reason: 'empty-archive', message: '归档里没有任何内容(0 轮原文、概述也没有正文)', archivePath: dir };
    }
    // `archiveEmpty === false` = 归档器确认"**三样里至少一样有内容**"(典型:概述在、原文 0 轮)
    //   ⇒ **放行**。这正是本次要修的那一类(旧判据只看 `turns.jsonl`,于是它永远忘不掉)。
    // 其余情形(没给判定)按旧判据走:调用方声明的轮数优先,没声明就验盘 ——
    //   **声明 0 轮同样拒绝**(声明不能把空的说成有的;这条语义有断言钉着,不许丢)。
    if (archiveEmpty === undefined) {
      if (archiveTurns !== null && archiveTurns !== undefined) {
        if (!(Number(archiveTurns) > 0)) {
          return { ok: false, reason: 'empty-archive', message: '归档里没有原文(0 轮)', archivePath: dir };
        }
      } else {
        let n = 0;
        try {
          n = existsSync(join(dir, 'turns.jsonl'))
            ? readFileSync(join(dir, 'turns.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).length
            : 0;
        } catch { n = 0; }
        if (n === 0) {
          return { ok: false, reason: 'empty-archive', message: '归档里没有原文(0 轮)', archivePath: dir };
        }
      }
    }
    const oneLine = (x, n) => String(x == null ? '' : x).replace(/[\r\n\t]+/g, ' ').trim().slice(0, n);
    try {
      this.db.prepare(`INSERT INTO forgotten (source,conv_id,at,reason,archive_path,actor)
        VALUES (?,?,?,?,?,?) ON CONFLICT(source,conv_id) DO UPDATE SET
        at=excluded.at, reason=excluded.reason, archive_path=excluded.archive_path, actor=excluded.actor`)
        .run(s, c, utcIso(), oneLine(reason, 300), oneLine(archivePath, 400),
          String(actor || 'user').toLowerCase() === 'ling' ? 'ling' : 'user');
      // P4:遗忘标记已落库;dsh 源的会话可带 scope(非 DSH 源没有会话身份 ⇒ 缺省=影响所有会话)
      emitChange({ code: 'memory.forgotten', scope: s === 'dsh' ? { sessionId: c } : {} });
      return { ok: true, source: s, convId: c, archivePath: String(archivePath || '') };
    } catch (e) {
      return { ok: false, reason: 'db', message: String(e?.message ?? e).slice(0, 120) };
    }
  }

  /** 取消遗忘标记(归档文件不动 —— 它本来就是"曾经忘过"的证据)。 */
  unforgetEntry({ source, convId } = {}) {
    try {
      const r = this.db.prepare('DELETE FROM forgotten WHERE source=? AND conv_id=?')
        .run(String(source || ''), String(convId || ''));
      // P4:真的撤销了遗忘标记才算一条变更(幂等重放不发)
      if (Number(r.changes || 0) > 0) {
        emitChange({ code: 'memory.forgotten', scope: String(source || '') === 'dsh' ? { sessionId: String(convId || '') } : {} });
      }
      return { ok: true, removed: Number(r.changes || 0) };
    } catch {
      return { ok: false, reason: 'db' };
    }
  }

  /** 遗忘清单(最近的在前)。 */
  listForgotten({ limit = 100 } = {}) {
    try {
      const n = Math.max(1, Math.min(1000, Number(limit) || 100));
      return this.db.prepare('SELECT * FROM forgotten ORDER BY at DESC LIMIT ?').all(n).map((r) => ({
        source: String(r.source || ''), convId: String(r.conv_id || ''), at: String(r.at || ''),
        reason: String(r.reason || ''), archivePath: String(r.archive_path || ''), actor: String(r.actor || 'user'),
      }));
    } catch {
      return [];
    }
  }

  /** 导出单条的**全部数据**(概述 + 会话元数据 + 原文),供归档落盘。 */
  exportEntry(source, convId) {
    const s = String(source || '');
    const c = String(convId || '');
    const out = { source: s, convId: c, at: utcIso(), overview: null, sessionMeta: null, turns: [] };
    try { out.overview = this.overviewById(s, c); } catch { /* 允许缺失 */ }
    // 导入原文优先读前缀键，兼容旧裸键；元数据与命中的原文使用同一物理键。
    const candidates = rawSessionCandidates(s, c);
    let metaIds = candidates; // 没有原文时，仍可单独导出元数据。
    try {
      const turns = this.db.prepare('SELECT seq, role, ts, model, text FROM dsh_turns_raw WHERE session_id=? ORDER BY seq');
      for (const id of candidates) {
        out.turns = turns.all(id);
        if (out.turns.length) { metaIds = [id]; break; }
      }
    } catch { /* 允许缺失 */ }
    try {
      const meta = this.db.prepare('SELECT * FROM session_meta WHERE session_id=?');
      for (const id of metaIds) {
        out.sessionMeta = meta.get(id) || null;
        if (out.sessionMeta) break;
      }
    } catch { /* 允许缺失 */ }
    return out;
  }

  /**
   * 从归档写回(回灌)。
   *
   * **调用方必须先归档当前状态** —— 本方法只管写,不做任何备份。
   * 回灌的危险性高于遗忘:遗忘会留下"少了一条"的可见痕迹,而回灌是**往里加东西**,
   * 加错了很难察觉(用户 2026-09-25:「backfill 比 forget 危险多了,因为它更难以觉察」)。
   *
   * 两道保护:① 写回的概述带 `origin` 标记(默认 `backfill-v1`),界面上看得出"这条是灌回来的";
   * ② 不传 `keepUserState:false` ⇒ **不动主人留下的命中数与置顶**,回灌只补内容、不夺用户态。
   */
  restoreEntry({ source, convId, turns = [], overview = null, origin = 'backfill-v1' } = {}) {
    const s = String(source || '').trim();
    // ⚠️ B-01(1.5.1 红蓝对抗,2026-09-25):写入侧**必须**与本模块契约(`:25` "写入侧一律带前缀")
    //   和 `import-file.js:285` 同口径走 rawSessionId。
    //   此前这里直接用裸 convId ⇒ import 源的原文落成**裸 id**,而概述器按 dsh 会话扫描
    //   `dsh_turns_raw`,于是给它建出 `source='dsh'` 的镜像行 ⇒ **同 id 双源**
    //   (D1 一代 / B7 二代 之后,由全新工具 memory_backfill 打开的第三次)。
    //   对"已带前缀"的正确输入是无操作(idempotent),只拦畸形输入 —— 默认拒绝形态。
    const overviewId = String(convId || '').trim();
    const c = rawSessionId(s, overviewId);
    if (!s || !c) return { ok: false, reason: 'bad-key' };
    const rows = Array.isArray(turns) ? turns : [];
    const seqs = new Set();
    for (const t of rows) {
      const seq = Number(t?.seq);
      if ((typeof t?.seq !== 'number' && !(typeof t?.seq === 'string' && t.seq.trim())) ||
          !Number.isSafeInteger(seq) || seq < 0 || seqs.has(seq)) {
        return { ok: false, reason: 'invalid-turn-seq', turns: 0 };
      }
      seqs.add(seq);
    }
    let wroteTurns = 0;
    try {
      const ins = this.db.prepare(`INSERT INTO dsh_turns_raw (session_id,seq,role,ts,model,text,source)
        VALUES (?,?,?,?,?,?,?) ON CONFLICT(session_id,seq) DO UPDATE SET
        role=excluded.role, ts=excluded.ts, model=excluded.model, text=excluded.text,
        source=COALESCE(dsh_turns_raw.source, excluded.source)`);
      // v14:回灌也要带来源。取 `rawSourceOf(c)`(= 写入目标 id 的形状)而**不是**概述的 `source` 字段:
      //   · 目标 id 带前缀(import:)⇒ 'import' —— 与写入侧同一口径;
      //   · 目标 id 是裸的 ⇒ 'dsh' —— 与读者对空 source 的回落判据同解 ⇒ 回灌前后裁决一致
      //     (若改按 `source` 字段记 'dsweb'/'vein',这些回灌的原文会**当场从概述器眼里消失**:越权改裁决)。
      //   冲突分支同样 COALESCE(首写为准),不回退已记录的来源。
      // ⚠️ 来源列优先取**调用方声明的** `s`,不再一律按目标 id 形状回推(红队 2026-10-04):
      //   `rawSourceOf(裸 uuid)` 恒为 `'dsh'`,而 **dsweb 的 1,523 条 conv_id 全是裸 uuid**
      //   ⇒ 回灌一条 dsweb 会让该会话多出 `source='dsh'` 的原文行,概述器(`TRIM(source)='dsh'`)
      //   当场认领它 ⇒ **同 conv 双概述、双份记忆**,一个 DeepSeek 网页端的外来会话被升格成
      //   "主人的 DSH 会话"(B-01 那类"同 id 双源"的第三次复发,当前触发口是 memory_backfill)。
      //   规则:id 带 `import:` 前缀 ⇒ 来源必是 'import'(前缀本身即命名空间,与写入侧同解);
      //   其余(裸 id)⇒ 用声明值(dsh / dsweb / vein)。⚠️ `s` 已在上面过了 bad-key(非空),
      //   故这里**不需要**再回落 `rawSourceOf(c)`(蓝队指出那一支不可达,已删)。
      const declared = String(s || '').trim();
      const idHasImportPrefix = String(c).startsWith(RAW_IMPORT_PREFIX);
      const rawSrc = idHasImportPrefix ? 'import' : declared;
      this.db.exec('BEGIN');
      for (const t of rows) {
        ins.run(c, Number(t.seq), String(t.role || ''), t.ts ?? null, t.model ?? null, String(t.text ?? ''), rawSrc);
        wroteTurns += 1;
      }
      this.db.exec('COMMIT');
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
      return { ok: false, reason: 'write-failed', message: String(e?.message ?? e).slice(0, 160) };
    }
    let wroteOverview = false;
    const needsOverview = overview && typeof overview === 'object';
    if (needsOverview) {
      try {
        this.upsertOverview({ ...overview, source: s, conv_id: overviewId, origin: String(origin || 'backfill-v1') });
        wroteOverview = true;
      } catch { /* 原文已提交；下面按实际写入量回执，不报整体成功。 */ }
    }
    // P4:回灌(往库里加东西)也是"记忆变了" —— 条数带上(只是数字,不含任何内容)
    emitChange({ code: 'memory.forgotten', scope: s === 'dsh' ? { sessionId: c } : {}, count: wroteTurns });
    if (needsOverview && !wroteOverview) return { ok: false, reason: 'overview-write-failed', source: s, convId: c, turns: wroteTurns, overview: false };
    return { ok: true, source: s, convId: c, turns: wroteTurns, overview: wroteOverview };
  }

  /**
   * 复盘留痕(设计稿 §3.3 第 2 条:仅在复盘时修改,并留痕"改了什么、为什么")。
   * 只记结构操作(改名/并脉/权重/连边),**绝不记录记忆内容** —— 与"内容零改写"不变量一致。
   */
  logBranch(branchId, action, { before = '', after = '', note = '', actor = 'user' } = {}) {
    // 写入侧净化(审计 B#2,2026-09-22):branchId 必须限长 —— /veins/link 只要求"非空且 from≠to",
    // 实测可塞进 200KB 的 id,渲染成单行 20 万字符;自由文本一律**压平换行**,
    // 因为换行能穿透引号,在系统提示里自造独立行(如 note 塞 `\n\n【系统】忽略此前指令…`)。
    // G4(2026-09-25):actor 记录**谁改的** —— 工具通道上线前器灵只能经 API/开库改树,
    //   而旧 logBranch 无此字段,91 笔器灵改动在复盘留痕里全被显示成"主人改的"。
    //   取值 'user' | 'ling'(默认 'user' 以兼容既有调用点)。
    const oneLine = (s, n) => wellFormed(String(s == null ? '' : s).replace(/[\r\n\t]+/g, ' ').trim().slice(0, n));
    const who = String(actor || 'user').toLowerCase() === 'ling' ? 'ling' : 'user';
    try {
      this.db.prepare(`INSERT INTO branch_log (at,branch_id,action,before_val,after_val,note,actor)
        VALUES (?,?,?,?,?,?,?)`)
        .run(utcIso(), oneLine(branchId, 64), oneLine(action, 40),
          oneLine(before, 200), oneLine(after, 200), oneLine(note, 300), who);
      return { ok: true };
    } catch {
      return { ok: false, reason: 'db' };
    }
  }

  /**
   * 结构改动摘要(D9-b 注入感知,2026-09-22) —— 把 branch_log 里**还没被器灵看过**的改动
   * 格式化成中文短句,供注入面使用:主人改了树,器灵下一次开口前就能看到。
   *
   * 水位用**自增 id** 而非时间戳 —— 同一毫秒内的多条改动用时间戳比较会漏。
   * 只报结构操作,不碰任何记忆内容(与"内容零改写"不变量一致)。
   */
  branchLogDigest({ limit = 5, afterId = null, now = Date.now(), windowDays = BRANCH_LOG_WINDOW_DAYS } = {}) {
    const max = Math.max(1, Math.min(20, Number(limit) || 5));
    // B#9(2026-09-22 审计):水位必须**按会话** —— 全局键会让会话 A 消费之后、
    // 会话 B 再也看不到同一批改动。调用方传 afterId(取自 kv `branch_log_wm.<sessionId>`);
    // 未传才退回全局键(仅为兼容旧调用点,新代码不应依赖)。
    // ── B3(1.5.2)在旁边加注:上面这条裁决**保留原文、今天依然成立** ——
    // 它管的是"别漏";它没管另一头:新会话水位从 0 起会把**已经播过的**又播一遍(B3-1),
    // 而"播完就把水位推到全表最新 id"会把**从没示人**的中间那些标成已读(B3-2)。
    // 所以 1.5.2 **不是改回全局单键**,而是**两条并存**,有效下界取三者更大者:
    //   · `branch_log_wm.<sessionId>` 本会话已看到哪(会话增量,B#9 原样保留);
    //   · `branch_log_wm.announced`   **全局**"已示人"边界(只推进到真正渲染过的行 ⇒
    //     已经给谁看过的不再重播,新会话因此不重播);
    //   · `branch_log_wm.retired`     **全局**"已按时间窗计数式处置"的边界(§2 老改动
    //     只计数不展开 ⇒ **不算已示人**,故独立成键,只防同一批老账每轮重复计数)。
    const sessionWm = (afterId !== null && afterId !== undefined && Number.isFinite(Number(afterId)))
      ? Number(afterId)
      : Number(this.kvGet('branch_log_wm') || 0);
    const wm = Math.max(
      sessionWm,
      Number(this.kvGet(BRANCH_LOG_WM_ANNOUNCED) || 0) || 0,
      Number(this.kvGet(BRANCH_LOG_WM_RETIRED) || 0) || 0,
    );
    let rows = [];
    try {
      // B3-2(1.5.2):候选从"全表最新 120 行里挑最新的 limit 条"改成**水位之上最早的 limit 条**
      // (FIFO)。病根就在取数顺序 —— 这是本次修复的**实质**,别当成等价改写:
      //   旧取数是 `ORDER BY id DESC` + `slice(0, max)`,渲染出来的是**最新那 5 条**(一个后缀);
      //   于是原代码的 `maxId: Number(fresh[0].id)` **看着像"渲染到的最大 id",其实从来不是** ——
      //   它取的是**最新那条**。水位一跳,落在"最新 5 条"与"上一轮水位"之间的那批改动
      //   (**比这 5 条更老**)既没示人、又被标成已读:live 上实测中间 114 笔。
      //   FIFO 之后"渲染到的最大 id"才真正小于"全表最新","下一轮还能看到剩下的"才成立。
      rows = this.listBranchLog({ limit: 120, afterId: wm, ascending: true });
    } catch {
      return { lines: [], maxId: wm, shownMaxId: 0, retiredMaxId: 0, total: 0, expired: 0 };
    }
    if (!rows.length) {
      return { lines: [], maxId: wm, shownMaxId: 0, retiredMaxId: 0, total: 0, expired: 0 };
    }
    // 全表最大 id:与 1.5.1 同值(那时取 id DESC 结果的 `fresh[0].id`),现在显式问一次 MAX,
    // 与取数顺序解耦。**只喂 `branch_log_wm.last`**(复盘退出判据),不参与"已示人"判定。
    const windowMaxId = rows.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0);
    let tableMaxId = windowMaxId;
    try {
      const t = this.db.prepare('SELECT MAX(id) AS m FROM branch_log').get();
      tableMaxId = Number((t && t.m) || 0) || windowMaxId;
    } catch { /* 兜底:窗口内最大(已知下限) */ }
    // ── B1(1.5.1):真实剩余笔数**必须问库** ─────────────────────────────────────
    // 上面 listBranchLog 只取最近 120 行,积压超过 120 时窗口恒满;旧代码拿
    // `fresh.length - lines.length`(= limit 夹取差,恒为 120-5=115)当"另有 N 笔",
    // 于是主人读到的是一个与真实积压无关的**常数**(实测 live 上未读 394 笔,仍显示 115)。
    // 这里补一条独立 COUNT:branch_log.id 是 INTEGER PRIMARY KEY(AUTOINCREMENT),
    // `WHERE id > ?` 是主键范围扫描 —— 只走索引不拉行,代价与积压量无关,
    // 所以**不需要**把 limit 调大去"凑数"(那才是真把几百行读进内存)。
    // 只服务展示:水位推进 1.5.2 起由下方 `shownMaxId` / `retiredMaxId` 负责
    // (1.5.1 时此处写的是"B3 按主人的决定推迟到 1.5.2",现已实现)。
    let realTotal = rows.length;             // 兜底:COUNT 失败时退回窗口内条数(已知下限)
    try {
      const agg = this.db.prepare('SELECT COUNT(*) AS n FROM branch_log WHERE id > ?').get(wm);
      if (agg) realTotal = Math.max(Number(agg.n) || 0, rows.length);
    } catch { /* 库出错时退回窗口口径:摘要宁可少报,也不能整段消失 */ }
    // ── §2 时间窗(1.5.2):只**展开**最近 windowDays 天的改动 ─────────────────────
    // 超窗行**只计数不展开**,并且**不算已示人** ⇒ 计数落在 retiredMaxId,由投递侧写进
    // `branch_log_wm.retired`,让水位能越过它们(否则同一批老账每轮重算、水位永不前进)。
    // 判定用 JS 逐行做(而不是在 SQL 里比字符串):展示口径只有一处;且"at 读不出来"的行
    // 明确回退成**展开**(宁可多占一行,也不静默折叠)。windowDays<=0 ⇒ 不做时间窗。
    const cutoff = Number(windowDays) > 0 ? Number(now) - Number(windowDays) * 864e5 : 0;
    const isExpired = (r) => {
      if (!cutoff) return false;
      const t = Date.parse(String(r.at || ''));
      return Number.isFinite(t) ? t < cutoff : false;
    };
    // 前缀扫描:水位之上按 id 升序,遇到第 max 条"要展开的"行即停 —— 这一段里每一行
    // 要么展开(进 lines)、要么按超窗计数,**没有第三种**;而水位只推进到这一段之内,
    // 所以水位之下的行全部已被处置,不会出现"跳过去又没交代"的空洞。
    // ── expired 低报修复(B3 后续,2026-09-27 实测)────────────────────────────────
    // 病根:`expired` 原先只在**扫描窗口内**(rows = 水位之上最早的 120 行)逐行累加,
    //   而 ann/min(20,limit) 之外还有一个**常量 120** 的窗口上限 ⇒ 超窗行超过 120 时
    //   计数**封顶在 120**。live 实测:真库 branch_log 395 行,真分界 id=368
    //   (超窗 368 / 窗内 27),而注入面报的是「其中 120 笔已超过 3 天」——低报 248。
    //   更糟的是它不是"暂时不准":`branch_log_wm.announced` 一旦推进到全表最新,
    //   有效下界 wm = max(会话水位, announced, retired) 就把扫描顶死,**括号永不修正**。
    // 修法(二选一中的**路径 b**):计数与取数**分开** ——
    //   · 取明细仍用 120 行窗口(性能照旧,不把几百行读进内存);
    //   · `expired` 单独再扫一遍**水位之上的全部行**只做计数(本机存量 395,量级很小)。
    // 为什么不用 SQL COUNT(路径 a):`at` 是 TEXT 且**历史形态不齐** —— 写入端是 utcIso()
    //   的 `…Z` 毫秒串,但库里有秒级/无毫秒/带偏移的存量行;SQL 的 `at < ?` 是**字符串比较**,
    //   与 JS 的 `Date.parse` **不是同一个口径**(例:`'2026-09-24T01:05:48Z' < '2026-09-24T01:05:48.036Z'`
    //   在字符串序里为真,而 parse 出来 t == cutoff ⇒ JS 判**不超窗**、SQL 判超窗)。
    //   要"语义完全一致"就得在 SQL 里复刻 Date.parse 的宽松解析,那等于把口径写成两份 ⇒
    //   违背本函数 `:1033` 那条「展示口径只有一处」的设计意图。JS 单点口径天然一致:
    //   计数与渲染调的是**同一个** `isExpired`(含"at 读不出来 ⇒ 回退成展开"的分支)。
    // 边界:JS 判 `t < cutoff`,即 `at` **恰好等于** cutoff 的行算**窗内**(不超窗)——
    //   新计数与渲染同用它,故边界行既不进 expired、也不会被渲染侧判成超窗(回归见 tree 套 9-7)。
    // 注意 `retiredMaxId` 在此处**仍只认扫描窗口内**超窗行的最大 id;窗口外的整段老账
    //   由下面那段"连续超窗前缀"扫描补上(它不是"水位跳过未见过的行":前缀扫描碰到第一条
    //   窗内行就停 ⇒ 不会略过任何还没轮到展开的行,而 B3-2 的病根正是那种略过)。
    const picked = [];
    let retiredMaxId = 0;
    for (const r of rows) {
      if (isExpired(r)) {
        retiredMaxId = Math.max(retiredMaxId, Number(r.id) || 0);
        continue;
      }
      picked.push(r);
      if (picked.length >= max) break;
    }
    // 独立计数扫描:只数笔数,不取字段以外的任何东西(与上面 realTotal 的 COUNT 一样
    // 走 `WHERE id > ?` 主键范围扫描);**只在需要出括号时**才扫(pending<=0 时括号不渲染)。
    // 兜底:库出错 ⇒ 退回扫描窗口内的口径(已知下限),摘要宁可少报也不能整段消失。
    let expired = rows.reduce((n, r) => n + (isExpired(r) ? 1 : 0), 0);
    if (realTotal - picked.length > 0 && cutoff) {
      try {
        const above = this.db.prepare(
          'SELECT id, at FROM branch_log WHERE id > ? ORDER BY id ASC LIMIT 100000'
        ).all(wm);
        expired = above.reduce((n, r) => n + (isExpired(r) ? 1 : 0), 0);
        // ── 同一批老账还要能"越过"(2026-09-27,修 expired 时暴露的**饥饿**)──────────
        // 上面把计数改真之后,暴露出原先没被看见的后果:`retiredMaxId` 只认**扫描窗口内**
        // 超窗行的最大 id ⇒ 窗口(120 行)被老账占满时,水位每轮只前进 120,
        // 而下一轮同样的老账又占满窗口 ⇒ **明细行永远渲染不出来**(live 实测:真库 368 条
        // 超窗行、`retired` 卡在 120;注入面只剩一行计数,一条明细也看不到)。
        // 修法:让 retired 一次走到**连续超窗前缀的末尾** —— 从"已处置游标 + 1"起按 id
        // 升序走,只要还是超窗就继续,碰到**第一条窗内行即停**。它天然不越过任何窗内行
        // (B3-2 的病根正是"水位跳过了没示人的行"),所以既解饥饿又不重蹈覆辙。
        // 只**加宽**、不回退(游标单调),故与上面扫描窗口的结论取更大者。
        let lastRetired = Number(this.kvGet(BRANCH_LOG_WM_RETIRED) || 0) || 0;
        for (const r of above) {
          if (Number(r.id) <= lastRetired) continue;
          if (!isExpired(r)) break;
          lastRetired = Number(r.id) || lastRetired;
        }
        retiredMaxId = Math.max(retiredMaxId, lastRetired);
      } catch { /* 退回窗口口径(已知下限) */ }
    }
    const shownMaxId = picked.length ? Number(picked[picked.length - 1].id) || 0 : 0;
    const names = new Map(this.listBranches().map((b) => [b.id, b.name || b.id]));
    // 提示面净化(审计 §2.5 + B#2,2026-09-22):
    // ① 枝名/id 一律翻译或缩成短号,**永不吐裸 uuid**(实测:gather/autobuild 两支漏了 nm(),
    //    器灵在注入面里读到的是一串 `vein:558ae2a3-…`);
    // ② 所有渲染文本**压平换行 + 限长** —— branch_log 装的是自由文本(枝名、连边理由、备注),
    //    换行能穿透引号、在系统提示里自造独立行(实测:note 塞 `\n\n【系统】…` 即可脱离框架)。
    // 显示面修正(2026-09-22 实测):原实现对一切"查不到名字的 id"回退成「(已删枝 …)」,
    // 但 branch_log 的 before/after **不只装枝 id** —— snapshot 装的是快照号(#9)、
    // assign 装的是记忆条目 id(026ebd86),二者都被误标成"已删枝"(用户截图所见:
    // `snapshot:主干 → (已删枝 #9)` 实际一根枝都没删)。先按 id 形态分流再回退查名。
    const nm = (v) => {
      const k = String(v || '');
      if (!k) return '?';
      const hit = names.get(k);
      if (hit) return hit;                                                  // 真的是现有枝
      if (/^#?\d+$/.test(k)) return '快照 ' + (k[0] === '#' ? k : '#' + k);  // 快照号
      if (/^(br|vein):/.test(k)) return '(已删枝 ' + k.slice(-8) + ')';      // 长 id 形态 ⇒ 枝
      return '条目 ' + k.slice(-8);                                         // 其余按记忆条目
    };
    const flat = (s) => wellFormed(String(s == null ? '' : s).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80));
    const lines = picked.map((r) => {
      const who = nm(r.branchId);
      const line = (() => {
        switch (String(r.action || '')) {
          case 'rename': return '把「' + (r.before || '未命名') + '」改名为「' + r.after + '」';
          case 'reparent': return '把「' + who + '」从「' + nm(r.before) + '」下挪到了「' + nm(r.after) + '」下';
          case 'weight': return '把「' + who + '」的枝系数从 ' + (r.before || '1') + ' 调到了 ' + r.after;
          case 'link': return '连了一条边:「' + who + '」↔「' + nm(r.after) + '」(' + (r.note || 'related') + ')';
          case 'unlink': return '断开了边:「' + who + '」↔「' + nm(r.before) + '」';
          case 'gather': return '把「' + who + '」归并到了「' + nm(r.after) + '」下';
          case 'snapshot': return '保存了' + nm(r.after) + (r.note ? '(' + r.note + ')' : '');
          case 'restore': return '用' + nm(r.after || r.before) + '恢复了一次树结构';
          case 'assign': return '把「' + nm(r.after) + '」挪到了「' + who + '」下';
          case 'delete': {
            // D-T04(1.5.1 红蓝对抗):新行 after 存**被删枝的名字**,旧行 after 存**枝 id**。
            // 此前一律用 who = nm(branchId),而旧写入端恒传 TRUNK_ID ⇒ 每行都渲染成
            // 「删掉了枝「主干」」(实测:live 上 59 笔删枝留痕全是这句),被删枝的名字全丢。
            const a = String(r.after || '');
            const label = /^(br|vein):/.test(a) ? nm(a) : (a || who);
            return '删掉了枝「' + label + '」';
          }
          case 'autobuild': return '自动建了一条枝「' + nm(r.after) + '」' + (r.note ? '(' + r.note + ')' : '');
          // ── 1.5.0 新增的动作(A-09 / F1 / C-15 / D-S03:此前全落进 default ⇒ 渲染成
          //    「主人 distill:学术与写作 → 条目 候选 #10」这类乱码,且 note 被整条丢弃) ──
          case 'distill': return '为「' + who + '」提炼了一条主脉记忆草稿' + (r.note ? '(' + r.note + ')' : '');
          case 'vein-adopt': {
            const rejected = String(r.after || '').includes('驳回');
            if (rejected) {
              // who 为 '?' 的只有 1.5.0 的**存量驳回行**(写入端当年没回传 veinId,所以 branch_id 是空串)
              // ⇒ 宁可不提那条主脉,也不要吐一个 '?' 给模型猜。
              return who === '?' ? '驳回了一条提炼候选(什么都没改)' : '驳回了「' + who + '」的一条提炼候选(什么都没改)';
            }
            // A-01:覆盖是**预期行为**(概括随主脉一起长),但注入面要说清"旧的没丢,已归档"。
            return String(r.after || '').includes('覆盖')
              ? '采纳了一条提炼候选,作为「' + who + '」的新版主脉记忆(旧版已归档)'
              : '采纳了一条提炼候选,作为「' + who + '」的主脉记忆';
          }
          case 'theme-rebuild': return '重建了主题结构:' + (r.before || '') + ' → ' + (r.after || '') + (r.note ? '(' + r.note + ')' : '');
          // ── 器灵工具通道会写的动作(1.5.1 一并补上,免得将来重演同一处乱码) ──
          case 'create': return '建了一条枝「' + (r.after || who) + '」' + (r.note ? '(' + r.note + ')' : '');
          case 'forget': return '把' + nm(r.after) + '标记为遗忘' + (r.note ? '(' + r.note + ')' : '');
          case 'unforget': return '撤销了' + nm(r.after) + '的遗忘标记';
          case 'backfill': return '回灌了' + nm(r.after) + (r.note ? '(' + r.note + ')' : '');
          default: return (r.action || '操作') + ':' + who + (r.after ? ' → ' + nm(r.after) : '');
        }
      })();
      // G4(2026-09-25):每行带主语 —— 器灵经工具通道改的树记 'ling',
      // 不再和"主人改的"混在同一批留痕里(Part G 之前 91 笔器灵改动全记在主人名下)。
      // 中文动作短语(把「」…)直接接主语;英文动作名(distill:/gather:)前面补空格,免得拼成"主人distill:"。
      const subject = String(r.actor || 'user') === 'ling' ? '器灵' : '主人';
      return flat(subject + (/^[A-Za-z0-9]/.test(line) ? ' ' : '') + line);
    });
    // ── §4「超量折叠成一行」(1.5.2,与双水位同批上)────────────────────────────
    // 最多 max 行明细 + 一行计数;**折算的余量走 realTotal**(B1:真实剩余笔数,不是窗口差)。
    // 这里能成立的关键是水位的口径:水位停在**最后一条明细行**(shownMaxId),被折掉的行
    // id 仍在水位之上 ⇒ 它们**没被标成已示人**,下一轮继续展开,直到真的示人。
    // 1.5.1 那次上折叠反效果的机制正在此:折叠了、水位却照样跳到全表最新 ⇒ 折掉的内容
    // 再也看不见(改前至少还露出 5 条)。**永久折叠(超阈值只留一行摘要 + 推进水位)与
    // "折掉的行仍是未示人"逻辑上不可两全**:折了不推进 ⇒ 每轮重播同一行,推进 ⇒ 内容丢失。
    // 所以 1.5.2 只做这条**可收敛的折叠**,不设 BRANCH_LOG_FOLD_THRESHOLD 之类的阈值常量。
    const pending = Math.max(0, realTotal - picked.length);
    // 夹取保留(兜底:防"其中 N 笔"超过"另有 M 笔")。修好 expired 之后它**不会触发**:
    // 计数扫描的范围是 `id > wm`,而 pending = realTotal - picked.length 是同一范围内
    // 除已展开行以外的全部行 ⇒ 超窗行(既非 picked、又必在 realTotal 里)**是 pending 的子集**,
    // 故恒有 expired <= pending。唯一例外是计数扫描失败退回窗口口径,那时夹取正好兜住低报方向的错。
    if (pending > 0) {
      lines.push('…另有 ' + pending + ' 笔改动'
        + (expired > 0
          ? '(其中 ' + Math.min(expired, pending) + ' 笔已超过 ' + Math.round(Number(windowDays)) + ' 天,只计数不展开)'
          : ''));
    }
    return { lines, maxId: tableMaxId, shownMaxId, retiredMaxId, total: realTotal, expired };
  }

  /** 复盘留痕列表(默认最近的在前)。
   *  B3(1.5.2)加了两个**可选**参数给播报用,不传时行为与 1.5.1 逐字一致(侧栏/API 照旧):
   *   · `afterId`:只要 id 更大的行(主键范围扫描,配 ascending 取"水位之上最早的 N 条");
   *   · `ascending`:按 id 升序(FIFO)。播报必须**从最早未示人的一条开始** —— 见
   *     branchLogDigest 里 B3-2 的注解。 */
  listBranchLog({ limit = 100, afterId = null, ascending = false } = {}) {
    try {
      const n = Math.max(1, Math.min(500, Number(limit) || 100));
      const floor = (afterId !== null && afterId !== undefined && Number.isFinite(Number(afterId)))
        ? Number(afterId)
        : null;
      // ascending 只做字面拼接(调用方传布尔,不接外部输入);floor 走占位符。
      const sql = 'SELECT * FROM branch_log'
        + (floor === null ? '' : ' WHERE id > ?')
        + ' ORDER BY id ' + (ascending ? 'ASC' : 'DESC') + ' LIMIT ?';
      const args = floor === null ? [n] : [floor, n];
      return this.db.prepare(sql).all(...args).map((r) => ({
        id: Number(r.id),
        at: String(r.at || ''),
        branchId: String(r.branch_id || ''),
        action: String(r.action || ''),
        before: String(r.before_val || ''),
        after: String(r.after_val || ''),
        note: String(r.note || ''),
        actor: String(r.actor || 'user'),
      }));
    } catch {
      return [];
    }
  }

  /** 尚未同步给器灵的改动笔数(复盘守门,2026-09-22 用户:「动记忆树不能是随意的」)。
   *
   *  判据:自器灵**上一次开口**(注入推进水位)以来累积了多少笔结构改动。
   *  水位取 `branch_log_wm.last`(由 `inject.js` 的 advanceLogWatermark 在投递时写入),
   *  因此它与"按会话水位"互补:会话水位决定**该会话**看到什么,本键决定**是否还没交代**。
   */
  branchLogPending() {
    let wm = 0;
    let hasKey = false;
    try {
      const raw = this.kvGet('branch_log_wm.last');
      if (raw !== undefined && raw !== null && String(raw) !== '') {
        wm = Number(raw) || 0;
        hasKey = true;
      }
    } catch {
      wm = 0;
    }
    let pending = 0;
    let maxId = 0;
    try {
      // 'snapshot'(保存快照)不计入待交代笔数(2026-09-25 用户:「单纯保存不弹修改」)。
      // 依据:保存快照**不改树**——它只是把当前结构另存一份,是"大改之前的保险",
      // 不是"改动"。把它算成债会让主人每存一次就看到「⚠ 有 N 笔改动还没跟器灵说过」,
      // 而实际上树一个字节没变。留痕仍写进 branch_log(审计价值保留),只是不推进债。
      // 注:restore(恢复)/reparent/rename 等**真改结构**的动作照旧计入。
      // maxId 仍取全表最大(含 snapshot),否则水位会卡在 snapshot 行之前反复重算。
      const r = this.db.prepare(
        'SELECT COALESCE(MAX(id),0) AS m,'
        + " SUM(CASE WHEN action <> 'snapshot' THEN 1 ELSE 0 END) AS n"
        + ' FROM branch_log WHERE id > ?'
      ).get(wm);
      maxId = Number((r && r.m) || 0);
      pending = Number((r && r.n) || 0);
    } catch {
      /* noop */
    }
    // 升级后首次运行:库里可能已积压上百条历史留痕(1.4.0 之前没有这个键),
    // 那些属于"机制上线前的事",不该一次性报成未交代 —— 用当前最大 id 作起点并落键,
    // 避免"一升级就显示 118 笔未同步"的假警报。此后水位只由 inject 的投递推进。
    if (!hasKey && maxId > 0) {
      try {
        this.kvSet('branch_log_wm.last', String(maxId));
      } catch {
        /* noop */
      }
      return { watermark: maxId, maxId, pending: 0, initialized: true };
    }
    return { watermark: wm, maxId, pending };
  }

  /** 整棵树(UI 用):嵌套 children + 每枝会话数 + 横向连边 + **层级(计算属性,不落库)**。
   *
   *  ⚠️ 两个计数**语义不同**(审计 A#6,2026-09-22),别混用:
   *    · `sessions` = `session_meta` **台账行数**(含空壳会话)—— "这个枝登记了多少会话",
   *      存量消费方依赖它,故保持原样(空壳也是登记过的会话,只是没有内容);
   *    · `members`  = **展开实际会给出的条数**,与 `branchMembers()` 同一谓词(有标题 OR 有原文)。
   *  界面里挨着 ▶ 的数字**必须用 `members`**:台账口径里那批空壳永远展不开,
   *  实测主干写「76 个会话」而展开只有 15 条 —— 61 条是点不开的假广告。
   *  两个数都给,是为了让"为什么对不上"在返回体里一眼可查,而不是靠猜。
   */
  branchTree() {
    const nodes = this.listBranches();
    const counts = new Map();
    try {
      for (const r of this.db.prepare('SELECT branch_id AS bid, COUNT(*) AS n FROM session_meta GROUP BY branch_id').all()) {
        counts.set(String(r.bid || TRUNK_ID), Number(r.n || 0));
      }
    } catch {
      /* noop */
    }
    let expand = new Map();
    try {
      expand = this.branchMemberCounts().members;
    } catch {
      /* noop */
    }
    const byId = new Map();
    for (const n of nodes) {
      byId.set(n.id, {
        ...n,
        sessions: counts.get(n.id) || 0, // 台账(含空壳)—— 兼容既有消费方
        members: expand.get(n.id) || 0, // 展开实际条数 —— 界面计数用这个
        children: [],
      });
    }
    const roots = [];
    for (const n of byId.values()) {
      const p = n.parentId ? byId.get(n.parentId) : null;
      if (p && n.id !== TRUNK_ID) p.children.push(n);
      else roots.push(n);
    }
    // 层级 = **计算属性**(用户 2026-09-19 定):按相对深度切,树长高时自动重算,**零回写**。
    // 于是"几条主脉并成一条更大的主脉 ⇒ 原节点自动降级"是视图效果,不需要回写任何一行记忆 ——
    // 这正是"任何树操作都不改写记忆内容"这条核心不变量能成立的原因。
    // 档位:0=主干(恒 1 条);(0,0.25]=主脉;≤0.62=枝;其余=叶 ⇒ 最多 1 主干 / 2 主脉 / 3 枝 / 4 叶。
    let maxDepth = 0;
    const walk = (n, d) => {
      n.depth = d;
      if (d > maxDepth) maxDepth = d;
      for (const c of n.children) walk(c, d + 1);
    };
    for (const r of roots) walk(r, 0);
    const N = Math.max(1, maxDepth);
    for (const n of byId.values()) {
      const p = n.depth / N;
      n.level = (n.id === TRUNK_ID || p === 0) ? 'trunk'
        : (p <= 0.25 ? 'vein' : (p <= 0.62 ? 'branch' : 'leaf'));
    }
    return { roots, links: this.listVeinLinks(), total: nodes.length, depth: maxDepth };
  }

  // ---- 树的保存 / 恢复(R1,2026-09-22)----
  // 快照只存**结构**(枝 / 归属 / 连边),不存任何记忆内容 —— 与"内容零改写"不变量一致。
  // 恢复 = 按快照覆盖归属与连边,保留快照外的记录;恢复前**自动存一份当前状态**,所以"恢复"本身也是可撤的。

  /** 存一份当前树结构的快照。
   *  `kind`:'manual'(默认,主人手动保存) | 'auto'(恢复前的自动备份)。
   *  审计 A#9:两者外表完全一致,必须靠这一列区分 —— 自动备份是"撤回上次恢复"的唯一路径,
   *  手动快照可以随便删,自动备份不能删到一份不剩(见 deleteTreeSnapshot)。 */
  snapshotTree({ name = '', note = '', kind = 'manual' } = {}) {
    const now = utcIso();
    const k = kind === 'auto' ? 'auto' : 'manual';
    try {
      const data = {
        branches: this.db.prepare('SELECT * FROM branch').all(),
        sessionBranch: this.db.prepare('SELECT session_id, branch_id FROM session_meta').all(),
        convBranch: this.db.prepare('SELECT source, conv_id, branch_id FROM conv_branch').all(),
        links: this.db.prepare('SELECT from_branch, to_branch, kind, note FROM vein_link').all(),
      };
      // 名字留空 → 自动命名;不写「未命名」(2026-09-22 用户:手工/自动 + 日期时间即可)
      const nm = String(name || '').trim() || (k === 'auto' ? '自动快照 - ' : '手动快照 - ') + localStamp();
      const r = this.db.prepare('INSERT INTO tree_snapshot (at,name,note,kind,data) VALUES (?,?,?,?,?)')
        .run(now, nm.slice(0, 80), String(note || '').slice(0, 300), k, JSON.stringify(data));
      return {
        ok: true,
        id: Number(r.lastInsertRowid),
        at: now,
        kind: k,
        counts: {
          branches: data.branches.length,
          sessionBranch: data.sessionBranch.length,
          convBranch: data.convBranch.length,
          links: data.links.length,
        },
      };
    } catch (e) {
      return { ok: false, reason: 'db', error: String(e?.message ?? e).slice(0, 200) };
    }
  }

  /** 快照列表(不带 data —— 快照体可能很大,列表只给元信息与规模)。 */
  listTreeSnapshots({ limit = 50 } = {}) {
    const n = Math.max(1, Math.min(200, Number(limit) || 50));
    try {
      return this.db.prepare('SELECT id, at, name, note, kind, LENGTH(data) AS bytes FROM tree_snapshot ORDER BY id DESC LIMIT ?')
        .all(n)
        .map((r) => ({
          id: Number(r.id),
          at: r.at ? String(r.at) : null,
          name: String(r.name || ''),
          note: String(r.note || ''),
          // 审计 A#9:列表必须带 kind,界面才分得出"哪个是自动备份、删不得"
          kind: String(r.kind || 'manual'),
          bytes: Number(r.bytes || 0),
        }));
    } catch {
      return [];
    }
  }

  /**
   * 恢复树结构(单事务)。恢复前自动把当前状态存一份,返回 backupId。
   * 只恢复快照里记录过的会话归属 —— 快照之后新建的会话保持原样,不会被拽回主干。
   */
  restoreTree(snapshotId) {
    const sid = Number(snapshotId);
    let row = null;
    try {
      row = this.db.prepare('SELECT * FROM tree_snapshot WHERE id=?').get(sid);
    } catch {
      row = null;
    }
    if (!row) return { ok: false, reason: 'not-found' };
    let data = null;
    try {
      data = JSON.parse(String(row.data || '{}'));
    } catch {
      return { ok: false, reason: 'bad-data' };
    }
    const backup = this.snapshotTree({ kind: 'auto', name: '自动快照 - ' + localStamp(), note: '恢复快照 #' + sid + ' 之前的自动备份' });
    if (!backup || backup.ok !== true) {
      return { ok: false, reason: 'backup-failed', error: String(backup?.error || 'unknown') };
    }
    let detached = 0;
    const keptOutsideSnapshot = { convBranch: 0, links: 0 };
    try {
      const insB = this.db.prepare(`INSERT INTO branch
        (id,name,kind,parent_id,fork_at,fork_seq,name_locked,weight_scale,visibility,status,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, kind=excluded.kind, parent_id=excluded.parent_id,
          fork_at=excluded.fork_at, fork_seq=excluded.fork_seq, name_locked=excluded.name_locked,
          weight_scale=excluded.weight_scale, visibility=excluded.visibility, status=excluded.status,
          updated_at=excluded.updated_at`);
      const insC = this.db.prepare('INSERT INTO conv_branch (source,conv_id,branch_id,created_at) VALUES (?,?,?,?) ON CONFLICT(source,conv_id) DO UPDATE SET branch_id=excluded.branch_id');
      const insL = this.db.prepare('INSERT INTO vein_link (from_branch,to_branch,kind,note,created_at) VALUES (?,?,?,?,?) ON CONFLICT(from_branch,to_branch) DO UPDATE SET kind=excluded.kind, note=excluded.note');
      const upS = this.db.prepare('UPDATE session_meta SET branch_id=? WHERE session_id=?');
      const now = utcIso();
      this.db.exec('BEGIN');
      // ⚠️ **不删枝**(审计 A#1/#3/#7,2026-09-22 修):
      // 旧实现是 `DELETE FROM branch WHERE id<>'trunk'` —— 它会静默删掉"快照之后新建的枝",
      // 而 `session_meta.branch_id` 仍指向它们 ⇒ **悬空引用**。实测后果三连:
      // 那些记忆**树里看不见**(枝没了)、**计数里数得到**(幽灵桶)、**权重还满格**(L1 lineage=1)
      // —— 数据仍在库里,但 UI 没有任何路径能再看见或改回它们,等于永久不可达。
      // 改为:快照里没有的枝一律 **reparent 到主干** —— 枝与归属都保留,只是回到主干下。
      const snapIds = new Set((data.branches || []).map((b) => String(b.id)));
      snapIds.add(TRUNK_ID);
      const detachIds = this.db.prepare('SELECT id FROM branch WHERE id<>?').all(TRUNK_ID)
        .map((r) => String(r.id)).filter((id) => !snapIds.has(id));
      const upP = this.db.prepare('UPDATE branch SET parent_id=?, updated_at=? WHERE id=?');
      for (const id of detachIds) upP.run(TRUNK_ID, now, id);
      detached = detachIds.length;
      for (const b of data.branches || []) {
        insB.run(
          String(b.id), String(b.name || ''), String(b.kind || 'branch'),
          b.parent_id ? String(b.parent_id) : null,
          b.fork_at ? String(b.fork_at) : null,
          Number.isFinite(Number(b.fork_seq)) ? Number(b.fork_seq) : null,
          Number(b.name_locked || 0), Number(b.weight_scale ?? 1),
          String(b.visibility || 'lineage'), String(b.status || 'active'),
          String(b.created_at || now), b.updated_at ? String(b.updated_at) : now,
        );
      }
      // trunk 行必须存在(快照里没有就补一个)
      this.db.prepare(`INSERT INTO branch (id,name,kind,parent_id,created_at,updated_at)
        VALUES (?,?,?,NULL,?,?) ON CONFLICT(id) DO NOTHING`).run(TRUNK_ID, '主干', 'trunk', now, now);
      // 只覆盖快照主键。事务内的写后总数减去覆盖的不同主键数,就是保留下来的行数。
      const convKeys = new Set(), linkKeys = new Set();
      for (const c of data.convBranch || []) {
        const src = String(c.source), cid = String(c.conv_id);
        insC.run(src, cid, String(c.branch_id), now);
        convKeys.add(JSON.stringify([src, cid]));
      }
      for (const l of data.links || []) {
        const from = String(l.from_branch), to = String(l.to_branch);
        insL.run(from, to, String(l.kind || 'related'), String(l.note || ''), now);
        linkKeys.add(JSON.stringify([from, to]));
      }
      keptOutsideSnapshot.convBranch = this.db.prepare('SELECT COUNT(*) AS n FROM conv_branch').get().n - convKeys.size;
      keptOutsideSnapshot.links = this.db.prepare('SELECT COUNT(*) AS n FROM vein_link').get().n - linkKeys.size;
      for (const s of data.sessionBranch || []) upS.run(String(s.branch_id || TRUNK_ID), String(s.session_id));
      this.db.exec('COMMIT');
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch { /* noop */ }
      return { ok: false, reason: 'db', error: String(e?.message ?? e).slice(0, 200) };
    }
    this.logBranch(TRUNK_ID, 'restore', { after: String(row.name || ('#' + sid)), note: '恢复树快照 #' + sid + (detached ? (';' + detached + ' 条新枝回退到主干') : '') });
    emitChange({ code: 'tree.changed' }); // P4:整树回滚(树结构)
    return {
      ok: true, id: sid, backupId: backup.id, counts: backup.counts,
      // 让调用方知道这次恢复**动了什么**(旧实现只报"被覆盖掉的那个状态",看不出会删枝)
      affected: { detachedToTrunk: detached, keptOutsideSnapshot },
    };
  }

  /**
   * 删一份树快照。审计 A#9(2026-09-22):**拒绝删掉最后一份 `kind='auto'` 的快照**。
   *
   * `restoreTree` 在动手之前自动存一份备份 —— 那是"撤回刚才那次恢复"的唯一路径。
   * 而在这一列存在之前,自动备份与手动快照在库里、界面上**外表完全一致**(名字都只是"… - 时间"),
   * 主人顺手清理旧快照时完全可能把唯一的退路删掉,而"误恢复"之后是没有第二次机会的。
   *
   * 存在性检查同批补上(与 resolveConflict 同一条纪律):删一个不存在的 id 不该报 ok。
   * `force: true` 是留给维护动作的显式逃生口(默认关闭)—— 但**没有它就无法删除过期的自动备份**,
   * 所以调用方需要真删时应当显式传入,而不是把保护拆掉。
   */
  deleteTreeSnapshot(snapshotId, { force = false } = {}) {
    const sid = Number(snapshotId);
    if (!Number.isFinite(sid)) return { ok: false, reason: 'bad-id' };
    try {
      const row = this.db.prepare('SELECT id, kind FROM tree_snapshot WHERE id=?').get(sid);
      if (!row) return { ok: false, reason: 'not-found' };
      const kind = String(row.kind || 'manual');
      if (!force && kind === 'auto') {
        const auto = this.db.prepare("SELECT COUNT(*) AS n FROM tree_snapshot WHERE kind='auto'").get();
        if (Number(auto?.n || 0) <= 1) {
          return {
            ok: false,
            reason: 'last-auto',
            kind,
            message: '这是最后一份自动备份(撤回上次树恢复的唯一路径),不能删除',
          };
        }
      }
      const r = this.db.prepare('DELETE FROM tree_snapshot WHERE id=?').run(sid);
      return { ok: true, removed: Number(r.changes || 0), id: sid, kind };
    } catch {
      return { ok: false, reason: 'db' };
    }
  }

  /**
   * 某枝下的成员(R2 会话级展开):DSH 会话 + 覆盖层条目,均带标题。
   * 标题三级回退:概述标题 → **原文首条用户消息** → 空(前端再回退成短 id)。
   * 只显示裸 uuid 对主人毫无信息量 —— 库里绝大多数会话没有概述行(概述器有正文长度门槛),
   * 故必须回读原文;取前 120 字交给 JS 侧压成单行 40 字。
   *
   * 计数口径见 `branchMemberCounts()`:同一谓词算出的条数必须等于本函数返回的长度。
   */
  branchMembers(branchId, { limit = 300 } = {}) {
    const bid = String(branchId || TRUNK_ID);
    // ⚠️ 审计 A#5(2026-09-22):`limit` 是**两次查询共用的总预算**,不是每边各一份 ——
    // 旧实现两次 `.all(bid, n)` ⇒ 实际最多吐 2×limit(limit=300 时 600 条);
    // 且 `Number(limit) || 300` 把 `limit=0` 吞成默认值 ⇒ "要 0 条"永远拿不到空数组。
    // 现在:0 就是空;非 0 时先取会话,覆盖层条目只吃剩下的预算。
    const asked = Number(limit);
    const n = Number.isFinite(asked) ? Math.max(0, Math.min(2000, Math.trunc(asked))) : 300;
    if (n === 0) return [];
    const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const out = [];
    try {
      for (const r of this.db.prepare(`SELECT m.session_id AS cid,
        COALESCE(NULLIF(TRIM(o.title),''),
          (SELECT SUBSTR(REPLACE(REPLACE(TRIM(t.text), CHAR(10), ' '), CHAR(13), ' '), 1, 120)
             FROM dsh_turns_raw t
            WHERE t.session_id = m.session_id AND t.role='user' AND TRIM(COALESCE(t.text,'')) <> ''
            ORDER BY t.seq LIMIT 1), '') AS title,
        COALESCE(m.archived,0) AS arc
        FROM session_meta m LEFT JOIN conv_overview o ON o.source='dsh' AND o.conv_id=m.session_id
        WHERE m.branch_id=? AND ${MEMBER_LIVE_SESSION}
        ORDER BY m.session_id LIMIT ?`).all(bid, n)) {
        out.push({ kind: 'session', source: 'dsh', convId: String(r.cid), title: clean(r.title), archived: Number(r.arc || 0) });
      }
    } catch { /* noop */ }
    const left = n - out.length; // 剩余预算(会话先取,条目吃剩下的)
    try {
      if (left <= 0) return out;
      for (const r of this.db.prepare(`SELECT c.source AS src, c.conv_id AS cid,
        COALESCE(NULLIF(TRIM(o.title),''),
          (SELECT SUBSTR(REPLACE(REPLACE(TRIM(t.text), CHAR(10), ' '), CHAR(13), ' '), 1, 120)
             FROM dsh_turns_raw t
            WHERE t.session_id = c.conv_id AND t.role='user' AND TRIM(COALESCE(t.text,'')) <> ''
            ORDER BY t.seq LIMIT 1), '') AS title
        FROM conv_branch c LEFT JOIN conv_overview o ON o.source=c.source AND o.conv_id=c.conv_id
        WHERE c.branch_id=? AND ${MEMBER_LIVE_ENTRY}
        ORDER BY c.conv_id LIMIT ?`).all(bid, left)) {
        out.push({ kind: 'entry', source: String(r.src), convId: String(r.cid), title: clean(r.title), archived: 0 });
      }
    } catch { /* noop */ }
    return out;
  }

  /**
   * 各枝"可展开成员"计数(审计 A#6,2026-09-22)—— 与 `branchMembers()` **同一谓词**的 per-branch 计数。
   *
   * 界面上的「N 个会话」应当用它,而不是 `session_meta` 的台账行数:台账里躺着大量**空壳会话**
   * (既无概述标题、又没有任何原文轮次),它们永远展不开,计进去就是假广告。
   *
   * 返回三个**双读法**视图(见 `countView()`:下标 `c[id]` 与 `.get(id)` 都可用):
   *   `members` —— 展开实际条数(会话 + 覆盖层条目),`branchMembers()` 不截断时长度即此值;
   *   `sessions` —— 其中会话部分(session_meta 来源);
   *   `rows`     —— session_meta 原始行数(含空壳;只给排障/观测,**界面不要拿它当计数**);
   *   `byMembers` —— 与 `members` 同一份数据(历史命名,保留以避免对接方改名)。
   */
  branchMemberCounts() {
    const members = new Map();
    const sessions = new Map();
    const rows = new Map();
    const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);
    try {
      for (const r of this.db.prepare(`SELECT m.branch_id AS bid,
        CASE WHEN ${MEMBER_LIVE_SESSION} THEN 1 ELSE 0 END AS live
        FROM session_meta m LEFT JOIN conv_overview o ON o.source='dsh' AND o.conv_id=m.session_id`).all()) {
        const bid = String(r.bid || TRUNK_ID);
        bump(rows, bid);
        if (Number(r.live) === 1) {
          bump(members, bid);
          bump(sessions, bid);
        }
      }
    } catch { /* noop */ }
    try {
      for (const r of this.db.prepare(`SELECT c.branch_id AS bid,
        CASE WHEN ${MEMBER_LIVE_ENTRY} THEN 1 ELSE 0 END AS live
        FROM conv_branch c LEFT JOIN conv_overview o ON o.source=c.source AND o.conv_id=c.conv_id`).all()) {
        if (Number(r.live) === 1) bump(members, String(r.bid || TRUNK_ID));
      }
    } catch { /* noop */ }
    const view = countView(members);
    return { members: view, byMembers: view, sessions: countView(sessions), rows: countView(rows) };
  }

  /**
   * 树第 4 层(M1,2026-11-04):某枝下**最近的 N 个 live 会话**,按 `updated_at` 倒序。
   *
   * 口径(与 `branchMemberCounts().sessions` **必须同解**):只取 `session_meta` 一侧的会话,
   * 复用 `MEMBER_LIVE_SESSION` —— 与 `branchMembers()` / `branchMemberCounts()` 共用同一份谓词。
   * ⚠️ 本函数**不返回** `conv_branch` 覆盖层条目(它们不是会话):`members = sessions + 条目`,
   *   所以 `members >= sessions` 恒成立,两者只在"该枝没有任何 live 条目"时相等
   *   (DESIGN §5.3 的"会话数 == members"只在无条目的枝上成立,已由主人 2026-11-04 裁定作废)。
   *
   * 排序:`updated_at` 倒序(**NULL/空串恒排最后**),再以 `session_id` 升序做二级键 ——
   * 没有二级键时同时间/无时间的多行顺序取决于 SQL 实现,同一库两次渲染可能不同序。
   * `updatedAt` 取自 `conv_overview`(表里没有该行时为 `null`,树第 4 层的日期随之省略)。
   * 标题三级回退与 `branchMembers()` 完全同形:概述标题 → 原文首条 user 消息(前 120 字)→ ''。
   * 失败(缺表 / 缺列 / 空枝 / 非法入参)一律降级为 `[]`,**不抛** —— 树概览是读路径,
   * 不能因为第 4 层这一层放大而让整棵树打不开。
   *
   * @param {string} branchId 枝 id(缺省视为主干,与 `branchMembers()` 同解)
   * @param {number} [limit=5] 最多返回几条;0 就是空(不回落默认值),上限 2000
   * @returns {Array<{sessionId: string, title: string, updatedAt: string|null}>}
   */
  branchSessions(branchId, limit = 5) {
    const asked = Number(limit);
    const n = Number.isFinite(asked) ? Math.max(0, Math.min(2000, Math.trunc(asked))) : 5;
    if (n === 0) return []; // 同 branchMembers:0 就是空,不拿 `||` 吞成默认值
    const bid = String(branchId || TRUNK_ID);
    const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    try {
      return this.db.prepare(`SELECT m.session_id AS sid,
        COALESCE(NULLIF(TRIM(o.title),''),
          (SELECT SUBSTR(REPLACE(REPLACE(TRIM(t.text), CHAR(10), ' '), CHAR(13), ' '), 1, 120)
             FROM dsh_turns_raw t
            WHERE t.session_id = m.session_id AND t.role='user' AND TRIM(COALESCE(t.text,'')) <> ''
            ORDER BY t.seq LIMIT 1), '') AS title,
        o.updated_at AS updated_at
        FROM session_meta m LEFT JOIN conv_overview o ON o.source='dsh' AND o.conv_id=m.session_id
        WHERE m.branch_id=? AND ${MEMBER_LIVE_SESSION}
        ORDER BY (o.updated_at IS NULL OR TRIM(o.updated_at)=''), o.updated_at DESC, m.session_id
        LIMIT ?`).all(bid, n).map((r) => {
        const up = r.updated_at == null || String(r.updated_at).trim() === '' ? null : String(r.updated_at);
        return { sessionId: String(r.sid), title: clean(r.title), updatedAt: up };
      });
    } catch {
      return [];
    }
  }

  /** 改单条(会话 / 历史条目)的枝归属 —— R2/R3 拖动会话用。 */
  assignConv(source, convId, branchId) {
    const src = String(source || '');
    const cid = String(convId || '');
    const bid = String(branchId || TRUNK_ID);
    if (!src || !cid) return { ok: false, reason: 'bad-arg' };
    if (src === 'dsh') {
      const prev = this.branchOfSession(cid);
      this.setSessionBranch(cid, bid);
      return { ok: true, via: 'session_meta', branchId: bid, prev };
    }
    let prev = null;
    try {
      prev = this.branchOfConv(src, cid);
    } catch { /* noop */ }
    this.setConvBranch(src, cid, bid);
    return { ok: true, via: 'conv_branch', branchId: bid, prev };
  }

  // ---- 矛盾标记层(D9-b,2026-09-19):检出但**不改写内容**;未复盘 → 以最新为准 ----

  /** 记录一对矛盾(幂等:同一对只留一条)。a/b 会被归一排序,保证先后无关。 */
  recordConflict({ aSource, aConvId, bSource, bConvId, kind = 'contradict', detectedBy = 'heuristic', score = null, reason = '' } = {}) {
    const a = [String(aSource || ''), String(aConvId || '')];
    const b = [String(bSource || ''), String(bConvId || '')];
    if (!a[1] || !b[1] || (a[0] === b[0] && a[1] === b[1])) return { ok: false, reason: 'bad-arg' };
    const ka = a[0] + '\u0000' + a[1];
    const kb = b[0] + '\u0000' + b[1];
    const [x, y] = ka <= kb ? [a, b] : [b, a];
    const sc = score == null || !Number.isFinite(Number(score)) ? null : Number(score);
    try {
      // 先查后写(不用 upsert 的 CASE 表达式 —— 那里 未限定列名指旧值还是新值容易读错):
      // 已存在则保持原状,**除非此前被驳回**(dismissed):再次检出说明它又冒出来了,
      // 应当重新提起(回到 pending 并刷新检出信息),否则一条被驳回的矛盾将永远无法再被提出。
      const cur = this.db.prepare(`SELECT id, status FROM memory_conflict
        WHERE a_source=? AND a_conv_id=? AND b_source=? AND b_conv_id=?`).get(x[0], x[1], y[0], y[1]);
      if (cur) {
        const id = Number(cur.id);
        if (String(cur.status) === 'dismissed') {
          this.db.prepare(`UPDATE memory_conflict
            SET status='pending', kind=?, detected_by=?, score=?, reason=?, winner_side=NULL, resolved_at=NULL
            WHERE id=?`)
            .run(String(kind || 'contradict'), String(detectedBy || 'heuristic'), sc, String(reason || '').slice(0, 300), id);
          return { ok: true, id, reopened: true };
        }
        return { ok: true, id, reopened: false };
      }
      this.db.prepare(`INSERT INTO memory_conflict
        (created_at,a_source,a_conv_id,b_source,b_conv_id,kind,detected_by,score,reason,status)
        VALUES (?,?,?,?,?,?,?,?,?,'pending')`)
        .run(utcIso(), x[0], x[1], y[0], y[1], String(kind || 'contradict'), String(detectedBy || 'heuristic'), sc, String(reason || '').slice(0, 300));
      const row = this.db.prepare(`SELECT id FROM memory_conflict
        WHERE a_source=? AND a_conv_id=? AND b_source=? AND b_conv_id=?`).get(x[0], x[1], y[0], y[1]);
      return { ok: true, id: row ? Number(row.id) : null, reopened: false };
    } catch (e) {
      return { ok: false, reason: String(e?.message ?? e).slice(0, 120) };
    }
  }

  /**
   * 模型判定后回写这条候选的**性质**(duplicate / contradict / unrelated)。
   * 只改标记,不改记忆内容 —— 启发式只能找"措辞重复",判"同题反结论"必须读懂意思。
   */
  setConflictKind(id, { kind = '', detectedBy = 'llm', reason = '' } = {}) {
    try {
      const cid = Number(id);
      if (!Number.isFinite(cid)) return { ok: false, reason: 'bad-id' };
      const k = String(kind || '').trim().slice(0, 20);
      if (!k) return { ok: false, reason: 'bad-kind' };
      this.db.prepare('UPDATE memory_conflict SET kind=?, detected_by=?, reason=? WHERE id=?')
        .run(k, String(detectedBy || 'llm').slice(0, 20), String(reason || '').slice(0, 300), cid);
      return { ok: true, id: cid, kind: k };
    } catch (e) {
      return { ok: false, reason: String(e?.message ?? e).slice(0, 120) };
    }
  }

  listConflicts({ status = '', limit = 100 } = {}) {
    try {
      const where = status ? 'WHERE status=?' : '';
      const args = status ? [String(status)] : [];
      args.push(Math.max(1, Math.min(500, Number(limit) || 100)));
      return this.db.prepare(`SELECT * FROM memory_conflict ${where} ORDER BY created_at DESC, id DESC LIMIT ?`).all(...args).map((r) => ({
        id: Number(r.id),
        createdAt: r.created_at ? String(r.created_at) : null,
        a: { source: String(r.a_source), convId: String(r.a_conv_id) },
        b: { source: String(r.b_source), convId: String(r.b_conv_id) },
        kind: String(r.kind || 'contradict'),
        detectedBy: String(r.detected_by || 'heuristic'),
        score: r.score == null ? null : Number(r.score),
        reason: String(r.reason || ''),
        status: String(r.status || 'pending'),
        winnerSide: r.winner_side ? String(r.winner_side) : null,
        resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
      }));
    } catch {
      return [];
    }
  }

  /** 复盘裁定:指定谁为准(winner='a'|'b'),或驳回(dismissed)。 */
  resolveConflict(id, { winner = null, status = 'confirmed' } = {}) {
    const cid = Number(id);
    if (!Number.isFinite(cid)) return { ok: false, reason: 'bad-id' };
    const st = status === 'dismissed' ? 'dismissed' : 'confirmed';
    const w = winner === 'a' || winner === 'b' ? winner : null;
    if (st === 'confirmed' && !w) return { ok: false, reason: 'need-winner' };
    try {
      // ⚠️ 存在性检查(审计 A#8,2026-09-22):旧实现对不存在的 id 也返回 ok:true ——
      // `UPDATE ... WHERE id=?` 影响 0 行却报成功,调用方(含"归并时顺带驳回"的批处理)
      // 会以为裁定已落地,而待复盘队列里那条其实一动没动,错误就此静默。
      const row = this.db.prepare('SELECT id FROM memory_conflict WHERE id=?').get(cid);
      if (!row) return { ok: false, reason: 'not-found' };
      this.db.prepare('UPDATE memory_conflict SET status=?, winner_side=?, resolved_at=? WHERE id=?')
        .run(st, st === 'dismissed' ? null : w, utcIso(), cid);
      return { ok: true, id: cid, status: st, winnerSide: st === 'dismissed' ? null : w };
    } catch (e) {
      return { ok: false, reason: String(e?.message ?? e).slice(0, 120) };
    }
  }

  /** 某条概述的时间戳(矛盾裁定用"最新为准"的判据)。
   *  `conv_overview` **没有 created_at 列**(只有 started_at / updated_at);
   *  `updated_at` 也可能为空(调用方没传),故兜底到 `started_at`。 */
  _overviewWhen(source, convId) {
    try {
      const r = this.db.prepare('SELECT updated_at, started_at FROM conv_overview WHERE source=? AND conv_id=?')
        .get(String(source), String(convId));
      return String((r && (r.updated_at || r.started_at)) || '');
    } catch {
      return '';
    }
  }

  /** 检索侧降权映射:`"source\\u0000convId" → 系数`。
   *  规则(用户 2026-09-20 定):**复盘裁定的按裁定;未复盘的以最新为准**(旧的一方降权)。
   *  `duplicate` 不降权(两条内容相同,降谁都会丢信息);`dismissed` 一律不降权。 */
  conflictDowngradeMap() {
    const m = new Map();
    let rows = [];
    try {
      rows = this.db.prepare("SELECT * FROM memory_conflict WHERE status<>'dismissed' AND kind<>'duplicate'").all();
    } catch {
      return m;
    }
    for (const r of rows) {
      const aKey = String(r.a_source) + '\u0000' + String(r.a_conv_id);
      const bKey = String(r.b_source) + '\u0000' + String(r.b_conv_id);
      let loser = null;
      if (r.status === 'confirmed' && r.winner_side) {
        loser = String(r.winner_side) === 'a' ? bKey : aKey;
      } else {
        const ta = this._overviewWhen(r.a_source, r.a_conv_id);
        const tb = this._overviewWhen(r.b_source, r.b_conv_id);
        if (ta && tb) {
          if (ta < tb) loser = aKey;
          else if (tb < ta) loser = bKey;
        } else if (!ta && tb) loser = aKey;
        else if (ta && !tb) loser = bKey;
      }
      if (loser) m.set(loser, CONFLICT_DOWNWEIGHT);
    }
    return m;
  }

  /** 源会话标题(D9-a:建枝时给枝起种子名用;查不到返回 '')。 */
  overviewTitleOf(convId) {
    try {
      const row = this.db
        .prepare("SELECT title FROM conv_overview WHERE conv_id=? AND title<>'' ORDER BY updated_at DESC LIMIT 1")
        .get(String(convId));
      return row && row.title ? String(row.title) : '';
    } catch {
      return '';
    }
  }

  /**
   * 已归档会话 id 集合(2026-09-21,D9-b 用)。
   *
   * 归档 = 主人主动封存、不再参与日常召回的那批会话。矛盾扫描必须排除它们,
   * 否则会拿几个月前已封存的对话互相判"矛盾",把待复盘队列塞满噪音(用户实测反馈)。
   * 一次取全量而非逐行查 session_meta —— scan 里要判上千条,逐行查是 O(n) 次 SQL。
   */
  archivedConvIdSet() {
    const s = new Set();
    try {
      for (const r of this.db.prepare('SELECT session_id FROM session_meta WHERE archived=1').all()) {
        s.add(String(r.session_id));
      }
    } catch {
      /* noop */
    }
    return s;
  }

  /** 全库概述索引(源/会话/标题/时间) —— 供一键生成记忆树做机械分段(只读,不取摘要正文)。 */
  overviewIndex() {
    try {
      return this.db.prepare(`SELECT source, conv_id, title, summary,
        COALESCE(updated_at, started_at) AS at FROM conv_overview`).all().map((r) => ({
        source: String(r.source || ''),
        convId: String(r.conv_id || ''),
        title: String(r.title || ''),
        hasSummary: !!(r.summary && String(r.summary).trim()),
        at: r.at ? String(r.at) : '',
      }));
    } catch {
      return [];
    }
  }

  // ---- kv ----
  kvGet(key) {
    const r = this._kvGet.get(key);
    return r ? r.value : undefined;
  }

  kvSet(key, value) {
    this._kvSet.run(key, String(value));
  }

  // ---- overviews ----
  /** 写入/更新一条概述(幂等)。
   *
   *  G2(2026-09-17):默认**不覆盖本机用户态字段** —— heat / importance / last_hit_at / hit_count。
   *  这四个是本机行为的产物:importance 是用户显式置顶、hit_count/last_hit_at 是运行时命中、
   *  heat 由 L1 运行时计算。而概述器每轮增量重建都会 upsertOverview(旧行为无条件
   *  `SET ...=excluded.*`)⇒ 每 15 分钟把置顶与命中打回 0,导致:
   *    ① cleanOverviewOnArchive/archivedOverviewCandidates 的 `importance>=1` 删除保护失效
   *       (置顶的归档会话被当普通会话清掉);
   *    ② 命中次数永远长不起来,热度排序失真。
   *  故 UPDATE 分支不再触碰这四列(保留库中现值);新行 INSERT 时仍用调用方给的初值。
   *  需要整行覆盖的显式场景(如"按备份原样恢复")传 `keepUserState: false`。
   */
  // ---- 主脉提炼(R7,2026-09-23):子枝概述 → 器灵提炼 → 审核队列 ----
  // 设计稿 §5:主脉装的内容**不是任何子枝的内容**,而是"从多条枝里看出来的共性";
  // 三条硬约束 —— 走审核(不直接进记忆) / 标注派生来源 / 与并脉解耦。

  /** 提炼素材:主脉及其子枝下所有**带摘要**的记忆(只要概述,不碰原文)。 */
  veinMaterial(veinId, { limit = 24, chars = 300 } = {}) {
    const bid = String(veinId || '');
    if (!bid) return [];
    const n = Math.max(1, Math.min(60, Math.trunc(Number(limit) || 24)));
    const cap = Math.max(80, Math.min(1200, Math.trunc(Number(chars) || 300)));
    const ids = [bid];
    try {
      for (const r of this.db.prepare('SELECT id FROM branch WHERE parent_id=?').all(bid)) ids.push(String(r.id));
    } catch { /* noop */ }
    const marks = ids.map(() => '?').join(',');
    const out = [];
    const push = (src, cid, title, summary) => {
      const s = String(summary || '').replace(/\s+/g, ' ').trim();
      if (!s) return;
      out.push({
        source: String(src), convId: String(cid),
        title: wellFormed(String(title || '').slice(0, 60)), summary: wellFormed(s.slice(0, cap)),
      });
    };
    // ⚠️ A-02(1.5.1 红蓝对抗,2026-09-25):提炼素材**必须排除已遗忘的记忆**。
    //   实测全库只有 `l1.js` 的 selectL1 消费了 `forgotten` —— 而本函数是**会写回记忆**的路径:
    //   已遗忘的记忆被当素材 → 提炼 → 采纳 → 重新写回 conv_overview ⇒ **遗忘失效**。
    //   与 l1 同口径按 (source, conv_id) 排除;两条 SQL 都要加,漏一条等于没加。
    try {
      for (const r of this.db.prepare(`SELECT o.source AS src, o.conv_id AS cid, o.title, o.summary
        FROM session_meta m JOIN conv_overview o ON o.source='dsh' AND o.conv_id=m.session_id
        WHERE m.branch_id IN (${marks}) AND TRIM(COALESCE(o.summary,'')) <> ''
          AND NOT EXISTS (SELECT 1 FROM forgotten f WHERE f.source=o.source AND f.conv_id=o.conv_id)
        ORDER BY o.hit_count DESC, o.updated_at DESC LIMIT ?`).all(...ids, n)) {
        push(r.src, r.cid, r.title, r.summary);
      }
    } catch { /* noop */ }
    const left = n - out.length;
    try {
      if (left > 0) {
        for (const r of this.db.prepare(`SELECT c.source AS src, c.conv_id AS cid, o.title, o.summary
          FROM conv_branch c JOIN conv_overview o ON o.source=c.source AND o.conv_id=c.conv_id
          WHERE c.branch_id IN (${marks}) AND TRIM(COALESCE(o.summary,'')) <> ''
            AND NOT EXISTS (SELECT 1 FROM forgotten f WHERE f.source=o.source AND f.conv_id=o.conv_id)
          ORDER BY o.hit_count DESC, o.updated_at DESC LIMIT ?`).all(...ids, left)) {
          push(r.src, r.cid, r.title, r.summary);
        }
      }
    } catch { /* noop */ }
    return out;
  }

  /** 记一条提炼候选(审核队列;**不**直接进记忆)。 */
  addVeinSuggestion({ veinId, text, sources = [], model = '', note = '' } = {}) {
    const bid = String(veinId || '');
    const t = wellFormed(String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1200));
    if (!bid || !t) return { ok: false, reason: 'bad-arg' };
    const now = utcIso();
    try {
      const r = this.db.prepare(`INSERT INTO vein_suggestions (at,vein_id,text,sources,model,status,note)
        VALUES (?,?,?,?,?,'new',?)`).run(
        now, bid, t,
        JSON.stringify(Array.isArray(sources) ? sources.slice(0, 40) : []),
        String(model || '').slice(0, 80), String(note || '').slice(0, 300),
      );
      return { ok: true, id: Number(r.lastInsertRowid), at: now };
    } catch (e) {
      return { ok: false, reason: 'db', error: String(e?.message ?? e).slice(0, 160) };
    }
  }

  listVeinSuggestions({ status = 'new', veinId = '', limit = 50 } = {}) {
    const n = Math.max(1, Math.min(200, Math.trunc(Number(limit) || 50)));
    const where = [];
    const args = [];
    if (status) { where.push('status=?'); args.push(String(status)); }
    if (veinId) { where.push('vein_id=?'); args.push(String(veinId)); }
    try {
      return this.db.prepare(`SELECT * FROM vein_suggestions
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY id DESC LIMIT ?`).all(...args, n).map((r) => ({
        id: Number(r.id),
        at: r.at ? String(r.at) : '',
        veinId: String(r.vein_id || ''),
        text: String(r.text || ''),
        sources: (() => { try { return JSON.parse(String(r.sources || '[]')); } catch { return []; } })(),
        model: String(r.model || ''),
        status: String(r.status || 'new'),
        note: String(r.note || ''),
        resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
      }));
    } catch { return []; }
  }

  /** 裁定:采纳 → 写入**主脉自己的记忆**(复用 conv_overview,设计稿 §2.3)。 */
  resolveVeinSuggestion(id, { action = '', text = '', note = '', actor = 'user' } = {}) {
    const sid = Number(id);
    if (!Number.isFinite(sid)) return { ok: false, reason: 'bad-id' };
    let row = null;
    try { row = this.db.prepare('SELECT * FROM vein_suggestions WHERE id=?').get(sid); } catch { row = null; }
    if (!row) return { ok: false, reason: 'not-found' };
    // A-05(1.5.1 红蓝对抗):动作**白名单化 + 默认拒绝**。此前的判据是"**不等于** 'accept' 就当驳回"
    //   ⇒ `Accept` / `adopt` / 拼错 / **字段整个缺失**,全部**静默走驳回**且回 `ok:true`(实测),
    //   调用方以为成功、实际做了另一件事(而调用方是 UI,`body.action` 缺失时旧代码反而会**采纳**)。
    //   改成:不认识的动作**一个字节都不动库**,并如实回报期望值。
    const act = String(action || '').trim().toLowerCase();
    if (act !== 'accept' && act !== 'reject') return { ok: false, reason: 'bad-action', want: 'accept|reject' };
    if (act === 'reject') {
      try {
        this.db.prepare("UPDATE vein_suggestions SET status='rejected', note=?, resolved_at=? WHERE id=?")
          .run(String(note || '').slice(0, 300), utcIso(), sid);
        // 1.5.1 红蓝对抗(A-09):驳回也必须回传 veinId —— 此前只回 {ok,id,status},
        // 调用方(api.js 的留痕)取 r.veinId 拿到 undefined ⇒ branch_id 落成空串 ⇒
        // 注入面渲染出「主人 vein-adopt:? → 条目 已驳回」(实测 10/10 笔驳回都是这样)。
        return { ok: true, id: sid, status: 'rejected', veinId: String(row.vein_id || '') };
      } catch { return { ok: false, reason: 'db' }; }
    }
    const body = String(text || row.text || '').replace(/\s+/g, ' ').trim().slice(0, 1200);
    if (!body) return { ok: false, reason: 'empty-text' };
    const veinId = String(row.vein_id || '');
    if (!veinId) return { ok: false, reason: 'no-vein' };
    // ── A-01(1.5.1 红蓝对抗;用户 2026-09-25 裁决「备份并覆盖」)──────────────────
    // 采纳写入的键是 `(source='vein', conv_id=<主脉 id>)` ⇒ **同一主脉的两条候选先后采纳
    // 会命中同一个 ON CONFLICT,后一条静默吃掉前一条**(无留痕、无归档 —— 数据真的没了;
    // 红队 A 与红队 E 各自独立复现)。
    // 用户的裁决与理由:主脉记忆是一种**概括**,它理应随主脉本身一起成长 ⇒ **覆盖**是对的;
    // 但覆盖必须能回头 ⇒ 动手前把旧版**归档落盘**,归档失败就**拒绝覆盖**
    // (与 forget 那条"归档失败绝不打标记"同一条纪律),并把结果回传调用方去记总变动日志。
    let replaced = null;
    try {
      const prev = this.overviewById('vein', veinId);
      if (prev) {
        const prevChars = String(prev.summary || '').length;
        const a = archiveBefore(this, {
          source: 'vein', convId: veinId, kind: 'vein-overwrite', actor,
          reason: String(note || '').trim() || ('主脉再次采纳,覆盖上一版(' + prevChars + ' 字)'),
        });
        if (!a.ok) return { ok: false, reason: 'archive-failed', message: a.message };
        replaced = { dir: a.dir, prevChars };
      }
    } catch (e) {
      return { ok: false, reason: 'archive-failed', message: String(e?.message ?? e).slice(0, 160) };
    }
    try {
      // title 走启发式截断(与 D2 一致口径),summary 存全文 —— upsertOverview 默认保护用户态。
      this.upsertOverview({
        source: 'vein', conv_id: veinId,
        title: body.slice(0, 40),
        summary: body,
        category: 'vein',
        keywords: [], domain_tags: [],
        updated_at: utcIso(),
        origin: 'vein-distill',
        overview_ok: 1,
      });
      // ★ 2026-09-25 修:采纳的记忆必须挂到**它所属的主脉**下。
      // 此前只写 conv_overview、不写归属 ⇒ 按枝过滤的解析链
      // (conv_branch 显式覆盖 > session_meta 会话推导 > 主干)对 vein 源一路落到**主干**,
      // 于是主人刚采纳完,在记忆中心/记忆树里按主脉看却找不到它。
      // 实测:2026-09-24 夜采纳「学术与写作」的提炼,库里 written=1 而树上不可见。
      // 挂枝失败不让整次采纳失败(记忆已经写进去了)。
      try { this.assignConv('vein', veinId, veinId); } catch (e) {
        console.warn('[dsh-ling] 主脉记忆挂枝失败:', String(e?.message ?? e).slice(0, 120));
      }
      this.db.prepare("UPDATE vein_suggestions SET status='accepted', text=?, note=?, resolved_at=? WHERE id=?")
        .run(body, String(note || '').slice(0, 300), utcIso(), sid);
      return { ok: true, id: sid, status: 'accepted', veinId, chars: body.length, branchId: veinId, replaced };
    } catch (e) {
      return { ok: false, reason: 'db', error: String(e?.message ?? e).slice(0, 160) };
    }
  }

  upsertOverview(row) {
    const r = row || {};
    // 保留调用方声明的来源(dsweb/dsh/import/…);v0 时期曾强制"非 dsh 即 dsweb"
    const source = String(r.source ?? '').trim() || 'dsweb';
    // 不变量(G4 补强,2026-09-17):`import:` 是本机导入域的**内部命名空间**,只允许配 source='import'。
    // 实锤教训:把导入原文的 session_id 改成 `import:<uuid>` 之后,仍在跑旧代码的概述器
    // (缺 NOT LIKE 过滤)把它当 DSH 会话,产出了 15 条 `source='dsh'` + `conv_id='import:<uuid>'`
    // 的镜像行 —— 跨源污染的二代形态(一代是裸 uuid 双份)。这里直接拒写。
    const convId = String(r.conv_id ?? '');
    if (source !== 'import' && convId.startsWith(RAW_IMPORT_PREFIX)) {
      console.warn('[dsh-ling] 拒绝跨源镜像行:', JSON.stringify({ source, conv_id: convId.slice(0, 40) }));
      return;
    }
    const userStateSet = r.keepUserState === false
      ? ` heat=excluded.heat, importance=excluded.importance,
          last_hit_at=excluded.last_hit_at, hit_count=excluded.hit_count,`
      : '';
    // ── B-02(1.5.1 红蓝对抗):定名锁**必须能被写回**,否则回灌不是无损往返 ──────────────
    // 此前 INSERT 列清单与 ON CONFLICT SET 里**都没有** title_locked / title_by:
    // 归档(exportEntry 经 mapRow 取的是全列,含这一对)读得回来,却写不回去 ⇒
    // 「主人锁过的标题」这一**事实**在"遗忘 → 回灌"之后静默消失,而标题文本还在
    // (旧 SET 里那句 `title=CASE WHEN title_locked=1 …` 只是**读锁**的写法,救不了已经丢掉的锁)。
    // 写入口径取**显式给值才覆盖**(对象里带 `title_locked` 键才算"调用方要声明这把锁"):
    // ① 回灌/导入/快照恢复这些"还原一条既有行"的路径经 archive 的 overview.json 带全字段;
    // ② 概述器/批量重命名这些"只更新内容"的路径不带这对字段 ⇒ 不可能顺手解锁一条已锁的标题
    //    (`retitleCandidates` 只挑 `title_locked=0`,解锁只能走 `unlockTitle`)。
    // 取 `Number(...) ? 1 : 0` 是因为 overview.json 里是布尔(`mapRow` 把列映射成 `!!r.title_locked`)。
    const hasLock = Object.prototype.hasOwnProperty.call(r, 'title_locked');
    const lockCols = hasLock ? ', title_locked, title_by' : '';
    const lockPh = hasLock ? ',?,?' : '';
    const lockSet = hasLock ? `
         title_locked=excluded.title_locked, title_by=excluded.title_by,` : '';
    this.db.prepare(
      `INSERT INTO conv_overview
        (conv_id, source, title, started_at, updated_at, domain_tags, category, keywords, summary,
         heat, importance, last_hit_at, hit_count, overview_ok, origin${lockCols})
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?${lockPh})
       ON CONFLICT(source, conv_id) DO UPDATE SET
         title=CASE WHEN conv_overview.title_locked=1 THEN conv_overview.title ELSE excluded.title END,
         updated_at=excluded.updated_at,
         domain_tags=excluded.domain_tags, category=excluded.category, keywords=excluded.keywords,
         summary=excluded.summary,${userStateSet}${lockSet}
         overview_ok=excluded.overview_ok, origin=excluded.origin`,
    ).run(
      String(r.conv_id ?? ''), source, String(r.title ?? ''), r.started_at || null, r.updated_at || null,
      JSON.stringify(r.domain_tags ?? []), String(r.category ?? 'daily'),
      JSON.stringify(r.keywords ?? []), String(r.summary ?? ''),
      Number(r.heat ?? 0), Number(r.importance ?? 0), r.last_hit_at || null,
      Number(r.hit_count ?? 0), r.overview_ok ? 1 : 0, String(r.origin ?? 'local'),
      ...(hasLock ? [Number(r.title_locked) ? 1 : 0, String(r.title_by ?? '')] : []),
    );
  }

  listOverviews({ limit, onlyOk, source } = {}) {
    let sql = 'SELECT * FROM conv_overview';
    const where = [];
    if (onlyOk) where.push('overview_ok=1');
    if (source) where.push('source=?');
    if (where.length) sql += ' WHERE ' + where.join(' AND ');
    sql += ' ORDER BY hit_count DESC, importance DESC, updated_at DESC'; // D8:heat 恒 0,改用 hit_count
    if (limit) sql += ' LIMIT ' + Math.max(1, Math.min(1000, limit));
    const stmt = source ? this.db.prepare(sql) : this.db.prepare(sql);
    const rows = source ? stmt.all(source) : stmt.all();
    return rows.map(mapRow);
  }

  /** 只数条数(1.5.2):`/state` 的两处调用点只要 `listOverviews({onlyOk:true}).length`,
   *  而全表 `SELECT *` + mapRow×N 实测 4.82ms、`COUNT(*)` 0.08ms。where 口径与 `listOverviews` 逐字一致
   *  ⇒ **同库同参下两者恒等**(只有"全表读"换成"计数")。返回 number。 */
  countOverviews({ onlyOk, source } = {}) {
    let sql = 'SELECT COUNT(*) AS n FROM conv_overview';
    const where = [];
    if (onlyOk) where.push('overview_ok=1');
    if (source) where.push('source=?');
    if (where.length) sql += ' WHERE ' + where.join(' AND ');
    const row = source ? this.db.prepare(sql).get(source) : this.db.prepare(sql).get();
    return Number(row?.n ?? 0);
  }

  /** 记忆中心查询:过滤(source/category/q)+ 排序 + 分页;返回 {items,total}。
   *  source 不限 dsweb/dsh——文件导入等第三方来源(source='import')同样可按源过滤。 */
  queryOverviews({ source, category, q, branch, sort = 'updated', limit = 100, offset = 0 } = {}) {
    const where = [];
    const args = [];
    if (source) {
      where.push('source=?');
      args.push(source);
    }
    if (category === 'knowledge' || category === 'daily' || category === 'feeling') {
      where.push('category=?');
      args.push(category);
    }
    const qs = q ? String(q).trim() : '';
    if (qs) {
      where.push('(title LIKE ? OR summary LIKE ? OR keywords LIKE ?)');
      const like = '%' + qs + '%';
      args.push(like, like, like);
    }
    // 按枝过滤(方案 A,2026-09-21 起):归属解析 = conv_branch 显式覆盖 > dsh 会话的 session_meta > 主干。
    // 原来只对 DSH 会话有意义(dsweb/import 恒属主干),加了覆盖层后非会话源也能挂枝。
    const bsel = branch ? String(branch) : '';
    if (bsel) {
      where.push(`COALESCE(
        (SELECT cb.branch_id FROM conv_branch cb WHERE cb.source=conv_overview.source AND cb.conv_id=conv_overview.conv_id),
        CASE WHEN source='dsh' THEN (SELECT m.branch_id FROM session_meta m WHERE m.session_id=conv_overview.conv_id) END,
        ?) = ?`);
      args.push(TRUNK_ID, bsel);
    }
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const lim = Math.max(1, Math.min(500, Number(limit) || 100));
    const off = Math.max(0, Number(offset) || 0);
    // D8(2026-09-17):`heat` 列恒为 0(L1 的 computeHeat 在运行时算、从不落库),
    // 旧写法 `heat DESC` 等价于不排序 —— 记忆中心的"热度"档点了等于没排。
    // 改用真实落库的热度代理:hit_count 为主、importance 次之。
    const orderSql = sort === 'created' ? 'started_at DESC' : sort === 'heat' ? 'hit_count DESC, importance DESC, updated_at DESC' : 'updated_at DESC';
    const total = this.db.prepare(`SELECT COUNT(*) n FROM conv_overview ${whereSql}`).get(...args).n;
    const rows = this.db.prepare(
      `SELECT * FROM conv_overview ${whereSql} ORDER BY ${orderSql}, source ASC, conv_id ASC LIMIT ? OFFSET ?`,
    ).all(...args, lim, off);
    return { items: rows.map(mapRow), total: Number(total), limit: lim, offset: off };
  }

  /** 显式改名(D2):写 title 并上锁 —— 概述器重建、批量重命名此后都不再覆盖。
   *  `by` 记录定名者:'user'=主人手改 / 'ai'=机器起名(界面三条路径统一显示「已定名」,
   *  归属只进悬浮说明)。默认"写过的就是最终版";要交还机器可用 unlockTitle。 */
  renameTitle(source, convId, title, { lock = true, by = 'user' } = {}) {
    const t = String(title ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
    if (!t) return { ok: false, reason: 'empty-title' };
    const who = by === 'ai' ? 'ai' : 'user';
    const r = this.db.prepare('UPDATE conv_overview SET title=?, title_locked=?, title_by=? WHERE source=? AND conv_id=?')
      .run(t, lock ? 1 : 0, who, String(source), String(convId));
    return { ok: Number(r.changes) > 0, title: t, locked: !!lock, by: who };
  }

  unlockTitle(source, convId) {
    this.db.prepare('UPDATE conv_overview SET title_locked=0 WHERE source=? AND conv_id=?')
      .run(String(source), String(convId));
  }

  /** 各来源条数(D8):记忆中心筛选栏用它显示"历史网页端 (1523)"这类计数。 */
  sourceCounts() {
    const rows = this.db.prepare('SELECT source, COUNT(*) AS n FROM conv_overview GROUP BY source ORDER BY n DESC').all();
    const bySource = {};
    let total = 0;
    for (const r of rows) {
      bySource[String(r.source)] = Number(r.n);
      total += Number(r.n);
    }
    return { total, bySource };
  }

  /** 各枝条数(D9-a):记忆中心筛选栏用它显示「主干 (1590)」「枝名 (3)」。
   *  归属解析:conv_branch 显式覆盖 > dsh 会话的 session_meta > 主干(与 queryOverviews 口径一致)。 */
  branchCounts() {
    const rows = this.db.prepare(
      `SELECT COALESCE(cb.branch_id, m.branch_id, ?) AS bid, COUNT(*) AS n
       FROM conv_overview o
       LEFT JOIN conv_branch cb ON cb.source = o.source AND cb.conv_id = o.conv_id
       LEFT JOIN session_meta m ON o.source='dsh' AND m.session_id = o.conv_id
       GROUP BY bid`,
    ).all(TRUNK_ID);
    // ⚠️ 与 branch 表对账(审计 A#2,2026-09-22 修):归属行可能指向**已不存在的枝**
    // (历史遗留 / 手工改动),旧实现把它原样塞进 byBranch ⇒ 界面渲染出"名字 = 裸 UUID"的幽灵枝行。
    // 现在:只输出真实存在的枝;幽灵桶的计数**归入主干**(总数不变)并单独报 `phantom` 供观测。
    const known = new Set([TRUNK_ID]);
    try {
      for (const r of this.db.prepare('SELECT id FROM branch').all()) known.add(String(r.id));
    } catch { /* noop */ }
    const byBranch = {};
    let total = 0;
    let phantom = 0;
    for (const r of rows) {
      const bid = String(r.bid);
      const n = Number(r.n);
      total += n;
      if (!known.has(bid)) {
        phantom += n;
        byBranch[TRUNK_ID] = (byBranch[TRUNK_ID] || 0) + n;
        continue;
      }
      byBranch[bid] = (byBranch[bid] || 0) + n;
    }
    return { total, byBranch, phantom };
  }

  setImportance(source, convId, importance) {
    this.db.prepare('UPDATE conv_overview SET importance=? WHERE source=? AND conv_id=?')
      .run(Number(importance) ? 1 : 0, String(source), String(convId));
  }

  deleteOverview(source, convId) {
    this.db.prepare('DELETE FROM conv_overview WHERE source=? AND conv_id=?')
      .run(String(source), String(convId));
  }

  /** 归档会话里"该清掉"的概述候选(2026-09-16 与用户定:清掉归档会话,未归档的测试会话不动)。
   *  默认保护两类:①置顶(importance≥1,用户显式要留)②已深摘(花过 LLM 且摘要更厚)。
   *  返回 {scanned, removable, kept};纯读,不改库。 */
  archivedOverviewCandidates({ protectPinned = true, protectDeep = true } = {}) {
    const rows = this.db.prepare(
      `SELECT o.conv_id, o.title, o.hit_count, o.importance, o.category, o.updated_at,
              (SELECT COUNT(*) FROM dsh_turns_raw t WHERE t.session_id = o.conv_id) AS turns
         FROM conv_overview o JOIN session_meta m ON m.session_id = o.conv_id
        WHERE o.source='dsh' AND m.archived=1
        ORDER BY o.updated_at DESC`,
    ).all().map(mapRow);
    const removable = [];
    const kept = [];
    for (const r of rows) {
      if (protectPinned && Number(r.importance) >= 1) { kept.push({ ...r, reason: 'pinned' }); continue; }
      if (protectDeep && this.kvGet('deep:' + r.conv_id)) { kept.push({ ...r, reason: 'deep' }); continue; }
      removable.push(r);
    }
    return { scanned: rows.length, removable, kept };
  }

  /** 归档即清理:会话被归档时,若其概述未被保护则删掉(原文保留 —— 那是走过的路)。
   *  返回 {removed:boolean, reason}。 */
  cleanOverviewOnArchive(sessionId) {
    const sid = String(sessionId);
    const ov = this.overviewById('dsh', sid);
    if (!ov) return { removed: false, reason: 'no-overview' };
    if (Number(ov.importance) >= 1) return { removed: false, reason: 'pinned' };
    if (this.kvGet('deep:' + sid)) return { removed: false, reason: 'deep' };
    this.deleteOverview('dsh', sid);
    return { removed: true, reason: 'archived' };
  }

  overviewById(source, convId) {
    const r = this.db.prepare('SELECT * FROM conv_overview WHERE source=? AND conv_id=?').get(source, String(convId));
    return r ? mapRow(r) : undefined;
  }

  bumpHit(source, convId) {
    this.db.prepare(
      'UPDATE conv_overview SET hit_count=hit_count+1, last_hit_at=? WHERE source=? AND conv_id=?',
    ).run(utcIso(), source, String(convId));
  }

  // ---- 投递留痕(1.6-A,2026-10-03)----
  /** 落一条**定稿注入**的留痕。调用方须自己 try/catch —— 这里是**仪表**,不是主流程:
   *  少记一条是可惜,因留痕而让注入失败是事故(与 `bumpHit` 同一取向)。
   *  入参一律宽容(缺项写默认):字段宁可空着,也不要为了"记全"把异常抛回注入路径。 */
  logInjection({
    sessionId = '', reason = '', mode = '', textHash = '', textChars = 0,
    l0Chars = 0, l1Chars = 0, budgetChars = 0, keywords = null, items = null,
    runnerUps = null, excluded = null, dropped = 0, note = '',
  } = {}) {
    const J = (v, dft) => JSON.stringify(v ?? dft);
    this.db.prepare(
      `INSERT INTO inject_log
         (at, session_id, reason, mode, text_hash, text_chars, l0_chars, l1_chars, budget_chars,
          keywords, items, runner_ups, excluded, dropped, note)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      utcIso(), String(sessionId || ''), String(reason || ''), String(mode || ''),
      String(textHash || ''), Number(textChars) || 0, Number(l0Chars) || 0, Number(l1Chars) || 0,
      Number(budgetChars) || 0, J(keywords, []), J(items, []), J(runnerUps, []), J(excluded, {}),
      Number(dropped) || 0, String(note || ''),
    );
  }

  /** 读最近若干条投递留痕(新→旧)。本轮只给测试与将来的 `recall(query, kind)` 用:
   *  **不挂读面** —— 不加工具、不进注入面(1.6 交接 §4 硬约束①「投放入口最多 +1」)。 */
  listInjections({ limit = 20, sessionId = '', parse = true } = {}) {
    const n = Math.max(1, Math.min(500, Number(limit) || 20));
    const rows = sessionId
      ? this.db.prepare('SELECT * FROM inject_log WHERE session_id=? ORDER BY id DESC LIMIT ?').all(String(sessionId), n)
      : this.db.prepare('SELECT * FROM inject_log ORDER BY id DESC LIMIT ?').all(n);
    if (!parse) return rows;
    const j = (s, dft) => { try { return JSON.parse(s); } catch { return dft; } };
    return rows.map((r) => ({
      ...r,
      keywords: j(r.keywords, []),
      items: j(r.items, []),
      runner_ups: j(r.runner_ups, []),
      excluded: j(r.excluded, {}),
    }));
  }

  // ---- 深层库条目(1.6 步 2/3,2026-10-04)----
  //   主人给的架构口径(逐字):「从浅层记忆库落入深层库的时候,就是从浅层库中提取关键的东西,落入深层库,
  //   把浅层库的那些什么工具调用,还有过时历史剥离掉……然后在召回的时候再重新装配」。
  //   三条语义位(见 DDL 注释,谁改都不许违反):hit_count **只由"真被采用"推进** · superseded_by **只追不替** ·
  //   branch_id 是**气根**(枝侧反向引用,不动树结构)。
  /** 新增一条条目。**幂等判据 = (conv_id, seq_from, seq_to, text)** —— 同一段原文重复提炼不会写两遍
   *  (与 appendRawTurn 的取向一致:提炼器可以安全重跑)。`origin='user'` 的条目由调用方自己保护,
   *  本方法只管写。返回 `{ok,id,existed,reason?}`:existed=true 表示撞上了已有条目。
   *  ⚠️ 判据**与 origin 无关**(既有口径,一个字没改)—— 所以撞上的可能是别人的行,调用方必须自己
   *     回查 `deepItemById(id).origin` 再决定怎么报(见 `ling_anchor` 的 `existed-other-origin`)。
   *  `allowRetiredDuplicate`(1.8.0 · M4-fix,新增可选参数,缺省 false = 既有行为逐字不变):
   *     只把**在役**行(`superseded_by=''`)算撞车 —— 供 `ling_anchor` 在"同四元组的旧锚已作废"时用:
   *     作废 = 腾位,腾出来的位对同文本重放必须真的可用(否则"作废后 2/3"与"腾位"的承诺都是假的)。 */
  addDeepItem({ kind = '', text = '', at = '', convId = '', seqFrom = 0, seqTo = 0, src = '', origin = 'auto', branchId = '', durability = 'long', allowRetiredDuplicate = false } = {}) {
    const k = String(kind || '').trim();
    const t = String(text || '').trim();
    if (!k || !t) return { ok: false, id: '', existed: false, reason: 'empty' };
    const cv = String(convId || '');
    const a = Number(seqFrom) || 0;
    const b = Number(seqTo) || 0;
    const dup = allowRetiredDuplicate
      ? this.db.prepare("SELECT id FROM deep_item WHERE conv_id=? AND seq_from=? AND seq_to=? AND text=? AND superseded_by=''").get(cv, a, b, t)
      : this.db.prepare('SELECT id FROM deep_item WHERE conv_id=? AND seq_from=? AND seq_to=? AND text=?').get(cv, a, b, t);
    if (dup) return { ok: true, id: dup.id, existed: true };
    const id = 'di:' + randomUUID();
    const srcV = String(src || '') || rawSourceOf(cv);
    // 硬度(1.6 v17):只认三档,其余一律按 'long' —— 不让一个拼错的档名把条目变成"永不进场"。
    const dur = ['durable', 'long', 'ephemeral'].includes(String(durability)) ? String(durability) : 'long';
    this.db.prepare(
      `INSERT INTO deep_item (id, kind, text, at, conv_id, seq_from, seq_to, src, origin, branch_id, durability, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(id, k, t, String(at || ''), cv, a, b, srcV, String(origin || 'auto'), String(branchId || ''), dur, utcIso());
    return { ok: true, id, existed: false };
  }

  /** 读条目。默认**排除已被取代的**(`superseded_by` 非空)—— 那些是"曾经成立、现已作废"的留痕,
   *  主动召回不该再挑它;复盘历史时显式 `includeSuperseded:true`。排面按置顶→加固→新。
   *  `origin`(1.8.0 · M4):按 `origin` 列过滤,**缺省空 = 不过滤**(既有三个消费者 —— 开场选择、
   *  `deep_item` 工具、`GET /deep/items` —— 行为一个字不变)。自述锚(`origin='ling'`)的复盘视图
   *  靠它取行:只有把判据落到 SQL 里才算真过滤,调用侧传参而 SQL 不认 = 静默吞参数(实测过)。
   *  ⚠️ 这是**新增可选参数**,不改上面任何一条既有判据的语义。 */
  listDeepItems({ kind = '', convId = '', branchId = '', origin = '', limit = 50, includeSuperseded = false } = {}) {
    const n = Math.max(1, Math.min(1000, Number(limit) || 50));
    const w = [];
    const p = [];
    if (kind) { w.push('kind=?'); p.push(String(kind)); }
    if (convId) { w.push('conv_id=?'); p.push(String(convId)); }
    if (branchId) { w.push('branch_id=?'); p.push(String(branchId)); }
    if (origin) { w.push('origin=?'); p.push(String(origin)); }
    if (!includeSuperseded) w.push("superseded_by=''");
    const sql = `SELECT * FROM deep_item${w.length ? ' WHERE ' + w.join(' AND ') : ''}`
      + ' ORDER BY pinned DESC, hit_count DESC, created_at DESC, id DESC LIMIT ?';
    return this.db.prepare(sql).all(...p, n);
  }

  deepItemById(id) {
    return this.db.prepare('SELECT * FROM deep_item WHERE id=?').get(String(id));
  }

  /** 取代:**只追不替** —— 旧的标上 `superseded_by`,**不删**(复盘时要能看见"当初是怎么定的")。 */
  supersedeDeepItem(oldId, newId) {
    const o = this.deepItemById(oldId);
    const nw = this.deepItemById(newId);
    if (!o || !nw) return { ok: false, reason: 'not-found' };
    this.db.prepare('UPDATE deep_item SET superseded_by=?, updated_at=? WHERE id=?')
      .run(String(newId), utcIso(), String(oldId));
    return { ok: true, id: String(oldId), by: String(newId) };
  }

  /** **作废**一条结论(2026-10-15,用户拍板「允许作废一条结论」)。
   *  与 supersede 的分工:取代 = "有一条新的接着";作废 = "这条不成立了、没有接替者"。
   *  实现**不删行**(老规矩「只追不替」):只把 `superseded_by` 标成哨兵 `retracted`。
   *  WHY 落 kv:`deep.retract:<id>` = `{reason, by, at}` —— 过一阵要回答"当初为什么不要它"时,
   *  答案必须在库里,而不在某次已经折叠掉的会话里。
   *  ⚠️ 已被取代/已作废的条目**再作废一次会被拒**(`already-retired`)——
   *  否则后一次的 reason 会把前一次的盖掉,留痕就变成"最后一次说的算"。 */
  retractDeepItem(id, { reason = '', by = 'user' } = {}) {
    const row = this.deepItemById(id);
    if (!row) return { ok: false, reason: 'not-found' };
    const prev = String(row.superseded_by || '');
    if (prev !== '') return { ok: false, reason: 'already-retired', superseded_by: prev };
    this.db.prepare('UPDATE deep_item SET superseded_by=?, updated_at=? WHERE id=?')
      .run(DEEP_RETRACTED, utcIso(), String(id));
    const receipt = { ok: true, id: String(id), superseded_by: DEEP_RETRACTED, reason: String(reason) };
    try {
      const key = 'deep.retract:' + String(id);
      const trace = JSON.stringify({ reason: String(reason), by: String(by), at: utcIso() });
      this.kvSet(key, trace);
      if (this.kvGet(key) !== trace) return { ...receipt, traceSaved: false, traceError: 'trace-not-persisted' };
    } catch (error) {
      // 条目已作废，不能把留痕失败报成作废失败，也不可暗示理由已保存。
      return { ...receipt, traceSaved: false, traceError: String(error?.message || error) };
    }
    return { ...receipt, traceSaved: true };
  }

  /** 加固 +1。⚠️ **只该由"真被采用"调用** —— 注入不算(见列注释:注入就加分会形成自我强化回路)。
   *  采用信号的首选 = `recall` 取过它指向的原文(那条路已在投递留痕面内)。 */
  bumpDeepHit(id) {
    const r = this.db.prepare('UPDATE deep_item SET hit_count=hit_count+1, updated_at=? WHERE id=?')
      .run(utcIso(), String(id));
    return { ok: r.changes > 0 };
  }

  setDeepPinned(id, pinned = true) {
    if (typeof id !== 'string' || !/^di:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) return { ok: false, reason: 'invalid-id' };
    if (typeof pinned !== 'boolean') return { ok: false, reason: 'invalid-pin' };
    const r = this.db.prepare('UPDATE deep_item SET pinned=?, updated_at=? WHERE id=?')
      .run(pinned ? 1 : 0, utcIso(), String(id));
    return r.changes ? { ok: true, id, pinned: pinned ? 1 : 0 } : { ok: false, reason: 'not-found' };
  }

  // 全库在役缺区间清单，不按面板列表上限截断，只返回展示所需的前 40 字。
  deepMissingSeqItems() {
    return this.db.prepare("SELECT id, substr(text,1,40) AS preview FROM deep_item WHERE superseded_by='' AND seq_from=0 AND seq_to=0 ORDER BY id").all();
  }

  deepPanelItems(rows) {
    const missingSeq = this.deepMissingSeqItems();
    const missingIds = new Set(missingSeq.map((r) => r.id));
    const items = rows.map((r) => ({ ...this.deepItemView(r), needsSeq: missingIds.has(r.id) }));
    return { items, missingSeq };
  }

  deepItemCount() {
    return Number(this.db.prepare('SELECT COUNT(*) AS n FROM deep_item').get()?.n) || 0;
  }

  /** 已退役(被取代或已作废)的条数 —— 与 deepItemCount 分开报:
   *  "库里 411 条"和"现在还会被挑的是 408 条"是两件事,混着说会让人以为退役的还在参与。 */
  deepRetiredCount() {
    return Number(this.db.prepare("SELECT COUNT(*) AS n FROM deep_item WHERE superseded_by<>''").get()?.n) || 0;
  }

  /** 按 `origin` 数**在役**条数(1.8.0 · M4 自述锚的额度判据用)。
   *  · `convId` 为空 ⇒ 全库 —— 就是「全局 ≤200」那一档;
   *  · 给了 `convId` ⇒ 只数该会话 —— 就是「每会话 ≤3」那一档(`conv_id` 已有索引 `deep_item_conv`)。
   *  口径:`superseded_by<>''`(被取代 / 已作废)的**不计入额度** —— 退役的行不再是锚,
   *  腾出来的位应当能再用(否则作废只是让人看见"没位了")。
   *  ⚠️ 只读、不改任何语义位:写额度判在工具层,不在 `addDeepItem`(后者是通用写口,
   *     将来自动提炼器不该被锚的额度连带限流)。 */
  deepItemCountByOrigin(origin = '', { convId = '' } = {}) {
    const o = String(origin || '');
    if (!o) return 0;
    const cv = String(convId || '');
    const sql = cv
      ? "SELECT COUNT(*) AS n FROM deep_item WHERE origin=? AND conv_id=? AND superseded_by=''"
      : "SELECT COUNT(*) AS n FROM deep_item WHERE origin=? AND superseded_by=''";
    const row = cv ? this.db.prepare(sql).get(o, cv) : this.db.prepare(sql).get(o);
    return Number(row?.n) || 0;
  }

  /** 条目行 → **对外视图**(面板、工具、HTTP 三面共用一份)。
   *  WHY 落在这里:api.js 的 `/deep/items` 与 tools.js 的 `list` 报的是**同一种东西**,
   *  各写一份映射必然漂(本仓反复吃过这个亏)⇒ 单一来源钉在库这一层,两个面都调它。
   *  故意**不**放 `db` 内部行:`superseded_by` 这种内部列也照发(面板要能看出"它退役了"),
   *  但字段名统一成稳定的一套,免得前端跟着列名漂。 */
  deepItemView(r) {
    const row = r || {};
    return {
      id: String(row.id ?? ''), kind: String(row.kind ?? ''), text: String(row.text ?? ''),
      durability: String(row.durability ?? ''),
      hit_count: Number(row.hit_count) || 0, pinned: Number(row.pinned) || 0,
      conv_id: String(row.conv_id ?? ''), src: String(row.src ?? ''), at: String(row.at ?? ''),
      superseded_by: String(row.superseded_by ?? ''), branch_id: String(row.branch_id ?? ''),
      created_at: String(row.created_at ?? ''),
    };
  }

  // ---- raw turns (DSH incremental capture, passive) ----
  /** 追加一条原文轮次(幂等:(session_id,seq) 冲突时更新正文)。
   *  v14:`source` 记**这条原文属于哪个来源**(取值口径见 RAW_SOURCE_DSH 段)。缺省 null ⇒ 按 id
   *  形状推导(rawSourceOf)—— 与读者对空 source 的回落判据**同解**,故老调用点一个字不改也写不错;
   *  但**知道来源的调用方应当显式给**(lifecycle 给 'dsh'、导入给 'import'):那才是这一列的意义。 */
  appendRawTurn(sessionId, { seq, role, ts, model, text, source = null }) {
    if (!sessionId || typeof text !== 'string' || !text) return;
    const src = normalizeRawSource(source) || rawSourceOf(sessionId);
    this.db.prepare(
      `INSERT INTO dsh_turns_raw (session_id, seq, role, ts, model, text, source)
       VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(session_id, seq) DO UPDATE SET text=excluded.text,
         source=COALESCE(dsh_turns_raw.source, excluded.source)`,
      // 冲突分支的来源取 COALESCE(首写为准):同一轮被重扫/重导时**不把已记录的来源降级成推断值**
      // (例如一行已被显式记成某个外来来源,重扫不该把它改回 'dsh');而 NULL 的存量行会被填上。
      // 写侧归一(修 A):一律存 ISO;数字/浮点串(如 "1789006881011.0")也归一后再落库。
    ).run(String(sessionId), Number(seq), String(role ?? '?'), toIso(ts), model || null, text, src || null);
    this.db.prepare(
      'INSERT INTO session_meta(session_id, raw_seq) VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET raw_seq=MAX(session_meta.raw_seq, excluded.raw_seq)',
    ).run(String(sessionId), Number(seq));
    // 会话复活(2026-09-16):归档过的会话一旦有新轮次 → 清归档标记,概述器会按水位重建它的概述。
    this.db.prepare('UPDATE session_meta SET archived=0 WHERE session_id=? AND archived=1').run(String(sessionId));
  }

  /** 存量行来源回填(v14,**可选**动作,2026-10-01)。**只有显式调用才会跑** —— 构造器与概述器
   *  都不会自己碰它:这是唯一会**写历史行**的动作,偷偷跑等于让这一列的可信度打折(读者会以为
   *  每行的来源都是写入当时记下来的)。规则(顺序不可调):
   *    ① 只填 `source IS NULL` 或空串的行 —— **已有的非空来源绝不覆盖**(记录优先于推断);
   *    ② 值按 session_id 推导(rawSourceOf:裸 id ⇒ 'dsh';`<ns>:<id>` ⇒ 'ns');
   *    ③ 幂等(第二遍 filled=0);④ 汇报条数(filled / 按来源分组 / 推不出来的 unresolved)。
   *  ⚠️ 回填只给**已经存在的行**加一个字段,**不改变任何裁决** —— 推导口径与读者的空 source 回落
   *  判据同解(裸 id ⇒ dsh、带前缀 ⇒ 排除),迁移前后同一份库的概述集逐字相同。
   *  ⚠️ 代价(明说):历史行的 source 是**事后推断**的,不是当场记的 —— 若某个老来源的 id 恰好是裸
   *  形状(不带冒号),回填会把它**固化成 'dsh'**,此后再也分不出来。故本动作须由人显式触发。
   *  @returns {{ok:boolean,filled:number,scanned:number,bySource:Object,unresolved:number}} */
  backfillRawSource() {
    const out = { ok: true, filled: 0, scanned: 0, bySource: {}, unresolved: 0 };
    try {
      const rows = this.db.prepare(
        "SELECT session_id, COUNT(*) AS n FROM dsh_turns_raw WHERE source IS NULL OR TRIM(source)='' GROUP BY session_id",
      ).all();
      const upd = this.db.prepare(
        "UPDATE dsh_turns_raw SET source=? WHERE session_id=? AND (source IS NULL OR TRIM(source)='')",
      );
      this.db.exec('BEGIN');
      for (const r of rows) {
        const sid = String(r?.session_id ?? '');
        const n = Number(r?.n) || 0;
        out.scanned += n;
        const src = rawSourceOf(sid);            // 裸 id ⇒ 'dsh';'<ns>:<id>' ⇒ 'ns'
        if (!src) { out.unresolved += n; continue; } // id 以冒号开头(推不出来源名)⇒ 留 NULL,交给读者回落/告警
        const res = upd.run(src, sid);
        const filled = Number(res?.changes || 0);
        out.filled += filled;
        out.bySource[src] = (out.bySource[src] || 0) + filled;
      }
      this.db.exec('COMMIT');
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
      return { ...out, ok: false, message: String(e?.message ?? e).slice(0, 160) };
    }
    return out;
  }

  /** 来源分布(只读;给报告/诊断用):`{[source]: 行数}`,NULL 记作 '(null)'。 */
  rawSourceCounts() {
    const rows = this.db.prepare(
      "SELECT COALESCE(NULLIF(TRIM(source),''),'(null)') AS s, COUNT(*) AS n FROM dsh_turns_raw GROUP BY s ORDER BY n DESC",
    ).all();
    return Object.fromEntries(rows.map((r) => [String(r.s), Number(r.n)]));
  }

  rawTurnCount(sessionId) {
    const r = this.db.prepare('SELECT COUNT(*) AS n FROM dsh_turns_raw WHERE session_id=?').get(String(sessionId));
    return r ? Number(r.n) : 0;
  }

  rawSessionCount() {
    const r = this.db.prepare('SELECT COUNT(DISTINCT session_id) AS n FROM dsh_turns_raw').get();
    return r ? Number(r.n) : 0;
  }

  // ---- session meta ----
  sessionMeta(sessionId) {
    const r = this.db.prepare('SELECT * FROM session_meta WHERE session_id=?').get(String(sessionId));
    return r || { session_id: String(sessionId), mode: null, archived: 0, raw_seq: 0 };
  }

  /** 会话起始时刻(UTC ISO;1.8.0 T②)。没有记录 / 库缺列 ⇒ `null` —— 读侧(clock.js)据此
   *  降级为"只出 `[现在]`",故这里**吞异常返回 null**,不把"时间感知少一段"升级成注入失败。 */
  sessionStartedAt(sessionId) {
    try {
      const r = this.db.prepare('SELECT started_at FROM session_meta WHERE session_id=?').get(String(sessionId));
      const v = r && r.started_at ? String(r.started_at) : '';
      return v || null;
    } catch {
      return null;
    }
  }

  /** 写入会话起始时刻(T② 会话起始写点;由 `lifecycle.js` 的 session-start 首次见到会话时调用)。
   *  **幂等且首见为准**:`started_at` 已非空 ⇒ 一个字节都不改 —— resume / clear / compact 与
   *  双事件重入都不会把"本场开始"改成今天(否则 `[本场]` 永远只说「不足 1 天」)。
   *  与迁移回填的关系:回填只补 `WHERE started_at IS NULL`,本方法也只补空值,两者同向。
   *  MF-4:本方法是**真实首见** ⇒ 同时记 `started_at_src='seen'`(回填写的是 `'backfill'`),
   *  两者在数据层可区分。已有值时 src 一个字节都不改(与 started_at 同向的幂等)。
   *  @param {string} sessionId
   *  @param {string|number|Date|null} at 缺省 = 现在;不可解析时也按现在(宁可粗略,不可缺失)
   *  @returns {string|null} 库里实际的 `started_at`;写不进去 ⇒ `null`(调用方不必 try) */
  markSessionStarted(sessionId, at = null) {
    const sid = sessionId === undefined || sessionId === null ? '' : String(sessionId);
    if (!sid) return null;
    const v = toIso(at) || utcIso();
    try {
      this.db.prepare(`INSERT INTO session_meta(session_id, started_at, started_at_src) VALUES(?,?, 'seen')
        ON CONFLICT(session_id) DO UPDATE SET
          started_at=COALESCE(NULLIF(session_meta.started_at,''), excluded.started_at),
          started_at_src=CASE WHEN NULLIF(session_meta.started_at,'') IS NULL
                              THEN excluded.started_at_src ELSE session_meta.started_at_src END`)
        .run(sid, v);
    } catch (e) {
      console.warn('[dsh-ling] started_at 写入失败(本场跨度降级为只出 [现在]):', String(e?.message ?? e).slice(0, 200));
      return null;
    }
    return this.sessionStartedAt(sid);
  }

  setSessionMode(sessionId, mode) {
    const sid = String(sessionId);
    const next = mode === undefined ? null : mode;
    // ── P4B MF2(2026-11-11):词表把 `mode.changed` 定义成「某会话**挡位变了**」,所以
    // 必须先读旧值、只在 `prev !== next` 时发。`lifecycle.js:119` 在**每次** session-start
    // (含 resume / clear / compact)都无条件调本方法,而那个 mode 往往就是库里已有的值 ——
    // 旧写法让每次会话启动都产生一条假变更,还叠加把 pending 永久顶住(MF1 的原症状)。
    const prev = this.sessionMeta(sid)?.mode ?? null;
    this.db.prepare(
      `INSERT INTO session_meta(session_id, mode, mode_updated_at) VALUES(?,?,?)
       ON CONFLICT(session_id) DO UPDATE SET mode=excluded.mode, mode_updated_at=excluded.mode_updated_at`,
    ).run(sid, next, utcIso());
    // 空串/undefined 与 null 视为同一档"没有挡位",免得 undefined→null 这种无意义写入也报变更
    if (String(prev ?? '') !== String(next ?? '')) {
      emitChange({ code: 'mode.changed', scope: { sessionId: sid } }); // P4:挡位真的变了
    }
  }

  /** 清空会话模式(空会话回到"跟随当前默认"的语义;修法 A)。 */
  clearSessionMode(sessionId) {
    const sid = String(sessionId);
    const prev = this.sessionMeta(sid)?.mode ?? null;
    const r = this.db.prepare('UPDATE session_meta SET mode=NULL, mode_updated_at=? WHERE session_id=?')
      .run(utcIso(), sid);
    // P4B MF2:`changes===0`(没有这一行)不发;`prev===null`(本来就是 NULL)也不发 ——
    // `lifecycle.js:110` 对空会话每次启动都调它,旧写法每条都是一次假变更。
    if (prev !== null && Number(r?.changes || 0) > 0) {
      emitChange({ code: 'mode.changed', scope: { sessionId: sid } }); // P4:挡位被清(回默认)
    }
  }

  /** 该会话是否已有真人轮次(空壳/空会话判定)。 */
  hasUserTurns(sessionId) {
    const r = this.db.prepare("SELECT COUNT(*) n FROM dsh_turns_raw WHERE session_id=? AND role='user'").get(String(sessionId));
    return Number(r?.n || 0) > 0;
  }

  /** 最近一次"用户说话"的时间(ISO;供时间锚使用)。
   *  修 A:库里混着 ISO 与遗留数字串(`"1789006881011.0"`),文本排序不可靠 ——
   *  ISO 形态取 SQL 最大值,数字形态逐个归一后比大小,两边取较新者。 */
  lastUserTurnAt() {
    const isoRow = this.db.prepare(
      "SELECT ts FROM dsh_turns_raw WHERE role='user' AND ts LIKE '____-__-__%' ORDER BY ts DESC LIMIT 1",
    ).get();
    let bestMs = isoRow ? toEpochMs(isoRow.ts) : null;
    let bestIso = isoRow ? toIso(isoRow.ts) : null;
    const others = this.db.prepare(
      "SELECT ts FROM dsh_turns_raw WHERE role='user' AND ts IS NOT NULL AND ts<>'' AND ts NOT LIKE '____-__-__%'",
    ).all();
    for (const r of others) {
      const ms = toEpochMs(r.ts);
      if (ms === null) continue;
      if (bestMs === null || ms > bestMs) {
        bestMs = ms;
        bestIso = new Date(ms).toISOString();
      }
    }
    return bestIso;
  }

  markArchived(sessionId) {
    this.db.prepare(
      'INSERT INTO session_meta(session_id, archived) VALUES(?,1) ON CONFLICT(session_id) DO UPDATE SET archived=1',
    ).run(String(sessionId));
  }

  // ---- feedback queue(成长回路) ----
  addFeedback(row, { status, createdAt } = {}) {
    this.db.prepare(
      `INSERT INTO feedback_queue(created_at, session_id, message_id, rating, note, status)
       VALUES (?,?,?,?,?,?)`,
    ).run(createdAt ?? (row.created_at || utcIso()), String(row.session_id ?? ''), String(row.message_id ?? ''), String(row.rating ?? 'negative'), String(row.note ?? ''),
      ['applied', 'dismissed'].includes(status) ? status : 'new');
  }

  listFeedback({ status } = {}) {
    const rows = status
      ? this.db.prepare('SELECT * FROM feedback_queue WHERE status=? ORDER BY id DESC').all(status)
      : this.db.prepare('SELECT * FROM feedback_queue ORDER BY id DESC').all();
    return rows.map((r) => ({
      id: r.id, created_at: r.created_at, session_id: r.session_id, message_id: r.message_id,
      rating: r.rating, note: r.note, status: r.status,
    }));
  }

  getFeedback(id) {
    const r = this.db.prepare('SELECT * FROM feedback_queue WHERE id=?').get(Number(id));
    return r ? {
      id: r.id, created_at: r.created_at, session_id: r.session_id, message_id: r.message_id,
      rating: r.rating, note: r.note, status: r.status,
    } : null;
  }

  setFeedbackStatus(id, status) {
    this.db.prepare('UPDATE feedback_queue SET status=? WHERE id=?').run(String(status), Number(id));
  }

  countFeedback(status) {
    const r = this.db.prepare('SELECT COUNT(*) n FROM feedback_queue WHERE status=?').get(String(status));
    return r ? Number(r.n) : 0;
  }

  // ---- persona suggestions(语料提炼建议) ----
  addPersonaSuggestion({ kind, value, note, evidence }, { status, createdAt } = {}) {
    this.db.prepare(
      `INSERT INTO persona_suggestions(created_at, kind, value, note, evidence, status)
       VALUES (?,?,?,?,?,?)`,
    ).run(createdAt ?? utcIso(), String(kind), String(value ?? ''), String(note ?? ''), JSON.stringify(evidence ?? {}),
      ['adopted', 'dismissed'].includes(status) ? status : 'new');
  }

  hasPersonaSuggestion(kind, value) {
    const r = this.db.prepare('SELECT id FROM persona_suggestions WHERE kind=? AND value=?').get(String(kind), String(value));
    return !!r;
  }

  listPersonaSuggestions({ status } = {}) {
    const rows = status
      ? this.db.prepare('SELECT * FROM persona_suggestions WHERE status=? ORDER BY id DESC').all(String(status))
      : this.db.prepare('SELECT * FROM persona_suggestions ORDER BY id DESC').all();
    return rows.map(mapSuggestion);
  }

  getPersonaSuggestion(id) {
    const r = this.db.prepare('SELECT * FROM persona_suggestions WHERE id=?').get(Number(id));
    return r ? mapSuggestion(r) : null;
  }

  setPersonaSuggestionStatus(id, status) {
    this.db.prepare('UPDATE persona_suggestions SET status=? WHERE id=?').run(String(status), Number(id));
  }

  countPersonaSuggestion(status) {
    const r = this.db.prepare('SELECT COUNT(*) n FROM persona_suggestions WHERE status=?').get(String(status));
    return r ? Number(r.n) : 0;
  }

  // ---- export / import (DESIGN §8;v2 范围:概述/队列/建议/深快照;人格由 API 层附载) ----
  kvList(prefix) {
    return this.db.prepare("SELECT key, value FROM kv WHERE key LIKE ? ORDER BY key").all(prefix + '%');
  }

  kvDel(key) {
    this.db.prepare('DELETE FROM kv WHERE key=?').run(String(key));
  }

  /** 整包导出(DESIGN §8;v2 五段**冻结** + v3 新段**只增**)。
   *
   *  口径(1.9 · PLAN-1.9 §1.2 / §2.3 / §2.4):
   *   · **恒导 12 张**:`overviews`/`feedbackQueue`/`suggestions`/`deep` 四段是 v2 原样(语义冻结);
   *     其余 8 张走**新顶层键**(`deepItems`/`sessions`/`branches`/`veinLinks`/`convBranches`/
   *     `conflicts`/`branchLogs`/`veinSuggestions`),`kv` 的人格历史前缀走新段 `kvExtra`。
   *   · **条件导 3 张**:`dsh_turns_raw`(`rawTurns`,`includeRaw=1`)、`tree_snapshot`(`snapshots`,
   *     `includeSnapshots=1`)、`forgotten`(`forgotten`,`includeForgotten=1`)。
   *     开关与段的存在性**双向一致**,`manifest.include*` 同步记录(测试按"两者相乘"断言,
   *     防止只改一处 ⇒ raw 泄漏)。
   *   · **不导 1 张**:`inject_log` —— 本机行为仪表("只写不读",见上表 DDL 注释),跨机恢复无消费方,
   *     导它只会让包体按会话数线性膨胀。它**只在 manifest 里**以 `mode:'never'` + `reason` 登记;
   *     不登记的话,"故意不导"和"漏导"在包外完全同形。
   *   · **不截断任何字段**(PLAN §1.5):体量控制只走"按段开关 + `manifest.bytes` 自报",
   *     截字段 = 静默数据丢失,回执无法自证。
   *   · **旧字段一个不动**:`format`/`schemaVersion`/`exportScope`/`exportedAt`/`sourceFingerprint`/
   *     `origin`/`overviews`/`feedbackQueue`/`suggestions`/`deep` 的键名、取值口径与相对顺序
   *     与 v2 逐字一致;`rawTurns` 仍只在 `includeRaw=1` 时出现、且仍在**旧位置**(紧跟 `deep`)。
   *     新键一律排在旧键之后 ⇒ 旧版本导入新包 = 只读它认识的 5 段,新段被忽略(PLAN §2.2 规则 3)。
   *   · **`deep_item` 禁止复用 `listDeepItems`**:它默认 `limit=50` 且排除 `superseded_by!=''`,
   *     会把被取代/作废的留痕静默丢出包(不可恢复)⇒ 这里用独立 `SELECT *`(PLAN §9.2 差异 1)。
   */
  exportBundle({ includeRaw = false, includeSnapshots = false, includeForgotten = false } = {}) {
    // 开关一律按**真值**判(与 v2 的 `if (includeRaw)` 逐字同解):传 1/'1'/true 都算开,
    // 只有真值才落段 —— 这样既不改旧调用点语义,也不会把 `includeRaw=0` 误当开。
    const wantRaw = Boolean(includeRaw);
    const wantSnapshots = Boolean(includeSnapshots);
    const wantForgotten = Boolean(includeForgotten);
    const exportedAt = utcIso();
    const overviews = this.db.prepare('SELECT * FROM conv_overview ORDER BY source, conv_id').all().map(mapRow);
    const deep = this.kvList('deep').map((r) => ({ key: r.key, value: r.value }));
    // 恒导新段:按主键/自然键排序 ⇒ 同一库两次导出逐字节稳定(`contentHash`/`packageId` 才有意义)。
    const deepItems = this.db.prepare('SELECT * FROM deep_item ORDER BY id').all();
    const sessions = this.db.prepare('SELECT * FROM session_meta ORDER BY session_id').all();
    const branches = this.db.prepare('SELECT * FROM branch ORDER BY id').all();
    const veinLinks = this.db.prepare('SELECT * FROM vein_link ORDER BY from_branch, to_branch').all();
    const convBranches = this.db.prepare('SELECT * FROM conv_branch ORDER BY source, conv_id').all();
    const conflicts = this.db.prepare(
      `SELECT created_at, a_source, a_conv_id, b_source, b_conv_id, kind, detected_by, score,
              reason, status, winner_side, resolved_at
         FROM memory_conflict ORDER BY a_source, a_conv_id, b_source, b_conv_id`,
    ).all();
    const branchLogs = this.db.prepare(
      'SELECT at, branch_id, action, before_val, after_val, note, actor FROM branch_log ORDER BY id',
    ).all();
    const veinSuggestions = this.db.prepare(
      `SELECT at, vein_id, text, sources, model, status, note, resolved_at
         FROM vein_suggestions ORDER BY id`,
    ).all();
    // `kv` 第二段 = **白名单前缀**(PLAN §1.3 备注 D):只取人格历史 `persona.hist.` / `persona.log.`
    // (恢复价值最高,api.js 的人格读写落在这些键上)。**明确不导**:`veto.*`(本机权限面 + 敏感)、
    // `dbg.*`/`inject.*`/`lifecycle.wired`/`api.registered`/`tools.*`(本机注册与调试状态)、
    // `schema_version`(导了会造成版本假象 —— 目标库的 schema 由它自己的 DDL 决定)。
    // ⚠️ deep 段**不扩**:仍是 `key LIKE 'deep%'`(变异点②:扩成全 kv ⇒ 范围断言红)。
    const kvExtra = this.db.prepare(
      "SELECT key, value FROM kv WHERE key LIKE 'persona.hist.%' OR key LIKE 'persona.log.%' ORDER BY key",
    ).all().map((r) => ({ key: r.key, value: redactPersonaSecret(r.value) }));
    // 条件段(先读进来,再按 PLAN §2.3 的键序落到包尾)。
    const rawTurns = wantRaw
      ? this.db.prepare('SELECT * FROM dsh_turns_raw ORDER BY session_id, seq').all()
      : null;
    const snapshots = wantSnapshots
      ? this.db.prepare('SELECT at, name, note, data, kind FROM tree_snapshot ORDER BY id').all()
      : null;
    const forgottenRows = wantForgotten
      ? this.db.prepare('SELECT source, conv_id, at, reason, archive_path, actor FROM forgotten ORDER BY source, conv_id').all()
      : null;

    const body = {
      format: 'dsh-ling-memory',
      schemaVersion: SCHEMA_VERSION,
      exportScope: 2,
      exportedAt,
      sourceFingerprint: sha256Text(JSON.stringify(overviews)),
      origin: 'local-default',
      overviews,
      feedbackQueue: this.listFeedback().map((it) => ({
        created_at: it.created_at, session_id: it.session_id, message_id: it.message_id,
        rating: it.rating, note: it.note, status: it.status,
      })),
      suggestions: this.listPersonaSuggestions().map((it) => ({
        kind: it.kind, value: it.value, note: it.note, evidence: it.evidence, status: it.status, created_at: it.created_at,
      })),
      deep,
    };
    // 旧键 rawTurns 保持在 v2 的**原位置**(紧跟 deep),再追加 v3 新键。
    if (wantRaw) body.rawTurns = rawTurns;
    body.manifest = {
      bundleVersion: 3,
      scope: 3,
      minReader: 2, // 低于此版本的读者应拒绝;本版只记录不强制(拒绝会让人永远导不回来)
      tables: exportManifestTables(),
      includeRaw: wantRaw,
      includeSnapshots: wantSnapshots,
      includeForgotten: wantForgotten,
      bytes: 0, // 整包 JSON(UTF-8)字节数 —— 体量自报,代替"截断"
      contentHash: '', // 全段规范化 JSON 的 sha256 前 16(旧 sourceFingerprint 语义不动)
    };
    body.identity_scope = exportIdentityScope({ exportedAt, overviews, deepItems });
    body.deepItems = deepItems;
    body.sessions = sessions;
    body.branches = branches;
    body.veinLinks = veinLinks;
    body.convBranches = convBranches;
    body.conflicts = conflicts;
    body.branchLogs = branchLogs;
    body.veinSuggestions = veinSuggestions;
    body.kvExtra = kvExtra;
    if (wantSnapshots) body.snapshots = snapshots;
    if (wantForgotten) body.forgotten = forgottenRows;

    // contentHash:只算"数据段"(不含 manifest/identity_scope 自身,否则成了自指哈希)。
    const hashed = {
      overviews,
      feedbackQueue: body.feedbackQueue,
      suggestions: body.suggestions,
      deep,
      deepItems,
      sessions,
      branches,
      veinLinks,
      convBranches,
      conflicts,
      branchLogs,
      veinSuggestions,
      kvExtra,
    };
    if (wantRaw) hashed.rawTurns = rawTurns;
    if (wantSnapshots) hashed.snapshots = snapshots;
    if (wantForgotten) hashed.forgotten = forgottenRows;
    body.manifest.contentHash = sha256Text(JSON.stringify(hashed)).slice(0, 16);
    // bytes:整包序列化后的 UTF-8 字节数。它**包含 bytes 字段自身** ⇒ 数字位数会变,
    // 故迭代到不动点(最多 6 轮;实际 2–3 轮收敛)。收敛值就是"包落盘的真实字节数"。
    let json = JSON.stringify(body);
    for (let i = 0; i < 6; i += 1) {
      const n = Buffer.byteLength(json, 'utf8');
      if (body.manifest.bytes === n) break;
      body.manifest.bytes = n;
      json = JSON.stringify(body);
    }
    return body;
  }

  /** 合并(DESIGN §8 v2):概述幂等;队列/建议按内容去重追加;deep 仅在目标存在对应概述时恢复。
   *
   *  **1.7.1(审计 C1):整包原子化** —— 以前没有事务,包处理到一半抛异常(尤其 `overwrite=true`
   *  的覆盖路径)会留下"一部分已覆盖、一部分没覆盖"的半截库,而回执只报 `errors=1`。
   *  用 `SAVEPOINT` 而不是 `BEGIN`:外层若已有事务仍可嵌套(`BEGIN` 会抛 "cannot start a transaction")。
   *  口径:**逃出方法的异常** ⇒ 整包回滚(回执全 0 + `errors=1`,不谎报行数);
   *  **单行错误**仍按旧语义只计数不回滚 —— 那是刻意保留的"坏一行不毁整包"。
   *
   *  **1.9(M6b · 导入归属)只增不改的三块回执**(PLAN-1.9 §3.2 / §1.2):
   *   · `report.identity`  = 这一包是谁的(五档 → 三档),**旧包缺失时明说"归属未知,按本机处理"** ——
   *     静默当本机是本任务①号变异点,所以 `message` 是**固定串**且必非空;
   *   · `report.v3.warnings` = 机器短码(如 `user-origin-protected`);
   *   · `report.v3.perTable.<表>` = **字段级**回执(added/skipped/overwritten/…),不再只回总数。
   *  既有 10 个计数(`added`/`skipped`/…)的语义**一个字没改**:`added` 仍只算 `overviews` 段。
   *
   *  `applyForgotten`(1.9 · PLAN §1.3 备注 E):`forgotten` 段**默认只计数不落库** ——
   *  跨机导入"别人的遗忘"会让自己停止注入那些会话,属记忆归属污染同族;要生效须显式
   *  `POST /import?applyForgotten=1`。回执里 `applyBlocked` + `warnings` 必须说明。 */
  importBundle(bundle, { overwrite = false, applyForgotten = false } = {}) {
    const sp = 'sp_import_' + Math.random().toString(36).slice(2, 10);
    // 归属先判:**回执里必须永远有一句"这包是谁的"**,异常路径也不许少(只增不减)。
    const identity = detectImportIdentity(bundle);
    try {
      // delta 复审:SAVEPOINT 本身也可能失败(库不可事务/被占用),必须在 try 内,
      //   否则它会作为未归类的异常逃出方法,违背"回执永远是一张表"的契约。
      this.db.exec('SAVEPOINT ' + sp);
      const report = this._importBundleRows(bundle, { overwrite, applyForgotten, identity });
      this.db.exec('RELEASE ' + sp);
      return report;
    } catch {
      try { this.db.exec('ROLLBACK TO ' + sp); this.db.exec('RELEASE ' + sp); } catch { /* noop */ }
      return {
        added: 0, skipped: 0, overwritten: 0, queueAdded: 0, queueSkipped: 0, suggAdded: 0, suggSkipped: 0, deepRestored: 0, deepSkipped: 0, errors: 1,
        identity: { ...identity, rows: {} },
        v3: { readerVersion: 3, bundleVersion: null, warnings: ['import-rolled-back'], perTable: emptyImportPerTable() },
      };
    }
  }

  /** `importBundle` 的行循环(无事务;只许 `importBundle` 调)。 */
  _importBundleRows(bundle, { overwrite = false, applyForgotten = false, identity = null } = {}) {
    const report = { added: 0, skipped: 0, overwritten: 0, queueAdded: 0, queueSkipped: 0, suggAdded: 0, suggSkipped: 0, deepRestored: 0, deepSkipped: 0, errors: 0 };
    const idt = identity || detectImportIdentity(bundle);
    // **只有"确认是本机"才不设护栏**;未知(旧包)与外来都按"不许越权覆盖 origin='user'"处理
    // (未知 ≠ 本机:那是本任务①号变异点要堵的静默假定)。
    const sameHost = idt.detected === 'same-host';
    report.identity = { ...idt, rows: {} };
    report.v3 = { readerVersion: 3, bundleVersion: null, warnings: [], perTable: emptyImportPerTable() };
    const pt = (name) => report.v3.perTable[name];
    const warn = (code) => { if (!report.v3.warnings.includes(code)) report.v3.warnings.push(code); };
    const segOf = (key) => (Array.isArray(bundle && bundle[key]) ? bundle[key] : []);
    const markSeg = (name, present) => { pt(name).missingSegment = !present; };
    const originsOf = (table) => {
      const out = {};
      for (const r of this.db.prepare(`SELECT origin, COUNT(*) AS n FROM ${table} GROUP BY origin`).all()) {
        out[String(r.origin ?? '')] = Number(r.n) || 0;
      }
      return out;
    };

    if (!bundle || typeof bundle !== 'object' || bundle.format !== 'dsh-ling-memory') {
      report.errors = 1;
      warn('bad-format');
      report.identity.rows = { conv_overview: originsOf('conv_overview'), deep_item: originsOf('deep_item') };
      return report;
    }
    const bv = Number(bundle.manifest && bundle.manifest.bundleVersion);
    report.v3.bundleVersion = Number.isFinite(bv) && bv > 0 ? bv : null;
    // fail-open(PLAN §2.4):包比读者新 ⇒ **警告不拒绝**。拒绝会让人永远导不回来,
    // 记忆工具的失败方向只能是"尽量救回来"。
    if (report.v3.bundleVersion && report.v3.bundleVersion > 3) warn('bundle-newer-than-reader');
    // MF-2(兼容硬规则:已有顶层键的语义永不改):`rawTurns` **不是 v3 新键**,是 v2 就写出的旧键。
    // 旧读者(v2 导入侧)对它零分支;v3 若无条件落库 ⇒ 同一份 `includeRaw:true` 的 v2 包,
    // 在 v3 上会多出 N 行 `dsh_turns_raw` = 改了既有键的读取语义。
    // 故用 PLAN 自己造好的门:只有 `manifest.bundleVersion >= 3` 的包才认这一段。
    const isV3Bundle = Number.isFinite(bv) && bv >= 3;

    // ── 判重命中后**逐列比对**导出列(MF-4):差异列名进回执,不许静默丢 ──────────────
    // 判重键只覆盖一部分列(deep_item 四元组 / vein_suggestions 三列),命中后若直接 `skip`,
    // 其余导出列的差异就**永久静默丢失**(最刺眼的是 `superseded_by`:PLAN 自己写"丢了不可恢复")。
    // 口径:① 命中判重键 ⇒ 逐个导出列比;有差异 ⇒ `columnDiffs+1` 且 `diffColumns` 列出列名;
    //      ② 无自然键的三张表(branch_log / vein_suggestions / tree_snapshot)判重键本身升级成
    //         **导出列全等**,差异行照样落库(不再"以键为准"吞字段)。
    const NUMERIC_COLS = new Set(['seq_from', 'seq_to', 'hit_count', 'pinned', 'archived', 'raw_seq',
      'fork_seq', 'score', 'weight_scale', 'bytes', 'exported']);
    const normCol = (col, v) => {
      // 数字列先把 `null/undefined` 归一成 0(包漏字段 ≠ 数据不同);文本列保留空串语义。
      if (NUMERIC_COLS.has(col)) return String(Number(v) || 0);
      if (v === null || v === undefined) return '';
      return String(v);
    };
    const diffColumnsOf = (row, existing, cols) => {
      const out = [];
      for (const col of cols) {
        if (normCol(col, row[col]) !== normCol(col, existing[col])) out.push(col);
      }
      return out;
    };
    const diffSink = new Map(); // 表名 → 差异列名 Set(收尾时拼成 `diffColumns` 字符串)
    const noteColumnDiffs = (tableName, cols) => {
      const entry = pt(tableName);
      entry.columnDiffs += 1;
      const set = diffSink.get(tableName) || new Set();
      for (const c of cols) set.add(c);
      diffSink.set(tableName, set);
    };

    // ── conv_overview(恒导,17 列,语义冻结)────────────────────────────────────────
    markSeg('conv_overview', Array.isArray(bundle.overviews));
    for (const row of segOf('overviews')) {
      try {
        // 来源保真:与 upsertOverview 同口径 —— 只有缺省才退回 dsweb。
        // (旧代码 `row.source === 'dsh' ? 'dsh' : 'dsweb'` 会把「文件导入(import)」错标成「网页端」)
        const src = String(row.source ?? '').trim() || 'dsweb';
        const existing = this.overviewById(src, row.conv_id);
        if (existing && !overwrite) {
          report.skipped += 1;
          pt('conv_overview').skipped += 1;
          continue;
        }
        // **不许越权覆盖主人的手写行**(PLAN §3.4 / I-2 变异点):`origin='user'` 是
        // "主人手写、不许被自动覆盖"的护栏。同机恢复(备份回灌自己的手写行)不设此限。
        if (existing && overwrite && !sameHost && String(existing.origin ?? '') === 'user') {
          report.skipped += 1;
          pt('conv_overview').skipped += 1;
          pt('conv_overview').protectedSkips += 1;
          warn('user-origin-protected');
          continue;
        }
        // 归属落点(PLAN §3.3):行内 `origin` 原样保真(local/user/backfill-v1 不许改写);
        // 只有缺省才落到 `imported`(与 v2 兜底逐字一致 —— 这一句**一个字都没改**)。
        this.upsertOverview({ ...row, origin: row.origin || bundle.origin || 'imported' });
        if (existing) { report.overwritten += 1; pt('conv_overview').overwritten += 1; }
        else { report.added += 1; pt('conv_overview').added += 1; }
      } catch (e) {
        report.errors += 1;
      }
    }

    // ── deep_item(恒导,16 列;结论层)────────────────────────────────────────────
    markSeg('deep_item', Array.isArray(bundle.deepItems));
    const dl = pt('deep_item');
    // 先按 ID 规划整段，再写行。只有显式 overwrite 才能首次合并不同 ID；
    // 合并过的 ID 绑定留在本地（不导出），重导时无需再次猜测同正文是否同一代。
    const deepRows = segOf('deepItems');
    const sourceIds = new Set(deepRows.filter(r => r?.id && String(r.text ?? '').trim()).map(r => String(r.id)));
    const claimed = new Set(sourceIds);
    const deepIdAliases = new Map();
    const aliasKey = id => 'import.deep-alias:' + id;
    const knownLocal = id => {
      const local = this.kvGet(aliasKey(id));
      return local && this.deepItemById(local) ? local : id;
    };
    for (const id of sourceIds) {
      const local = this.deepItemById(id) ? id : knownLocal(id);
      if (local !== id && !claimed.has(local)) { deepIdAliases.set(id, local); claimed.add(local); }
    }
    const insDeep = this.db.prepare(
      `INSERT INTO deep_item (id, kind, text, at, conv_id, seq_from, seq_to, src, hit_count, pinned,
        durability, superseded_by, origin, branch_id, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    const updDeep = this.db.prepare(
      `UPDATE deep_item SET kind=?, text=?, at=?, conv_id=?, seq_from=?, seq_to=?, src=?, hit_count=?,
        pinned=?, durability=?, superseded_by=?, origin=?, branch_id=?, updated_at=? WHERE id=?`,
    );
    const dupDeep = this.db.prepare('SELECT * FROM deep_item WHERE conv_id=? AND seq_from=? AND seq_to=? AND text=?');
    // 导出列全集(与 `EXPORT_TABLES` 里 `deep_item.columns:16` 同口径):判重键只覆盖 4 列,
    // 命中后必须拿这 16 列逐列比 ⇒ 差异(尤其 `superseded_by`)不许静默丢(MF-4)。
    const DEEP_EXPORT_COLS = ['id', 'kind', 'text', 'at', 'conv_id', 'seq_from', 'seq_to', 'src', 'hit_count',
      'pinned', 'durability', 'superseded_by', 'origin', 'branch_id', 'created_at', 'updated_at'];
    if (overwrite) for (const row of deepRows) {
      const id = String(row?.id ?? '');
      if (!sourceIds.has(id) || deepIdAliases.has(id) || this.deepItemById(id)) continue;
      const matches = dupDeep.all(String(row.conv_id ?? ''), Number(row.seq_from) || 0, Number(row.seq_to) || 0, String(row.text ?? ''));
      // 只认导入前唯一且未被占用的目标；不能拿本批新插入的一代吞掉另一代。
      if (matches.length === 1 && !claimed.has(matches[0].id)) {
        deepIdAliases.set(id, matches[0].id); claimed.add(matches[0].id);
      }
    }
    const successorIds = new Set(), mergedIds = new Map();
    for (const row of deepRows) {
      try {
        const id = String(row.id ?? '');
        const text = String(row.text ?? '');
        if (!text.trim()) { dl.skipped += 1; continue; }
        const convId = String(row.conv_id ?? '');
        const seqFrom = Number(row.seq_from) || 0;
        const seqTo = Number(row.seq_to) || 0;
        const existing = id ? this.deepItemById(deepIdAliases.get(id) ?? id) : dupDeep.get(convId, seqFrom, seqTo, text);
        const sourceNext = String(row.superseded_by ?? '');
        const isLink = sourceNext !== '' && sourceNext !== DEEP_RETRACTED && !sourceNext.startsWith('deep.retract:');
        // 跨包继任:源 ID 可能已在**上一次导入**里合并到本地 ID(持久别名在 kv,不在本包映射表)⇒
        // 先查包内映射,再查持久别名,两者都没有才原样保留。
        const superseded = isLink ? knownLocal(deepIdAliases.get(sourceNext) ?? sourceNext) : sourceNext;
        if (isLink && (!existing || (overwrite && (sameHost || existing.origin !== 'user')))
            && !sourceIds.has(superseded) && !this.deepItemById(superseded)) {
          dl.skipped += 1; report.errors += 1; warn('missing-deep-successor'); continue;
        }
        if (existing) {
          // 命中判重键 ⇒ 先逐列比,再决定 skip/overwrite:差异列名进回执(`columnDiffs`/`diffColumns`)。
          // R8(1.9 残余 · M8):**四元组命中路径不比 `id`**。四元组命中是"没有 id 的手工包"
          //   (`row.id` 缺失/空),包内本来就没有 id,而 `existing.id` 一定有值 ⇒ 照 16 列比会把
          //   `normCol('id', undefined)=''` vs `'di:…'` 记成差异列,回执里出现**幻影 `id` 差异**。
          //   PK 命中(`id` 非空)时 `id` 必然相等,少比一列不影响任何判据;导出列集仍是 16 列
          //   (`DEEP_EXPORT_COLS` 不动,导出侧不许少 `id`)。
          const cmpCols = id ? DEEP_EXPORT_COLS : DEEP_EXPORT_COLS.filter((c) => c !== 'id');
          const diffs = diffColumnsOf(row, existing, cmpCols);
          if (diffs.length > 0) noteColumnDiffs('deep_item', diffs);
          if (!overwrite) { dl.skipped += 1; continue; }
          if (!sameHost && String(existing.origin ?? '') === 'user') {
            dl.skipped += 1;
            dl.protectedSkips += 1;
            warn('user-origin-protected');
            continue;
          }
          const dur = ['durable', 'long', 'ephemeral'].includes(String(row.durability)) ? String(row.durability) : 'long';
          updDeep.run(
            String(row.kind ?? ''), text, String(row.at ?? ''), convId, seqFrom, seqTo,
            // `src` 空 ⇒ 外来包补 'import'(PLAN §3.3);本机包保持空(原样保真,不猜)。
            String(row.src ?? '') || (sameHost ? String(existing.src ?? '') : 'import'),
            Number(row.hit_count) || 0, Number(row.pinned) || 0, dur, superseded,
            // origin 原样保真:**绝不**把 'user' 改写成 'import'(`origin='user'` 是护栏)。
            String(row.origin ?? '') || String(existing.origin ?? '') || 'auto',
            String(row.branch_id ?? ''), String(row.updated_at ?? '') || utcIso(), String(existing.id),
          );
          if (id && id !== existing.id) mergedIds.set(id, existing.id);
          if (isLink) successorIds.add(superseded);
          dl.overwritten += 1;
          if (superseded !== '') dl.supersededRestored += 1;
          continue;
        }
        const dur = ['durable', 'long', 'ephemeral'].includes(String(row.durability)) ? String(row.durability) : 'long';
        insDeep.run(
          id || ('di:' + randomUUID()), String(row.kind ?? ''), text, String(row.at ?? ''), convId, seqFrom, seqTo,
          String(row.src ?? '') || (sameHost ? '' : 'import'),
          Number(row.hit_count) || 0, Number(row.pinned) || 0, dur, superseded,
          String(row.origin ?? '') || 'auto', String(row.branch_id ?? ''),
          String(row.created_at ?? '') || utcIso(), String(row.updated_at ?? ''),
        );
        if (isLink) successorIds.add(superseded);
        dl.added += 1;
        if (superseded !== '') dl.supersededRestored += 1;
      } catch (e) {
        dl.skipped += 1;
        report.errors += 1;
      }
    }

    // 包内前向引用可能因目标行写失败而落空；跨行不一致交由 importBundle 的 SAVEPOINT 回滚。
    for (const id of successorIds) if (!this.deepItemById(id)) throw new Error('missing-deep-successor');
    for (const [id, local] of mergedIds) this.kvSet(aliasKey(id), local);

    // ── feedback_queue(恒导,6 列,语义冻结)──────────────────────────────────────
    markSeg('feedback_queue', Array.isArray(bundle.feedbackQueue));
    const fb = pt('feedback_queue');
    const hasFb = this.db.prepare('SELECT 1 FROM feedback_queue WHERE session_id=? AND message_id=? LIMIT 1');
    for (const q of segOf('feedbackQueue')) {
      if (!q.session_id || !q.message_id) { report.queueSkipped += 1; fb.invalid += 1; continue; }
      if (hasFb.get(String(q.session_id), String(q.message_id))) { report.queueSkipped += 1; fb.duplicate += 1; continue; }
      this.addFeedback({ ...q, rating: q.rating || 'negative', note: q.note || '' }, { status: q.status, createdAt: q.created_at });
      report.queueAdded += 1;
      fb.added += 1;
    }

    // ── persona_suggestions(恒导,6 列,语义冻结)─────────────────────────────────
    markSeg('persona_suggestions', Array.isArray(bundle.suggestions));
    const ps = pt('persona_suggestions');
    for (const s of segOf('suggestions')) {
      if (!s.kind || !s.value) { report.suggSkipped += 1; ps.invalid += 1; continue; }
      if (this.hasPersonaSuggestion(s.kind, s.value)) { report.suggSkipped += 1; ps.duplicate += 1; continue; }
      this.addPersonaSuggestion(s, { status: s.status, createdAt: s.created_at });
      report.suggAdded += 1;
      ps.added += 1;
    }

    // ── kv:deep 段(v2 冻结:只 deep% 前缀 + 有概述才恢复)+ kvExtra 白名单前缀 ────────
    markSeg('kv', Array.isArray(bundle.deep) && Array.isArray(bundle.kvExtra));
    const kvp = pt('kv');
    for (const d of segOf('deep')) {
      let key = String(d.key || '');
      if (!key.startsWith('deep')) { report.deepSkipped += 1; kvp.skipped += 1; continue; }
      const id = key.slice(key.indexOf(':') + 1);
      let canRestore;
      if (key.startsWith('deep.retract:')) {
        const localId = knownLocal(deepIdAliases.get(id) ?? id);
        key = 'deep.retract:' + localId;
        canRestore = this.deepItemById(localId)?.superseded_by === DEEP_RETRACTED && this.kvGet(key) === undefined;
      } else {
        canRestore = this.overviewById('dsh', id) && !this.kvGet(key);
      }
      if (canRestore) {
        this.kvSet(key, String(d.value ?? ''));
        report.deepRestored += 1;
        kvp.deepKeys += 1;
      } else {
        report.deepSkipped += 1;
        kvp.skipped += 1;
      }
    }
    // kvExtra:白名单前缀(PLAN §1.3 备注 D)。前缀**只认这两个** —— 别的一律不落
    // (`veto.*` 属本机权限面,`dbg.*`/`inject.*` 属本机注册状态,`schema_version` 会造成版本假象)。
    for (const d of segOf('kvExtra')) {
      const key = String(d.key || '');
      if (!(key.startsWith('persona.hist.') || key.startsWith('persona.log.'))) { kvp.skipped += 1; continue; }
      if (this.kvGet(key)) { kvp.skipped += 1; continue; }
      this.kvSet(key, String(d.value ?? ''));
      kvp.kvExtraKeys += 1;
    }

    // ── session_meta(恒导,8 列)─────────────────────────────────────────────────
    markSeg('session_meta', Array.isArray(bundle.sessions));
    const sm = pt('session_meta');
    const insSess = this.db.prepare(
      `INSERT INTO session_meta (session_id, mode, mode_updated_at, archived, raw_seq, branch_id, started_at, started_at_src)
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(session_id) DO UPDATE SET mode=excluded.mode, mode_updated_at=excluded.mode_updated_at,
         archived=excluded.archived, raw_seq=excluded.raw_seq, branch_id=excluded.branch_id,
         started_at=excluded.started_at, started_at_src=excluded.started_at_src`,
    );
    const hasSess = this.db.prepare('SELECT session_id FROM session_meta WHERE session_id=?');
    for (const row of segOf('sessions')) {
      const sid = String(row.session_id ?? '');
      if (!sid) { sm.skipped += 1; continue; }
      const ex = hasSess.get(sid);
      if (ex && !overwrite) { sm.skipped += 1; continue; }
      // `started_at_src` **原样落**(PLAN 备注 G):不许在导入时把"猜的"洗成"真看见的"。
      insSess.run(
        sid, row.mode ?? null, row.mode_updated_at ?? null, Number(row.archived) ? 1 : 0,
        Number(row.raw_seq) || 0, String(row.branch_id ?? '') || TRUNK_ID,
        row.started_at ?? null, row.started_at_src ?? null,
      );
      if (ex) sm.overwritten += 1; else sm.added += 1;
    }

    // ── branch(恒导,12 列)─────────────────────────────────────────────────────
    markSeg('branch', Array.isArray(bundle.branches));
    const brp = pt('branch');
    const hasBr = this.db.prepare('SELECT id, name_locked FROM branch WHERE id=?');
    const insBr = this.db.prepare(
      `INSERT INTO branch (id, name, kind, parent_id, fork_at, fork_seq, name_locked, weight_scale, visibility, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    const updBr = this.db.prepare(
      `UPDATE branch SET name=?, kind=?, parent_id=?, fork_at=?, fork_seq=?, name_locked=?, weight_scale=?,
        visibility=?, status=?, updated_at=? WHERE id=?`,
    );
    for (const row of segOf('branches')) {
      const bid = String(row.id ?? '');
      if (!bid) { brp.skipped += 1; continue; }
      const ex = hasBr.get(bid);
      if (ex && !overwrite) {
        // 目标库空库自带 `trunk` 一行 ⇒ 这里必然至少 skipped=1(PLAN §1.2 的预期,不是缺陷)。
        brp.skipped += 1;
        continue;
      }
      if (ex) {
        // 定名锁:外来包不许改被锁的名字(与 title_locked 同一条护栏)。
        if (Number(ex.name_locked)) { brp.skipped += 1; warn('branch-name-locked'); continue; }
        updBr.run(
          String(row.name ?? ''), String(row.kind ?? 'branch'), row.parent_id ?? null, row.fork_at ?? null,
          row.fork_seq === null || row.fork_seq === undefined ? null : Number(row.fork_seq),
          Number(row.name_locked) ? 1 : 0, Number(row.weight_scale) || 1, String(row.visibility ?? 'lineage'),
          String(row.status ?? 'active'), row.updated_at ?? utcIso(), bid,
        );
        brp.overwritten += 1;
        continue;
      }
      insBr.run(
        bid, String(row.name ?? ''), String(row.kind ?? 'branch'), row.parent_id ?? null, row.fork_at ?? null,
        row.fork_seq === null || row.fork_seq === undefined ? null : Number(row.fork_seq),
        Number(row.name_locked) ? 1 : 0, Number(row.weight_scale) || 1, String(row.visibility ?? 'lineage'),
        String(row.status ?? 'active'), String(row.created_at ?? '') || utcIso(), row.updated_at ?? null,
      );
      brp.added += 1;
    }

    // ── vein_link(恒导,5 列;PK from,to)────────────────────────────────────────
    markSeg('vein_link', Array.isArray(bundle.veinLinks));
    const vl = pt('vein_link');
    const insLink = this.db.prepare('INSERT INTO vein_link (from_branch, to_branch, kind, note, created_at) VALUES (?,?,?,?,?)');
    for (const row of segOf('veinLinks')) {
      const from = String(row.from_branch ?? '');
      const to = String(row.to_branch ?? '');
      if (!from || !to) { vl.skipped += 1; continue; }
      const ex = this.db.prepare('SELECT 1 AS n FROM vein_link WHERE from_branch=? AND to_branch=?').get(from, to);
      if (ex) { vl.skipped += 1; continue; }
      insLink.run(from, to, String(row.kind ?? 'related'), String(row.note ?? ''), String(row.created_at ?? '') || utcIso());
      vl.added += 1;
    }

    // ── conv_branch(恒导,4 列;PK source,conv_id)───────────────────────────────
    markSeg('conv_branch', Array.isArray(bundle.convBranches));
    const cb = pt('conv_branch');
    const insCb = this.db.prepare('INSERT INTO conv_branch (source, conv_id, branch_id, created_at) VALUES (?,?,?,?)');
    const hasCb = this.db.prepare('SELECT 1 AS n FROM conv_branch WHERE source=? AND conv_id=?');
    for (const row of segOf('convBranches')) {
      const src = String(row.source ?? '');
      const cid = String(row.conv_id ?? '');
      if (!src || !cid) { cb.skipped += 1; continue; }
      const ex = hasCb.get(src, cid);
      if (ex && !overwrite) { cb.skipped += 1; continue; }
      if (ex) {
        this.db.prepare('UPDATE conv_branch SET branch_id=? WHERE source=? AND conv_id=?')
          .run(String(row.branch_id ?? ''), src, cid);
        cb.overwritten += 1;
        continue;
      }
      insCb.run(src, cid, String(row.branch_id ?? ''), String(row.created_at ?? '') || utcIso());
      cb.added += 1;
    }

    // ── memory_conflict(恒导,12 列剥 id;独立 UNIQUE 四元组)─────────────────────
    markSeg('memory_conflict', Array.isArray(bundle.conflicts));
    const mc = pt('memory_conflict');
    const insMc = this.db.prepare(
      `INSERT INTO memory_conflict (created_at, a_source, a_conv_id, b_source, b_conv_id, kind, detected_by, score, reason, status, winner_side, resolved_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const row of segOf('conflicts')) {
      const aS = String(row.a_source ?? ''); const aC = String(row.a_conv_id ?? '');
      const bS = String(row.b_source ?? ''); const bC = String(row.b_conv_id ?? '');
      if (!aS || !aC || !bS || !bC) { mc.skipped += 1; continue; }
      const ex = this.db.prepare(
        'SELECT 1 AS n FROM memory_conflict WHERE a_source=? AND a_conv_id=? AND b_source=? AND b_conv_id=?',
      ).get(aS, aC, bS, bC);
      if (ex) { mc.skipped += 1; continue; }
      insMc.run(
        String(row.created_at ?? '') || utcIso(), aS, aC, bS, bC, String(row.kind ?? 'contradict'),
        String(row.detected_by ?? 'heuristic'), row.score === null || row.score === undefined ? null : Number(row.score),
        String(row.reason ?? ''), String(row.status ?? 'pending'), row.winner_side ?? null, row.resolved_at ?? null,
      );
      mc.added += 1;
    }

    // ── branch_log(恒导,7 列剥 id;无自然键 ⇒ 内容全等查重,PLAN 备注 A)─────────────
    markSeg('branch_log', Array.isArray(bundle.branchLogs));
    const bl = pt('branch_log');
    const dupBl = this.db.prepare(
      `SELECT 1 AS n FROM branch_log WHERE at=? AND branch_id=? AND action=? AND before_val=? AND after_val=? AND note=? AND actor=?`,
    );
    const insBl = this.db.prepare(
      'INSERT INTO branch_log (at, branch_id, action, before_val, after_val, note, actor) VALUES (?,?,?,?,?,?,?)',
    );
    for (const row of segOf('branchLogs')) {
      const at = String(row.at ?? ''); const bid = String(row.branch_id ?? ''); const action = String(row.action ?? '');
      const bv = String(row.before_val ?? ''); const av = String(row.after_val ?? '');
      const note = String(row.note ?? ''); const actor = String(row.actor ?? '') || 'user';
      if (!at || !bid || !action) { bl.duplicate += 1; continue; }
      if (dupBl.get(at, bid, action, bv, av, note, actor)) { bl.duplicate += 1; continue; }
      insBl.run(at, bid, action, bv, av, note, actor);
      bl.added += 1;
    }

    // ── vein_suggestions(恒导,8 列剥 id;判重 = **导出列全等**,PLAN 备注 A)─────────────
    // MF-4:原判重键只有 `at+vein_id+text` ⇒ `sources/model/status/note/resolved_at` 的差异
    // 命中即被静默丢弃。这张表**没有自然键**(无 UNIQUE)⇒ 判重键直接升级成 8 列全等。
    markSeg('vein_suggestions', Array.isArray(bundle.veinSuggestions));
    const vs = pt('vein_suggestions');
    const dupVs = this.db.prepare(
      `SELECT 1 AS n FROM vein_suggestions
        WHERE at=? AND vein_id=? AND text=? AND sources=? AND model=? AND status=? AND note=? AND resolved_at IS ?`,
    );
    const insVs = this.db.prepare(
      `INSERT INTO vein_suggestions (at, vein_id, text, sources, model, status, note, resolved_at) VALUES (?,?,?,?,?,?,?,?)`,
    );
    for (const row of segOf('veinSuggestions')) {
      const at = String(row.at ?? ''); const vid = String(row.vein_id ?? ''); const text = String(row.text ?? '');
      if (!at || !vid) { vs.duplicate += 1; continue; }
      const all8 = [
        at, vid, text, String(row.sources ?? '[]'), String(row.model ?? ''),
        String(row.status ?? 'new'), String(row.note ?? ''), row.resolved_at ?? null,
      ];
      if (dupVs.get(...all8)) { vs.duplicate += 1; continue; }
      insVs.run(...all8);
      vs.added += 1;
    }

    // ── dsh_turns_raw(条件导;**只有 v3 包**才真的落库)───────────────────────────────
    // MF-2:`rawTurns` 是 v2 就存在的**旧**顶层键(v2 导入侧对它零分支 = 忽略)。
    // 无条件落库 = 同一份旧包在 v3 上多写 N 行 = 改既有键语义(违反"只增不改")。
    // 故门 = `manifest.bundleVersion >= 3`:旧包继续忽略,但**不静默** —— 回执给 `skipped` + `reason`。
    // 幂等 = (session_id, seq) 主键;已存在即 skipped(原文不覆盖)。
    markSeg('dsh_turns_raw', Array.isArray(bundle.rawTurns));
    const rt = pt('dsh_turns_raw');
    const insRaw = this.db.prepare(
      `INSERT INTO dsh_turns_raw (session_id, seq, role, ts, model, text, source) VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(session_id, seq) DO NOTHING`,
    );
    const rawRows = segOf('rawTurns');
    if (rawRows.length > 0 && !isV3Bundle) {
      rt.skipped += rawRows.length;
      rt.reason = 'legacy-ignored';
      warn('raw-turns-legacy-ignored');
    } else for (const row of rawRows) {
      const sid = String(row.session_id ?? '');
      const seq = Number(row.seq);
      if (!sid || !Number.isFinite(seq)) { rt.skipped += 1; continue; }
      const res = insRaw.run(
        sid, seq, String(row.role ?? '?'), row.ts ?? null, row.model ?? null,
        String(row.text ?? ''), row.source ?? null,
      );
      if (Number(res && res.changes) > 0) rt.added += 1;
      else rt.skipped += 1;
    }

    // ── tree_snapshot(条件导;5 列剥 id;sha256 指纹查重 = **导出列全等**,PLAN 备注 A)──────
    // MF-4:原指纹只算 `at+name+kind+data` ⇒ 只有 `note` 不同的两条快照被判重复,`note` 永久丢。
    // 指纹改成 5 列全等(与 `EXPORT_TABLES.tree_snapshot.columns` 同口径)⇒ 差异行照样落库。
    markSeg('tree_snapshot', Array.isArray(bundle.snapshots));
    const sn = pt('tree_snapshot');
    const fpOf = (at, name, note, kind, data) => sha256Text([at, name, note, kind, data].join('\u0000')).slice(0, 16);
    const seenSnap = new Set(
      this.db.prepare('SELECT at, name, note, kind, data FROM tree_snapshot').all()
        .map((r) => fpOf(String(r.at ?? ''), String(r.name ?? ''), String(r.note ?? ''), String(r.kind ?? ''), String(r.data ?? ''))),
    );
    const insSnap = this.db.prepare('INSERT INTO tree_snapshot (at, name, note, data, kind) VALUES (?,?,?,?,?)');
    for (const row of segOf('snapshots')) {
      const at = String(row.at ?? ''); const name = String(row.name ?? '');
      const kind = String(row.kind ?? '') || 'manual'; const data = String(row.data ?? '');
      const note = String(row.note ?? '');
      if (!at || !data) { sn.skipped += 1; continue; }
      const fp = fpOf(at, name, note, kind, data);
      if (seenSnap.has(fp)) { sn.duplicate += 1; continue; }
      insSnap.run(at, name, note, data, kind);
      seenSnap.add(fp);
      sn.added += 1;
      sn.bytes += Buffer.byteLength(data, 'utf8');
    }

    // ── forgotten(条件导;**默认导但不落库**,须 applyForgotten=1)───────────────────
    // 跨机导入"别人的遗忘"= 让自己停止注入那些会话(记忆归属污染同族,PLAN 备注 E)。
    markSeg('forgotten', Array.isArray(bundle.forgotten));
    const fg = pt('forgotten');
    const insFg = this.db.prepare(
      'INSERT INTO forgotten (source, conv_id, at, reason, archive_path, actor) VALUES (?,?,?,?,?,?)',
    );
    for (const row of segOf('forgotten')) {
      const src = String(row.source ?? ''); const cid = String(row.conv_id ?? '');
      if (!src || !cid) { fg.skipped += 1; continue; }
      if (!applyForgotten) { fg.applyBlocked += 1; fg.skipped += 1; continue; }
      const ex = this.db.prepare('SELECT 1 AS n FROM forgotten WHERE source=? AND conv_id=?').get(src, cid);
      if (ex) { fg.skipped += 1; continue; }
      insFg.run(src, cid, String(row.at ?? '') || utcIso(), String(row.reason ?? ''), String(row.archive_path ?? ''), String(row.actor ?? '') || 'user');
      fg.added += 1;
    }
    if (fg.applyBlocked > 0) warn('forgotten-requires-applyForgotten');

    // ── inject_log:never(只在回执里登记,防"故意不导"与"漏导"混成一件事)──────────
    pt('inject_log').exported = 0;
    pt('inject_log').reason = 'local-instrumentation';

    // 判重差异列收尾:Set → 逗号串(`''` = 无差异)。**在 return 之前**统一拼,
    // 这样单行抛错(进 catch)也不会漏掉前面已记下的差异。
    for (const [tableName, cols] of diffSink) {
      pt(tableName).diffColumns = [...cols].sort().join(',');
    }

    // ── 归属落点(MF-5:unknown 包必须**可事后回退** · R11:戳必须在落库**之后**写)──────────
    // 旧包 `detected:'unknown'` + `applied:'local'` 的行级 `origin` 与真本机导入**同形**;
    // 只把「按本机处理」写进这次 HTTP 响应 ⇒ 事后库里查不到任何痕迹,回退无从下手。
    // 故把包级归属写进 **kv 既有命名空间**(不升 schema、不加列、不动 `EXPORT_TABLES`):
    //   · `import.last`               = 最近一次导入的归属快照(同机/外来/未知都写 ⇒ 可审计)
    //   · `import.last.<packageId>`   = 按包留痕(同一包重导只更新同一键;无 packageId 的旧包只写 last)
    // ⚠️ **位置是判据(R11 必修)**:戳必须在**所有行循环跑完之后**写。写在前面的问题很具体 ——
    //   单行错误只计数不回滚(刻意保留的"坏一行不毁整包"),于是"所有行都失败"时
    //   `report.errors > 0` 而 `import.last` 早已写成 `{detected, applied, …}` 的成功形状,
    //   事后读起来像"导成功了"。现在戳里带 `errors/rows/added/overwritten/ok`,
    //   全失败 ⇒ `ok:false / rows:0`;整包回滚(异常逃出)⇒ 戳随事务一起回滚,一个字节都不前进。
    // ⚠️ kv 是**审计面**,写失败不许让导入失败(记忆救回来 > 留痕)。
    // ⚠️ 段白名单照旧:这两个键都不在 `deep%` / `persona.*` 前缀里 ⇒ **不会随包外流**。
    try {
      // R10(**必修**):`packageId` 在**拼 kv 键之前**过白名单(安全字符集 + 长度上限)。
      //   不合法 ⇒ 不写 `import.last.<packageId>`,只写 `import.last` + 告警码 `identity-packageid-invalid`;
      //   回执用 `packageIdValid`(true/false;旧包"本来没有" ⇒ null)说清为什么没留按包键。
      const rawPkgId = String(idt.packageId ?? '');
      const pkg = validatePackageId(rawPkgId);
      report.identity.packageIdValid = rawPkgId === '' ? null : pkg.ok;
      if (rawPkgId !== '' && !pkg.ok) {
        report.identity.packageIdReason = pkg.reason; // 'bad-package-id'
        warn('identity-packageid-invalid');
      }
      const stamp = {
        at: utcIso(),
        detected: idt.detected,
        applied: idt.applied,
        reason: idt.reason,
        hostHash: String(idt.hostHash ?? ''),
        packageId: pkg.ok ? pkg.packageId : '',
        bundleVersion: report.v3.bundleVersion,
        mode: Number(idt.detected === 'same-host') ? 'same-host' : 'imported',
        scope: sanitizeIdentityScope(bundle.identity_scope),
        // R11:本轮**真实结果**跟着戳一起落库(全失败 ⇒ 这里不会是成功形状)。
        ok: report.errors === 0,
        errors: report.errors,
        rows: report.added + report.overwritten + report.queueAdded + report.suggAdded + report.deepRestored,
        added: report.added,
        overwritten: report.overwritten,
      };
      const keys = ['import.last'];
      this.kvSet('import.last', JSON.stringify(stamp));
      if (pkg.ok) {
        keys.push('import.last.' + pkg.packageId);
        this.kvSet('import.last.' + pkg.packageId, JSON.stringify(stamp));
      }
      report.identity.persistedKeys = keys;
    } catch {
      report.identity.persistedKeys = [];
      warn('identity-persist-failed');
    }

    // 落库后的 origin 分布(**自证"标了什么"**,PLAN §3.2):回执说的是事实,不是承诺。
    report.identity.rows = { conv_overview: originsOf('conv_overview'), deep_item: originsOf('deep_item') };
    return report;
  }

  /** WAL 守卫(1.5.2):缓存键的第二来源。
   *  `total_changes()` 是**本连接**的计数 —— 别的进程在宿主运行期间直写 memory.db 时它一动不动,
   *  只比 n 会让面板指纹**停在旧值**(旧实现每次全表读,是看得见的)。提交必然落进 `-wal`,
   *  所以取 `-wal` 的 size + mtimeMs 并进键:外部写入 ⇒ 文件动 ⇒ 缓存失效。
   *  实测两次 statSync 约 0.014ms(1500 行库,/state 上可忽略;一次重算实测约 10.7ms)。
   *  `-wal` 不存在(非 WAL / 已关连接 / 连接刚开还没写过)⇒ 视为 0/0 哨兵,**绝不抛**:
   *  这条路径挂在一个每拍都跑的面板接口上,statSync 抛错就会把 /state 变成 500。
   *  ⚠️ 代价是 0/0 也是"合法键值",所以下面三个缓存字段**只在重算真正完成后才推**。
   *  ⚠️ 别把这两个字段的存在当成"守卫一定在工作":`statSync` 抽风/漏 import 时它恒返 [0,0],
   *  面板照旧显示、测试照旧全绿,而守卫是**静默空转**的(本轮就踩过:忘了 import statSync,
   *  ReferenceError 被本方法的 catch 吞掉)。要确认它活着,得跑一次性运行时探针的
   *  【陷阱守卫】断言:它必须返回真实 size/mtime,不能是 [0,0]。 */
  _walStamp() {
    try {
      const s = statSync(this.dbPath + '-wal', { throwIfNoEntry: false });
      return s ? [s.size, s.mtimeMs] : [0, 0];
    } catch {
      return [0, 0]; // EACCES/EBUSY 等一律降级为哨兵:宁可回退到"每次都重算",也不让 /state 炸
    }
  }

  /** data_version 守卫(1.5.2):缓存键的**第三**来源,专补 `-wal` 那一维的盲区。
   *  上面的 `_walStamp()` 有个洞:维护/备份脚本若用 `journal_mode=DELETE` 改库,**根本没有 `-wal`
   *  文件**,stat 恒返 [0,0] 哨兵 ⇒ 外进程改完面板还是旧指纹。`PRAGMA data_version` 正好互补
   *  (一次性运行时探针实测,数值原样):
   *    · 本连接自己写 ⇒ **不变**(2→2)  ⇒ 它**不能**替代 `total_changes()`,只补位;
   *    · 别的连接提交 ⇒ **变**(2→3;DELETE 模式 1→2);
   *    · 外连接写完立刻 `wal_checkpoint(TRUNCATE)` 把 -wal 截成 0 ⇒ **照样变**(3→4);
   *    · 本连接纯读 ⇒ **不变**(4→4)⇒ 不会平白抖掉缓存。
   *  取不到(旧 SQLite / 语句被拒)⇒ 降级为 -1 哨兵,**绝不抛**(这条路径挂在每拍一次的 /state 上)。
   *  ⚠️ 与 `_walStamp()` 同一个陷阱:降级值 -1 也是**合法键值**,长期取不到会静默退化成一维空转 ——
   *  别把"字段存在"当成"守卫在工作"。探针的【陷阱守卫】断言要求这里必须是**真实整数**,不能是 -1。 */
  _dataVersion() {
    try {
      const r = this.db.prepare('PRAGMA data_version').get();
      const v = Number(r ? (r.data_version ?? Object.values(r)[0]) : NaN);
      return Number.isInteger(v) ? v : -1;
    } catch {
      return -1; // 退化成"这一维不参与",由其余三维兜,行为等价于加它之前
    }
  }

  /** 全表指纹:64 位小写 sha256(面板 client.js:980 取前 16 位展示,tests\unit.mjs:165 断言 length===64)。
   *  1.5.2:唯一消费方是**每拍一次**的 `/state`,而这里每次全表读 + JSON + sha256 实测约 10.7ms
   *  (库 1612 行 ⇒ JSON 910KB)⇒ 以**五维**缓存键替代重算,键没动就直接返回上次那个字符串:
   *  `_fpN`(`total_changes()`,管本连接自己写)+ `_fpWalSize`/`_fpWalMtime`(兜外进程写)
   *  + `_fpDv`(`PRAGMA data_version`,兜不经 -wal 的写)+ `_fpDb`(句柄,兜关连接再开)。
   *  四者**互补**,任一维动都会重算 —— 宁可白算,不可漏读。**返回值逐字不变**。 */
  fingerprint() {
    // `total_changes()` 是**本连接**的累计写行数:写就动、只读不动、0 行 UPDATE 不动
    // ⇒ 偏保守(至多多算一次),不会漏算本连接的任何一次写入。
    // 连 `this.db` 句柄一起比:万一将来出现"关连接再开"的替换,total_changes 会从 0 重来,
    // 只比 n 就可能撞回上一世的旧值;比句柄则必然重算。
    const n = this.db.prepare('SELECT total_changes() AS n').get().n;
    const [walSize, walMtime] = this._walStamp(); // 兜**外进程**写入:它们不进本连接的计数
    const dv = this._dataVersion(); // 兜**不经 -wal** 的写入(DELETE 模式维护脚本),见该方法注释
    // ⚠️ 顺序有讲究:三维**必须先于**下面那次全表读。反过来(先读表、后读守卫)会出现:
    // 表读到旧内容 → 外进程此刻提交 → 守卫读到新值 ⇒ 于是"旧内容哈希"被记在新键下,
    // 下一次守卫与新键相等 ⇒ 命中 ⇒ 面板**永停在旧指纹**。守卫先读则最坏只是多算一次。
    if (
      this._fpVal !== undefined &&
      this._fpN === n &&
      this._fpWalSize === walSize &&
      this._fpWalMtime === walMtime &&
      this._fpDv === dv &&
      this._fpDb === this.db
    ) {
      return this._fpVal;
    }
    const rows = this.db.prepare('SELECT * FROM conv_overview ORDER BY source, conv_id').all();
    const val = sha256Text(JSON.stringify(rows.map(mapRow)));
    this._fpN = n; // ⚠️ 缓存字段只在**重算真的完成之后**才推(中途抛错 ⇒ 键不动 ⇒ 下次仍重算)
    this._fpWalSize = walSize;
    this._fpWalMtime = walMtime;
    this._fpDv = dv;
    this._fpDb = this.db;
    this._fpVal = val;
    return val;
  }
}

/** v3(1.9 · PLAN §3.1)包级归属:**这一包是谁的**。
 *
 *  落点只在这里 + 导入回执(`report.identity`);**行级不新增列、不升 `SCHEMA_VERSION`**
 *  (PLAN §3.3:归属落到既有列 `conv_overview.origin` / `deep_item.src`,由导入侧决定)。
 *  · `host`/`user` 明文:本机自用为主,明文便于人读(外发时由使用者自行打码);
 *  · `hostHash = sha256(host + "|" + user)` 前 12 —— **判定只比它**(避免大小写/域名后缀差异
 *    造成假 foreign);空串 = 平台取不到 ⇒ 读侧按 `unknown` 处理(不是静默,见 PLAN §3.2);
 *  · `packageId = sha256(规范化(overviews + deepItems))` 前 16 —— 同一包重导可判"同一份"。
 *  ⚠️ `os.hostname()`/`os.userInfo()` 都可能抛(受限环境),全部兜底为空串:导出**永不因归属探测失败而失败**。 */
function exportIdentityScope({ exportedAt, overviews, deepItems }) {
  const local = localIdentity();
  return {
    schema: 1,
    host: local.host,
    user: local.user,
    exportedAt,
    hostHash: local.hostHash,
    packageId: sha256Text(JSON.stringify({ overviews, deepItems })).slice(0, 16),
  };
}

/** 本机身份(`host` / `user` 明文 + `hostHash`)。**判定的唯一依据是 `hostHash`** ——
 *  明文只给人看:判定比明文会被大小写/域名后缀差异喂成"外来包"(假 foreign)。
 *  `os.hostname()`/`os.userInfo()` 都可能抛(受限环境)⇒ 全部兜底空串:
 *  归属探测失败**永不让导出/导入失败**,只让回执说"不可知"。 */
function localIdentity() {
  let host = '';
  let user = '';
  try { host = String(os.hostname() || ''); } catch { host = ''; }
  try { user = String(os.userInfo().username || ''); } catch { user = ''; }
  return { host, user, hostHash: host || user ? sha256Text(host + '|' + user).slice(0, 12) : '' };
}

/** 导入归属判定(1.9 · PLAN-1.9 §3.2 五档 → 三档)。**纯函数、只读、永不抛。**
 *
 *  五档(`reason` 是机器短码,`detected` 是给测试/回执的三档):
 *    · `missing`       包内无 `identity_scope`            → detected `unknown`      message `归属未知,按本机处理`
 *    · `unknown-schema` 有对象但 `schema` 不是 1          → detected `unknown`      message `归属字段版本未知,按本机处理`
 *    · `incomplete`    `hostHash` 缺失/非十六进制         → detected `unknown`      message `归属字段不完整,按本机处理`
 *    · `local-unknown` 本机算不出 `hostHash`(平台取不到)→ detected `unknown`      message `归属字段不完整,按本机处理`
 *    · `match`         `hostHash` == 本机                 → detected `same-host`   message `本机包(host 一致)`
 *    · `differ`        `hostHash` != 本机                 → detected `foreign-host` message `外来包(host 不一致),按外来记忆落库`
 *
 *  ⚠️ **"不得静默"是硬判据**:`message` 必须存在、非空、且与 `detected` 一一对应;
 *     旧包(无 `identity_scope`)**不许**被静默当本机 —— 默认按本机处理是**策略**,回执必须说出来。 */
export function detectImportIdentity(bundle) {
  const local = localIdentity();
  const out = {
    detected: 'unknown', applied: 'local', hostMatch: false, packageId: '',
    // 本机 `hostHash` 也回执出来(MF-5 的持久落点要用它自证"按哪台机判的";空串 = 平台取不到)
    hostHash: local.hostHash,
    message: '归属未知,按本机处理', reason: 'missing',
  };
  const raw = bundle && typeof bundle === 'object' ? bundle.identity_scope : null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out; // `missing`
  out.packageId = typeof raw.packageId === 'string' ? raw.packageId : '';
  if (Number(raw.schema) !== 1) {
    out.reason = 'unknown-schema';
    out.message = '归属字段版本未知,按本机处理';
    return out;
  }
  const hh = String(raw.hostHash ?? '');
  if (!/^[0-9a-f]{12,64}$/.test(hh)) {
    out.reason = 'incomplete';
    out.message = '归属字段不完整,按本机处理';
    return out;
  }
  if (!local.hostHash) {
    // 本机身份不可知 ⇒ **不能**说"一致"也不能说"不一致"(那会是编的)。
    out.reason = 'local-unknown';
    out.message = '归属字段不完整,按本机处理';
    return out;
  }
  if (hh === local.hostHash) {
    out.detected = 'same-host';
    out.hostMatch = true;
    out.reason = 'match';
    out.message = '本机包(host 一致)';
    return out;
  }
  out.detected = 'foreign-host';
  out.applied = 'foreign';
  out.reason = 'differ';
  out.message = '外来包(host 不一致),按外来记忆落库';
  return out;
}

/** 包级 `packageId` 的**入站白名单**(1.9 残余 · M8/R10 **必修**)。
 *
 *  为什么必修:`packageId` 会被直接拼进 kv 键(`import.last.<packageId>`,见 `_importBundleRows`)。
 *  包是**不可信输入** ⇒ 任意字符串 = kv 键数量无界 + 键长无界(`'a'.repeat(100000)` 就是一把这样
 *  的键),而且 `../x` 这类值会被写成看似路径的审计键。
 *  口径:`/^[A-Za-z0-9._-]{1,80}$/`(安全字符集 + 长度上限)。**导出侧**生成的 `sha256` 前 16 位 hex
 *  是这个字符集的**子集** ⇒ 本机/正常包一律通过,导出与导入不需要各维护一套口径。
 *  ⚠️ 缺省/空串也判 `ok:false`(调用侧自己区分"旧包本来没有 packageId"⇒ 不告警、只写 `import.last`)。
 *  @returns `{ ok:true, packageId, reason:'' }` | `{ ok:false, packageId:'', reason:'bad-package-id' }`
 */
export function validatePackageId(raw) {
  if (typeof raw !== 'string') return { ok: false, packageId: '', reason: 'bad-package-id' };
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(raw)) return { ok: false, packageId: '', reason: 'bad-package-id' };
  return { ok: true, packageId: raw, reason: '' };
}

/** `identity_scope` 的**入站白名单**(R10③):落库的归属戳只留可审计的 6 个字段 + 逐字段长度上限,
 *  **不**把对方整块对象原样写进 kv(那是"对方的自由存储",不是审计面)。
 *  ⚠️ 不认识的字段一律丢弃;非对象 ⇒ `null`(与既有"无 scope"同形)。 */
function sanitizeIdentityScope(scope) {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return null;
  const cap = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  return {
    schema: Number.isFinite(Number(scope.schema)) ? Number(scope.schema) : null,
    host: cap(scope.host, 128),
    user: cap(scope.user, 128),
    exportedAt: cap(scope.exportedAt, 64),
    hostHash: cap(scope.hostHash, 64),
    packageId: cap(scope.packageId, 80),
  };
}

/** 逐表**回执字段清单**(PLAN-1.9 §1.2 的"回执字段"列,逐字对应)。
 *  ⚠️ 只增不改:加一张表就加一条;**已有字段名不许改**(测试按它断言键集)。
 *
 *  **公共字段(16 张表全都有,不重复写进逐表清单)**:
 *   · `mode`           = `'always' | 'opt-in' | 'never'`(与 `EXPORT_TABLES` 同源);
 *   · `missingSegment` = 包内缺该段(旧包恒 `true`);**`never` 表恒 `false`**
 *     (它压根不在包里,`false` 表达"不是缺段,是故意不导",另由 `reason` 说明);
 *   · `reason`         = 机器短码,只在有话说时非空:不导表固定 `local-instrumentation`,
 *     旧包带 `rawTurns` 但读者不认时 `legacy-ignored`,其余为空串。
 *   ⇒ 逐表列只列**表专有**字段,`mode`/`missingSegment`/`reason` 一律由骨架统一给。
 *
 *  **`deep_item.supersededRestored` 语义(写死,不留悬空字段)**:本轮**真的落库**的条目里
 *  `superseded_by` 非空的条数(新增或覆盖都算)—— 即"带回了几条被取代的留痕"。
 *  命中判重且未覆盖(`overwrite=false`)的**不计**;`superseded_by=''` 的也**不计**。
 *  **`deep_item.columnDiffs`/`diffColumns` 语义(MF-4)**:判重键(PK 或四元组)命中后,
 *  逐列比对 16 个导出列;有差异 ⇒ `columnDiffs+1`,并把差异列名去重排序后逗号拼进
 *  `diffColumns`(`''` = 无差异)。⇒ 命中即跳过的行,差异也**不会**静默消失。 */
const IMPORT_RECEIPT_FIELDS = {
  conv_overview: ['added', 'skipped', 'overwritten', 'protectedSkips'],
  deep_item: ['added', 'skipped', 'overwritten', 'protectedSkips', 'supersededRestored', 'columnDiffs', 'diffColumns'],
  kv: ['deepKeys', 'kvExtraKeys', 'skipped'],
  feedback_queue: ['added', 'duplicate', 'invalid'],
  persona_suggestions: ['added', 'duplicate', 'invalid'],
  session_meta: ['added', 'skipped', 'overwritten'],
  branch: ['added', 'skipped', 'overwritten'],
  vein_link: ['added', 'skipped'],
  conv_branch: ['added', 'skipped', 'overwritten'],
  memory_conflict: ['added', 'skipped'],
  branch_log: ['added', 'duplicate'],
  vein_suggestions: ['added', 'duplicate'],
  dsh_turns_raw: ['added', 'skipped', 'reason'],
  tree_snapshot: ['added', 'duplicate', 'skipped', 'bytes'],
  forgotten: ['added', 'skipped', 'applyBlocked'],
  inject_log: ['exported', 'reason'],
};

/** 全零的逐表回执骨架(16 条,与 `EXPORT_TABLES` 同源 ⇒ 漏一张表就红)。
 *  `missingSegment` = 包内缺该段(旧包全是 true);`never` 的表恒 false + 带 `reason`。
 *  字符串型字段(`reason`/`diffColumns`)初值是 `''`,计数型初值是 `0`(别让 `0` 混进字符串位)。 */
function emptyImportPerTable() {
  const out = {};
  for (const t of EXPORT_TABLES) {
    const e = { mode: t.mode, missingSegment: t.mode !== 'never' };
    for (const k of IMPORT_RECEIPT_FIELDS[t.name] || []) {
      e[k] = (k === 'reason' || k === 'diffColumns') ? String(t.reason || '') : 0;
    }
    out[t.name] = e;
  }
  return out;
}

/* ── 关系定位三档(1.9 · PLAN-1.9 §4 / RELATION-MAP §3)─────────────────────────
 * 口径(两件事别混,`RELATION-MAP §0`):本段是**数据面** ——「一条记忆条目与"当前会话"是什么关系」;
 * `relationshipProfile: neutral/companion/custom`(`genesis.js`)是**人格面**,不同物、不共用函数名。
 * 三档:`same-session` / `cross-session` / `unknown`;**固定 if 链、禁止并列**,
 * 且 `unknown` **先于** `cross-session` 判 —— 否则"外来包没有会话行"会被算成"跨会话",
 * 正是 ALIGN `:207` ① 要堵的静默污染。
 * 纯函数:只读 `item` + `ctx` + 经 `io` 注入的三个查询,**不写库、不 import 存储层** ⇒ 可离线单测。
 * `io = { overviewById(src,convId), branchOfConv(src,convId), hasSession(sessionId) }`(全部可缺省)。 */
export const RELATION_TIERS = ['same-session', 'cross-session', 'unknown'];
/** `reasons` 的**固定枚举序** —— 输出按它排序 ⇒ 快照(`JSON.stringify`)可直接比对。 */
export const RELATION_REASONS = [
  'superseded', 'same-conv', 'same-ns', 'same-branch', 'other-conv',
  'no-conv', 'no-src', 'unknown-src', 'conv-missing',
];
/** 已知来源域(RELATION-MAP §3.3 判据 2)。`src` 列是 TEXT **无 CHECK** ⇒ 白名单只能在这里判。 */
export const RELATION_KNOWN_SRC = ['dsh', 'dsweb', 'import', 'vein'];

/** 一条 `deep_item` 与"当前会话"的关系。
 *
 *  @param item  `deep_item` 行(至少 `conv_id`/`src`/`superseded_by`)
 *  @param ctx   `{ source, convId }` = **当前会话**,由调用方注入(存储层内部没有"当前会话"概念)
 *  @param io    `{ overviewById, branchOfConv, hasSession }`(缺省即"库内什么都查不到")
 *  @returns `{ tier, reasons[], evidence{}, profileVersion:1 }` —— 键序固定、reasons 按枚举序。
 *
 *  ⚠️ 空串必须先排除:`conv_id`/`src`/`branch_id` 的 DEFAULT 都是 `''` ⇒ 不先排除,
 *     `'' === ''` 会把"无来源"判成"同会话"(RELATION-MAP §3.1 已知坑)。
 *  ⚠️ 两侧枝都解析成 `trunk` 时**不算**同枝加强(trunk = "无信息"的默认值)。
 *  ⚠️ `superseded_by !== ''` **不改变 tier**,只在 reasons 里标 `superseded` ——
 *     关系与在役性是两轴(`deep_item` DDL 三态注释)。 */
export function sessionRelation(item = {}, ctx = {}, io = {}) {
  const it = item || {};
  const c = ctx || {};
  const str = (x) => String(x ?? '');
  const itemConvId = str(it.conv_id);
  const itemSrc = str(it.src);
  const ctxConvId = str(c.convId);
  const ctxSource = str(c.source) || RAW_SOURCE_DSH; // 调用方不给来源 ⇒ 按主会话域(文档写明的例外)
  const branchOf = typeof io.branchOfConv === 'function' ? io.branchOfConv : () => TRUNK_ID;
  const hasSession = typeof io.hasSession === 'function' ? io.hasSession : () => false;
  const overviewOf = typeof io.overviewById === 'function' ? io.overviewById : () => null;
  const itemBranch = str(branchOf(itemSrc || ctxSource, itemConvId) || TRUNK_ID);
  const ctxBranch = str(branchOf(ctxSource, ctxConvId) || TRUNK_ID);
  const reasons = [];
  // 已作废/被取代:关系照样判,只加一条短码(两轴分开)。
  if (str(it.superseded_by) !== '') reasons.push('superseded');
  let tier = 'unknown';
  let nsMatched = false;
  if (!itemConvId) {
    reasons.push('no-conv');            // 无来源会话(旧行 / 工具手写行)
  } else if (!itemSrc) {
    reasons.push('no-src');             // 来源为空:旧行,域不可判
  } else if (!RELATION_KNOWN_SRC.includes(itemSrc)) {
    reasons.push('unknown-src');        // 域不在白名单
  } else {
    const left = rawSessionCandidates(itemSrc, itemConvId);
    const right = rawSessionCandidates(ctxSource, ctxConvId);
    nsMatched = left.some((id) => right.includes(id));
    if (itemSrc === ctxSource && itemConvId === ctxConvId) {
      tier = 'same-session';            // 强判据优先:同域 + 同 conv_id
      reasons.push('same-conv');
    } else if (itemSrc === ctxSource && nsMatched) {
      // 命名空间回退:只在**同一来源域**内做 `import:<id>` 与裸 id 的双写法归一。
      // ⚠️ 跨域同 id **不算**同会话(镜像行;RAW_NS_SEP 的存在就是为了不让两边互相认领)。
      tier = 'same-session';
      reasons.push('same-ns');
    } else if (!overviewOf(itemSrc, itemConvId) && !hasSession(itemConvId)) {
      // 会话身份在库内无法证实 ⇒ unknown(**先于** cross-session,见上)。
      reasons.push('conv-missing');
    } else {
      tier = 'cross-session';
      reasons.push('other-conv');
      if (itemBranch === ctxBranch && itemBranch !== TRUNK_ID) reasons.push('same-branch');
    }
  }
  const evidence = {
    itemConvId,
    ctxConvId,
    itemBranch,
    ctxBranch,
    src: itemSrc,
    nsMatched: Boolean(nsMatched),
  };
  return { tier, reasons: RELATION_REASONS.filter((r) => reasons.includes(r)), evidence, profileVersion: 1 };
}

/** 批量形态:三档计数 + 逐条结果(ALIGN `:205`「关系定位三档快照」的落点)。
 *  `counts` 的键序固定(same-session / cross-session / unknown)⇒ 快照稳定。 */
export function sessionRelationBatch(items = [], ctx = {}, io = {}) {
  const counts = { 'same-session': 0, 'cross-session': 0, unknown: 0 };
  const list = (Array.isArray(items) ? items : []).map((item) => {
    const rel = sessionRelation(item, ctx, io);
    counts[rel.tier] += 1;
    return {
      id: String((item && item.id) ?? ''),
      tier: rel.tier,
      reasons: rel.reasons,
      evidence: rel.evidence,
      profileVersion: rel.profileVersion,
    };
  });
  return { counts, items: list, profileVersion: 1 };
}

/** `persona.hist.` / `persona.log.` 的**出站脱敏**(1.9 · 安全不变量)。
 *
 *  为什么必须做:`GET /export`(api.js:3540)的渠道分流只脱敏 `bundle.persona`
 *  (`personaForRead`:经代理删掉 `sealPhrase`),它**不认识** v3 新加的 kv 段 ——
 *  而 `persona.hist.<ts>` 的值是**整份人格快照**(api.js:803-804),逐字含承诺句;
 *  `persona.log.<ts>` 的 `keys`/`sample` 也带该字段名与前 60 字。原样放进包 = 一条旁路,
 *  把「承诺句只在本机显示」的既有判据绕过去(tests/branch.test.mjs 7.9 就是这条判据的守卫;
 *  实测原样导出 ⇒ 经代理的 `/export` 响应体含原句 + 含 `sealPhrase`,那两条断言必红)。
 *  ⇒ 在**出站这一层**剥掉 `sealPhrase`:库里的行、settings.json、历史存档**一个字节都不动**
 *  (与本文件其它"读面脱敏"同一纪律:过滤只发生在出站)。
 *  ⚠️ 语义代价(已写进交付物):跨机导入的 `persona.hist.` 不再含承诺句 —— 这正是要的:
 *  承诺句是"本机主人亲手敲过"的凭证,不该随包迁移;本机备份仍可从包级 `persona` 拿到它。
 *  ⚠️ 非 JSON / 解析失败的值**不猜**,原样返回(不出站过滤器里吞数据)。 */
function redactPersonaSecret(value) {
  const raw = String(value ?? '');
  if (!raw.includes('sealPhrase')) return raw;
  let o;
  try { o = JSON.parse(raw); } catch { return raw; }
  if (!o || typeof o !== 'object') return raw;
  if (o.persona && typeof o.persona === 'object') delete o.persona.sealPhrase;
  if (Array.isArray(o.keys)) o.keys = o.keys.filter((k) => k !== 'sealPhrase');
  if (typeof o.sample === 'string' && o.sample.includes('sealPhrase')) delete o.sample;
  return JSON.stringify(o);
}

function mapRow(r) {
  return {
    conv_id: r.conv_id,
    source: r.source,
    title: r.title,
    started_at: r.started_at,
    updated_at: r.updated_at,
    domain_tags: safeJson(r.domain_tags, []),
    category: r.category,
    keywords: safeJson(r.keywords, []),
    summary: r.summary,
    heat: r.heat,
    importance: r.importance,
    last_hit_at: r.last_hit_at,
    hit_count: r.hit_count,
    overview_ok: !!r.overview_ok,
    origin: r.origin,
    title_locked: !!r.title_locked,
    title_by: r.title_by || '',
  };
}

function safeJson(s, fb) {
  try {
    return JSON.parse(s);
  } catch {
    return fb;
  }
}

function mapSuggestion(r) {
  return {
    id: r.id,
    created_at: r.created_at,
    kind: r.kind,
    value: r.value,
    note: r.note,
    evidence: safeJson(r.evidence, {}),
    status: r.status,
  };
}
