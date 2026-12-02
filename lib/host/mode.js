// dsh-ling host — mode service (D1/D2/D6): 模式只调「推理等级」。
//
// 语义(2026-09-12 变更):**模式切换不再修改模型选项**。
//   工作模式 = 推理等级 max;生活模式 = 推理等级 high(1.8.0 · M7 起,原为 low);模型由用户自己在
//   DSH 左下角/右上角选择,插件原样保留、绝不改写。
//   平台 API 的硬约束:`sessionController.selectModel` 与
//   `agentDefaultModel.saveSelection` 都要求完整的 {provider, model}
//   (只有 reasoningEffort 是可选字段)→ 因此做法是「**先读当前选择,原样带回去,
//   只替换 reasoningEffort**」;读不到当前模型时**宁可不调用**,也不凭空指定模型。
import { svc } from './util.js';

export const KNOWN_MODES = ['work', 'life'];
export const MODE_LABEL = { work: '工作', life: '生活' };
/** 各模式的默认推理等级(可在 settings.mode.mapping.<mode>.effort 覆盖)。 */
export const MODE_EFFORT = { work: 'max', life: 'high' };
const EFFORTS = ['max', 'high', 'low', 'off'];

export function isEffort(v) {
  return EFFORTS.includes(v);
}

/** 解析模式的推理等级(唯一由模式决定的东西)。 */
export function resolveModeEffort(settings, modeKey) {
  const m = settings?.mode?.mapping?.[modeKey] || {};
  if (isEffort(m.effort)) return m.effort;
  return MODE_EFFORT[modeKey] || 'low';
}

/**
 * 兼容旧的调用形状:仍返回 `{ reasoningEffort }` ——
 * **不再返回 provider/model**(那是"改模型"的来源)。
 */
export function resolveModeConfig(settings, modeKey) {
  return { reasoningEffort: resolveModeEffort(settings, modeKey) };
}

/**
 * 读当前生效的模型选择,只取 provider/model 用于"原样带回"。
 * 读不到 → null(调用方据此放弃改档位,而不是替代用户选模型)。
 */
export function currentModelSelection(ctx) {
  const adm = svc(ctx, 'agentDefaultModel');
  const sel = adm && typeof adm.currentSelection === 'function' ? adm.currentSelection() : null;
  if (sel && sel.provider && sel.model) return { provider: String(sel.provider), model: String(sel.model) };
  return null;
}

// 按插件实例的 gate 隔离；服务先注册，API 装配时才拿到 binder 的延迟钩子。
const commitObservers = new WeakMap();
export function observeModeCommit(gate, observer) {
  commitObservers.set(gate, observer);
  return () => { if (commitObservers.get(gate) === observer) commitObservers.delete(gate); };
}

/** 选择形状校验:provider/model 都是非空字符串才算有效。 */
function usableSelection(sel) {
  return sel
    && typeof sel.provider === 'string' && sel.provider.length > 0
    && typeof sel.model === 'string' && sel.model.length > 0
    ? sel : null;
}

async function sessionSelection(controller, sessionId) {
  try {
    const result = await controller.resolveAgent(sessionId);
    const agent = result?.agent;
    // 新平台:agent.model.current() 是方法。
    if (agent && agent.model && typeof agent.model.current === 'function') {
      const sel = usableSelection(agent.model.current());
      if (sel) return sel;
    }
    // 老平台 0.2.1-rc.3:controller.agents.selectionFor(agent) 返回 { get current }(getter
    // 属性,不是方法);未注册 projection 时可能抛错 ⇒ 留在本 try/catch 内。
    if (controller && controller.agents && typeof controller.agents.selectionFor === 'function') {
      const track = controller.agents.selectionFor(agent);
      return usableSelection(track?.current);
    }
    return null;
  } catch { return null; }
}

/**
 * @param {object} [opts]  P3-A(2026-09-29) 加的调用方选项,缺省 = 只改本会话(不写全局默认)。
 * @param {boolean} [opts.setDefault]  是否把全局 `mode.lastMode` 一起改掉(=「设为新会话默认」)。
 *   **全局写点只剩 `/mode/toggle` 的 `!sessionId` 分支**(`defaultOnly:true` 或无最近会话;
 *   它在端点内直接写 `lastMode`,不走本函数的 opts);会话路径一律 false。
 * @param {?{provider:string,model:string}} [opts.keepModel]  调用方自带的「当前模型」。
 *   也可传延迟读函数；未传时只读目标会话，读取时点是实际提交而非入队。
 * @param {boolean} [opts.syncEffort]  是否同步推理等级,默认 true(模式的实质就是它)。
 */
async function doApply(ctx, memory, settings, sessionId, modeKey, opts = {}) {
  const reasoningEffort = resolveModeEffort(settings.get(), modeKey);
  const controller = svc(ctx, 'sessionController');
  let warning;
  if (opts.syncEffort === false) {
    warning = 'effort-sync-skipped';
  } else if (controller && typeof controller.selectModel === 'function') {
    const keep = typeof opts.keepModel === 'function' ? await opts.keepModel()
      : opts.keepModel ?? await sessionSelection(controller, sessionId);
    if (!keep || !keep.provider || !keep.model) {
      warning = 'unknown-current-model; 推理等级未同步(拒绝替用户指定模型)';
      console.debug('[dsh-ling]', warning);
    } else {
      // 平台 `selectModel` 的副作用:除改目标会话外,还会 **fire-and-forget** 地把本次选择
      // 写成**全局默认模型**(dsh-api-session-controller lib/types/commands.js)。器灵的契约是
      // 「模式只调推理等级,模型原样保留」⇒ 先拍一份全局默认快照,调完(无论成功还是抛错)在
      // finally 里原样写回。`saveSelection` 按提交顺序串行(`this.saves` 链)⇒ "先污染、后恢复"
      // 两笔不会乱序;恢复失败只记日志,不改变本次 warning / 返回值语义。
      const adm = svc(ctx, 'agentDefaultModel');
      let prevDefault;
      try {
        const sel = adm && typeof adm.currentSelection === 'function' ? adm.currentSelection() : null;
        if (sel && sel.provider && sel.model) prevDefault = { ...sel };
      } catch (e) {
        console.debug('[dsh-ling] global default snapshot failed', String(e?.message ?? e));
      }
      try {
        await controller.selectModel({
          sessionId,
          provider: keep.provider,
          model: keep.model,
          reasoningEffort,
        });
      } catch (e) {
        // 平台拒绝(模型不可用、busy 等):模式仍照常记录生效(UI/记忆语义先走),
        // 以 warning 返回,不把整个操作判失败。
        warning = 'selectModel failed: ' + String(e?.message ?? e);
        console.debug('[dsh-ling] selectModel warning', warning);
      } finally {
        // 只有"确实会写进不一样的值"才回写,避免同档位重复写盘:
        // 平台这次将写的是 {provider: keep.provider, model: keep.model, reasoningEffort};
        // 三项都与快照相同 ⇒ 全局默认本来就没变,无需恢复。
        const unchanged = prevDefault
          && String(prevDefault.provider) === String(keep.provider)
          && String(prevDefault.model) === String(keep.model)
          && String(prevDefault.reasoningEffort ?? '') === String(reasoningEffort);
        if (prevDefault && adm && typeof adm.saveSelection === 'function' && !unchanged) {
          try {
            await adm.saveSelection(prevDefault);
          } catch (e) {
            console.debug('[dsh-ling] global default restore failed', String(e?.message ?? e));
          }
        }
      }
    }
  } else {
    warning = 'no-sessionController; mode recorded only';
  }
  memory.setSessionMode(sessionId, modeKey);
  let lastMode = settings.get().mode?.lastMode;
  if (opts.setDefault === true) {
    const s = await settings.update({ mode: { lastMode: modeKey } }); // 全局默认写点:仅显式 `setDefault` = `true` 才到这里(rc.4 仓内无调用点)
    lastMode = s.mode.lastMode;
  }
  return { ok: true, warning, sessionId, mode: modeKey, reasoningEffort, lastMode };
}

/**
 * Apply mode to a session (D4): running → queue (returns queued), idle → apply now.
 *
 * @param {object} [opts] 见 doApply。缺省 `{setDefault:false}`：只改本会话；改全局必须显式 `true`，而 rc.4 仓内没有这样的调用点。
 */
export async function applyModeToSession(ctx, gate, memory, settings, sessionId, modeKey, opts = {}) {
  if (!sessionId) return { ok: false, reason: 'no-session-id' };
  if (!KNOWN_MODES.includes(modeKey)) return { ok: false, reason: `unknown-mode:${modeKey}` };
  const merged = { setDefault: false, ...opts };
  const commit = async () => {
    const result = await doApply(ctx, memory, settings, sessionId, modeKey, merged);
    await commitObservers.get(gate)?.(sessionId, currentMode(memory, settings, sessionId));
    return result;
  };
  if (gate.enqueueIfRunning(sessionId, commit)) return { ok: true, queued: true, running: true, sessionId, mode: modeKey };
  return await commit();
}

/** Current mode for a session: session_meta → settings.lastMode. */
export function currentMode(memory, settings, sessionId) {
  const meta = sessionId ? memory.sessionMeta(sessionId) : null;
  if (meta && meta.mode && KNOWN_MODES.includes(meta.mode)) return meta.mode;
  const last = settings.get().mode?.lastMode;
  return KNOWN_MODES.includes(last) ? last : 'life';
}
