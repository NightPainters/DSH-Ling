// 内存请求/响应和模型替身；不监听端口，不访问运行中 profile。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const home = fs.mkdtempSync(join(tmpdir(), 'ling-surgery-test-'));
process.env.DSH_HOME = home;
delete process.env.DSH_LING_GUARD;
try {
  const { isLocalSurgeryRequest, requireSurgery, listSurgeryEvents } = await import('../lib/host/surgery.js');
  const { registerApi } = await import('../lib/host/api.js');
  const file = join(home, 'surgery.log');
  const settings = { get: () => ({ persona: { sealed: true, sealPhrase: 'test-only' } }) };
  const headers = { host: '127.0.0.1', 'user-agent': 'local browser' };
  const peer = remoteAddress => ({ socket: { remoteAddress } });
  for (const addr of ['127.0.0.1', '::1', '::ffff:127.0.0.1', undefined]) {
    assert.equal(isLocalSurgeryRequest(headers, peer(addr)), true);
    assert.equal(isLocalSurgeryRequest({}, peer(addr)), false);
    assert.equal(isLocalSurgeryRequest({ ...headers, 'x-real-ip': '127.0.0.1' }, peer(addr)), false);
  }
  assert.equal(isLocalSurgeryRequest(headers, peer('192.0.2.1')), false);
  assert.equal(listSurgeryEvents(50, { file }).chain.ok, true);
  requireSurgery(headers, {}, { settings, logFile: file });
  assert.equal(listSurgeryEvents(50, { file }).events[0].peer, 'unknown');
  // 以下只测已通过外层 guard 的 handler；guard 有独立测试。
  process.env.DSH_LING_GUARD = 'off';
  const routes = new Map();
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  let calls = 0;
  const llm = { async *stream() {
    if (++calls === 1) { started.resolve(); await release.promise; }
    yield { type: 'text-delta', text: calls === 2 ? ' \n ' : '短句' };
  } };
  const webServer = { register(r) { routes.set(r.path, r.handler); return () => routes.delete(r.path); } };
  const dispose = registerApi({ get: k => ({ llm, webServer })[k] }, { gate: { recentSessionId: () => 'recent' }, memory: { kvSet() {}, listOverviews: () => [], fingerprint: () => '' }, settings }, { surgeryLog: file });
  function fire(path, body) {
    const url = '/api/dsh-ling' + path;
    const req = Object.assign(new EventEmitter(), peer('127.0.0.1'), { headers, url, method: body ? 'POST' : 'GET', complete: true });
    const res = Object.assign(new EventEmitter(), { setHeader() {}, end(payload) { this.body = JSON.parse(payload); } });
    const done = routes.get(url)(req, res);
    req.emit('data', Buffer.from(JSON.stringify(body || {}))); req.emit('end');
    return { req, res, done };
  }
  try {
    const read = fs.readFileSync;
    try {
      fs.readFileSync = (path, ...args) => {
        if (path === file) throw Object.assign(new Error('EACCES: ' + file), { code: 'EACCES', errno: -13 });
        return read(path, ...args);
      };
      syncBuiltinESMExports();
      const r = fire('/surgery/events'); await r.done;
      assert.equal(r.res.statusCode, 503);
      assert.equal(r.res.body.reason, 'unreadable'); assert.equal(r.res.body.chain.ok, false);
      assert.match(r.res.body.message, /EACCES/); assert.equal(r.res.body.file, 'surgery.log');
      assert.ok(!JSON.stringify(r.res.body).includes(JSON.stringify(home).slice(1, -1)));
    } finally { fs.readFileSync = read; syncBuiltinESMExports(); }
    const draft = (sessionId) => fire('/persona/draft', { sessionId });
    const first = draft('A'); await Promise.race([started.promise, first.done.then(() => { throw Error(JSON.stringify(first.res.body)); })]);
    const busy = draft('A'); await busy.done; assert.equal(busy.res.body.reason, 'busy');
    const empty = draft('B'); await empty.done; assert.equal(empty.res.body.reason, 'empty-reply');
    first.res.emit('close'); release.resolve(); await first.done; assert.equal(first.res.body, undefined);
    const fast = draft('A'); await fast.done; assert.equal(fast.res.body.reason, 'too-fast');
    const normal = draft('C'); await normal.done; assert.deepEqual(normal.res.body.candidates, ['短句']);
    assert.equal(calls, 3);
  } finally { release.resolve(); dispose(); }
  console.log('E1/E2/E3: socket, unknown peer, ENOENT/EACCES and safe 503 passed');
  console.log('E4/E5a: busy, cooldown, disconnect and empty-reply passed');
} finally { fs.rmSync(home, { recursive: true, force: true }); }
