import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerApi } from '../lib/host/api.js';
import { registerModeService } from '../lib/host/mode-service.js';
import { FreezeGate } from '../lib/host/freeze.js';
import { SettingsFile } from '../lib/host/settings-file.js';
import { expectedCookieName } from '../lib/host/guard.js';

const sid = 'target';
const local = { provider: 'private', model: 'custom' };
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'ling-mode-commit-'));
  const old = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  t.after(() => { if (old === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = old; rmSync(home, { recursive: true, force: true }); });
  const settings = new SettingsFile(join(home, 'data'));
  const events = [], calls = [], defaultSaves = [], routes = new Map(), modes = new Map();
  // 全局默认模型的"盘上值":平台 currentSelection() 读它,selectModel 的 fire-and-forget
  // saveSelection 会改写它;测试可经 fixture 返回值读写(模拟用户事先选的默认档位)。
  let currentDefault = { provider: 'global', model: 'default' };
  let selectError = null;
  const hasTurns = new Set();
  const memory = { setSessionMode(id, m) { modes.set(id, m); events.push('write:'+m); }, sessionMeta: id => ({ mode: modes.get(id) }), kvGet() {}, kvSet() {}, hasUserTurns: id => hasTurns.has(id) };
  const gate = new FreezeGate({ onFlush: () => events.push('flush:'+modes.get(sid)) });
  const rebindAllCalls = [];
  const PROBE_SIDS = ['busy', 'idle', 'used', 'fresh'];
  const modeHooks = {
    rebindSession(id, mode) { assert.equal(id, sid); events.push('bind:'+mode+':'+modes.get(id)); },
    // D4:全局分支把资格判据交给 binder 自己逐 sid 求值;这里对每个探针会话求一次,
    // 断言"此刻谁可以被重绑"—— running 的不许,没真人输入且空闲的才许。
    rebindAll(mode, isEligible) {
      rebindAllCalls.push({
        mode,
        eligible: PROBE_SIDS.filter(id => { try { return !!isEligible(id); } catch { return false; } }),
      });
    },
  };
  const adm = {
    currentSelection: () => ({ ...currentDefault }),
    // 平台按提交顺序串行;fixture 只需"按调用顺序记一笔 + 立刻生效",顺序断言即靠这个数组。
    saveSelection: async next => { defaultSaves.push({ ...next }); currentDefault = { ...next }; },
  };
  const ctrl = {
    resolveAgent: async id => { assert.equal(id, sid); return { agent: { model: { current: () => local } } }; },
    selectModel: async req => {
      calls.push(req);
      // 平台副作用(commands.js selectModel):selectModel 会把本次选择 fire-and-forget 写成全局默认
      await adm.saveSelection({ provider: req.provider, model: req.model,
        ...(req.reasoningEffort ? { reasoningEffort: req.reasoningEffort } : {}) });
      if (selectError) throw selectError;
    },
  };
  const services = { sessionController: ctrl, agentDefaultModel: adm, webServer: { register(r) { routes.set(r.path,r.handler); return () => routes.delete(r.path); } } };
  const ctx = { get: n => services[n], provide: (n, api) => { services[n] = api; } };
  registerModeService(ctx, { gate, memory, settings });
  t.after(registerApi(ctx, { gate, memory, settings, modeHooks }, {}));
  async function post(mode) {
    const req = new EventEmitter(); req.method = 'POST'; req.url = '/api/dsh-ling/mode/toggle';
    const host = '127.0.0.1:3080'; req.headers = {host, 'user-agent':'Mozilla/5.0 Firefox/156.0', cookie:expectedCookieName(host)+'=1'};
    const res = {setHeader(){}, end(body){this.body = body;}};
    const done = routes.get(req.url)(req, res);
    req.emit('data',Buffer.from(JSON.stringify({sessionId:sid,mode}))); req.emit('end'); await done;
    assert.equal(res.statusCode,200,res.body); return JSON.parse(res.body);
  }
  // 全局默认分支:无 sessionId + defaultOnly + confirm:true(不带 confirm 只回预览、一字节不写)
  async function postGlobal(mode) {
    const req = new EventEmitter(); req.method = 'POST'; req.url = '/api/dsh-ling/mode/toggle';
    const host = '127.0.0.1:3080'; req.headers = {host, 'user-agent':'Mozilla/5.0 Firefox/156.0', cookie:expectedCookieName(host)+'=1'};
    const res = {setHeader(){}, end(body){this.body = body;}};
    const done = routes.get(req.url)(req, res);
    req.emit('data',Buffer.from(JSON.stringify({defaultOnly:true,confirm:true,mode}))); req.emit('end'); await done;
    assert.equal(res.statusCode,200,res.body); return JSON.parse(res.body);
  }
  return {
    gate, ctrl, events, calls, post, postGlobal, rebindAllCalls, service: services['dsh-ling/mode'],
    markUserTurns: id => hasTurns.add(id),
    defaultSaves,
    get currentDefault() { return { ...currentDefault }; },
    set currentDefault(v) { currentDefault = { ...v }; },
    /** 让假 selectModel 在模拟完平台副作用之后抛错(验证 finally 仍把全局默认写回)。 */
    failSelectModel(e) { selectError = e; },
  };
}
test('route preserves target provider and model', async t => {
  const x = fixture(t); assert.equal((await x.post('work')).ok,true);
  assert.deepEqual(x.calls,[{sessionId:sid,...local,reasoningEffort:'max'}]);
});
test('unreadable target records mode without selecting global', async t => {
  const x = fixture(t); x.ctrl.resolveAgent = async () => {throw Error('unavailable');};
  const r = await x.post('work'); assert.deepEqual(x.calls,[]); assert.match(r.warning,/unknown-current-model/); assert.equal(x.gate.snapshotOf(sid).mode,'work');
});
test('queued route commits before idle flush', async t => {
  const x = fixture(t); x.gate.setRunning(sid,true);
  let release; const barrier = new Promise(r=>{release=r;});
  x.ctrl.selectModel = () => barrier;
  assert.equal((await x.post('work')).queued,true); assert.deepEqual(x.events,[]);
  x.gate.setRunning(sid,false); await Promise.resolve();
  try { assert.deepEqual(x.events,[]); } finally { release(); }
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(x.events,['write:work','bind:work:work','flush:work']);
  assert.equal(x.gate.snapshotOf(sid).mode,'work');
});
test('cross-plugin commit rebinds and rebuilds snapshot', async t => {
  const x = fixture(t); const r = await x.service.applyMode(sid,'life',{keepModel:local}); assert.equal(r.ok,true);
  assert.deepEqual(x.events,['write:life','bind:life:life']); assert.equal(x.gate.snapshotOf(sid).mode,'life');
});
test('session effort switch does not pollute the global default', async t => {
  const x = fixture(t);
  x.currentDefault = { provider: 'global', model: 'default', reasoningEffort: 'low' };
  const before = { ...x.currentDefault };
  const r = await x.post('work');
  assert.equal(r.ok, true);
  // ① 目标会话的模型原样带回,只换本次档位
  assert.deepEqual(x.calls, [{ sessionId: sid, ...local, reasoningEffort: 'max' }]);
  // ② 全局默认必须回到调用前的快照(不能被这次会话切档顺手改成 private/custom/max)
  assert.deepEqual(x.currentDefault, before);
  // ③ 平台副作用先污染、finally 再写回:两次 saveSelection 的值与顺序都要对
  assert.deepEqual(x.defaultSaves, [
    { provider: 'private', model: 'custom', reasoningEffort: 'max' },
    before,
  ]);
});
test('selectModel failure still restores the global default', async t => {
  const x = fixture(t);
  x.currentDefault = { provider: 'global', model: 'default', reasoningEffort: 'low' };
  const before = { ...x.currentDefault };
  x.failSelectModel(Error('busy'));
  const r = await x.post('work');
  assert.equal(r.ok, true);
  assert.match(r.warning, /selectModel failed/);
  // 平台副作用已污染全局默认,但 finally 仍必须把它原样写回
  assert.deepEqual(x.currentDefault, before);
  assert.deepEqual(x.defaultSaves, [
    { provider: 'private', model: 'custom', reasoningEffort: 'max' },
    before,
  ]);
});
// D4 回归(2026-12-01):queued commit 卡在 selectModel 里时,同一会话重新进入 running。
// 提交返回后**不许**当场重绑工具面 + 失效快照 —— 这两件事必须整体排进 gate 队列,
// 等**下一个** idle 边沿再一起做;否则用户会在新一轮中途看到工具面从 13 件变 8 件。
test('re-entry while a queued commit is in flight defers rebind to the next idle edge', async t => {
  const x = fixture(t);
  x.gate.markSnap(sid, { text: 'frozen-before', mode: 'life' }); // 观察"快照是否被失效"
  x.gate.setRunning(sid, true);
  let release; const barrier = new Promise(r => { release = r; });
  x.ctrl.selectModel = () => barrier;
  assert.equal((await x.post('work')).queued, true);
  assert.deepEqual(x.events, []);
  // idle 边沿开始 drain:commit 卡在 selectModel 里(**提交尚未完成**)
  x.gate.setRunning(sid, false);
  await Promise.resolve();
  assert.deepEqual(x.events, []);
  // 提交还没返回,同一会话又跑起来(模拟平台在新一轮里重入)
  x.gate.setRunning(sid, true);
  release();
  await new Promise(r => setImmediate(r));
  // ① 这一轮内:没有重绑(事件里没有任何新的 bind:*),快照原封不动、也没被标 stale
  assert.deepEqual(x.events, ['write:work']);
  assert.equal(x.gate.snapshotOf(sid).text, 'frozen-before');
  assert.equal(x.gate.snapshotOf(sid).stale, false);
  assert.equal(x.gate.snapshotOf(sid).mode, 'life');
  // ② 下一个 idle 边沿:重绑 + 失效快照一起发生,之后才是 idle flush
  x.gate.setRunning(sid, false);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(x.events, ['write:work', 'bind:work:work', 'flush:work']);
  assert.equal(x.gate.snapshotOf(sid).stale, false);
  assert.equal(x.gate.snapshotOf(sid).mode, 'work'); // 快照已按新档位重建
});

test('legacy runtime reads selection from controller.agents.selectionFor', async t => {
  const x = fixture(t);
  // 0.2.1-rc.3:resolveAgent 的 agent 上没有 model;读口是 controller.agents.selectionFor(agent)
  // 返回对象的 current 是 getter 属性(不是方法)。
  x.ctrl.resolveAgent = async id => { assert.equal(id, sid); return { agent: {} }; };
  x.ctrl.agents = {
    selectionFor: () => ({ get current() { return { provider: 'legacy', model: 'old-shape' }; } }),
  };
  const r = await x.post('work');
  assert.equal(r.ok, true);
  assert.deepEqual(x.calls, [{ sessionId: sid, provider: 'legacy', model: 'old-shape', reasoningEffort: 'max' }]);
});
test('agent.model.current wins over legacy selectionFor when both exist', async t => {
  const x = fixture(t);
  x.ctrl.resolveAgent = async id => {
    assert.equal(id, sid);
    return { agent: { model: { current: () => ({ provider: 'new', model: 'new-shape' }) } } };
  };
  // 老读口若被错误地先调用,会直接抛错 → 该用例失败,确保新形状优先。
  x.ctrl.agents = { selectionFor: () => { throw Error('legacy selection must not be used'); } };
  const r = await x.post('work');
  assert.equal(r.ok, true);
  assert.deepEqual(x.calls, [{ sessionId: sid, provider: 'new', model: 'new-shape', reasoningEffort: 'max' }]);
});

// D4 全局分支回归(2026-12-02 第二轮 delta 复审发现):全局切档会给"还没有真人输入"的会话
// 重绑工具面。**正在跑的会话不许在此刻重绑** —— 否则工具面会在它新一轮中途从 13 件变 8 件,
// 与 queued 提交那条路是同一个缺陷。判据必须同时看 hasUserTurns 与 isRunning:
//   · 有真人轮次  → 不跟随(它有自己的模式)
//   · 无真人轮次但 running → 不在此刻动(等下一个 idle 边沿)
//   · 无真人轮次且空闲 → 允许
test('global switch rebinds only idle sessions without user turns (D4 global branch)', async t => {
  const x = fixture(t);
  x.gate.setRunning('busy', true);
  x.gate.setRunning('idle', false);
  x.markUserTurns('used');
  const r = await x.postGlobal('work');
  assert.equal(r.ok, true);
  assert.equal(r.applied, 'default-only');
  assert.deepEqual(x.rebindAllCalls, [{ mode: 'work', eligible: ['idle', 'fresh'] }]);
});
