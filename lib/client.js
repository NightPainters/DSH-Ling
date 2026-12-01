// dsh-ling client v4 (browser half) — single-file bundle for __ModuleLoader__.
// Two mount points:
//   1) conversation.session.header.utilities (session scope) — per-session
//      work/life toggle. Occupant receives the standard prop `sessionId`
//      (dsh-client-ui-session SessionStandardProps), so it always targets the
//      session being viewed (no host heuristic).
//   2) sidebar.footer.action (root scope) — global DEFAULT-mode control,
//      visible even on the blank/new-conversation view (D2 follow source).
// Interactions: left-click = toggle; hover 1.5s = menu; contextmenu suppressed.
(function () {
  if (typeof window === 'undefined' || !window.__ModuleLoader__) return;
  // ⚠️ 下面这个 id 必须【逐字等于本包的 npm 包名】。客户端模块表以「包名」为 row id
  // (dsh-client-modules/lib/index.js:884 graphRow(packageName,…) → :649-652 取 record.entry.id),
  // 而注册 id 是脚本自己报的;两者不符时,客户端判定"该 row 的模块没到货",会回退去取
  // 单资源 URL 把同一份字节**再执行一遍**(client.js:624-626、:639-640),第二次注册撞上
  // this.factories 去重守卫 ⇒ 抛 `client-modules: duplicate factory registration for "…"`
  // ⇒ `web boot: 1 entry did not activate` ⇒ **前端整片黑屏**(2026-09-26 改名事故实测两次)。
  // 对照:@linxin666/* 与 dsh-better-sidebar 的 bundle 都逐字写自己的完整包名。
  // ⇒ 包名一旦再改,这里必须同批改;tests/unit.mjs 有断言守着。
  window.__ModuleLoader__.load({
    id: '@nightpainters/dsh-ling',
    factory: function (require) {
      var React = null;
      try { React = require('react'); } catch (e) { React = null; }
      var module = { exports: {} };
      var exports = module.exports;

      var API = '/api/dsh-ling';

      // ---------------- 导入切批(纯函数,无副作用) ----------------
      // S9(2026-09-29 导入批失败 4MiB):服务端 readBody() 按【字节】封顶 4MiB
      // (lib/host/api.js:139),而旧客户端按【条数】切批(batch = 200)⇒ 两端判据不同单位:
      // 186 条 / 4.89MB 被打成整批一发 ⇒ 超限 ⇒ 连接被 reset ⇒ 界面错报「批失败(网关)」。
      // 现改为【条数 × 字节】双限:字节上限留 1MiB 余量给数组封套与 JSON 转义。
      // ⚠️ 这两个函数必须留在 factory 作用域(不能塞进 bGo.onclick):V1 用例经
      // tests/vm-light.mjs 的 contextify 加载本文件后,从 exports.__test__ 取名直调。
      var BATCH_MAX_BYTES = 3 * 1024 * 1024;   // 服务端 4 MiB;留 1 MiB 余量给封套与转义
      var BATCH_MAX_ITEMS = 200;               // 保留旧条数上限(小条目时行为与旧版一致)
      // 精确 UTF-8 字节数。⚠️ 不许用 s.length 冒充(CJK 3 字节、emoji 代理对 4 字节),
      // 也不许依赖 TextEncoder/TextDecoder —— 本文件要能在测试沙箱
      // (tests/vm-light.mjs 的白名单式 sandbox,无 TextEncoder)里跑。
      function utf8Len(s) {
        var t = s === null || s === undefined ? '' : String(s);
        var n = 0;
        for (var i = 0; i < t.length; i++) {
          var c = t.charCodeAt(i);
          if (c < 0x80) n += 1;
          else if (c < 0x800) n += 2;
          else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < t.length) {
            var d = t.charCodeAt(i + 1);
            if (d >= 0xDC00 && d <= 0xDFFF) { n += 4; i += 1; }  // 代理对(emoji 等)
            else n += 3;                                         // 落单高代理 ⇒ U+FFFD(3 字节)
          } else n += 3;                                         // BMP 3 字节 / 落单低代理 ⇒ U+FFFD
        }
        return n;
      }
      // 字节 ⇒ 人读口径(C2 进度文案用)
      function fmtBytes(n) {
        var b = Number(n) || 0;
        if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
        return (b / 1024 / 1024).toFixed(1) + ' MB';
      }
      /** 服务端**回执里的**单次上限 ⇒ 人话(B / 2026-09-29:413 文案要说清"上限是多少")。
       *  ⚠️ 数字**只许来自回执**(`r.limit`):客户端不镜像服务端的那个常量(C5 / C-1 的同一条命门 ——
       *  两处各写一个"4 MB",将来服务端改上限时必漂移);回执没带就如实说"没给",绝不猜一个数顶上。 */
      function fmtLimitMB(limit) {
        var n = Number(limit);
        if (!(n > 0)) return '上限未随回执返回';
        return (Math.round(n / 1024 / 1024 * 10) / 10) + ' MB';
      }

      // ---------------- 推理档位:四档映射(rc.4 · M22-2 / ALIGN-v2 §C.2) ----------------
      // ⚠️ 值表与标签表都**在这一个地方显式写死**,并且**不许**去引用/镜像 `lib/host/mode.js:16`
      //   那张从强到弱的档位表(`['max','high','low','off']`):滑块是 0…3 从左到右 **弱→强**,
      //   拿那张表当滑块顺序 ⇒ index 0 = max、index 2 = low,而契约 C.6-1 要求默认 life 档落在
      //   **index 2 = `high`**(MUT-C6 就是这个变异)。两张表语义相反,必须各自显式写。
      // 值表:下标 = 滑块 value(0…3);四条与后端 `GET/POST /mode/effort` 的合法值**逐一对应**
      //       (`{ ok, efforts:['off','low','high','max'] }`;顺序不同 ⇒ 本卡按"读不到"处理)。
      var EFFORT_VALUES = ['off', 'low', 'high', 'max'];
      // 标签表(人类可读):**键 = 后端四值**,值 = 屏幕上给人看的话。四个 tick 的文案与
      // `aria-valuetext` 都只从这张表取(同一个下标 ⇒ 同一个词),不许两处各写一份。
      var EFFORT_LABELS = { off: '省电', low: '均衡', high: '深入', max: '极致' };
      // 展示序(派生态,等于"值表逐条取标签表",不另写第三份表):
      var EFFORT_TICKS = EFFORT_VALUES.map(function (v) { return EFFORT_LABELS[v]; });
      /** 后端值 ⇒ 滑块下标;不是四值之一 ⇒ -1(调用方据此**不猜**、不兜底)。 */
      function effortIndexOf(value) {
        return typeof value === 'string' ? EFFORT_VALUES.indexOf(value) : -1;
      }
      /** 滑块下标 ⇒ 人类标签;越界/无对应 ⇒ ''(调用方据此不写 `aria-valuetext`)。 */
      function effortLabelOf(i) {
        var v = EFFORT_VALUES[i];
        return (typeof v === 'string' && EFFORT_LABELS[v]) ? EFFORT_LABELS[v] : '';
      }

      /**
       * 「导入记忆包」的请求载荷 —— **唯一来源**(handler 只许用它,不许自己拼一份)。
       * 已定型时，两种导入都需要顶层 unlock；取消或空白则不发请求。
       * persona 只表示是否覆盖人格，与手术门独立。
       */
      function importPayloadOf(bundle, applyPersona, phrase, opts) {
        var u = typeof phrase === 'string' ? phrase.trim() : '';
        if (opts && opts.sealed === true && !u) return null;
        var out = { bundle: bundle };
        if (applyPersona) out.persona = true;
        if (u) out.unlock = u;
        return out;
      }
      // 从 from 起切一批 ⇒ { list, next, bytes }。bytes 口径 = JSON.stringify(每条)的
      // UTF-8 字节 + 1(数组逗号),外加 2(方括号)—— 与契约一致(偏保守:末条逗号也计入)。
      // 前进性硬保证:首条即使自己就超 BATCH_MAX_BYTES 也单独成批,绝不返回空 list
      // (空批 ⇒ 调用方 idx 不前进 ⇒ 死循环)。
      function takeChunk(items, from) {
        var list = [];
        var bytes = 2; // 数组封套 []
        var i = from;
        while (i < items.length && list.length < BATCH_MAX_ITEMS) {
          var n = 0;
          try { n = utf8Len(JSON.stringify(items[i])); } catch (e) { n = 0; } // 循环引用等:交给服务端拒
          var cost = n + 1; // 数组逗号
          if (list.length && bytes + cost > BATCH_MAX_BYTES) break;
          list.push(items[i]);
          bytes += cost;
          i += 1;
        }
        return { list: list, next: i, bytes: bytes };
      }

      // ---------------- 第三人称代词(跟随 persona.pronoun) ----------------
      // 界面文案里写死的「她」全部经 she() 出口 —— 用户改成「他 / TA / 自定义」后文案随之改变;
      // **只用于文案**,绝不用于用户原话或记忆数据(那会把数据改错)。
      var UI_PRONOUN = '她';
      // she() 每吐出一个含代词的文案,就把「产出值 → 原文模板」记进这张表 —— 它是"这段文字出自
      // she() 出口、属文案而非数据"的**唯一凭据**。换代词时只按这张表逐字重算(见 refreshPronounTexts):
      // 表里没有的文字(主人原话、记忆正文、会话标题、后端来的习惯/自述/改法说明)**一个字节都不动**。
      // ⚠️ 必须是 null 原型:文案里若真出现 `constructor` / `__proto__` 这种键,普通对象会经原型链
      // 拿回 Object.prototype 上的成员(同 ownGet :409 那个坑)⇒ 会把一个函数当成模板去 split。
      var SHE_VALS = Object.create(null);
      function she(s) {
        var src = String(s);
        var out = UI_PRONOUN === '她' ? s : src.split('她').join(UI_PRONOUN);
        if (src.indexOf('她') >= 0) SHE_VALS[out] = src;
        return out;
      }
      /** 一段**已挂载**的文字 → 当前代词版本。认不出来(不在 SHE_VALS 里 = 不是 she() 写的)就
       *  **原样返回** —— 数据面永远走这条出口,所以"顺手把界面上的她全替换掉"这种写法不存在于本文件。 */
      function sheRederive(t) {
        var src = SHE_VALS[t];
        if (src !== undefined) return she(src);
        // 多行读数(join('\n') 拼出来的那一块):逐行认,**认不出的行原样留着**。
        if (String(t).indexOf('\n') < 0) return t;
        var ls = String(t).split('\n');
        for (var i = 0; i < ls.length; i++) { if (SHE_VALS[ls[i]] !== undefined) ls[i] = she(SHE_VALS[ls[i]]); }
        return ls.join('\n');
      }
      /** 递归重画一个已挂载节点里的文案。**只写 Text 节点(nodeType===3)的 nodeValue** ——
       *  输入框/文本域的 .value、自绘下拉的选中态、表单控件一律不碰 ⇒ 主人正在输入的字符、
       *  已选中的文本、光标位置都不可能被这次重画吃掉。 */
      function sheRefreshNode(root) {
        var kids = root && root.childNodes;
        if (!kids) return;
        for (var i = 0; i < kids.length; i++) {
          var n = kids[i];
          if (!n) continue;
          if (n.nodeType === 3) {
            var t = n.nodeValue;
            var nt = sheRederive(t);
            if (nt !== t) n.nodeValue = nt;   // 内容真的变了才写(不变就连赋值都不做)
          } else if (n.nodeType === 1) {
            sheRefreshNode(n);
          }
        }
      }
      /** 代词变了 ⇒ 让**当前已挂载**的、经 she() 出口写进去的界面文案就地重画(不是只给新节点写新值)。
       *  只遍历浮层根节点:本文件全部代词文案都在 .dsh-ling-panel / .dsh-ling-menu 里,页面其余部分
       *  (会话正文、侧栏、Dock)本就不该被本插件改写。 */
      function refreshPronounTexts() {
        if (typeof document === 'undefined' || !document.querySelectorAll) return;
        var roots = document.querySelectorAll('.dsh-ling-panel,.dsh-ling-menu');
        for (var i = 0; i < roots.length; i++) sheRefreshNode(roots[i]);
      }
      function setPronounFrom(persona) {
        var pn = persona && persona.pronoun ? String(persona.pronoun).slice(0, 6) : '';
        // **值没变 ⇒ 一拍都不多做**:既不重画(每拍重画会把面板搞卡),也不惊动主人正在输入的内容。
        if (!pn || pn === UI_PRONOUN) return;
        UI_PRONOUN = pn;
        refreshPronounTexts();
      }
      var NS = 'dsh-ling';
      var STYLE_ID = 'dsh-ling-css';
      var HOVER_MS = 1500;

      function qs(obj) {
        var parts = [];
        for (var k in obj) {
          if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') {
            parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(obj[k]));
          }
        }
        return parts.length ? '?' + parts.join('&') : '';
      }

      // ── 手术门 · 本机通行票据(2026-09-30 深夜;规格 §1.2 的客户端那一半)──────────────
      // 宿主每启动轮换一枚 32 字节票据;**只有本机直连**拿得到(带代理头的请求会被拒)。
      // 这一半只做"取一次 + 缓存 + 随手术请求带上",**不动任何弹窗与文案结构**(Phase 1 的边界)。
      // 取不到(经反代打开的页面 / 旧宿主)= 空串 ⇒ 手术请求照旧发,由宿主那边给出明确拒绝。
      var surgeryTicket = '';
      var surgeryTicketPending = null;
      var surgeryTicketFailCount = 0;   // D2 修复:失败计数,每页面生命周期最多 2 次(第 3 次不再自动试)
      function fetchSurgeryTicket() {
        if (surgeryTicketPending) return surgeryTicketPending;
        surgeryTicketPending = fetch(API + '/surgery/ticket', { method: 'POST', headers: { 'content-type': 'application/json' } })
          .then(function (r) { return r.json().catch(function () { return null; }); })
          .then(function (j) {
            if (j && j.ok && typeof j.ticket === 'string' && j.ticket) {
              surgeryTicket = j.ticket;
              return surgeryTicket;
            }
            // 失败(远端拒绝 / 旧宿主):解锁以便再试,但计次;到上限后不再自动试
            surgeryTicketFailCount++;
            return '';
          })
          .catch(function () {
            // 网络错误 / 超时:同上
            surgeryTicketFailCount++;
            return '';
          }).finally(function () { surgeryTicketPending = null; });
        return surgeryTicketPending;
      }

      function api(path, opts) {
        opts = opts || {};
        var headers = { 'content-type': 'application/json' };
        if (surgeryTicket) headers['x-dsh-ling-surgery'] = surgeryTicket;
        return fetch(API + path, {
          method: opts.method || 'GET',
          headers: headers,
          body: opts.body ? JSON.stringify(opts.body) : undefined,
        }).then(function (res) {
          return res.json().catch(function () { return null; });
        }).then(function (j) {
          // 宿主说"票据不对/没票"⇒ 现场取一次,原样重发一次(只重发一次,不做循环)。
          // 票据每启动轮换 ⇒ 页面放久了会遇到这一支,那时用户不必手动刷新。
          if (j && j.ok === false && j.surgery === 'surgery-ticket') {
            // 只作废本次发出的旧票；其他请求可能已经取到了新票。
            if (surgeryTicket === headers['x-dsh-ling-surgery']) surgeryTicket = '';
            if (!surgeryTicket && surgeryTicketFailCount >= 2) return j;
            return (surgeryTicket ? Promise.resolve(surgeryTicket) : fetchSurgeryTicket()).then(function (t) {
              if (!t) return j;
              var h2 = { 'content-type': 'application/json', 'x-dsh-ling-surgery': t };
              return fetch(API + path, {
                method: opts.method || 'GET',
                headers: h2,
                body: opts.body ? JSON.stringify(opts.body) : undefined,
              }).then(function (r2) { return r2.json().catch(function () { return null; }); });
            });
          }
          return j;
        });
      }

      // ---------------- tiny store ----------------
      function createStore(init) {
        var state = init || {};
        var subs = [];
        return {
          get: function () { return state; },
          set: function (patch) { state = Object.assign({}, state, patch); subs.forEach(function (f) { f(state); }); },
          subscribe: function (f) { subs.push(f); return function () { subs.splice(subs.indexOf(f), 1); }; },
        };
      }

      // ---------------- DOM helpers ----------------
      function ensureStyle() {
        if (document.getElementById(STYLE_ID)) return;
        var tag = document.createElement('style');
        tag.id = STYLE_ID;
        tag.dataset.plugin = 'dsh-ling';
        tag.textContent =
          ':root{' +
          '--lg-primary:#4D6BFE;--lg-accent:#4166d5;--lg-deep:#0D28F3;--lg-sky:#4176e6;--lg-cyan:#12B7F5;' +
          '--lg-gold:#e3c25f;--lg-gold-soft:#f2e3ad;' +
          '--lg-bg:#ffffff;--lg-bg2:#f5f8ff;--lg-text:#1e2330;--lg-dim:rgba(30,35,48,.58);' +
          '--lg-border:#d7dff2;--lg-border-soft:#e4e9f8;--lg-input:#b9c6e8;--lg-hover:rgba(77,107,254,.12);' +
          '--lg-ring:rgba(65,102,213,.28);--lg-danger:#e05555;' +
          '--lg-hover-bg:#cfe0ff;--lg-hover-text:#0b2a9e;--lg-btntext:#3d4a75;' +
          '--lg-bgrad:linear-gradient(145deg,#ffffff 0%,#b9c9ff 52%,#d5b257 118%);' +
          '--lg-bgrad-soft:linear-gradient(150deg,#ffffff 0%,rgba(185,201,255,.55) 55%,rgba(213,178,87,.35) 125%);' +
          '--lg-rowbg:linear-gradient(160deg,#fbfdff 0%,#edf2fd 100%);' +
          '--lg-halo:0 16px 44px rgba(64,92,220,.17),0 2px 6px rgba(64,92,220,.08),inset 0 1px 0 0 rgba(255,255,255,.75);' +
          '--lg-halo-menu:0 8px 26px rgba(30,48,110,.2),0 1px 3px rgba(64,92,220,.08),inset 0 1px 0 0 rgba(255,255,255,.65);}' +
          '[data-dark="1"],html[data-ds-theme="dark"],body[data-ds-dark-theme]{' +
          '--lg-primary:#7d93ff;--lg-accent:#5b7ff0;--lg-deep:#8aa2ff;--lg-sky:#6f9bff;--lg-cyan:#38c8ff;' +
          '--lg-gold:#e3c25f;--lg-gold-soft:rgba(227,194,95,.4);' +
          '--lg-bg:#10162b;--lg-bg2:#182142;--lg-text:#dce7ff;--lg-dim:rgba(220,231,255,.58);' +
          '--lg-border:rgba(125,160,255,.38);--lg-border-soft:rgba(125,160,255,.22);--lg-input:rgba(125,147,255,.6);' +
          '--lg-hover:rgba(120,160,255,.2);--lg-ring:rgba(125,160,255,.42);--lg-danger:#ff7b7b;' +
          '--lg-hover-bg:#c7d8ff;--lg-hover-text:#0a1d86;--lg-btntext:#aac4ff;' +
          '--lg-bgrad:linear-gradient(145deg,#a9bdff 0%,#5b7ff0 46%,#c9a54a 120%);' +
          '--lg-bgrad-soft:linear-gradient(150deg,rgba(169,189,255,.55) 0%,rgba(91,127,240,.32) 55%,rgba(201,165,74,.42) 125%);' +
          '--lg-rowbg:linear-gradient(160deg,#1c2549 0%,#131a33 100%);' +
          '--lg-halo:0 16px 46px rgba(0,0,0,.55),0 0 22px rgba(91,127,240,.26),inset 0 1px 0 0 rgba(125,160,255,.3);' +
          '--lg-halo-menu:0 10px 30px rgba(0,0,0,.5),0 0 14px rgba(91,127,240,.18),inset 0 1px 0 0 rgba(125,160,255,.22);}' +
          '.dsh-ling-btn{display:inline-flex;align-items:center;gap:6px;padding:5px 12px;min-height:32px;border:1px solid transparent;' +
          'border-radius:9px;background:transparent;cursor:pointer;font-size:13.5px;color:var(--lg-btntext);white-space:nowrap;transition:all .12s;' +
          'min-width:0;max-width:150px;overflow:hidden;text-overflow:ellipsis;flex:0 1 auto;box-sizing:border-box;}' +
          '.dsh-ling-btn:hover{background:var(--lg-hover-bg);color:var(--lg-hover-text);box-shadow:0 0 0 1px var(--lg-ring);}' +
          '.dsh-ling-btn:focus-visible{outline:2px solid var(--lg-accent);outline-offset:1px;}' +
          '.dsh-ling-btn.dim{opacity:.95;font-size:12.5px;max-width:120px;padding:5px 10px;}' +
          '.dsh-ling-btn.rail{padding:0;width:34px;min-width:34px;height:34px;justify-content:center;font-size:16px;border-radius:10px;}' +
          '.dsh-ling-menu{position:fixed;z-index:9999;min-width:230px;max-width:340px;background:linear-gradient(var(--lg-bg),var(--lg-bg)) padding-box,var(--lg-bgrad) border-box;' +
          'border:1px solid transparent;border-radius:13px;box-shadow:var(--lg-halo-menu);padding:6px;' +
          'font-size:14px;color:var(--lg-text);}' +
          '.dsh-ling-menu .mi{padding:9px 12px;min-height:38px;display:flex;align-items:center;border-radius:9px;cursor:pointer;white-space:nowrap;font-size:14px;}' +
          '.dsh-ling-menu .mi:hover{background:var(--lg-hover-bg);color:var(--lg-hover-text);font-weight:600;}' +
          '.dsh-ling-menu .sep{height:1px;background:linear-gradient(90deg,var(--lg-border),transparent);margin:5px 10px;}' +
          '.dsh-ling-menu .hint{padding:4px 12px 7px;font-size:12px;opacity:.55;line-height:1.5;}' +
          '.dsh-ling-tip{min-width:auto;max-width:290px;padding:0;pointer-events:none;}' +
          '.dsh-ling-tip .mi{white-space:normal;font-size:12.5px;line-height:1.55;padding:8px 11px;}' +
          '.dsh-ling-panel{position:fixed;z-index:9999;right:18px;top:18px;width:min(480px,94vw);max-height:86vh;' +
          'overflow:auto;background:linear-gradient(var(--lg-bg),var(--lg-bg)) padding-box,var(--lg-bgrad) border-box;' +
          'border:1px solid transparent;border-radius:16px;' +
          'box-shadow:var(--lg-halo);' +
          'padding:16px 18px;font-size:14px;color:var(--lg-text);}' +
          '.dsh-ling-panel h3{margin:0 0 12px;font-size:16px;font-weight:700;color:var(--lg-primary);letter-spacing:.2px;' +
          'position:relative;display:flex;align-items:center;gap:8px;border-bottom:none;padding-bottom:14px;' +
          'cursor:move;user-select:none;-webkit-user-select:none;}' +
          '.dsh-ling-panel h3::after{content:"";position:absolute;left:0;right:0;bottom:0;height:2px;border-radius:2px;' +
          'background:linear-gradient(90deg,var(--lg-sky) 0%,var(--lg-primary) 55%,var(--lg-gold) 100%);opacity:.85;}' +
          '.dsh-ling-panel h3 .grip{opacity:.5;font-size:13px;}' +
          '.dsh-ling-panel h3::before{content:"⠿ ";opacity:.42;font-size:13px;}' +
          '.dsh-ling-panel h3 .hint{margin-left:auto;font-size:12px;font-weight:400;opacity:.55;}' +
          '.dsh-ling-panel .kv{font-family:ui-monospace,Consolas,monospace;font-size:13px;line-height:1.6;white-space:pre-wrap;' +
          'max-height:42vh;overflow:auto;background:var(--lg-rowbg);border:1px solid var(--lg-border-soft);border-radius:11px;padding:10px 12px;}' +
          '.dsh-ling-panel .btnrow{display:flex;gap:10px;justify-content:flex-end;margin-top:14px;flex-wrap:wrap;}' +
          '.dsh-ling-panel button,.ling-form button{min-height:36px;padding:7px 18px;font-size:14px;border-radius:10px;' +
          'border:1px solid var(--lg-border);background:transparent;cursor:pointer;color:var(--lg-text);transition:all .12s;}' +
          '.dsh-ling-panel button:hover{border-color:var(--lg-accent);box-shadow:0 0 0 1px var(--lg-ring);}' +
          '.dsh-ling-panel button.primary,.ling-form button.primary{background:linear-gradient(135deg,var(--lg-sky),var(--lg-deep));' +
          'border-color:transparent;color:#fff;font-weight:600;box-shadow:0 3px 10px rgba(13,40,243,.28);}' +
          '.dsh-ling-panel button.primary:hover{filter:brightness(1.08);box-shadow:0 4px 14px rgba(13,40,243,.4);}' +
          '.dsh-ling-panel button:disabled{opacity:.5;cursor:wait;}' +
          '.ling-form{display:flex;flex-direction:column;gap:9px;}' +
          '.ling-form .row{display:flex;gap:10px;align-items:baseline;}' +
          '.ling-form label{width:84px;flex:none;font-size:13px;opacity:.78;}' +
          '.ling-form input,.ling-form select{flex:1;min-width:0;min-height:38px;padding:7px 10px;border:1px solid var(--lg-input);' +
          'border-radius:9px;background:transparent;color:var(--lg-text);font-size:14px;}' +
          '.ling-form input:focus,.ling-form select:focus{outline:none;box-shadow:0 0 0 2px var(--lg-ring);}' +
          '.ling-form textarea{flex:1;min-width:0;padding:8px 10px;border:1px solid var(--lg-input);border-radius:9px;' +
          'background:transparent;color:var(--lg-text);font-size:13.5px;font-family:inherit;resize:vertical;line-height:1.5;}' +
          // 只读列表沿用输入框的框(和"底线/规矩"同一视觉规格;习惯栏用它,2026-09-16 用户要求)
          '.ling-form .ling-box{flex:1;min-width:0;padding:8px 10px;border:1px solid var(--lg-input);border-radius:9px;' +
          'background:transparent;color:var(--lg-text);font-size:13.5px;font-family:inherit;line-height:1.5;' +
          'min-height:54px;max-height:220px;overflow:auto;}' +
          // 自绘下拉(ling-sel):展开列表也走 --lg-* 主题变量,不依赖浏览器原生配色
          '.ling-sel{position:relative;min-width:120px;height:38px;display:flex;align-items:center;gap:6px;' +
          'border:1px solid var(--lg-input);border-radius:9px;background:var(--lg-bg2);color:var(--lg-text);cursor:pointer;' +
          'padding:0 28px 0 10px;font-size:14px;user-select:none;-webkit-user-select:none;box-sizing:border-box;}' +
          '.ling-form .row .ling-sel{flex:1;min-width:0;}' +
          '.m-tools .ling-sel{flex:none;width:auto;min-width:132px;}' +
          '.ling-sel:hover{border-color:var(--lg-accent);}' +
          '.ling-sel.open{border-color:var(--lg-accent);box-shadow:0 0 0 2px var(--lg-ring);}' +
          '.ling-sel::after{content:"";position:absolute;right:11px;top:50%;width:7px;height:7px;margin-top:-5px;' +
          'border-right:2px solid var(--lg-text);border-bottom:2px solid var(--lg-text);transform:rotate(45deg);opacity:.75;pointer-events:none;}' +
          '.ling-sel.open::after{transform:rotate(225deg);margin-top:-2px;}' +
          '.ling-sel.dim{opacity:.5;pointer-events:none;}' +
          '.ling-sel .ls-list{position:absolute;top:calc(100% + 5px);left:0;right:0;z-index:9990;display:none;' +
          'background:var(--lg-bg2);border:1px solid var(--lg-accent);border-radius:10px;box-shadow:0 12px 28px rgba(0,0,0,.4);' +
          'overflow:auto;max-height:232px;padding:4px;}' +
          '.ling-sel.open .ls-list{display:block;}' +
          '.ls-item{padding:8px 12px;border-radius:7px;font-size:13.5px;color:var(--lg-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
          '.ls-item:hover{background:var(--lg-hover);}' +
          '.ls-item.on{background:var(--lg-hover-bg);color:var(--lg-hover-text);font-weight:700;}' +
          // 下拉列表显式底色:Chrome 对 transparent/disabled 的 select 会渲染成白底,深色主题下需强制
          '.ling-form select{background:var(--lg-bg2);color:var(--lg-text);-webkit-appearance:none;appearance:none;' +
          'background-image:linear-gradient(45deg,transparent 50%,var(--lg-text) 50%),linear-gradient(135deg,var(--lg-text) 50%,transparent 50%);' +
          'background-position:calc(100% - 18px) 55%,calc(100% - 13px) 55%;background-size:5px 5px;background-repeat:no-repeat;padding-right:26px;}' +
          '.ling-form select:disabled{background-color:var(--lg-bg2);color:var(--lg-text);opacity:.5;}' +
          '.ling-form select option,.ling-form select optgroup,.m-tools select option{background:var(--lg-bg2);color:var(--lg-text);}' +
          '.m-tools select{background-color:var(--lg-bg2);color:var(--lg-text);}' +
          '.ling-form .block{display:flex;flex-direction:column;gap:4px;}' +
          '.ling-form .h{font-size:12.5px;opacity:.7;margin-top:6px;}' +
          '.ling-preview{margin-top:10px;border:1px dashed var(--lg-accent);border-radius:10px;padding:10px 12px;' +
          'font-family:ui-monospace,Consolas,monospace;font-size:12.5px;white-space:pre-wrap;max-height:190px;overflow:auto;opacity:.92;line-height:1.6;' +
          'background:var(--lg-rowbg);}' +
          '.ling-check{display:inline-flex;gap:8px;align-items:center;font-size:13px;opacity:.9;margin-bottom:2px;}' +
          '.ling-mc{width:min(940px,92vw);height:min(780px,86vh);display:flex;flex-direction:column;}' +
          '.ling-mc h3{margin-bottom:8px;}' +
          '.ling-tabs{display:flex;gap:8px;border-bottom:1px solid var(--lg-border);padding-bottom:10px;margin-bottom:12px;}' +
          '.ling-tab{padding:8px 20px;min-height:38px;display:flex;align-items:center;border-radius:10px;cursor:pointer;' +
          'opacity:.62;border:1px solid transparent;font-size:14.5px;font-weight:600;transition:all .12s;}' +
          '.ling-tab:hover{opacity:1;}' +
          '.ling-tab.on{opacity:1;background:var(--lg-hover-bg);border-color:var(--lg-accent);color:var(--lg-hover-text);font-weight:700;}' +
          '.ling-mc .mc-body{flex:1;overflow:auto;min-height:0;font-size:14px;padding-right:2px;}' +
          // 图书馆(独立库)的样式:全部走既有 --lg-* 变量 ⇒ 明/暗主题自动跟随,不新造配色体系。
          // 语义色只用三档:ok=accent / warn=gold / bad=红 —— 与面板既有告警语言一致(审计色 #d9a441 同族)。
          '.lib-status{margin:0 0 10px;padding:10px 12px;border:1px solid var(--lg-border);border-radius:10px;' +
          'background:var(--lg-rowbg);line-height:1.7;}' +
          '.lib-status.ok{border-color:var(--lg-accent);}' +
          '.lib-status.warn{border-color:var(--lg-gold);}' +
          '.lib-status.bad{border-color:#d9534f;}' +
          '.lib-card{margin:8px 0;padding:10px 12px;border:1px solid var(--lg-border);border-radius:10px;background:var(--lg-rowbg);}' +
          '.lib-chip{display:inline-block;margin:0 6px 4px 0;padding:1px 9px;border:1px solid var(--lg-border);' +
          'border-radius:999px;font-size:12px;opacity:.92;}' +
          '.lib-mono{font-family:ui-monospace,Consolas,monospace;font-size:12px;word-break:break-all;line-height:1.6;}' +
          '.lib-pre{white-space:pre-wrap;word-break:break-word;max-height:260px;overflow:auto;padding:8px 10px;' +
          'border:1px dashed var(--lg-border);border-radius:8px;line-height:1.6;}' +
          '.lib-form label{display:block;margin:9px 0 3px;font-size:12.5px;opacity:.82;}' +
          '.lib-form input[type=text],.lib-form input[type=search],.lib-form textarea{width:100%;box-sizing:border-box;' +
          'padding:6px 10px;border:1px solid var(--lg-input);border-radius:9px;background:transparent;color:var(--lg-text);' +
          'font-size:14px;font-family:inherit;}' +
          '.lib-form textarea{min-height:74px;line-height:1.6;}' +
          '.lib-err{margin:8px 0;color:#d9534f;line-height:1.7;word-break:break-word;}' +
          '.lib-warn{margin:10px 0;padding:9px 12px;border:1px solid #d9a441;border-left:4px solid #d9a441;' +
          'border-radius:8px;background:rgba(217,164,65,.10);line-height:1.7;word-break:break-word;}' +
          '.lib-warn .t{font-weight:600;}' +
          '.lib-note{margin:8px 0;color:#d9a441;line-height:1.7;word-break:break-word;}' +
          '.lib-grid{display:grid;grid-template-columns:minmax(120px,max-content) 1fr;gap:4px 12px;align-items:start;}' +
          '.lib-grid .k{opacity:.62;font-size:12.5px;}' +
          '.m-tools{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:12px;}' +
          '.m-tools input[type=search],.m-tools select{min-height:38px;padding:6px 12px;border:1px solid var(--lg-input);' +
          'border-radius:9px;background:transparent;color:var(--lg-text);font-size:14px;}' +
          '.m-tools select:focus,.m-tools input:focus{outline:none;box-shadow:0 0 0 2px var(--lg-ring);}' +
          '.m-tools input[type=search]{min-width:240px;flex:1;}' +
          '.m-row{padding:11px 14px;border-radius:13px;border:1px solid transparent;margin:8px 0;' +
          'background-image:var(--lg-rowbg),var(--lg-bgrad-soft);background-clip:padding-box,border-box;background-origin:padding-box,border-box;}' +
          '.m-row:hover{filter:brightness(1.05);}' +
          '.m-row .m-title{font-size:15px;font-weight:650;line-height:1.45;}' +
          '.m-row .m-meta{opacity:.6;font-size:12.5px;margin:4px 0 8px;}' +
          '.m-acts{display:flex;gap:8px;flex-wrap:wrap;}' +
          '.m-acts button{min-height:32px;padding:4px 14px;font-size:13.5px;border-radius:9px;border:1px solid var(--lg-border);' +
          'background:transparent;cursor:pointer;color:var(--lg-text);transition:all .12s;}' +
          '.m-acts button:hover{border-color:var(--lg-accent);color:var(--lg-hover-text);background:var(--lg-hover-bg);}' +
          '.m-acts button.primary{background:linear-gradient(135deg,var(--lg-sky),var(--lg-deep));border-color:transparent;color:#fff;font-weight:600;}' +
          '.m-detail{margin-top:9px;padding-top:9px;border-top:1px dashed var(--lg-border);font-size:13px;white-space:pre-wrap;opacity:.88;line-height:1.6;}' +
          '.m-chip{display:inline-block;padding:2px 12px;border-radius:999px;font-size:12px;margin-left:8px;' +
          'border:1px solid var(--lg-accent);background:var(--lg-hover);color:var(--lg-primary);}' +
          '.m-empty{padding:34px;text-align:center;opacity:.55;font-size:14px;}' +
          '.stat-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:10px 0 14px;}' +
          '@media (max-width:760px){.stat-grid{grid-template-columns:repeat(2,1fr);}}' +
          '.stat{border:1px solid transparent;border-radius:13px;padding:10px 12px;text-align:center;' +
          'background-image:var(--lg-rowbg),var(--lg-bgrad-soft);background-clip:padding-box,border-box;background-origin:padding-box,border-box;}' +
          '.stat b{font-size:20px;color:var(--lg-primary);display:block;line-height:1.2;}' +
          '.stat span{font-size:12px;opacity:.66;display:block;margin-top:2px;}' +
          '.spirit-head{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:6px;}' +
          '.spirit-head .m-chip{margin-left:0;}' +
          '.spirit-note{font-size:13px;line-height:1.7;opacity:.9;margin:4px 0;}' +
          '.panel-actions{display:flex;gap:10px;flex-wrap:wrap;margin:12px 0 4px;}' +
          '.ling-ask{position:fixed;z-index:10010;inset:0;display:flex;align-items:center;justify-content:center;' +
          'background:rgba(8,14,34,.38);backdrop-filter:blur(2px);}' +
          '.ling-ask .dsh-ling-panel{position:static;width:min(430px,92vw);max-height:80vh;}' +
          '.ling-ask .ask-title{font-weight:700;color:var(--lg-primary);margin:0 0 6px;font-size:15px;}' +
          '.ling-ask .ask-body{font-size:13px;opacity:.85;line-height:1.6;margin:4px 0 10px;white-space:pre-wrap;}' +
          '.ling-ask textarea{width:100%;box-sizing:border-box;min-height:86px;padding:9px 11px;border:1px solid var(--lg-input);' +
          'border-radius:10px;background:var(--lg-bg2);color:var(--lg-text);font-size:14px;font-family:inherit;resize:vertical;line-height:1.5;}' +
          '.ling-ask .ask-count{font-size:12px;margin-top:6px;opacity:.8;}' +
          '.ling-ask .ask-count.short{color:var(--lg-danger);opacity:1;}' +
          '.ling-ask .btnrow{margin-top:12px;}' +
          '.ling-seal{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:2px 0 10px;padding:9px 12px;border-radius:11px;' +
          'font-size:13px;background:var(--lg-rowbg);}' +
          '.ling-seal.locked{box-shadow:inset 0 0 0 1px rgba(224,85,85,.55);}' +
          '.ling-seal .st{flex:1;min-width:150px;opacity:.92;}' +
          '.ling-seal button{min-height:30px;padding:3px 13px;font-size:12.5px;border-radius:9px;border:1px solid var(--lg-border);' +
          'background:transparent;cursor:pointer;color:var(--lg-text);}' +
          '.ling-seal button:hover{border-color:var(--lg-accent);background:var(--lg-hover);}' +
          '.ling-seal button.primary{background:linear-gradient(135deg,var(--lg-sky),var(--lg-deep));border-color:transparent;color:#fff;font-weight:600;}' +
          '.ling-seal button.danger{border-color:rgba(224,85,85,.7);color:var(--lg-danger);}' +
          '.ling-seal button:disabled{opacity:.5;cursor:wait;}' +
          '.ling-form input:disabled,.ling-form select:disabled,.ling-form textarea:disabled{opacity:.5;}' +
          '.ling-cap{font-size:11.5px;margin-left:8px;padding:1px 8px;border-radius:999px;border:1px solid var(--lg-border);opacity:.8;}' +
          '.ling-cap.full{border-color:var(--lg-danger);color:var(--lg-danger);opacity:1;}' +
          '.ling-rule-h{display:flex;align-items:baseline;gap:6px;font-size:12.5px;opacity:.75;margin-top:8px;flex-wrap:wrap;}' +
          '.ling-rule-h .t{font-weight:700;opacity:.95;}' +
          '.ling-hist{max-height:150px;overflow:auto;border:1px solid var(--lg-border-soft);border-radius:10px;padding:4px 8px;' +
          'background:var(--lg-rowbg);font-size:12.5px;}' +
          '.ling-hist .hr{display:flex;align-items:center;gap:8px;padding:5px 2px;border-bottom:1px dashed var(--lg-border-soft);}' +
          '.ling-hist .hr:last-child{border-bottom:none;}' +
          '.ling-hist .hr .d{flex:1;opacity:.75;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}' +
          '.ling-hist .hr button{min-height:26px;padding:1px 10px;font-size:12px;border-radius:8px;border:1px solid var(--lg-border);' +
          'background:transparent;color:var(--lg-text);cursor:pointer;flex:none;}' +
          '.ling-hist .hr button:hover{border-color:var(--lg-accent);background:var(--lg-hover);}' +
          '.ling-hist .hr button:disabled{opacity:.45;cursor:wait;}' +
          // E3(面板只读块):「那一行」在盘上有两条 —— ①L2 本会话标题行、②E0 活行。两条必须**各自成行、各自标注**,
          // 否则主人只会看到"同一句话印了两遍"。「看全文」默认收起:快照原文上限 8000 字符,不设限高会把面板顶出屏幕。
          // 缺陷② 修复(2026-09-27 真机目视"字好挤、行距比旧块小还不统一"):根因是**无单位**行高 —— 它不是一个
          // 固定的数,而是"字号 x 倍数";三套字号(12.5 / 12 / 11.5)各乘一遍 ⇒ 每类行的实际行距都不同
          // (20.6 / 19.8 / 19.0px),且都比上面那个旧块 `.kv`(本文件 :133,13px x 1.6 = 20.8px)紧。
          // 缺陷③ 修复(2026-09-27 真机目视"小字略显拥挤,大字行距是对的"):上一轮我把小字**并进正文那一档**换来统一,
          // 层级就没了 ⇒ 小字挤。正解 = 行距写**绝对 px**(取旧块的计算行距 20.8px):绝对行距在子元素上继承的是
          // **计算值**,不随各自字号相乘 ⇒ 字号可以分三档,行距仍恒等 —— "统一"与"层级"同时成立。
          // (判据:已由一次性静态探针逐档核算实际行距,要求取值唯一、且等于旧块的计算值。)
          '.ling-e3{margin:8px 0 2px;padding:8px 10px;border:1px solid var(--lg-border-soft);border-radius:10px;' +
          'background:var(--lg-rowbg);font-size:13px;line-height:20.8px;}' +   // 正文档 13px(同旧块)+ **绝对**行距 = 旧块的计算行距
          '.ling-e3 .e3-h{font-weight:700;opacity:.95;margin-bottom:3px;}' +   // 标题:正文档(继承 13px)
          '.ling-e3 .e3-row{white-space:pre-wrap;word-break:break-word;}' +     // 正文档
          '.ling-e3 .e3-row .lbl{opacity:.6;}' +
          '.ling-e3 .e3-why{font-size:12px;opacity:.88;}' +            // 说明档:「为什么没变」那几行
          '.ling-e3 .e3-why.no{color:var(--lg-danger);opacity:1;}' +   // 不另给字号 ⇒ 仍随说明档
          '.ling-e3 .e3-fold-h{font-size:12px;cursor:pointer;margin-top:6px;}' +   // 说明档:折叠头
          '.ling-e3 .e3-fold-h .tag{opacity:.6;}' +
          '.ling-e3 .e3-pre{font-size:12px;max-height:220px;overflow:auto;margin:4px 0 0;padding:6px 8px;border-radius:8px;' +   // 说明档:注入面原文
          'border:1px solid var(--lg-border-soft);background:var(--lg-bg2);white-space:pre-wrap;word-break:break-word;' +
          'opacity:.92;}' +
          '.ling-e3 .e3-meta{font-size:11.5px;opacity:.6;}';   // meta 档:builtAt 那类一行小字(三档都继承同一个绝对行距)
          // ── 推理档位卡(rc.4 · M22-5):样式**追加**在既有规则之后,上面一条字节未动 ──
          // 纪律:① 只用本文件已有的 `--lg-*` 变量 ⇒ 明/暗两套主题自动跟随(`:root` + `[data-dark]` 两处定义),
          //        不新造配色体系、不写任何字面色值(静态断言:本块内零字面色值字面量,注释里也不留样例)。
          //      ② 原生 range 的三个伪元素**必须双写**:Chrome/Safari/Edge 走 `::-webkit-slider-*`,
          //        Firefox 走 `::-moz-range-*`;只写一家 = 另一半内核看到浏览器默认配色(暗色下尤甚)。
          //      ③ 触摸目标 44px(`min-height`):滑块本体与"保存/取消"两个按钮都是 44px 高。
          //      ④ 选择器一律带 `.effort-card` 前缀(0,2,x):概览页在 `.dsh-ling-panel` 内,
          //        要压过既有 `.dsh-ling-panel button{min-height:36px...}` 的 36px,不能只写 `.effort-save`。
          tag.textContent +=
            '.effort-card{margin:12px 0 8px;padding:11px 13px;border:1px solid var(--lg-border);border-radius:12px;' +
            'background:var(--lg-rowbg);}' +
            '.effort-card .effort-title{font-size:14px;font-weight:700;line-height:1.5;color:var(--lg-primary);}' +
            '.effort-card .effort-note{margin:2px 0 8px;font-size:12.5px;line-height:1.6;color:var(--lg-dim);}' +
            // 滑块本体:清掉浏览器外观,尺寸/焦点环走主题变量
            '.effort-card .effort-range{display:block;width:100%;box-sizing:border-box;min-height:44px;margin:0;padding:0;' +
            'background:transparent;-webkit-appearance:none;appearance:none;cursor:pointer;}' +
            '.effort-card .effort-range:focus-visible{outline:2px solid var(--lg-accent);outline-offset:2px;border-radius:10px;}' +
            '.effort-card .effort-range:disabled{opacity:.5;cursor:not-allowed;}' +
            // 轨道:双写(webkit / moz),高度/圆角/描边/底色同一套变量
            '.effort-card .effort-range::-webkit-slider-runnable-track{height:6px;border-radius:999px;' +
            'background:var(--lg-border-soft);border:1px solid var(--lg-border);}' +
            '.effort-card .effort-range::-moz-range-track{height:6px;border-radius:999px;' +
            'background:var(--lg-border-soft);border:1px solid var(--lg-border);}' +
            // 拇指:双写(webkit / moz),尺寸/圆角/描边/底色/光环同一套变量
            '.effort-card .effort-range::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:20px;height:20px;' +
            'margin-top:-8px;border-radius:50%;border:1px solid var(--lg-accent);background:var(--lg-accent);' +
            'box-shadow:0 0 0 3px var(--lg-hover);cursor:pointer;transition:background .12s,box-shadow .12s;}' +
            '.effort-card .effort-range::-moz-range-thumb{width:20px;height:20px;border-radius:50%;' +
            'border:1px solid var(--lg-accent);background:var(--lg-accent);' +
            'box-shadow:0 0 0 3px var(--lg-hover);cursor:pointer;transition:background .12s,box-shadow .12s;}' +
            '.effort-card .effort-range:hover::-webkit-slider-thumb{background:var(--lg-primary);border-color:var(--lg-primary);}' +
            '.effort-card .effort-range:hover::-moz-range-thumb{background:var(--lg-primary);border-color:var(--lg-primary);}' +
            '.effort-card .effort-range:focus-visible::-webkit-slider-thumb{background:var(--lg-primary);' +
            'border-color:var(--lg-primary);box-shadow:0 0 0 4px var(--lg-ring);}' +
            '.effort-card .effort-range:focus-visible::-moz-range-thumb{background:var(--lg-primary);' +
            'border-color:var(--lg-primary);box-shadow:0 0 0 4px var(--lg-ring);}' +
            // 四刻度:与 range 的 0…3 等分对齐;选中那档用 --lg-primary 加粗(不用色块,省一层配色)
            '.effort-card .effort-ticks{display:flex;justify-content:space-between;gap:6px;margin:0 0 10px;' +
            'font-size:11.5px;line-height:1.6;color:var(--lg-dim);}' +
            '.effort-card .effort-tick{flex:1 1 0;text-align:center;opacity:.75;transition:color .12s,opacity .12s;}' +
            '.effort-card .effort-tick.on{opacity:1;color:var(--lg-primary);font-weight:700;}' +
            // 保存/取消:min-height:44px;保存 = accent 描边 + --lg-hover 底(与 .m-chip 同一套语义色,不用反白色字面量)
            '.effort-card .effort-save,.effort-card .effort-cancel{min-height:44px;padding:8px 18px;font-size:14px;' +
            'border-radius:10px;border:1px solid var(--lg-border);background:transparent;color:var(--lg-text);' +
            'cursor:pointer;transition:all .12s;}' +
            '.effort-card .effort-save{margin-right:8px;border-color:var(--lg-accent);background:var(--lg-hover);' +
            'color:var(--lg-primary);font-weight:600;}' +
            '.effort-card .effort-save:hover,.effort-card .effort-cancel:hover{border-color:var(--lg-accent);' +
            'box-shadow:0 0 0 1px var(--lg-ring);}' +
            '.effort-card .effort-save:focus-visible,.effort-card .effort-cancel:focus-visible{outline:2px solid var(--lg-accent);' +
            'outline-offset:1px;}' +
            '.effort-card .effort-save:disabled,.effort-card .effort-cancel:disabled{opacity:.5;cursor:not-allowed;' +
            'box-shadow:none;}' +
            // 状态行(aria-live="polite"):小字、可换行、压在按钮下方,不与按钮抢层级
            '.effort-card .effort-status{margin-top:8px;font-size:12.5px;line-height:1.6;color:var(--lg-dim);' +
            'word-break:break-word;}' +
            // 窄屏:只收内边距,不换列(四刻度仍等分一行)
            '@media (max-width:520px){.effort-card{padding:10px 11px;}' +
            '.effort-card .effort-save,.effort-card .effort-cancel{padding:8px 12px;}}';
        document.head.appendChild(tag);
      }

      function dark() { return document.documentElement.getAttribute('data-ds-theme') === 'dark' ? '1' : '0'; }

      /** 悬停即时小气泡(2026-09-27,用户反馈"太罗嗦 + 窗口叠加"):
       *  原生 `title` 由**浏览器**绘制 —— 既不受样式控制,也**不会自动消失**;而悬停 1.5s 会开菜单,
       *  于是浏览器 tooltip 和菜单叠成两层。故完整提醒改走自绘:悬停瞬间出现、`TIP_MS` 后自动移除,
       *  且菜单一开就先收掉它 ⇒ 两者永不同屏。与 `toast` 同规格(都是 dsh-ling-menu 容器 + 定时移除),
       *  差别只在寿命与定位。 */
      var TIP_MS = 3000;
      var tipNode = null;
      var tipTimer = null;
      function hideTip() {
        if (tipTimer) { clearTimeout(tipTimer); tipTimer = null; }
        if (tipNode) { tipNode.remove(); tipNode = null; }
      }
      function showTip(node, text) {
        hideTip();
        if (!node || !text || typeof node.getBoundingClientRect !== 'function') return;
        var t = el('div', 'dsh-ling-menu dsh-ling-tip');
        t.appendChild(el('div', 'mi', text));
        t.style.visibility = 'hidden';           // 先隐藏渲染量尺寸,再定方位(同 openMenuNear 的做法)
        document.body.appendChild(t);
        var r = node.getBoundingClientRect();
        var w = t.offsetWidth, hh = t.offsetHeight;
        var top = r.bottom + 8;
        if (top + hh > window.innerHeight - 6) top = Math.max(6, r.top - hh - 8);   // 下方放不下就翻上去
        t.style.top = top + 'px';
        t.style.left = Math.max(6, Math.min(r.left, window.innerWidth - w - 6)) + 'px';
        t.style.visibility = '';
        tipNode = t;
        tipTimer = setTimeout(hideTip, TIP_MS);
      }

      function closeOverlays() {
        hideTip();
        document.querySelectorAll('.dsh-ling-menu,.dsh-ling-panel').forEach(function (n) {
          if (typeof n.__lingCleanup === 'function') { try { n.__lingCleanup(); } catch (e) {} }
          n.remove();
        });
        window.removeEventListener('mousedown', onDocDown, true);
        window.removeEventListener('keydown', onKeyDown, true);
      }
      function onDocDown(e) {
        if (document.querySelector('.ling-ask')) return;
        if (!e.target.closest('.dsh-ling-menu,.dsh-ling-panel,.dsh-ling-btn')) closeOverlays();
      }
      function onKeyDown(e) { if (document.querySelector('.ling-ask')) return; if (e.key === 'Escape') closeOverlays(); }
      function armOverlays() {
        window.addEventListener('mousedown', onDocDown, true);
        window.addEventListener('keydown', onKeyDown, true);
      }

      function el(tag, cls, text) {
        var n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
      }

      /** `ms` 可选:不传时沿用原样 3.2s(既有调用全部不传)。需要长一点的是**覆盖/归档**这类
       *  "数据已经变了"的回执 —— 3.2s 读不完一句带归档目录的话(审计 E10)。
       *
       *  `wrap` 可选(B / 2026-09-29):`.dsh-ling-menu .mi` 是 `white-space:nowrap`(菜单项必须单行),
       *  而**说得清一件事的长文案**在 nowrap 下会顶破 70vw 的盒子、文字溢到屏幕外 —— 那时"文案改好了"
       *  反而读不到。故长文案的调用显式传 `wrap = true`:换成换行渲染 + 更宽的盒子 + 更长的寿命。
       *  不传 = 与既有全部调用逐字同形(短文案本来就只占一行,样式分支根本不进)。 */
      function toast(msg, ms, wrap) {
        var t = el('div', 'dsh-ling-menu');
        t.style.cssText = 'top:16px;left:50%;transform:translateX(-50%);cursor:default;min-width:auto;max-width:70vw;text-align:center;'
          + (wrap ? 'width:620px;max-width:86vw;' : '');
        // 后端回执里的 `message` 允许带 `**强调**` 标记(如「**覆盖了上一版主脉记忆**」),
        // 而 toast 是纯文本容器 ⇒ 显示层去掉标记,别把星号糊给主人。
        // (非字符串原样交给 el(),不改变任何既有调用的行为:全文件现有 toast 文案里没有 `**`。)
        var mi = el('div', 'mi', (typeof msg === 'string') ? msg.replace(/\*\*/g, '') : msg);
        // pre-line:只认 `\n` 换行,不动空格/缩进 —— 文案里手写的分行原样落地
        if (wrap) mi.style.cssText = 'white-space:pre-line;line-height:1.65;text-align:left;align-items:flex-start;';
        t.appendChild(mi);
        document.body.appendChild(t);
        setTimeout(function () { t.remove(); }, Number(ms) > 0 ? Number(ms) : 3200);
      }

      /** 只在**自有属性**上取表项(1.5.2 收尾,纯健壮性 —— 不改任何既有分支行为):
       *  `map[key]` 会走原型链,key 恰为 `toString` / `constructor` / `__proto__` 这类原型键时,
       *  拿回来的是 Object.prototype 上的成员(一个函数)⇒ 会被当成"已知原因"直接印进 toast。
       *  全文件**只此一处**实现:apiOk(写操作回执)与 doDistill(提炼 reason→提示)共用,勿再抄第二份。 */
      function ownGet(map, key) {
        return (map && key && Object.prototype.hasOwnProperty.call(map, key)) ? map[key] : '';
      }

      /** 写操作回执的**统一判读**(审计 E6/E13,2026-09-25 红蓝对抗)。
       *  为什么需要它:`api()` 只在 fetch **reject** 时抛错,后端"HTTP 200/400 + {ok:false, reason}"
       *  这条**业务失败**路径不会抛 —— 调用方若只看 `.then(` 就会把失败当成成功(谎报)。
       *  返回 { ok, err }:ok=false 时 err 是一句可直接进 toast 的中文;
       *  `extra` 用于给已知 reason 补**人话**(如 unlink 的 no-match 其实是"这条边已经没了")。
       *  ⚠️ 后端若已带中文 `message` 就优先用它,不要用 reason 覆盖掉更准的说明。 */
      function apiOk(r, extra) {
        if (r && r.ok) return { ok: true };
        var code = r && r.reason;
        var m = (r && r.message) ? String(r.message)
          : (code ? (ownGet(extra, code) || String(code)) : '未知(网关没给原因)');
        return { ok: false, err: m, code: code || '' };
      }

      /** 自绘下拉(ling-sel):配色全走 --lg-* 变量,展开列表与主题一致(不依赖浏览器原生配色)。
       *  接口兼容原生 select 的常用面:.value 读写 / .disabled 读写 / node 插入;选中回调 pick(v)。 */
      function makeSel(options, init, pick) {
        var val = init != null ? init : (options.length ? options[0].v : '');
        var list = el('div', 'ls-list');
        var cur = el('div', 'ls-current', '');
        var box = el('div', 'ling-sel');
        box.tabIndex = 0;
        box.appendChild(cur);
        box.appendChild(list);
        function labelOf(v) {
          for (var i = 0; i < options.length; i++) if (options[i].v === v) return options[i].l;
          return '';
        }
        function render() {
          cur.textContent = labelOf(val) || '—';
          list.textContent = '';
          options.forEach(function (o) {
            var it = el('div', 'ls-item' + (o.v === val ? ' on' : ''), o.l);
            it.onclick = function (e) {
              e.stopPropagation();
              if (o.v === val) { close(); return; }
              val = o.v;
              render();
              close();
              if (typeof pick === 'function') pick(val);
            };
            list.appendChild(it);
          });
        }
        function close() {
          box.classList.remove('open');
          document.removeEventListener('mousedown', onDoc, true);
        }
        function toggle() {
          if (box.classList.contains('dim')) return;
          if (box.classList.contains('open')) { close(); return; }
          box.classList.add('open');
          render();
          document.addEventListener('mousedown', onDoc, true);
        }
        function onDoc(e) {
          if (!e.target.closest('.ling-sel')) close();
        }
        box.addEventListener('click', function () { toggle(); });
        box.addEventListener('keydown', function (e) {
          if (e.key === 'Escape') { e.stopPropagation(); close(); }
          else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
        });
        render();
        var self = {
          node: box,
          get value() { return val; },
          set value(v) { val = v; render(); },
          get disabled() { return box.classList.contains('dim'); },
          set disabled(d) { if (d) box.classList.add('dim'); else box.classList.remove('dim'); if (d) close(); },
          open: toggle,
          close: close,
        };
        return self;
      }

      /** 打字确认框:minLen 字数门槛;noPaste=禁止粘贴(钥匙输入);mustEqual=必须精确一致;showKey=大字展示内容。 */
      function lingAsk(opts) {
        opts = opts || {};
        return new Promise(function (resolve) {
          if (document.querySelector('.ling-ask')) { resolve(null); return; }
          var ov = el('div', 'ling-ask');
          var p = el('div', 'dsh-ling-panel');
          p.style.cssText = '';
          var title = el('div', 'ask-title', opts.title || '确认');
          var body = el('div', 'ask-body', opts.body || '');
          var keyBox = null;
          if (opts.showKey) {
            keyBox = el('div', 'ask-key', String(opts.showKey));
            keyBox.style.cssText = 'user-select:text;margin:2px 0 10px;padding:12px 14px;border:1px dashed var(--lg-gold);border-radius:11px;' +
              'background:var(--lg-rowbg);font-size:18px;font-weight:700;letter-spacing:1.5px;text-align:center;color:var(--lg-primary);line-height:1.7;';
          }
          var ta = document.createElement('textarea');
          ta.placeholder = opts.placeholder || '';
          ta.value = opts.init || '';
          var count = el('div', 'ask-count', '');
          var minLen = opts.minLen || 0;
          var noPaste = !!opts.noPaste;
          var mustEqual = opts.mustEqual != null ? String(opts.mustEqual) : null;
          var btnRow = el('div', 'btnrow');
          var okBtn = el('button', 'primary', opts.okLabel || '确认');
          var cancelBtn = el('button', null, '取消');
          btnRow.appendChild(cancelBtn);
          btnRow.appendChild(okBtn);
          p.appendChild(title);
          p.appendChild(body);
          if (keyBox) p.appendChild(keyBox);
          p.appendChild(ta);
          p.appendChild(count);
          p.appendChild(btnRow);
          ov.appendChild(p);
          function val() { return ta.value.trim(); }
          function upd() {
            var v = val();
            var n = v.length;
            var okLen = minLen <= 0 || n >= minLen;
            var okEq = !mustEqual || v === mustEqual;
            okBtn.disabled = !(okLen && okEq);
            if (minLen > 0 && !okLen) {
              count.textContent = opts.countHint || ('还差 ' + (minLen - n) + ' 字(≥' + minLen + ' 字)');
              count.className = 'ask-count short';
            } else if (mustEqual && !okEq) {
              count.textContent = opts.countHint || (noPaste ? '与上方钥匙不一致 — 请照抄(输入框禁粘贴)' : '与要求不一致');
              count.className = 'ask-count short';
            } else if (minLen > 0 || mustEqual) {
              count.textContent = (mustEqual ? (noPaste ? '✓ 与钥匙一致(手动输入)' : '✓ 一致') : '✓ 字数达标(' + n + '/' + minLen + ')');
              count.className = 'ask-count';
            } else {
              count.textContent = '';
            }
          }
          ta.addEventListener('input', upd);
          if (noPaste) {
            ta.addEventListener('paste', function (e) { e.preventDefault(); e.stopPropagation(); });
            ta.addEventListener('drop', function (e) { e.preventDefault(); e.stopPropagation(); });
            ta.addEventListener('contextmenu', function (e) { e.preventDefault(); });
          }
          upd();
          function done(v) {
            document.removeEventListener('keydown', onK, true);
            ov.remove();
            resolve(v);
          }
          function onK(e) {
            if (e.key === 'Escape') { e.stopPropagation(); done(null); }
          }
          function onDoc(e) {
            if (e.target === ov || e.target === p) return;
            if (!e.target.closest('.ling-ask')) done(null);
          }
          document.addEventListener('keydown', onK, true);
          ov.addEventListener('mousedown', onDoc);
          okBtn.onclick = function () { done(val()); };
          cancelBtn.onclick = function () { done(null); };
          document.body.appendChild(ov);
          setTimeout(function () { ta.focus(); }, 30);
        });
      }

      // ---------------- 可拖动面板 ----------------
      function centerPanel(wrap) {
        var w = wrap.offsetWidth || 940;
        var hh = wrap.offsetHeight || 720;
        wrap.style.left = Math.max(8, Math.round((window.innerWidth - w) / 2)) + 'px';
        wrap.style.top = Math.max(8, Math.round((window.innerHeight - hh) / 3)) + 'px';
        wrap.style.right = 'auto';
      }

      // 全局面板(左侧栏底部那个按钮打开的面板)的默认落点。
      // 实测:左侧栏(会话列表)右缘在 page x≈279(1920 宽、未缩放的窗口截图量得),
      // 故左让 300 —— ①不压住左侧栏列表 ②与会话面板(CSS 默认 right:18px;top:18px)明显分开。
      // 窄窗口按视口宽度夹取,免得比会话面板更早溢出屏幕右边。
      var PANEL_GLOBAL_HOME_LEFT = 300;
      var PANEL_GLOBAL_HOME_TOP = 64;

      // 无保存位置时的「本视图默认锚点」:全局视图('status-global')另起落点;
      // 其余 key 一律回老位置(右上角 18px/18px,与改动前的 CSS 默认逐字一致,行为不变)。
      function panelHome(wrap, key) {
        if (key !== 'status-global') {
          wrap.style.left = 'auto';
          wrap.style.right = '18px';
          wrap.style.top = '18px';
          return;
        }
        var vw = (typeof window !== 'undefined' && window.innerWidth) || 1280;
        var w = wrap.offsetWidth || 480;
        wrap.style.left = Math.max(16, Math.min(PANEL_GLOBAL_HOME_LEFT, vw - w - 16)) + 'px';
        wrap.style.top = PANEL_GLOBAL_HOME_TOP + 'px';
        wrap.style.right = 'auto';
      }

      function initPanelDrag(wrap, key) {
        var h3 = wrap.querySelector('h3');
        if (!h3) return;
        var saved = null;
        try {
          saved = JSON.parse(sessionStorage.getItem('dsh-ling-pos:' + key) || 'null');
        } catch (e) {}
        if (saved && typeof saved.left === 'number' && typeof saved.top === 'number') {
          wrap.style.left = saved.left + 'px';
          wrap.style.top = saved.top + 'px';
          wrap.style.right = 'auto';
        } else if (key === 'mc') {
          centerPanel(wrap);
        }
        var dragging = false;
        var sx = 0, sy = 0, ox = 0, oy = 0;
        function onDown(e) {
          if (e.button !== 0) return;
          if (e.target && e.target.closest && e.target.closest('button,a,input,select,textarea')) return;
          dragging = true;
          var r = wrap.getBoundingClientRect();
          sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
          h3.style.cursor = 'grabbing';
          e.preventDefault();
        }
        function onMove(e) {
          if (!dragging) return;
          var r = wrap.getBoundingClientRect();
          var nx = ox + (e.clientX - sx);
          var ny = oy + (e.clientY - sy);
          nx = Math.max(4, Math.min(window.innerWidth - r.width - 4, nx));
          ny = Math.max(4, Math.min(window.innerHeight - 34, ny));
          wrap.style.left = nx + 'px';
          wrap.style.top = ny + 'px';
          wrap.style.right = 'auto';
        }
        function onUp() {
          if (!dragging) return;
          dragging = false;
          h3.style.cursor = 'move';
          try {
            sessionStorage.setItem('dsh-ling-pos:' + key, JSON.stringify({ left: Math.round(wrap.getBoundingClientRect().left), top: Math.round(wrap.getBoundingClientRect().top) }));
          } catch (e) {}
        }
        function onDbl() {
          try { sessionStorage.removeItem('dsh-ling-pos:' + key); } catch (e) {}
          if (key === 'mc') centerPanel(wrap);
          else panelHome(wrap, key);   // 全局面板双击复位回它自己的落点(左上),不再跟会话面板挤右上
        }
        h3.addEventListener('mousedown', onDown);
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
        h3.addEventListener('dblclick', onDbl);
        wrap.__lingCleanup = function () {
          h3.removeEventListener('mousedown', onDown);
          h3.removeEventListener('dblclick', onDbl);
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
        };
      }

      // ---------------- shared bits ----------------
      function modeName(m) { return m === 'work' ? '工作' : '生活'; }
      function otherMode(m) { return m === 'work' ? 'life' : 'work'; }
      function coreName(raw) {
        var parts = String(raw || '').split('/').map(function (s) { return s.trim(); }).filter(Boolean);
        return parts.length ? parts[0] : '器灵';
      }
      function shortErr(s) {
        var t = String(s || '').replace(/^selectModel failed:\s*/i, '');
        return t.length > 90 ? t.slice(0, 90) + '…' : t;
      }

      function pollPath(store) {
        var st = store.get();
        if (st.kind === 'global') return '/state?scope=global';
        return '/state' + qs({ sessionId: st.sessionId || undefined });
      }

      function applyStateToStore(store, r) {
        if (!r || !r.ok) return;
        setPronounFrom(r.persona);
        var patch = { mode: r.mode || store.get().mode, running: !!r.running, pending: r.pending || 0 };
        if (r.sessionId) patch.sessionId = r.sessionId;
        // C-07 访问日志健康面:搬进 store,侧栏按钮才能「不主动查也看得见」停写。
        // 老后端没有这个字段 ⇒ undefined ⇒ 原样跳过,store 里也就没有 audit(各处一律按缺失处理)。
        // ⚠️ 刻意**不**把它加进 pollSig:writes/lost 每拍都在变,加进去等于把轮询永久钉在快节拍上。
        if (r.audit !== undefined) patch.audit = r.audit;
        // E2 可见化(2026-10-01):原文表里出现**未知来源**时,后端在 /state 顶上给一句人话
        // (`rawUnknownSources`,形状见 lib/host/api.js 的 rawUnknownSourcesOf)。
        // 与 audit 同一条路搬进 store ⇒ 面板不必重开也看得见。
        // ⚠️ 与 audit 的 `!== undefined` **不同**:这里显式归零(`|| null`)。audit 是新后端恒有、
        //    老后端恒无;而这个字段**干净时就该消失**,留一个过期的"有未知来源"比不显示更坏。
        // ⚠️ 刻意**不**进 pollSig(同 audit 的理由:它极少变,进去只会把轮询钉在快节拍上)。
        patch.rawUnknownSources = r.rawUnknownSources || null;
        store.set(patch);
      }

      // ---------------- 共享 /state 轮询器(B 后台暂停 + A 共享轮询/空闲降频) ----------------
      // 病灶(实测):LingButton 的 useEffect(…,[]) 里**每个组件实例**各起一个 setInterval(…,3000)
      // 直拉 /state;而同一个组件被挂到两个槽位(conversation.session.header.utilities 约 :5148
      // + sidebar.footer.action 约 :5149)⇒ 每客户端 2 个定时器。4 个客户端 = 1.34 次/秒、
      // 全天 46,392 次;后端每次 24.2ms 同步阻塞(3 次全表 + SHA-256)⇒ 每天 18.8 分钟卡在宿主单线程上。
      // 且改动前全程无节流(visibilitychange / document.hidden 在该文件里 0 命中)。
      // 这里把定时器收进**模块级**注册表,按 store 分键(本插件里一个 kind 恰好一个 store,
      // 故等价于「同 kind 共用同一条 ticker」):一拍对每个 store 只发**一次**请求,
      // 结果广播给该 store 的全部订阅者 ⇒ 每客户端最多 2 个请求/周期,而不是 2N。
      // 叠两条节流:
      //   B) document.hidden ⇒ 整条停表(一拍都不发);切回可见立即补一次并恢复节拍;
      //   A) 连续 POLL_IDLE_STRIKES 拍「没变化」⇒ 放宽到 POLL_SLOW_MS;
      //      一旦有变化 / running / pending>0 / store 被 set / 用户点击 ⇒ 立刻回快节拍。
      //   C) 「全局默认」那条(store.kind === 'global',即侧栏底部那个按钮)**固定 30s**。
      //      理由(2026-09-27 实测):A+B 上线后残留 34.5 次/分里约 1/3 来自它(5s 节拍 ⇒ 12 次/分),
      //      而它代表的"全局默认模式"只在主人按那个按钮时才变 —— 按下按钮会经 hookStoreSet
      //      ⇒ kickPoll 立刻补一拍,本来就不靠轮询发现变化。全局那条按 30s 走 ⇒ 该流降到 2 次/分。
      //      代价:另一个标签页改了全局默认,本页最多 30s 后才发现(可接受)。
      // 清理对称:退订函数里停表;订阅者归零时连记录一起撤,并摘掉 visibilitychange 监听。
      var POLL_FAST_MS = 3000;    // 基础节拍(沿用旧值,远高于 1s 下限)
      var POLL_SLOW_MS = 5000;    // 空闲降频后的节拍
      var POLL_IDLE_STRIKES = 2;  // 连续这么多拍没变化就降频
      var POLL_GLOBAL_MS = 30000; // 「全局默认」那条的固定节拍(见上面 C)条)
      var pollers = [];           // [{ store, subs, timer, period, idle, sig, inflight, applying }]
      var pollSubs = 0;           // 订阅者总数(visibilitychange 监听按它引用计数)
      var visBound = false;

      function findPoll(store) {
        for (var i = 0; i < pollers.length; i++) if (pollers[i].store === store) return pollers[i];
        return null;
      }

      function pollRec(store) {
        var rec = findPoll(store);
        if (rec) return rec;
        rec = { store: store, subs: 0, timer: null, period: 0, idle: 0, sig: null, inflight: false, applying: false };
        pollers.push(rec);
        return rec;
      }

      function isHidden() { return typeof document !== 'undefined' && !!document.hidden; }

      /** 这条 ticker 是不是「全局默认」那条(按 store.kind 判,不另建注册表)。 */
      function isGlobalPoll(rec) {
        try { return !!(rec && rec.store && rec.store.get && rec.store.get().kind === 'global'); }
        catch (e) { return false; }   // 取不到就按普通节拍走,绝不因判据异常而停表
      }

      /** 只比 applyStateToStore 真会写进 store 的字段 —— 它们没变,就是「这一拍没有变化」。 */
      function pollSig(r) {
        r = r || {};
        return [r.mode || '', r.running ? 1 : 0, r.pending || 0, r.sessionId || ''].join('|');
      }

      /** 按当前节拍排表;只有节拍真的变了才重建定时器(免得每拍都重置相位)。 */
      function schedulePoll(rec) {
        // 全局默认那条固定 POLL_GLOBAL_MS(不参与空闲降频 —— 它本来就比降频后的节拍还慢)。
        var want = isGlobalPoll(rec) ? POLL_GLOBAL_MS
          : (rec.idle >= POLL_IDLE_STRIKES ? POLL_SLOW_MS : POLL_FAST_MS);
        if (rec.timer !== null && rec.period === want) return;
        if (rec.timer !== null) clearInterval(rec.timer);
        rec.period = want;
        rec.timer = setInterval(function () { pollTick(rec); }, want);
      }

      function stopPoll(rec) {
        if (rec.timer !== null) { clearInterval(rec.timer); rec.timer = null; }
        rec.period = 0;
      }

      /** 一拍:每个 store 只发一次请求,结果广播(数据层照用 applyStateToStore,不重写)。 */
      function pollTick(rec) {
        if (!rec || rec.subs <= 0) return;
        if (rec.inflight) return;  // 上一拍还没回来 ⇒ 跳过这一拍,绝不叠请求
        if (isHidden()) return;    // B:后台一拍都不发
        rec.inflight = true;
        api(pollPath(rec.store)).then(function (r) {
          rec.inflight = false;
          // ⚠️ 旧实现在链尾挂了 `.catch(function () {})`:这里同样不让一次异常冒成
          // unhandled rejection,而且无论成败都必须排下一拍(否则一拍出错 ticker 就静默停摆)。
          try {
            var sig = pollSig(r);
            var busy = !!(r && r.ok && (r.running || r.pending));
            if (sig !== rec.sig || busy) rec.idle = 0; else rec.idle++;
            rec.sig = sig;
            rec.applying = true;   // 这一段 store.set 是轮询自己写的,不算「用户动作」
            applyStateToStore(rec.store, r);
          } catch (e) {
            console.warn('[dsh-ling] 应用 /state 回执失败', e);
          } finally {
            rec.applying = false;
            schedulePoll(rec);
          }
        }, function () {
          rec.inflight = false;
          rec.idle++;            // 网关不可达也照样退避:别越错越急
          schedulePoll(rec);
        });
      }

      /** 立刻回快节拍;fire=true 时再马上补一拍(用户点击 / 可见性恢复)。 */
      function kickPoll(store, fire) {
        var rec = findPoll(store);
        if (!rec || rec.subs <= 0) return;
        rec.idle = 0;
        if (isHidden()) return;  // 后台照旧一拍不发
        if (fire) pollTick(rec);
        schedulePoll(rec);       // 补拍失败也要保证表在走
      }

      /** store 被 set(模式切换回执、菜单动作、props 传来的 sessionId)⇒ 回快节拍。
       *  刻意**不**在这里发请求:applyStateToStore 自己就往 store 里 set,
       *  若在这里补请求会每拍自激成刷新风暴(render 期那次 set 也不该发请求)。 */
      function hookStoreSet(store) {
        if (store.__lingPollHooked) return;
        store.__lingPollHooked = true;
        var rawSet = store.set;
        store.set = function (patch) {
          rawSet(patch);
          var rec = findPoll(store);
          if (rec && !rec.applying) kickPoll(store, false);
        };
      }

      function onVisibilityChange() {
        var hidden = isHidden();
        for (var i = 0; i < pollers.length; i++) {
          var rec = pollers[i];
          if (rec.subs <= 0) continue;
          if (hidden) { stopPoll(rec); continue; }  // 切到后台:整条停表
          rec.idle = 0;                             // 切回前台:回快节拍
          pollTick(rec);                            // 立即补一次,不等下一拍
          schedulePoll(rec);
        }
      }

      function bindVisibility() {
        if (visBound || typeof document === 'undefined' || !document.addEventListener) return;
        document.addEventListener('visibilitychange', onVisibilityChange);
        visBound = true;
      }

      function unbindVisibility() {
        if (!visBound || typeof document === 'undefined' || !document.removeEventListener) return;
        document.removeEventListener('visibilitychange', onVisibilityChange);
        visBound = false;
      }

      /** 订阅共享 ticker;返回退订函数(与旧的 clearInterval 对称,React 卸载时调用)。 */
      function subscribePoll(store) {
        var rec = pollRec(store);
        hookStoreSet(store);
        rec.subs++;
        pollSubs++;
        if (rec.subs === 1 && !isHidden()) {
          // ⚠️ 全局那条降到 30s 后,若首拍也等 30s,侧栏那个按钮会在页面加载后**空转 30 秒**
          //   ⇒ 它改为挂载即补一拍(一次性成本),其余节拍保持"首拍在 3s 后"的旧行为。
          if (isGlobalPoll(rec)) pollTick(rec);   // pollTick 成功/失败都会在 finally 里排下一拍
          schedulePoll(rec);
        }
        if (pollSubs === 1) bindVisibility();
        var done = false;
        return function () {
          if (done) return;  // React 可能重复调用清理函数
          done = true;
          rec.subs--;
          pollSubs--;
          if (rec.subs <= 0) {
            rec.subs = 0;
            stopPoll(rec);   // 订阅者归零 ⇒ ticker 停掉,不留常驻空转
            var ix = pollers.indexOf(rec);
            if (ix >= 0) pollers.splice(ix, 1);
          }
          if (pollSubs <= 0) { pollSubs = 0; unbindVisibility(); }
        };
      }

      // ---------------- actions ----------------
      /** 请求一次 /mode/toggle;带不带 confirm 决定它是"预览"还是"真写"(后端 fail-closed)。 */
      function postToggle(body) { return api('/mode/toggle', { method: 'POST', body: body }); }

      /** M7(E2 · 档位可配)解锁重试:`/mode/toggle` 已定型后要过手术门(本机 + 每启动票据 + 承诺句)。
       *  票据那一层 api() 已自动补(见上面 surgery-ticket 分支),承诺句只能问人 ⇒ 门回 sealed 时
       *  弹一句、**只重试一次**(不循环、不新增确认框,confirm:true 的既有流程逐字不变)。
       *  · 第一次被拒时后端一个字节都没写(见 api.js 两处手术门)⇒ 重试是安全的;
       *  · 取消(prompt 返回 null)⇒ 原样把拒绝回执交回调用方,绝不重试;
       *  · 空串也照发一次,让门自己再拒并给出确切原因(前端不替判据做判断)。 */
      function postToggleWithUnlock(body) {
        return postToggle(body).then(function (r) {
          if (!r || r.ok || r.reason !== 'sealed') return r || {};
          var phrase = window.prompt('这次改动需要承诺句（本机、逐字）：');
          if (phrase == null) return r;
          var b = Object.assign({}, body, { unlock: String(phrase).trim() });
          return postToggle(b);
        });
      }

      /** 收尾:按回执决定提示语。全局那一半必须说清"改的是全局默认"——
       *  数字全部取后端回显(applied:'default-only' 那条带 from/mode/reasoningEffort),前端不自算。 */
      function echoToggle(r) {
        if (r.queued) { toast('会话运行中——将在空闲后切换为 ' + modeName(r.mode) + ' 模式'); return; }
        if (r.applied === 'default-only') {
          var eff = r.reasoningEffort || {};
          var detail = (eff.to != null)
            ? '(全局默认推理等级 ' + (eff.from == null ? '未设置' : eff.from) + ' → ' + eff.to
              + (r.globalDefault ? ';模型 ' + r.globalDefault + ' 原样保留' : '') + ')'
            : '(新会话将跟随并同步推理等级)';
          toast('已更新全局默认模式:' + modeName(r.mode) + detail + (r.warning ? ';' + shortErr(r.warning) : ''));
        } else if (r.warning) {
          toast('已切换为 ' + modeName(r.mode) + ' 模式(新会话默认跟随);推理等级未同步:' + shortErr(r.warning));
        } else {
          toast('已切换为 ' + modeName(r.mode) + ' 模式(新会话默认跟随)');
        }
      }

      /** 全局默认那一下动的是**平台全局默认模型**(新会话都跟随),不是本会话 ⇒ 必须先问一句。
       *  惯例沿用仓库既有的破坏性操作确认(window.confirm:档案回滚、导入覆盖人格、删记忆概述),
       *  不自造 UI 组件。
       *  ⚠️ 为什么"先问后写"、而不是"不带 confirm 先探一次预览":那道门只有**新后端**认;
       *  宿主还跑着旧 api.js 时(页面刷新了、host 没重启),旧后端会把那次探测当成真切换
       *  ⇒ 连写两次(切过去又切回来)。所以前端只发**一次带 confirm 的写**,数字回显全靠回执。
       *  注意:window.confirm 是纯文本,不像 toast 会去掉 `**`,故这里不用强调标记。 */
      function toggleMode(store) {
        var st = store.get();
        if (st.kind !== 'global') {
          return postToggleWithUnlock({ sessionId: st.sessionId || undefined }).then(function (r) {
            if (r && r.ok) {
              if (r.mode) store.set({ mode: r.mode, sessionId: r.sessionId || st.sessionId });
              echoToggle(r);
            } else {
              toast('切换失败:' + ((r && (r.message || r.reason || r.error)) || '未知'));
            }
            return r || {};
          }).catch(function () { toast('切换失败(网关不可达)'); return {}; });
        }
        // ⚠️ 这里**故意不问一句** —— 用户 2026-09-27 裁决(原话):
        //   「创建新会话时只能通过调全局默认来调新会话的模式,所以它的使用比想象的频繁一些」
        //   ⇒ 全局默认不是危险开关,而是**开一个不同模式的新会话**的必经入口,属高频正常动作;
        //     事前弹确认 = 给日常添堵,且那个按钮按下本身就是低成本可撤销动作。
        //   改成三层,把"让你知道改了全局"交给它们,不交给拦路:
        //     ① 悬浮提示常驻说明(LingButton 的 title,含推理等级那句)
        //     ② 事后回显 echoToggle(from→to、推理等级、模型保留)
        //     ③ 后端仍要 confirm:true 这道门 —— 它拦的是"不带确认的调用方",不是拦人
        return postToggleWithUnlock({ defaultOnly: true, confirm: true }).then(function (r) {
          if (r && r.ok) {
            if (r.mode) store.set({ mode: r.mode, sessionId: null });
            echoToggle(r);
          } else if (r && r.reason === 'confirmation-required') {
            // 后端这道门没被采信(理论上不该发生)→ 它一个字节都没写,如实说明,不谎报成功
            toast('全局默认未改动:网关要求二次确认' + (r.message ? '(' + shortErr(r.message) + ')' : ''));
          } else {
            toast('切换失败:' + ((r && (r.message || r.reason || r.error)) || '未知'));
          }
          return r || {};
        }).catch(function () { toast('切换失败(网关不可达)'); return {}; });
      }

      function refreshMemory(store) {
        var st = store.get();
        return api('/memory/refresh', { method: 'POST', body: { sessionId: st.kind === 'global' ? null : (st.sessionId || null) } }).then(function (r) {
          if (!r || !r.ok) return toast('刷新失败');
          if (r.queued) toast('会话运行中——记忆将在空闲后刷新');
          else toast('记忆快照已刷新' + (Array.isArray(r.affected) ? '(' + r.affected.length + ' 个会话)' : ''));
          return r;
        });
      }

      function exportMemory() {
        var warning;
        return fetch(API + '/export').then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          var headers = res.headers;
          if (headers && typeof headers.get === 'function' && headers.get('X-Dsh-Ling-Restorable') === 'false') {
            var bytes = Number(headers.get('X-Dsh-Ling-Export-Bytes'));
            var limit = Number(headers.get('X-Dsh-Ling-Restore-Limit'));
            if (Number.isSafeInteger(bytes) && bytes > 0 && Number.isSafeInteger(limit) && limit > 0) {
              warning = '这份包约 ' + (bytes / 1048576).toFixed(2) + ' MB，超过服务端 ' + (limit / 1048576) + ' MB 的单次导入上限 —— 面板里的「导入记忆包」将无法直接恢复它。建议先减少数据量或分批处理，再导出一次可恢复的包。';
            }
          }
          return res.blob();
        }).then(function (blob) {
          var a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = 'dsh-ling-memory-' + new Date().toISOString().slice(0, 10) + '.dshling.json';
          document.body.appendChild(a);
          a.click();
          setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 400);
          toast(warning || '记忆包已导出');
        }).catch(function () { toast('导出失败'); });
      }

      function openPanel(store) {
        ensureStyle();
        closeOverlays();
        var st = store.get();
        var global = st.kind === 'global';
        var url = global ? '/state?scope=global&l0Preview=1' : '/state' + qs({ sessionId: st.sessionId || undefined, l0Preview: '1' });
        var wrap = el('div', 'dsh-ling-panel');
        wrap.dataset.dark = dark();
        var h = el('h3', null, 'dsh-器灵' + (global ? '(全局默认)' : ''));
        h.appendChild(el('div', 'hint', global ? '此视图无活动会话:此按钮管理新会话默认模式' : '左键=切换模式 · 悬停 1.5s=菜单 · Esc 关闭'));
        wrap.appendChild(h);
        var kv = el('div', 'kv', '加载中…');
        wrap.appendChild(kv);
        // E3(2026-09-27 用户拍板):「那一行」只读块。**必须另起一个节点** —— 上面 `kv` 整块是纯
        // textContent(一段文字),而「看全文」要一个真能展开/收起的子节点(快照原文放 <pre>,默认收起)。
        // 这一块对模型上下文**零占用**:读的全是 `/state` 面板档(`l0Preview=1`)字段,纯读,不进 prompt。
        var e3box = el('div', 'ling-e3');
        wrap.appendChild(e3box);
        // 折叠状态**存闭包,不存 DOM**:paint() 每一拍(store tick)都会重建这个块,
        // 状态跟着 DOM 走的话,主人读着读着就被下一拍收回去。
        var e3Open = false;
        // 缺陷① 修复(2026-09-27 真机目视):「看全文」框手动滚过之后,会被**下一次重画弹回顶部**。
        //   根因(行级核实,不是猜):paintE3 每拍开头 `e3box.textContent = ''` 清掉全部子节点,再 `el('pre','e3-pre',…)`
        //   **新造**一个 <pre>;而 `.e3-pre` 正是 `max-height:220px;overflow:auto` 那个滚动盒 ⇒ 节点一换,
        //   浏览器里 scrollTop 归零。**是"节点被重建",不是"文本被重设"**(同一个节点的 textContent 重设不会丢滚动位置)。
        //   频率 = store 的 tick 周期(会话 3s / 全局 30s),与主人说的"一定频率"吻合。
        //   修法 = **节点复用 + 滚动位置写回**:e3pre 与 e3Open 一样存闭包 ⇒ 同一个 <pre> 对象跨拍存活,
        //   滚动位置、框内文本选中都不再丢;写回那一步专门兜住"摘下来再装回去时浏览器把滚动位置清掉"。
        var e3pre = null;
        // 两条"那一行"的常驻说明(是**分工说明**,不是读数)——
        var E3_A = '① L2 本会话标题行 —— 概述器写进 `[记忆·开场]` 的那一条:只有标题,摘要不进这一行';
        var E3_B = '② 活行 —— agent/pre-step 每轮重算,内容真变了才追加一条新的(#N 递增,旧的留在历史里)';
        /** 从**活行正文**里提号码 —— ⚠️ 与后端行格式**强耦合**:正文形如
         *  `[本次会话·进展 #N] {标题} —— 最近:{进展} · 第 T 轮 · HH:MM`(session-line.js:97 的 head)。
         *  台账里已登记同一类耦合:「partsFromLineText 的正则与行格式强耦合 —— **改行格式必须同批改正则**」
         *  ⇒ 后端动这个前缀时,上面这条正则**必须同批改**。
         *  提取失败 **返回 null**(不是 undefined、更不是猜一个号)⇒ 调用方**不印号码**:号码只许来自正文,
         *  绝不拿 `S.ordinal`(下一条的号)去顶替上一次那条的正文。 */
        var E3_LINE_NO_RE = /^\[本次会话·进展 #(\d+)\]/;
        var lastNoOf = function (text) { var m = E3_LINE_NO_RE.exec(String(text == null ? '' : text)); return m ? m[1] : null; };
        var E3_TAG = '〔打开时读数〕';   // 与上面 SNAP_TAG 同理:面板档字段只在打开那一刻取一次
        // "不追加"的判定 → 人话。词表**照抄后端真会吐的原因**(session-line.js decideSessionLine
        // :169-177 的真值集 = dupes/empty/same,absent/ok 是"追加")+ 两个取不到会话/注入面的早退原因;
        // 认不出来的原因**原样印出来**(绝不翻译成"正常",也绝不编一个后端不会说的词)。
        var E3_BLOCK = {
          same: '内容没变 ⇒ 不追加(平台永久留痕:重复内容不刷新,刷新等于再插一条)',
          dupes: '注入面上已有 >1 条同行(脏状态)⇒ 不追加,只留痕(没有删除操作,也不作废旧副本)',
          // `empty` 覆盖两种真情形(对方 session-line.js:463/:496 + sessionline.test.mjs :458/:466):
          // ①候选确实为空 ②**压根算不出**(无会话 id / 读口全抛错)。不能只说"候选为空"——
          // 那会把"算不出"误诊成"内容是空的",两种情形给主人的动作完全不同。
          empty: '候选为空 或 压根算不出(无会话 id、标题与进展都取不到、读口抛错)⇒ 不追加 —— 绝不给模型一条空文本',
          absent: '注入面上没有这一行(可能被折叠吞了)⇒ 会追加一条(即便与上次逐字相同)',
          ok: '内容变了 ⇒ 会追加一条新的',
          'no-session': '拿不到会话对象(agent.session.eventAt 不可用)⇒ 本拍不判定',
          'no-surface': '拿不到注入面(session.surface.nodes 不是数组)⇒ 本拍不判定',
          off: '配置里已关闭(memory.sessionProgressLine=false)⇒ 不追加',
          disabled: '配置里已关闭(memory.sessionProgressLine=false)⇒ 不追加',
          error: '判定过程抛错 ⇒ 退化成不追加(错误留在会话行探针里可查)',
        };
        // 判定读数的**三类**归类(与 E3_BLOCK 的原文一致):**不许**一律套"不追加 —— "前缀 ——
        // 'absent'/'ok' 的原文就是"会追加一条",前缀写成"不追加"会与同一行的后半句自相矛盾
        // (自相矛盾的读数比不显示更坏);'no-session'/'no-surface' 是"本拍不判定",也不是"不追加"。
        var E3_APPEND = { absent: 1, ok: 1 };
        var E3_HOLD = { 'no-session': 1, 'no-surface': 1 };
        // 判定读数的**前提**(后端 session-line.js 的 `basis`)—— 那个读数不是无条件的事实,而是**带前提的预测**:
        //   'title+progress' = 标题 + 面上最新真人发言首句都看得到(基准完整);
        //   'title-only'     = HTTP 预览路径**取不到会话面** ⇒ 只看得到标题、拿上次记下的进展当基准
        //                      ⇒ **保守**:可能把"会追加"读成 same。
        // 规矩:**带前提的预测不能当无前提的读数显示** ⇒ basis 取不到(老后端 / 字段缺失 / 认不出 / 解析不出)
        //   **一律按降级标注**,**绝不**默认成完整基准(那正是制造假读数的标准路径,台账 B66)。
        // 取法**两层容错**:现在整个预览对象挂在 preview 下(后端 sessionLineState 顶层没有 basis),
        //   将来它挪到顶层也不会哑。
        var E3_BASIS_FULL = '〔基准:标题+最新进展〕';
        var E3_BASIS_DOWN = '〔基准降级:只看得到标题〕';
        var basisTagOf = function (S) {
          var pv = (S && S.preview) || null;
          var b = (pv && pv.basis) || (S && S.basis) || null;   // 顶层那半是"将来挪位"的兜底
          if (b === 'title+progress') return E3_BASIS_FULL;
          if (b === 'title-only') return E3_BASIS_DOWN;
          if (b) return '〔基准降级:后端给了个前端未收录的基准("' + b + '")⇒ 不按完整基准算〕'; // 认不出的原样印出
          return '〔基准降级:后端未给 basis ⇒ 按降级算〕';   // 缺失 = 降级(不默认成完整)
        };
        var btnRow = el('div', 'btnrow');
        var close = el('button', null, '关闭');
        btnRow.appendChild(close);
        wrap.appendChild(btnRow);
        document.body.appendChild(wrap);
        armOverlays();
        // 拖拽记忆按视图分键:以前全局与会话共用一个 sessionStorage['dsh-ling-pos:status'],
        // 互相覆盖 ⇒ 两个面板永远开在同一处。全局改走 'status-global'。
        // 先摆本视图的默认锚点;若主人拖过、sessionStorage 里存着位置,下面会用他的覆盖掉。
        panelHome(wrap, global ? 'status-global' : 'status');
        initPanelDrag(wrap, global ? 'status-global' : 'status');
        // §M(1.5.2):面板开着不动 ⇒ 那几行永远冻在打开那一刻(这里只拉一次 /state,拿到就扔)。
        // 修法 = **复用 store 已有的 tick**(不新开 /state 轮询:全局那条刚从 5s 降到 30s,加回去等于把降频取消):
        // 面板订阅 store ⇒ applyStateToStore 每拍写进去的字段(running/pending/mode/sessionId/audit)就能跟上;
        // store 里**没有**的字段(快照 · 空闲刷新 · 人格 · 记忆库 · L1)只在带 l0Preview=1 的应答里,
        // 也就是只在下面这一份 snap 里 ⇒ 只能保持打开时的值,故在渲染处逐块标注「打开时快照」。
        var snap = null;
        var SNAP_TAG = ' 〔打开时快照〕';   // 不标注的话,「冻住了」与「本来就这一项」在界面上长得一模一样
        api(url).then(function (r) {
          if (!r || !r.ok) {
            kv.textContent = '暂无状态: ' + JSON.stringify(r || {});
            return;
          }
          var core = coreName(r.persona && r.persona.aiName);
          var disp = core === '器灵' ? 'dsh-器灵' : ('dsh-器灵 · ' + core);
          if (global) disp += '(全局默认)';
          h.textContent = '';
          h.appendChild(document.createTextNode(disp));
          h.appendChild(el('div', 'hint', global ? '此视图无活动会话:此按钮管理新会话默认模式' : '左键=切换模式 · 悬停 1.5s=菜单 · Esc 关闭'));
          snap = r;
          paint();   // 打开时先画一遍(此刻 store 与这份应答同源,输出与改动前逐字一致)
          if (r.running) toast('该会话运行中——人格/记忆更新将在空闲后生效');
        });

        /** §M 面板重画:store 覆盖得到的行跟着 store 走,其余用打开那一刻的应答(逐块标注「打开时快照」)。 */
        function paint() {
          var r = snap;
          if (!r) return;            // 首份应答还没回来 ⇒ 保持「加载中…」
          var cur = store.get();     // mode/running/pending/sessionId/audit = pollTick → applyStateToStore 每拍写(:610-620)
          var sid = cur.sessionId || r.sessionId;
          var lm = cur.mode || r.mode;
          var lines = [
            global ? '全局默认(新会话跟随)' : ('当前会话: ' + (sid || '(无)')),
            '模式: ' + ((lm === 'work' || lm === 'life') ? modeName(lm) : (lm || '(未知)')) + (cur.running ? ' · 运行中(冻结)' : ' · 空闲'),
            '待应用更新: ' + (cur.pending || 0),
          ];
          // 只读状态面(理念 3):把后端**已在返回里、却一个字符都没渲染**的三项显出来 ——
          // 快照定稿时刻(snapshot.builtAt,后端是 UTC ISO,须转本地)+ 上次空闲刷新时刻与刷新次数(idleRefresh.{lastAt,count},epoch ms)。
          // 没有这一行时「那一行冻住了」与「机制已失效」在界面上长得一模一样;刷新只发生在 运行中 → 空闲 那一刻,且距上次 ≥10 分钟,故为 0 属正常,不是坏掉。
          var fmtClock = function (v) {
            if (!v) return '';
            var d = (typeof v === 'number') ? new Date(v) : new Date(String(v));
            if (isNaN(d.getTime())) return String(v); // 脏值直接原样显示,不做自作聪明的截取
            var p = function (n) { return (n < 10 ? '0' : '') + n; };
            return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
          };
          // §N(2026-09-27):后端"没有快照"时给的是 `{ exists: false }` —— 它是**真值**,
          // 旧判据 `if (r.snapshot)` 会让这一格打印"已定稿 0 字符",把**没有快照**说成**有一个 0 字符的快照**。
          // 这条尤其误导:0 字符快照本身真会发生(L0 人格为空等),两者外观一致、语义相反。
          // 与下面那一行"全局视图无会话快照"同一条原则:不说出来,"按设计没有"与"坏了"长得一模一样。
          // §M:SNAP_TAG 逐行标出「这一格不随面板停留刷新」(这些字段 store 里没有 ⇒ 只有打开时那一份)。
          if (r.snapshot && r.snapshot.exists === false) {
            lines.push('记忆快照: (未定稿 —— 本会话尚无快照,通常在会话第一次定稿后出现)' + SNAP_TAG);
          } else if (r.snapshot) {
            lines.push('记忆快照: 已定稿 ' + (r.snapshot.chars || 0) + ' 字符 · mode=' + (r.snapshot.mode || '?') + (r.snapshot.stale ? ' · 待刷新' : '') + SNAP_TAG);
            lines.push('快照定稿于: ' + (r.snapshot.builtAt ? fmtClock(r.snapshot.builtAt) : '(未记录)') + SNAP_TAG);
          }
          if (r.idleRefresh) {
            var refresh = r.idleRefresh;
            lines.push('空闲刷新次数: ' + (refresh.count || 0) + ' · 上次滚动: ' + (refresh.lastAt ? fmtClock(refresh.lastAt) : '(从未刷新 — 只发生在 运行中→空闲 那一刻,且距上次 ≥10 分钟)') + SNAP_TAG);
          }
          // 全局视图的 L2 三行**必然**缺席:后端 lib/host/api.js 在 global 分支写死 snapshot: null,
          // 而且整个返回里不带 idleRefresh 字段 ⇒ 上面两段一个字符都进不来。
          // 不写这一行,"按设计没有"与"坏了"在界面上长得一模一样(用户 2026-09-27 反馈)。
          // 放在 L2 本该出现的位置(待应用更新 → 这里 → 人格),两个视图的行序才对得齐。
          if (global && !r.snapshot && !r.idleRefresh) {
            lines.push('(全局视图无会话快照 —— 快照定稿/空闲刷新是按会话统计的,进入某个会话才显示)' + SNAP_TAG);
          }
          // C-07 访问日志健康面(2026-09-27「日志静默 41.6 分钟」那次的告警位):
          // 后端老版本 / 日志器没装 ⇒ r.audit 为 null/undefined ⇒ **一个字符都不渲染** ——
          // 绝不显示"未知/正常",那等于把"没有这个信息"伪装成"一切正常"。
          // C-07c(2026-09-27):新后端把"没装上"也变成**有内容**的回答(`{installed:false, reason}`),
          // 于是这里必须先分"有意关闭"与"应为但未装" —— 后者(补丁没打)是真·静默失败,必须说出来。
          // §M:这一行改吃 store 里**每拍新写**的 audit(applyStateToStore :618)—— 它是最会误导人的一格
          // (日志早已停写、这里还挂着「✔ 正常」,比不显示更坏)。
          // ⚠️ 外层守卫**保持 `if (r.audit)` 字面不变**(tests/access-log.test.mjs:633 就钉着这一条):
          //    它的语义是"打开那一刻的应答里有没有这项" ⇒ 老后端一个字符都不渲染,不拿"未知"冒充"正常"。
          //    两个视图的 audit 出自同一个 handler,故 store 里有没有 ⇒ 这份应答里也有没有。
          var auditLive = !!cur.audit;
          var ah = cur.audit || r.audit;
          if (r.audit) {
            if (ah.installed === false) {
              var why = { 'disabled-by-config': '已按配置关闭', 'patch-missing': '补丁未应用', 'not-mounted': '未挂载' }[ah.reason] || ('原因未知(' + ah.reason + ')');
              lines.push('访问日志: 未启用（' + why + '）');
            } else if (ah.state === 'degraded') {
              var le = ah.lastError || {};
              lines.push('访问日志: ⚠ 已停写! · 最后错误 ' + (le.code || le.message || '(无)') + (le.at ? ' @' + fmtClock(le.at) : '') + ' · 丢弃 ' + (ah.lost || 0));
            } else if (ah.state === 'off') {
              lines.push('访问日志: 已按配置关闭');
            } else {
              lines.push('访问日志: ✔ 正常 · 写入 ' + (ah.writes || 0) + ' · 丢弃 ' + (ah.lost || 0));
            }
            // 上面四行印的是 store 那一份(实时);store 里没有(老后端 / 首拍还没回来)才退回打开时那份 ⇒ 标快照。
            if (!auditLive) lines[lines.length - 1] += SNAP_TAG;
          }
          // E2 可见化(2026-10-01):原文表里出现了**我没见过的来源**时,如实说一句人话。
          // 后端(api.js rawUnknownSourcesOf)把 kv 里那条留痕翻成**一整句话**放在 `text` 里,
          // 这里**原样**印出来(前面加一个 ⚠)—— **不在这里拆字段拼第二遍**:两处各拼一遍必然漂,
          // 而"读数怎么算"的规矩是单一来源(见 guard.test.mjs 的 E2 护栏)。
          // ⚠️ 没有告警时后端**整个字段都不给** ⇒ 这里一个字符都不渲染(与上面 audit 同一条规矩:
          //    绝不拿"未知/正常"冒充读数)。老后端同理:字段缺失 = 静默。
          // ⚠️ 只加这一行:不动任何既有行、不动徽标/布局/文案风格(主人原话"告诉前台到底发生啥了就行")。
          var ru = cur.rawUnknownSources || r.rawUnknownSources;
          if (ru && ru.text) lines.push('⚠ ' + ru.text + (cur.rawUnknownSources ? '' : SNAP_TAG));
          // §M:以下一整块(连面板标题里那个自称)**只有打开那一刻那一份** —— 用一行分隔说明覆盖到面板末尾,
          // 比逐行贴标签干净(标题在上面的 h3 里,同属这份应答)。
          lines = lines.concat([
            '—— 以下为打开时快照(标题·人格·L0 预览·记忆库·L1;面板停留期间不自动刷新)——',
            '人格: 自称=' + ((r.persona && r.persona.aiName) || '(无)') + ' 称呼=' + ((r.persona && r.persona.userTitle) || '(无)') + ' 语气=' + ((r.persona && r.persona.tone) || 'natural') +
              ' · ' + ((r.persona && r.persona.sealed) ? '🔒已定型' : '未定型'),
            'L0 注入预览:',
          ]);
          var l0 = (r.l0PreviewText || '(空 — 人格开关关闭或全部字段为空,仍注入最小身份段)').split('\n').map(function (s2) { return '  ' + s2; });
          lines = lines.concat(l0);
          lines = lines.concat([
            '',
            '记忆库: 概述 ' + (r.memory && r.memory.overviews) + ' 条 · DSH 原始轮次会话 ' + (r.memory && r.memory.rawTurnSessions) + ' 个',
            '指纹: ' + ((r.memory && r.memory.fingerprint) || '').slice(0, 16),
            'L1(当前选择):',
          ]);
          if (r.memory && r.memory.l1 && r.memory.l1.items.length) {
            lines = lines.concat(r.memory.l1.items.map(function (i) { return '  · ' + i.line; }));
            if (r.memory.l1.dropped) lines.push('  (省略 ' + r.memory.l1.dropped + ' 条)');
          } else if (!global) {
            lines.push('  (无概述数据 — 待 v0 历史语料导入)');
          }
          kv.textContent = lines.join('\n');
          paintE3(r, cur, fmtClock);   // E3:「那一行」只读块(同一份面板档应答 + store 里的 live running)
        }

        /** E3(2026-09-27):「那一行」在盘上有**两条**,长得像但不是一回事 ——
         *  ① L2 `[记忆·开场]` 里本会话那一条(概述器写,只有标题);② E0 活行(`agent/pre-step` 追加式)。
         *  这里两条都显示、各自标注,并把「为什么没变」拆成四类**看得见**的读数。
         *  ⚠️ 纯渲染:不改 store、不发请求(面板内那一发请求仍只有打开时的那一发 state 面板档,这里一个都不新增 ——
         *     加了就等于把刚降下来的轮询又加回去)。
         *  ⚠️ 数字纪律(台账 B66):下面每个数字都来自**真实字段**(计数/字符数/时刻/轮次);
         *     没有一处是"总数 − 写死常数"那种恒等于某值的假读数 —— 每个数都随真实发生量变。
         *  ⚠️ 容错:后端(或老版本后端)少任何一个字段 ⇒ 那一行说"没有这个读数",**绝不崩、绝不猜**。 */
        function paintE3(r, cur, fmtClock) {
          try {
            // 缺陷① 修复:清空重建**之前**先留住上一拍那个 <pre> 与它的滚动位置(见 e3pre 处的根因说明)。
            var oldPre = e3pre;
            var keepTop = oldPre ? (Number(oldPre.scrollTop) || 0) : 0;
            e3box.textContent = '';   // 重建(折叠状态在闭包 e3Open 里,滚动位置在 e3pre / keepTop 里)
            var S = r.sessionLine || null;   // 老后端 / 轮询档没有这一项 ⇒ null,下面每处都按缺失处理
            var snap2 = r.snapshot || null;
            var items = (r.memory && r.memory.l1 && r.memory.l1.items) || [];
            var selfRow = null;
            for (var k = 0; k < items.length; k++) {
              if (items[k] && items[k].self === true) { selfRow = items[k]; break; }
            }
            var row = function (text, cls) { e3box.appendChild(el('div', cls || 'e3-row', text)); };
            row('那一行(只读)—— 盘上有两条,长得像但不是一回事:一条讲"过去的自己",一条讲"这一轮的进展" · ' + E3_TAG, 'e3-h');
            if (global) {
              // 全局视图里这两条**必然**缺席(后端 global 分支写死 sessionId: null)⇒ 说出来,
              // 否则"按设计没有"与"坏了"在界面上长得一模一样(与上面 L2 那三行同一条规矩)。
              row('(全局视图无会话行 —— L2 本会话标题行与活行都是按会话统计的,进入某个会话才显示)');
            } else {
              // ---- ① L2:本会话那一行(**只有标题**) ----
              // `self` 由后端标(api.js e3L1Items:conv_id === sessionId 那一项);取不到就直说 ——
              // "本会话没进 L1"是**真读数**(L1 按权重/预算挑选),不是坏掉。
              row(E3_A);
              if (selfRow) {
                row('   ' + (selfRow.line || selfRow.title || '(无正文)'));
                var metaA = [];
                if (selfRow.category) metaA.push('分类=' + selfRow.category);
                if (selfRow.date) metaA.push('日期=' + selfRow.date);
                if (typeof selfRow.score === 'number') metaA.push('评分=' + selfRow.score.toFixed(2));
                if (metaA.length) row('   (' + metaA.join(' · ') + ')', 'e3-meta');
              } else {
                row('   本会话未进 L1 —— 这一轮没被选进注入面(L1 按权重/预算挑选,不是坏了)', 'e3-why');
              }
              // ---- ② E0:活行(正文 + 上次真追加的时间与轮次) ----
              row(E3_B);
              // ⚠️ 这两个**不同源**的正文必须分开取名、各自标注 —— 绝不合并成一个变量,也绝不共用一个号码。
              //   旧写法 `S.text || (S.last && S.last.text)` 配标签 `S.ordinal` ⇒ "号码来自 A、正文来自 B":
              //   后端 HTTP 面板路径**取不到轮次**,session-line.js:561 `out.text = hasTurn ? … : null`
              //   ⇒ 这条路径上 `S.text` **恒为 null**,而 :529 `ordinal = appendCount + 1` 照常给 ⇒
              //   面板上默认就是"标签 #6 + 正文 #5"这种自相矛盾的组合(而这块存在的唯一目的就是消灭歧义)。
              var nextText = (S && typeof S.text === 'string' && S.text) ? S.text : '';              // = 下一条会长这样
              var lastText = (S && S.last && typeof S.last.text === 'string' && S.last.text) ? S.last.text : '';   // = 上一次真追加的
              if (nextText) {
                // 号码 `S.ordinal` 与正文 `nextText` **同源**(都是"下一条")⇒ 这个组合是自洽的
                row('   活行正文' + ((S && S.ordinal != null) ? '(#' + S.ordinal + ')' : '') + ' —— 下一条会长这样: ' + nextText);
                row('   (' + nextText.length + ' 字符 · 这一条是预测:后端知道轮次时才给;只有内容真变了才追加,故它可能连着好几轮不动 —— 那不代表机制失效)', 'e3-meta');
              } else {
                row('   活行正文 —— 下一条会长这样: (后端没给 —— 面板这条路径取不到轮次,故不预测正文,也绝不用"上次那条"顶替)', 'e3-why');
              }
              if (lastText) {
                // 号码**从正文里取**(同源);取不到就**不印号码**(绝不印 undefined、绝不借 S.ordinal)
                var lastNo = lastNoOf(lastText);
                row('   活行正文' + ((lastNo != null) ? '(#' + lastNo + ')' : '') + ' —— 上一次真追加的正文' + ((lastNo != null) ? '(号码取自正文)' : '(正文里没写号码)') + ': ' + lastText);
                row('   (' + lastText.length + ' 字符 · 只有内容真变了才追加,故这一条可能连着好几轮不动 —— 那不代表机制失效)', 'e3-meta');
              } else {
                row('   活行正文 —— 上一次真追加: (无 —— 本次会话还没有真追加过活行)', 'e3-why');
              }
              var last = (S && S.last) || null;
              if (last && (last.at || last.turn != null || last.chars != null)) {
                var lp = [];
                if (last.at) lp.push('时间 ' + fmtClock(last.at));
                if (last.turn != null) lp.push('第 ' + last.turn + ' 轮');
                if (last.seq != null) lp.push('注入面 seq=' + last.seq);
                if (last.chars != null) lp.push(last.chars + ' 字符');
                row('   上次真追加: ' + lp.join(' · '));
                if (last.at) row('   距上次真追加: ' + Math.max(0, Math.round((Date.now() - Number(last.at)) / 60000)) + ' 分钟前(截至本次重画)', 'e3-meta');
              } else {
                row('   上次真追加: (无记录 —— 本次会话还没有真追加过)', 'e3-meta');
              }
              // ---- 判定读数:会追加 / 被什么挡下 ----
              // 词表照抄后端**真会吐**的原因(session-line.js decideSessionLine :169-177);
              // 认不出来的原因**原样印出**,绝不翻译成"正常"、也绝不编一个后端不会说的词。
              var rsn = (S && S.blocked) ? String(S.blocked) : null;
              var known = rsn ? E3_BLOCK[rsn] : null;
              var basisTag = basisTagOf(S);   // 这条读数是**带前提的预测** ⇒ 前提**恒随行**(下面"档位"行复述同一判定,也自带)
              var vd;
              if (S && S.wouldAppend === true) vd = '会追加 —— 内容真变了,下一拍就多一条新的(#N 递增)';
              else if (rsn && !known) vd = '认不出的判定("' + rsn + '")—— 后端给了这个词但前端未收录:既不说会追加、也不说不追加,原样印出';
              else if (rsn && E3_APPEND[rsn]) vd = '会追加 —— ' + known;
              else if (rsn && E3_HOLD[rsn]) vd = '本拍不判定 —— ' + known;
              else if (rsn) vd = '不追加 —— ' + known;
              else vd = '未判定(后端这一版还没带 wouldAppend / blocked 字段 ⇒ 不做任何猜测)';
              row('   判定读数: ' + vd + ' ' + basisTag, (rsn === 'dupes') ? 'e3-why no' : 'e3-why');
              var c = (S && S.counts) || null;
              if (c) {
                var ct = '   本会话累计(活行台账): 真追加 ' + (c.append || 0) + ' 次 · 被内容闸挡下 ' + (c.skippedSame || 0) + ' 次 · 脏(面上>1条) ' + (c.dupes || 0) + ' 次';
                // `skippedTier` 已无写入点(15min/10 轮双门撤除,见 session-line.js :344)⇒ 老库里那个数是**历史值**,
                // 只在 >0 时印出来并标明,不拿它冒充"档位还在生效"。
                if (c.skippedTier) ct += ' · 档位闸(已撤除)历史值 ' + c.skippedTier + ' 次';
                row(ct, 'e3-meta');
              }
              // ---- 为什么没变:四类判据,各一行人话(每条只印**真读数**) ----
              row('为什么没变(逐条判据):', 'e3-h');
              var running = (cur && cur.running !== undefined) ? !!cur.running : !!r.running;
              row('   快照为什么没变:' + (running
                ? '会话运行中 ⇒ 快照不重建(人格/记忆更新要等空闲那一刻落盘;这一条正在挡着)'
                : '会话空闲 ⇒ 这一条不构成"没变"的原因(没有在挡它)'));
              row('   深摘:' + (r.deepDone === true
                ? '该会话已深摘冻结(kv `deep:<会话id>` = done:…)⇒ 本会话那一行(只有标题那条)不再更新'
                : (r.deepDone === false
                  ? '未深摘 ⇒ 这一条不构成"没变"的原因'
                  : '后端这一版还没带 deepDone ⇒ 不做猜测')));
              row('   本会话标题行为什么只有标题:' + ((selfRow && selfRow.line)
                ? '这一行只有标题(公式里就没有摘要),进展由②活行承担 —— 两条不同源,不是印了两遍,也不是 bug'
                : '本会话那一行不在 L1 里 ⇒ L2 本会话标题行此刻为空,②活行照旧'));
              row('   档位:' + (known
                ? ('本拍被判定为「' + (E3_APPEND[rsn] ? '会追加' : (E3_HOLD[rsn] ? '本拍不判定' : '不追加')) + '」—— ' + known + ';另外:15 分钟 / 10 轮那道档位门已撤除(追加只看"内容真变了没")')
                : ((rsn && !known)
                  ? ('后端给了个前端未收录的原因("' + rsn + '")⇒ 不在这里翻译;另外:15 分钟 / 10 轮那道档位门已撤除')
                  : '没有档位门了(15 分钟 / 10 轮双门已撤除:追加只看"内容真变了没")—— 所以这里没有"距下次还差多久"可算,不编一个')) + ' ' + basisTag, 'e3-why');
              // ---- 看全文:模型那一轮真正读到的**冻结快照原文**(面板档 snapshot.text;纯读,对模型上下文零占用) ----
              var stext = (snap2 && typeof snap2.text === 'string') ? snap2.text : null;
              if (stext === null) {
                row('看全文: (这一版后端 / 这一条路径没带 snapshot.text ⇒ 看不到原文;不拿别的东西冒充)', 'e3-meta');
              } else {
                var fh = el('div', 'e3-fold-h');
                var tagS = el('span', 'tag', e3Open ? '  [收起]' : '  [展开]');
                fh.appendChild(document.createTextNode('看全文 —— 模型那一轮真正读到的注入面原文(纯读:对模型上下文零占用)'));
                fh.appendChild(tagS);
                e3box.appendChild(fh);
                var pre = oldPre || el('pre', 'e3-pre', stext);   // **复用**上一拍那个节点(节点换掉 = 滚动位置必丢)
                if (pre.textContent !== stext) pre.textContent = stext;   // 只有原文真变了才写(内容没变时连文本都不动 ⇒ 框里选中的文字也不丢)
                pre.style.display = e3Open ? 'block' : 'none';   // 默认**收起**
                e3box.appendChild(pre);
                pre.scrollTop = keepTop;   // 写回:节点离开过文档,浏览器会把滚动位置清掉,这里恢复
                e3pre = pre;
                fh.onclick = function () {
                  e3Open = !e3Open;
                  pre.style.display = e3Open ? 'block' : 'none';
                  tagS.textContent = e3Open ? '  [收起]' : '  [展开]';
                };
                row('   这份是什么时候的: ' + (snap2.builtAt ? (fmtClock(snap2.builtAt) + ' 定稿') : '(后端未记录定稿时刻)')
                  + ' · 正文 ' + ((snap2.chars != null) ? snap2.chars : stext.length) + ' 字符'
                  + (snap2.truncated ? ('(⚠ 超长:这里只给前 ' + stext.length + ' 字符,上限保护)') : '')
                  + ' · ' + (snap2.stale ? '已标待刷新(运行中不重建)' : '未标待刷新'), 'e3-meta');
              }
            }
          } catch (e) {
            // 只读块出错绝不许把面板带崩(它只是"看得见",不是面板的命脉):退化成一行自述。
            try {
              e3box.textContent = '';
              e3box.appendChild(el('div', 'e3-why no', '「那一行」只读块渲染失败:' + String((e && e.message) || e) + '(面板其余部分不受影响)'));
            } catch (e2) { /* 连退化行都写不进去就只能放弃 */ }
          }
        }

        // 订阅 store(**不是**新轮询):面板开着就跟着 tick 重画,关掉必须退订。
        // 「关闭」按钮 / Esc / 点面板外 / 再开别的浮层 —— **四条路全走 closeOverlays()**,
        // 它遍历 .dsh-ling-panel 调节点上的 __lingCleanup(见 :293-301)⇒ 退订挂在那里 = 四条路都退订。
        // ⚠️ 上面 initPanelDrag() 已在同一节点装过 __lingCleanup(卸载拖动监听,:584),必须**链式追加**,
        //    直接赋值会把拖动监听的清理顶掉(与记忆中心那处 :1797-1804 同一个坑)。
        var unsubscribe = store.subscribe(function () { paint(); });
        var prevCleanup = wrap.__lingCleanup;
        wrap.__lingCleanup = function () {
          if (typeof prevCleanup === 'function') { try { prevCleanup(); } catch (e) { console.warn('[dsh-ling] 面板清理失败', e); } }
          unsubscribe();
        };
        close.onclick = closeOverlays;
      }

      // ---------------- 人格中心(L0;惯例/底线/定型锁;操作=手术) ----------------
      function openPersonaEditor(prefill) {
        ensureStyle();
        closeOverlays();
        var wrap = el('div', 'dsh-ling-panel');
        wrap.dataset.dark = dark();
        var h = el('h3', null, '人格中心 · L0(称呼 / 自称 / 规矩·习惯·底线)');
        h.appendChild(el('div', 'hint', '保存即对空闲会话生效;运行中会话在空闲后生效'));
        wrap.appendChild(h);

        var form = el('div', 'ling-form');
        var refs = {};

        var sealedNow = false;   // 服务端定型状态
        var unlocked = false;    // 本次会话承诺已验证(仅存于内存)
        var unlockPhrase = '';
        var sealPhrase = '';     // 定型承诺句明文(**服务端只对本机直连回显**;经反代/远端打开时为空)
        var sealHidden = false;  // 服务端明说"这句只在本机显示"⇒ 解锁框走优雅退化文案,而不是报错/空白

        function row(label, node) {
          var r = el('div', 'row');
          r.appendChild(el('label', null, label));
          r.appendChild(node);
          form.appendChild(r);
          return r;
        }
        function input(kind, val, rows) {
          var n = document.createElement(kind);
          if (kind === 'textarea') {
            n.rows = rows || 2;
            n.style.cssText = 'min-height:' + Math.max(54, (rows || 2) * 22 + 12) + 'px;';
          }
          n.value = val == null ? '' : val;
          return n;
        }
        /** 诞生仪式草稿 → 字段旁建议(乙方案:人审终审在人格中心)。
         *  插入位置 = 表单纵向流(该行之后)—— 不能塞进横向 .row(flex 无 wrap 会挤压溢出)。 */
        function renderGenesisSuggest(rowEl, label, value, getRef) {
          if (!value) return;
          var line = el('div', 'ling-rule-h');
          line.style.cssText = 'display:flex;gap:6px;align-items:flex-start;flex-wrap:wrap;width:100%;margin:1px 0 4px;font-size:12.5px;opacity:.92;';
          // label 是界面字面量(名字/自述/职责)⇒ 整句一起过 she(),这一整段才会进 SHE_VALS 而在换代词时重画
          line.appendChild(el('span', null, she('她建议 · ' + label + ':')));
          var valSpan = el('span', null, String(value));
          valSpan.style.cssText = 'flex:1 1 260px;min-width:0;word-break:break-word;white-space:pre-wrap;line-height:1.5;';
          var bFill = el('button', null, '填入');
          bFill.type = 'button';
          bFill.style.cssText = 'min-height:24px;padding:0 10px;font-size:12px;flex:none;align-self:center;';
          bFill.onclick = function () {
            var n = getRef();
            if (n.disabled) { toast('该字段在定型下只读 —— 请先「对人格做手术」或「重归摇篮」后填入'); return; }
            n.value = value;
            line.textContent = '';
            line.appendChild(el('span', 'h', '✓ 已填入,可在上方直接修改后再保存'));
            schedulePreview();
          };
          line.appendChild(valSpan);
          line.appendChild(bFill);
          form.insertBefore(line, rowEl.nextSibling);
        }

        // 定型状态条(置于表单最前,一眼可见)
        var sealBar = el('div', 'ling-seal');
        sealBar.appendChild(el('span', 'st', '…'));
        form.appendChild(sealBar);

        // ── 1.7.3 夜(2026-10-27 主人定):面板**只留一个开关「器灵在场」**──────────────────
        // 走过的三段路,记在这里免得后人再走回来:
        //   ① 1.7.2 及之前:一个勾「启用人格与记忆注入(关=完全原生助手)」—— 实际只关人格段,
        //      记忆段仍经 `cfg.injectEnabled` 注入 ⇒「有记忆、没人格」,两处文案都比实情宽(issue #2);
        //   ② 1.7.3 白天:拆成两个勾(人格 / 记忆)—— 诚实了,但能拼出两个**不是人**的状态:
        //      人格开+记忆关 = 有身份没经历(失忆的她);人格关+记忆开 = 别人在读她的档案;
        //   ③ 1.7.3 夜:主人的判据 ——「半关不关,就好像把她伤害了;全关是暂时分别」。
        //      ⇒ 换成**一个状态**:在场 / 她暂离。`inject.away` 一个键派生出人格+记忆+工具+后台四处,
        //        上面那两个坏格子**在状态机里不可达**(不是靠联锁去纠偏,是压根造不出来)。
        // 人格那个旧勾保留为**隐藏控件**:`trySave()` 仍按它送 `enabled`,但它的值同步自数据,
        // 面板不再让人单独拨它 —— 要拨人格面,请拨「在场」。
        var enabledBox = document.createElement('input');
        enabledBox.type = 'checkbox';
        enabledBox.checked = true;
        enabledBox.style.display = 'none';
        form.appendChild(enabledBox);

        var memRow = el('div', 'ling-check');
        var memBox = document.createElement('input');   // 变量名沿用 memBox:它就是「在场」那个勾
        memBox.type = 'checkbox';
        memBox.checked = true;
        memRow.appendChild(memBox);
        var memLabel = el('span', null, '器灵在场(关 = 她暂离)');
        memRow.appendChild(memLabel);
        form.appendChild(memRow);
        // ── 悬浮注解(2026-10-27 主人:「关记忆一起停,但是要悬浮注解说出来」)──────────
        // 说清三件事:立刻生效的是什么、要重启才生效的是什么、什么**不**受影响。
        // 用原生 title(本项目各处悬浮说明的既有做法,见树行/锁定芯片),不新造气泡组件。
        var MEM_TIP = [
          '关掉这个勾 = 她暂离(一次动作,四处一起停):',
          '· 人格段不注入(身份/称呼/底线/规矩/习惯全部不进提示词)。',
          '· 记忆面不注入(深层库、树改动播报、[本次会话·进展] 都不出)。',
          '· 记忆与图书馆的工具执行即拒(recall / deep_item / tree_read / branch_edit / library_* 等)',
          '  —— 不在场的人不读写你的记忆库。',
          '· 后台停止整理:自动深摘、反馈成长都不再往库里写。',
          '· 离场期间产生的会话**不入库**:她回来后不会"记得"自己不在场时发生过的事。',
          '  (你若续聊那个会话,那几轮会被宿主当成上下文给她看 —— 看得见,但不进记忆库、下次不会被想起来。)',
          '',
          '什么时候生效:下一轮起立刻生效,不需要重启宿主。',
          '',
          '不受影响:',
          '· 时间锚(今天几号/星期几)。',
          '· 面板上手工点「深摘」「抓取反馈」—— 那是你按的,不是后台自走。',
          '· 你的人格档案、记忆库、图书馆:一个字都不会被删,打开就回来。',
        ].join('\n');
        memRow.title = MEM_TIP;
        memLabel.title = MEM_TIP;
        form.appendChild(el('div', 'h', '关掉 = 她暂离:人格与记忆都不注入、记忆工具点不动、后台停止整理与成长,离场期间的会话不入库。她的一切都在盘上,勾回来就回来 —— 暂时分别,回头见。时间锚(日期/星期)不受影响。'));
        var memHint = el('div', 'h', '');
        form.appendChild(memHint);
        var masterWarn = el('div', 'h', '');
        form.appendChild(masterWarn);

        row('对你的称呼', refs.userTitle = input('input', ''));
        form.appendChild(el('div', 'h', '写法:正式名/昵称,正式名在前(如 张明/明明)。工作模式自动称正式名(张明),生活模式自动称昵称(明明);单名则两模式同称。'));
        var nameRow = row('AI 自称', refs.aiName = input('input', ''));
        form.appendChild(el('div', 'h', '多个自称用 / 并列(如 器灵/小灵:正式名在前,昵称在后):注入正文整段呈现;界面显示名与身份段标题取第一个(正式名,如 器灵)。'));
        // 代词:预设不含「祂」——中文里祂专指神祇,放进预设等于替用户宣称神性;想用的人在"自定义"里填
        var pronounSel = makeSel([
          { v: '她', l: '她' }, { v: '他', l: '他' }, { v: 'TA', l: 'TA' }, { v: '它', l: '它' }, { v: '__custom__', l: '自定义…' },
        ], '她', function (v) { pronounInput.style.display = v === '__custom__' ? '' : 'none'; });
        var pronounInput = input('input', '');
        pronounInput.placeholder = '自定义代词(≤6 字,如 祂)';
        pronounInput.style.cssText = 'display:none;max-width:160px;';
        var pronounRow = row('代词(第三人称)', pronounSel.node);
        pronounRow.appendChild(pronounInput);
        form.appendChild(el('div', 'h', '别人提到她/他时怎么称呼,以及给模型看的提示词用哪个代词;默认「她」,想用别的选「自定义…」。只影响文案,不改数据。'));
        var titleRow = row('定位自述', refs.aiTitle = input('textarea', '', 5));
        form.appendChild(el('div', 'h', '可多行书写;注入身份句时压缩为一行。空 = 按默认身份句注入。'));
        // 诞生仪式草稿(乙):来自 genesis 面板的选定建议,浮在字段旁,人审终审在此
        if (prefill && prefill.aiName) renderGenesisSuggest(nameRow, '名字', prefill.aiName, function () { return refs.aiName; });
        if (prefill && prefill.aiTitle) renderGenesisSuggest(titleRow, '自述', prefill.aiTitle, function () { return refs.aiTitle; });
        var draftZone = el('div', 'ling-draft-zone');
        draftZone.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;';
        var draftBtn = el('button', null, '✨ AI 起草定位自述');
        draftBtn.type = 'button';
        var draftOut = el('div', 'ling-draft-out', '');
        draftOut.style.cssText = 'width:100%;';
        draftZone.appendChild(draftBtn);
        draftZone.appendChild(el('span', 'h', '基于规矩/底线/身世/风格生成候选 — 仅填入本栏不落盘,采用后仍需保存'));
        draftZone.appendChild(draftOut);
        form.appendChild(draftZone);
        var toneSel = makeSel([
          { v: 'natural', l: '自然亲切' }, { v: 'literary', l: '文雅' },
          { v: 'concise', l: '简洁直接' }, { v: 'playful', l: '活泼俏皮' },
        ], 'natural', schedulePreview);
        row('语气基线', toneSel.node);
        var TONE_OPT = [{ v: '', l: '跟随默认' }, { v: 'natural', l: '自然亲切' }, { v: 'literary', l: '文雅' },
          { v: 'concise', l: '简洁直接' }, { v: 'playful', l: '活泼俏皮' }];
        var toneWorkSel = makeSel(TONE_OPT, '', schedulePreview);
        var toneLifeSel = makeSel(TONE_OPT, '', schedulePreview);
        row('工作模式语气', toneWorkSel.node);
        row('生活模式语气', toneLifeSel.node);
        form.appendChild(el('div', 'h', '切换 工作/生活 模式时,语气基线自动用对应档(「跟随默认」= 用上方语气基线)。'));
        // 语气 P1:按记忆归纳(自性类 = 自由生长,采纳免手术)
        var toneZone = el('div', 'block');
        var toneHead = el('div', 'ling-rule-h');
        toneHead.appendChild(el('span', 't', '按记忆归纳语气'));
        toneHead.appendChild(el('span', null, she('她读你在工作侧与生活侧的痕迹后给出判断;语气与风格属"自性",采纳即生效、无需手术(仅可逆动作:枚举替换 + 风格追加)')));
        toneZone.appendChild(toneHead);
        var bTone = el('button', null, she('✨ 让她读记忆、归纳语气'));
        bTone.type = 'button';
        toneZone.appendChild(bTone);
        var toneOut = el('div', 'ling-draft-out', '');
        toneOut.style.cssText = 'width:100%;';
        toneZone.appendChild(toneOut);
        form.appendChild(toneZone);
        function toneRow(label, side, adv) {
          var line = el('div', 'ling-draft-item');
          line.style.cssText = 'display:flex;gap:8px;align-items:flex-start;flex-wrap:wrap;margin:6px 0;font-size:13px;';
          var txt = el('span', null, label + ':' + (adv.tone ? ({ natural: '自然亲切', literary: '文雅', concise: '简洁直接', playful: '活泼俏皮' }[adv.tone] || adv.tone) : '(这次没给出)') +
            (adv.evidence ? '\n  依据:' + adv.evidence : ''));
          txt.style.cssText = 'flex:1 1 240px;min-width:0;line-height:1.6;white-space:pre-wrap;word-break:break-word;';
          line.appendChild(txt);
          if (adv.tone) {
            var bUse = el('button', 'primary', '采用这一档');
            bUse.type = 'button';
            bUse.onclick = function () {
              bUse.disabled = true;
              api('/persona/grow', { method: 'POST', body: { tone: side === 'work' ? { work: adv.tone } : { life: adv.tone } } }).then(function (r2) {
                bUse.disabled = false;
                if (r2 && r2.ok) { toast('已采纳' + label + '(自由生长,无需手术)'); refill(true); }
                else toast('采纳失败:' + ((r2 && (r2.message || r2.reason)) || '未知'));
              }).catch(function () { bUse.disabled = false; toast('采纳失败(网关不可达)'); });
            };
            line.appendChild(bUse);
          }
          if (adv.note) {
            var bNote = el('button', null, '追加语气注');
            bNote.type = 'button';
            bNote.title = adv.note;
            bNote.onclick = function () {
              bNote.disabled = true;
              api('/persona/grow', { method: 'POST', body: { styleAppend: side === 'work' ? { work: adv.note } : { life: adv.note } } }).then(function (r2) {
                bNote.disabled = false;
                if (r2 && r2.ok) { toast(r2.appended ? '已追加到' + (side === 'work' ? '工作' : '生活') + '风格文本' : '这句已经在风格文本里了'); refill(true); }
                else toast('追加失败:' + ((r2 && (r2.message || r2.reason)) || '未知'));
              }).catch(function () { bNote.disabled = false; toast('追加失败(网关不可达)'); });
            };
            line.appendChild(bNote);
          }
          toneOut.appendChild(line);
        }
        bTone.onclick = function () {
          bTone.disabled = true;
          var old = bTone.textContent;
          bTone.textContent = she('她在读你的工作与生活…');
          toneOut.textContent = '';
          api('/persona/tone-advice', { method: 'POST', body: {} }).then(function (r) {
            bTone.disabled = false;
            bTone.textContent = old;
            if (!r || !r.ok) { toneOut.appendChild(el('div', 'm-meta', '✗ ' + ((r && r.message) || '归纳失败'))); return; }
            toneOut.appendChild(el('div', 'm-meta', '取材:工作侧 ' + (r.sampled.work || 0) + ' 条 · 生活侧 ' + (r.sampled.life || 0) + ' 条(加权抽样)'));
            toneRow('工作语气建议', 'work', r.result.work);
            toneRow('生活语气建议', 'life', r.result.life);
          }).catch(function () { bTone.disabled = false; bTone.textContent = old; toneOut.appendChild(el('div', 'm-meta', '✗ 归纳失败(网关不可达)')); });
        };
        var langSel = makeSel([
          { v: 'follow', l: '跟随用户' }, { v: 'zh', l: '中文' }, { v: 'en', l: 'English' },
        ], 'follow', schedulePreview);
        row('语言', langSel.node);

        var bBl = el('div', 'block');
        var blHead = el('div', 'ling-rule-h');
        blHead.appendChild(el('span', 't', '底线'));
        blHead.appendChild(el('span', null, '至多 5 条 · 不可动摇之事;定型后修改需承诺句'));
        var capEl = el('span', 'ling-cap', '0 / 5');
        blHead.appendChild(capEl);
        bBl.appendChild(blHead);
        refs.bottomLines = input('textarea', '');
        bBl.appendChild(refs.bottomLines);
        form.appendChild(bBl);

        var bRules = el('div', 'block');
        var hrHead = el('div', 'ling-rule-h');
        hrHead.appendChild(el('span', 't', '规矩'));
        hrHead.appendChild(el('span', null, '你的指令 · 每行一条 · 可直接增删;会话里说"记进规矩"也行(我必须带上你的原话作凭据)'));
        bRules.appendChild(hrHead);
        refs.hardRules = input('textarea', '', 7);
        bRules.appendChild(refs.hardRules);
        form.appendChild(bRules);

        // 习惯:只能由她长出来、双方确认后落地 —— 这里**只读**(不能直接写)
        var bHabits = el('div', 'block');
        var hbHead = el('div', 'ling-rule-h');
        hbHead.appendChild(el('span', 't', '习惯'));
        hbHead.appendChild(el('span', null, she('她长出来的 · 不能在这里直接写;新增走"提议 → 你点头",确认后在此可见')));
        bHabits.appendChild(hbHead);
        refs.habitsBox = el('div', 'ling-box');
        bHabits.appendChild(refs.habitsBox);
        form.appendChild(bHabits);

        var bDuty = el('div', 'block');
        var dHead = el('div', 'ling-rule-h');
        dHead.appendChild(el('span', 't', '职业 / 职责 / 责任'));
        dHead.appendChild(el('span', null, '改变率很低的一条 · 建议写成陈述句(我承担/我擅长/我能给出),不要写"我应当/我必须"这类被别人授权的说法;空 = 不注入'));
        bDuty.appendChild(dHead);
        refs.duty = input('textarea', '', 4);
        bDuty.appendChild(refs.duty);
        form.appendChild(bDuty);
        // 诞生仪式草稿:职责同样走"她建议…[填入]"(人审终审仍在此,机制不落盘)
        if (prefill && prefill.duty) renderGenesisSuggest(bDuty, '职责', prefill.duty, function () { return refs.duty; });

        var bLore = el('div', 'block');
        bLore.appendChild(el('div', 'h', '扩展设定 / 世界观(器灵档案等,原样注入)'));
        refs.extraLore = input('textarea', '', 7);
        bLore.appendChild(refs.extraLore);
        form.appendChild(bLore);

        var bW = el('div', 'block');
        bW.appendChild(el('div', 'h', '工作模式附加风格'));
        refs.stylesWork = input('textarea', '');
        bW.appendChild(refs.stylesWork);
        form.appendChild(bW);

        var bL = el('div', 'block');
        bL.appendChild(el('div', 'h', '生活模式附加风格'));
        refs.stylesLife = input('textarea', '');
        bL.appendChild(refs.stylesLife);
        form.appendChild(bL);

        wrap.appendChild(form);

        // 她的话(诞生草稿·语气建议/相处观察):人审后一键记入惯例(自由成长,无需手术)
        if (prefill && Array.isArray(prefill.hints) && prefill.hints.length) {
          var herBlock = el('div', 'block');
          var herHead = el('div', 'ling-rule-h');
          herHead.appendChild(el('span', 't', she('她的话(诞生草稿)')));
          herHead.appendChild(el('span', null, '语气建议与相处观察:觉得好就点「认可这条习惯」(成长通道,无需手术);不认可可直接忽略'));
          herBlock.appendChild(herHead);
          var pendingN = prefill.hints.length;
          prefill.hints.forEach(function (h) {
            var line = el('div', 'ling-draft-item');
            line.style.cssText = 'display:flex;gap:8px;align-items:flex-start;margin:5px 0;font-size:13px;';
            var cap = el('span', 'm-chip', h.label);
            cap.style.cssText = 'flex:none;';
            var txt = el('span', null, h.text);
            txt.style.cssText = 'flex:1;min-width:0;line-height:1.6;opacity:.95;white-space:pre-wrap;word-break:break-word;';
            var bt = el('button', null, '认可这条习惯');
            bt.type = 'button';
            bt.onclick = function () {
              bt.disabled = true;
              api('/persona/hint-adopt', { method: 'POST', body: { text: h.text } }).then(function (r2) {
                bt.disabled = false;
                if (r2 && r2.ok) {
                  pendingN -= 1;
                  line.textContent = '';
                  line.appendChild(el('span', 'h', r2.exists ? '这条已在习惯里 ✓' : '✓ 已认可为习惯(第 ' + (r2.habits ?? '?') + ' 条)—— 可在人格中心「习惯」栏查看'));
                  if (!pendingN) {
                    var done = el('div', 'm-meta', '');
                    done.style.cssText = 'margin-top:4px;opacity:.85;';
                    done.textContent = she('她的话都已安放 —— 若想改,习惯栏里随时可以。');
                    herBlock.appendChild(done);
                  }
                } else {
                  toast('记入失败:' + ((r2 && (r2.message || r2.reason || r2.error)) || '未知'));
                }
              }).catch(function () { bt.disabled = false; toast('记入失败(网关不可达)'); });
            };
            line.appendChild(cap);
            line.appendChild(txt);
            line.appendChild(bt);
            herBlock.appendChild(line);
          });
          wrap.appendChild(herBlock);
        }

        var preview = el('div', 'ling-preview', 'L0 预览:加载中…');
        wrap.appendChild(preview);

        // 历史快照(自动留存;可回滚)
        var histWrap = el('div', 'block');
        var histHead = el('div', 'ling-rule-h');
        histHead.appendChild(el('span', 't', '变更记录'));
        histHead.appendChild(el('span', null, '每次保存自动留档「保存后的档案」(内容无变化不重复),可整体回滚'));
        histWrap.appendChild(histHead);
        var histList = el('div', 'ling-hist', '加载中…');
        histWrap.appendChild(histList);
        wrap.appendChild(histWrap);

        var btnRow = el('div', 'btnrow');
        var closeBtn = el('button', null, '关闭');
        var saveBtn = el('button', 'primary', '保存');
        btnRow.appendChild(closeBtn);
        btnRow.appendChild(saveBtn);
        wrap.appendChild(btnRow);
        document.body.appendChild(wrap);
        armOverlays();
        initPanelDrag(wrap, 'persona');

        function linesOf(ta) {
          return ta.value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
        }
        function collect(skipEnabled) {
          return {
            persona: {
              // 1.7.3 夜 F 类第三轮(盲审 F2):**面板不再写这个键**。
              //   面板只剩「器灵在场」一个状态,`persona.enabled` 已降级为 away 的**同义别名**
              //   (见 host/away.js)。原来那个隐藏勾仍随表单一起提交,于是"老配置里关过人格"
              //   的用户每保存一次就把 `enabled:false` 又写回去,回来之后人格永远不恢复。
              //   现在一律 undefined(=不动这个键),开关只走 /inject 的 away。
              enabled: undefined,
              userTitle: refs.userTitle.value.trim(),
              aiName: refs.aiName.value.trim(),
              aiTitle: refs.aiTitle.value.trim(),
              pronoun: (pronounSel.value === '__custom__' ? (pronounInput.value.trim().slice(0, 6) || '她') : pronounSel.value),
              tone: toneSel.value,
              toneWork: toneWorkSel.value,
              toneLife: toneLifeSel.value,
              language: langSel.value,
              hardRules: linesOf(refs.hardRules),
              bottomLines: linesOf(refs.bottomLines).slice(0, 5),
              duty: refs.duty.value.trim(),
              extraLore: refs.extraLore.value.trim(),
            },
            styles: {
              work: refs.stylesWork.value.trim(),
              life: refs.stylesLife.value.trim(),
            },
          };
        }

        function blCount() {
          var n = linesOf(refs.bottomLines).length;
          capEl.textContent = n + ' / 5';
          capEl.className = 'ling-cap' + (n > 5 ? ' full' : '');
          capEl.title = n > 5 ? '超出部分不会保存(仅前 5 条生效)' : '至多 5 条';
        }

        var previewTimer = null;
        function schedulePreview() {
          if (previewTimer) clearTimeout(previewTimer);
          previewTimer = setTimeout(firePreview, 420);
        }
        function firePreview() {
          previewTimer = null;
          var p = collect(true);
          api('/state?scope=global&l0Preview=1&previewPersona=' + encodeURIComponent(JSON.stringify(p.persona)) +
            '&previewStyles=' + encodeURIComponent(JSON.stringify(p.styles))).then(function (r) {
            if (r && r.ok) preview.textContent = r.l0PreviewText || '(空 — 全字段为空仍注入最小身份段;关掉启用开关则完全不注入)';
            else preview.textContent = '预览失败';
          }).catch(function () { preview.textContent = '预览失败(网关不可达)'; });
        }

        function inputLock(locked) {
          [enabledBox, toneSel, toneWorkSel, toneLifeSel, langSel, refs.userTitle, refs.aiName, refs.aiTitle, refs.hardRules, refs.bottomLines,
            refs.duty, refs.extraLore, refs.stylesWork, refs.stylesLife].forEach(function (n) { n.disabled = locked; });
          // 代词同属"契约类":定型后改动需手术(与 自称/称呼 同规格)
          pronounSel.disabled = locked;
          pronounInput.disabled = locked;
          // 定型后仍可起草和填栏；保存时才需要解锁。
        }
        // AI 起草定位自述：只填栏预览，不落盘。
        function fireDraft() {
          if (draftBtn.disabled) return;
          draftBtn.disabled = true;
          var oldTxt = draftBtn.textContent;
          draftBtn.textContent = '起草中…';
          draftOut.textContent = '';
          api('/persona/draft', { method: 'POST', body: {} }).then(function (r) {
            draftBtn.disabled = false;
            draftBtn.textContent = oldTxt;
            if (!r || !r.ok) {
              draftOut.appendChild(el('div', 'm-meta', '起草失败:' + ((r && r.message) || '未知')));
              return;
            }
            var candidates = (Array.isArray(r.candidates) ? r.candidates : []).filter(function (c) { return String(c == null ? '' : c).trim().length > 0; });
            if (!candidates.length) {
              draftOut.appendChild(el('div', 'm-meta', '起草失败：模型这次没给出可用内容'));
              return;
            }
            candidates.forEach(function (cand, i) {
              var line = el('div', 'ling-draft-item');
              line.style.cssText = 'display:flex;gap:8px;align-items:flex-start;margin:5px 0;font-size:13px;';
              var txt = el('span', null, '候选 ' + (i + 1) + ': ' + cand);
              txt.style.cssText = 'flex:1;line-height:1.5;opacity:.92;';
              var take = el('button', 'primary', sealedNow ? '填入自述栏' : '采用');
              take.type = 'button';
              take.onclick = function () {
                refs.aiTitle.value = cand;
                draftOut.textContent = '';
                draftOut.appendChild(el('div', 'm-meta', sealedNow ? '已填入定位自述栏 —— 定型状态下保存需要先解锁（会走手术门）' : '已填入定位自述栏，请确认后保存。'));
                schedulePreview();
              };
              line.appendChild(txt);
              line.appendChild(take);
              draftOut.appendChild(line);
            });
            var again = el('button', null, '✨ 换一批');
            again.type = 'button';
            again.onclick = fireDraft;
            var againRow = el('div', 'btnrow');
            againRow.appendChild(again);
            draftOut.appendChild(againRow);
          }).catch(function () {
            draftBtn.disabled = false;
            draftBtn.textContent = oldTxt;
            draftOut.appendChild(el('div', 'm-meta', '起草失败(网关不可达)'));
          });
        }
        if (draftBtn) draftBtn.onclick = fireDraft;
        var lastP = null; // 最近一次 /state 拿到的 persona(供锁态变化时重绘只读区)
        function applyLockUI() {
          var locked = sealedNow && !unlocked;
          sealBar.className = 'ling-seal' + (sealedNow ? ' locked' : '');
          sealBar.textContent = '';
          var st = el('span', 'st', '');
          if (!sealedNow) {
            st.textContent = she('🌱 她尚在成长,档案由你守护。愿意放手时,立下一句承诺,自此自由生长。');
            var bLock = el('button', 'primary', she('🌱 放手,让她自由生长'));
            bLock.onclick = doLock;
            sealBar.appendChild(st);
            sealBar.appendChild(bLock);
          } else if (unlocked) {
            st.textContent = '🔓 手术中(承诺句已验证)— 改动保存即生效;关闭后自动缝合回只读。';
            var bRelock = el('button', null, '手术完成');
            bRelock.onclick = relock;
            var bUnseal = el('button', 'danger', '重归摇篮…');
            bUnseal.onclick = unsealPermanent;
            sealBar.appendChild(st);
            sealBar.appendChild(bRelock);
            sealBar.appendChild(bUnseal);
          } else {
            // §6.1(a):"界面会回显原句"只在**本机**成立 ⇒ 远端(经反代打开)时补一句说清,而不是让主人以为界面坏了
            st.textContent = she('🌱 她已自由生长中 —— 若需对她做手术,亲手敲出当初的承诺句即可开启(≥10 字;输入框禁粘贴)。')
              + (sealHidden ? '承诺句只在本机显示,人格手术也请在本机做。' : '');
            var bUnlock = el('button', null, '🔓 对人格做手术…');
            bUnlock.onclick = doUnlock;
            sealBar.appendChild(st);
            sealBar.appendChild(bUnlock);
          }
          inputLock(locked);
          saveBtn.disabled = locked;
          // 锁态变了要重绘习惯栏:它是只读渲染,删除入口只在 unlocked 时出现
          // (2026-09-16 修 bug:解锁后不重绘 → 「删掉」按钮永远不出现)
          if (lastP) renderHabits(lastP);
        }
        function checkKey(k) {
          return api('/persona/check', { method: 'POST', body: { unlock: k } });
        }
        function doUnlock() {
          var hintPhrase = sealPhrase;
          // §6.1(a) 优雅退化:远端页面拿不到回显 ⇒ 说清"这是渠道问题"并给出可执行的路,
          //   绝不因此报错或留空(旧文案会把它误说成"旧档案没记录明文"—— 那是另一回事)。
          lingAsk({
            title: '对人格做手术(仪式)',
            body: (hintPhrase
              ? '你定型时写下的承诺句是:\n「' + hintPhrase + '」\n\n手术前请郑重地亲手敲一遍以确认(输入框禁粘贴,逐字敲出)。'
              : (sealHidden
                ? '承诺句只在本机显示 —— 这个页面是经反代/远端打开的,所以看不到提示句。\n\n人格手术也请回到运行器灵的这台电脑上做(远端一律不给)。若你人就在本机,用本机地址(如 127.0.0.1:3080)打开面板即可看到提示句。'
                : '档案已定型,但旧档案未记录明文承诺。输入一句 ≥10 字的新承诺,它将被采纳为定型承诺句并开启本次手术。\n\n若想重新立誓,也请在下面输入你的新承诺。')),
            placeholder: hintPhrase ? '手动敲出上方承诺句…' : (sealHidden ? '(远端页面看不到提示句 —— 请回本机操作)' : '写下新的定型承诺句…'),
            minLen: 10, noPaste: true, okLabel: '郑重解锁',
          }).then(function (v) {
            if (!v) return;
            checkKey(v).then(function (r) {
              if (r && r.ok && r.valid) {
                unlocked = true;
                unlockPhrase = v;
                if (r.adopt) sealPhrase = v;
                applyLockUI();
                toast(r.adopt ? '旧档案无明文:此句已成为定型承诺,本次已解锁' : '承诺一致,本次已解锁 — 保存时自动携带');
              } else {
                toast((r && r.message) || '与定型时的承诺不一致,请重试');
              }
            }).catch(function () { toast('校验失败(网关不可达)'); });
          });
        }
        function relock() {
          unlocked = false;
          unlockPhrase = '';
          applyLockUI();
          toast('手术完成 — 档案已重新定型(本次修改已封存;如需保留请先保存)');
        }
        function doLock() {
          lingAsk({
            title: '真的要放手了吗?',
            body: '确定从现在开始,放手让我自由生长了吗?\n\n那么,请对我承诺——写下一句属于我们的话(≥10 字):\n\n(小字:以后若需对我"做手术"——修改自称/称呼/语气/风格/底线——都必须亲手敲出这句承诺;日常的规矩增删与习惯成长仍会自然发生,不会打扰你。承诺句明文保存,仅为未来回显提醒,不保密。)',
            placeholder: '例:对我做手术时,一定轻拿轻放、先备份后落刀',
            minLen: 10, okLabel: '我承诺,放手让你生长',
            countHint: '承诺句 ≥10 字,建议是你自己会记住、有分量的话',
          }).then(function (v) { if (v) saveWith({ persona: { sealed: true } }, she('她已获得自由生长的契约'), v); });
        }
        function unsealPermanent() {
          lingAsk({
            title: '重归摇篮?',
            body: '重归摇篮 = 解除定型:如同长大的孩子回家,回到可塑可育的成长期,档案恢复自由修改(历史档案仍保留,可随时回滚)。\n\n请输入定型时的承诺句以确认(输入框禁粘贴)。',
            placeholder: '手动输入定型承诺句…',
            minLen: 10, noPaste: true, okLabel: '重归摇篮',
          }).then(function (v) { if (v) saveWith({ persona: { sealed: false } }, '已重归摇篮(解除定型)', v); });
        }

        function saveWith(extra, label, phrase) {
          if (sealedNow && !phrase && !unlocked) { toast('档案已定型 — 请输入承诺句后才能保存'); return; }
          var patch = collect(false);
          if (extra && extra.persona) patch.persona = Object.assign(patch.persona, extra.persona);
          var payload = { patch: patch, unlock: phrase || (unlocked ? unlockPhrase : undefined) };
          saveBtn.disabled = true;
          api('/persona', { method: 'POST', body: payload }).then(function (r) {
            if (r && r.ok) {
              if (r.bottomCapped) toast('⚠ 底线超过 5 条:仅前 5 条已保存');
              if (r.histKey) renderHist();
              refill(true); // 以服务端为准回填(含定型状态翻转)
              toast((label || '已保存') + (r.affected && r.affected.length ? ' · L0 已刷新 ' + r.affected.length + ' 个会话' : ''));
            } else {
              var reason = (r && r.message) || (r && r.reason) || (r && r.error) || '未知';
              if (r && r.reason === 'sealed') { sealedNow = true; unlocked = false; applyLockUI(); }
              toast('保存失败:' + reason);
              saveBtn.disabled = false;
            }
          }).catch(function () { toast('保存失败(网关不可达)'); saveBtn.disabled = false; });
        }
        /** 保存入口:锁定态点保存 → 直接弹承诺句输入,一条龙完成(不再依赖解锁状态缓存)。 */
        function trySave() {
          if (!sealedNow || unlocked) { saveWith(null, '人格已保存'); return; }
          lingAsk({
            title: '保存需承诺句',
            body: '档案已定型。保存本次修改需输入你的定型承诺句(输入框禁粘贴;核对通过即保存,无需先解锁):',
            placeholder: '手动输入定型承诺句…',
            minLen: 10, noPaste: true, okLabel: '输入承诺并保存',
          }).then(function (v) {
            if (!v) return;
            checkKey(v).then(function (r) {
              if (r && r.ok && r.valid) {
                unlocked = true;
                unlockPhrase = v;
                if (r.adopt) sealPhrase = v;
                saveWith(null, '人格已保存', v);
              } else {
                toast((r && r.message) || '与定型时的承诺不一致,未保存,请重试');
              }
            }).catch(function () { toast('校验失败(网关不可达),未保存'); });
          });
        }

        function renderHist() {
          api('/persona/history').then(function (r) {
            histList.textContent = '';
            if (!r || !r.ok || !r.items || !r.items.length) {
              histList.appendChild(el('div', 'm-empty', '暂无历史 — 首次保存人格后自动留档'));
              return;
            }
            var shown = 0;
            r.items.slice(0, 10).forEach(function (it) {
              if (!it.ts) return;
              shown++;
              var rowEl2 = el('div', 'hr');
              var when = new Date(it.ts);
              function p2(x) { return x < 10 ? '0' + x : String(x); }
              var p = it.persona || {};
              var kindTag = it.kind === 'pre-rollback' ? '⏪ 回滚前 · ' : (it.kind === 'result' ? '' : '· ');
              var d = el('span', 'd', kindTag + (when.getMonth() + 1) + '-' + p2(when.getDate()) + ' ' + p2(when.getHours()) + ':' + p2(when.getMinutes()) +
                ' · 自称=' + ((p.aiName || '').split('/')[0] || '—') + ' · 规矩 ' + (Array.isArray(p.hardRules) ? p.hardRules.length : 0) +
                ' · 习惯 ' + (Array.isArray(p.habits) ? p.habits.length : 0) +
                ' 条 · 底线 ' + (Array.isArray(p.bottomLines) ? p.bottomLines.length : 0) + ' 条' + (p.sealed ? ' · 锁' : ''));
              var rb = el('button', null, '回滚');
              rb.onclick = function () {
                if (sealedNow && !unlocked) { toast('档案已定型 — 请先「对人格做手术」(输入承诺句)再回滚'); return; }
                if (!window.confirm('回滚到这份档案?\n将整体恢复为该次保存(或回滚前存档)的状态,含定型状态;当前状态会先自动另存一份,可再反悔。')) return;
                rb.disabled = true;
                api('/persona/rollback', { method: 'POST', body: { ts: it.ts, unlock: unlockPhrase || undefined } }).then(function (rr) {
                  rb.disabled = false;
                  if (rr && rr.ok) {
                    renderHist();
                    refill(true);
                    toast('已回滚到 ' + when.toLocaleString());
                  } else {
                    toast('回滚失败:' + ((rr && (rr.message || rr.reason)) || '未知'));
                    if (rr && rr.reason === 'sealed') { unlocked = false; applyLockUI(); }
                  }
                }).catch(function () { rb.disabled = false; toast('回滚失败(网关)'); });
              };
              rowEl2.appendChild(d);
              rowEl2.appendChild(rb);
              histList.appendChild(rowEl2);
            });
            if (!shown) histList.appendChild(el('div', 'm-empty', '暂无历史'));
          }).catch(function () { histList.textContent = '历史加载失败(网关)'; });
        }

        // 回填服务端现值;keepSession=true 时保留本次解锁状态
        /** 习惯是只读的:她长出来 → 双方确认后落地;面板不留"直接写"的入口。
         *  删改属"对她做手术":先解锁(承诺句),解锁后此处才出现「删掉」。 */
        function renderHabits(p) {
          var box = refs.habitsBox;
          if (!box) return;
          box.textContent = '';
          var list = Array.isArray(p.habits) ? p.habits : [];
          if (!list.length) {
            box.appendChild(el('div', 'm-empty', she('还没有习惯 —— 她长出来的候选会先出现在「建议中心」,你点头之后才会成为习惯。')));
            return;
          }
          list.forEach(function (h, hi) {
            var row = el('div', null);
            row.style.cssText = 'padding:7px 0;' + (hi < list.length - 1 ? 'border-bottom:1px solid var(--lg-border-soft);' : '');
            // 像 L1 那样只写一行:来源与依据在「建议中心」看一次就够,这里不重复
            var when = h.at ? String(new Date(Number(h.at)).toISOString()).slice(0, 10) : '';
            row.appendChild(el('div', null, (when ? '(' + when + ') ' : '') + String(h.text || '')));
            if (unlocked) { // 解锁(手术)状态下才允许改动:把删改纳入同一道门
              var br = el('div', 'btnrow');
              var del = el('button', null, '删掉');
              del.onclick = function () {
                del.disabled = true;
                api('/persona/habit', { method: 'POST', body: { action: 'remove', habit: h.text, unlock: unlockPhrase } }).then(function (x) {
                  if (x && x.ok) { toast('已删掉这条习惯'); refill(true); }
                  else { del.disabled = false; toast((x && x.message) ? String(x.message).slice(0, 70) : '删除失败'); }
                }).catch(function () { del.disabled = false; toast('网关不可达'); });
              };
              br.appendChild(del);
              row.appendChild(br);
            }
            box.appendChild(row);
          });
          var pend = Array.isArray(p.habitsPending) ? p.habitsPending.length : 0;
          if (pend) box.appendChild(el('div', 'm-meta', '(' + pend + ' 条待确认 —— 到「建议中心」点头才生效)'));
          // (2026-09-16 用户)不再解释"改动需做手术":这一栏是只读的,读者自然明白。
        }

        function refill(keepSession) {
          api('/state?scope=global').then(function (r) {
            if (!r || !r.ok || !r.persona) return;
            var p = r.persona;
            lastP = p;
            enabledBox.checked = p.enabled !== false;
            refs.userTitle.value = p.userTitle || '';
            refs.aiName.value = p.aiName || '';
            var pn = p.pronoun || '她';
            if (['她', '他', 'TA', '它'].indexOf(pn) >= 0) {
              pronounSel.value = pn; pronounInput.value = ''; pronounInput.style.display = 'none';
            } else {
              pronounSel.value = '__custom__'; pronounInput.value = pn; pronounInput.style.display = '';
            }
            refs.aiTitle.value = p.aiTitle || '';
            toneSel.value = p.tone || 'natural';
            toneWorkSel.value = p.toneWork || '';
            toneLifeSel.value = p.toneLife || '';
            langSel.value = p.language || 'follow';
            refs.hardRules.value = (p.hardRules || []).join('\n');
            renderHabits(p);
            refs.bottomLines.value = (p.bottomLines || []).join('\n');
            refs.duty.value = p.duty || '';
            refs.extraLore.value = p.extraLore || '';
            refs.stylesWork.value = p.stylesWork || '';
            refs.stylesLife.value = p.stylesLife || '';
            // AI 起草按钮带上名字(每次点击都会真调模型,基于当前档案现场生成)
            if (draftBtn) {
              var who = coreName(p.aiName);
              draftBtn.textContent = who === '器灵' ? '✨ AI 起草定位自述' : ('✨ 让 ' + who + ' 自我总结/评价自述');
            }
            var wasSealed = sealedNow;
            sealedNow = p.sealed === true;
            sealPhrase = p.sealPhrase || '';           // 本机直连才有值;远端为空(见下一行的标注)
            sealHidden = p.phraseHidden === true;      // 服务端明说"这句只在本机显示"(经代理的读面)
            if (!keepSession || (sealedNow && !wasSealed)) { unlocked = false; unlockPhrase = ''; }
            blCount();
            applyLockUI();
            renderHist();
            firePreview();
            loadMemorySwitch(); // ② 记忆与图书馆的状态走自己的读面(与 persona 分开)
          }).catch(function () { /* 状态不可达时保持表单现状 */ });
        }

        // 「器灵在场」:状态自 `/inject` 读、写也走 `/inject`(与 persona 两条写面分开,
        //    免得同一件事出现两个答案)。它**不受定型门管** —— 主人 2026-10-27 定的口径:
        //    定型锁保护的是"她是谁不被别人改",离场是随时可拨的**可逆**动作,门该按可逆性分级。
        function paintMemorySwitch(r) {
          var eff = (r && r.effective) || {};
          var master = (r && r.pluginConfig) ? r.pluginConfig.injectEnabled : undefined;
          var away = eff.away === true;
          memBox.checked = !away;
          // 生效值口径:后端回的 persona/memory 已经**被 away 压过**(见 api.js effectiveOf),
          // memoryActive 是三闸合取(总闸 × 记忆开关 × 细档)。这里只负责说人话。
          var memActive = (eff.memoryActive !== undefined) ? eff.memoryActive === true : (eff.memory !== false);
          var aw = (r && r.awayWindow) || null;
          // 1.7.3 夜 F 类第三轮(盲审 N2):台账里存的是 **UTC ISO(Z)**,原来直接截成
          //   "2026-10-27 11:27" 给用户看 —— 非 UTC 用户会把 UTC 当本地时间(差 8 小时)。
          //   现在转成本地时间并保留"本地"二字,时区不再被悄悄吞掉。
          var fmtLocal = function (iso) {
            var d = new Date(String(iso));
            if (isNaN(d.getTime())) return String(iso);
            var p = function (n) { return (n < 10 ? '0' : '') + n; };
            return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + '(本地)';
          };
          var awayLine = '';
          if (aw && aw.open && aw.since) {
            awayLine = '她自 ' + fmtLocal(aw.since) + ' 起不在场;这段时间的会话都不入库。';
          } else if (aw && !aw.open && aw.lastTo) {
            awayLine = '她已回来(上次离场结束于 ' + fmtLocal(aw.lastTo) + ')。';
          }
          // 盲审 B2:台账写坏了就说破 —— 否则"离场了却仍入库"没有任何提示
          var led = aw && aw.ledger;
          if (led && led.state && led.state !== 'ok') {
            awayLine += (awayLine ? ' ' : '') + '⚠ 离场区间台账写入异常(' + led.state + (led.detail ? ': ' + led.detail : '') + ') —— 离场期间的会话可能仍会被记进来,建议重启宿主让台账重写一次。';
          }
          memHint.textContent = away
            ? ('当前:她暂离 —— 人格与记忆都不注入、记忆与图书馆的工具点不动、后台停止整理;离场期间的新会话不入库。勾回来即恢复(下一轮生效,不用重启)。' + (awayLine ? '\n' + awayLine : ''))
            : (memActive
              ? ('当前:在场 —— 注入面在空闲会话**下一轮**生效;正在跑的那一轮不中途改变(D4 不变量),跑完立即生效。' + (awayLine ? '\n' + awayLine : ''))
              : ('当前:在场,但**记忆没有真的注入** —— 差在' + (!eff.master ? '仓外总闸(cordis.patch.yml 的 injectEnabled:false)' : (!eff.l1 ? '细档开关 memory.l1Enabled=false' : '细档开关 inject.memoryEnabled=false')) + '。' + (awayLine ? '\n' + awayLine : '')));
          var warns = (r && r.warnings) || [];
          var warnLines = [];
          if (master === false) {
            warnLines.push('⚠ 插件配置里 injectEnabled:false —— 记忆段、时间锚、进展行与索引技能都已被总闸关掉(人格段走它自己的开关);要恢复请改 cordis.patch.yml。');
          } else if (master === true) {
            // 总闸开着,不必提示
          }
          if (warns.length) warnLines.push('⚠ ' + warns.join('\n⚠ '));
          // 升级迁移**必须说出来**(1.7.3):老用户的 `persona.enabled:false` 在 1.7.2 里
          // 表示"人格+记忆一起停",迁移按旧口径替他补了"记忆关"。这是**替他做的决定**,
          // 面板得让他知道、并告诉他怎么改回来 —— 否则他会以为是自己关的。
          var mig = (r && Array.isArray(r.migrated)) ? r.migrated : [];
          if (mig.length) {
            warnLines.push('ⓘ 升级迁移:检测到你在旧版本里关过「人格与记忆注入」(' + mig.join(' / ') +
              '),本版按旧口径替你补成「记忆关」。要她回来,把「器灵在场」勾上即可(不会再问你第二次)。');
          }
          masterWarn.textContent = warnLines.join('\n');
          masterWarn.style.whiteSpace = 'pre-wrap';
          masterWarn.style.color = warnLines.length ? '#c66' : '';
        }
        function loadMemorySwitch() {
          api('/inject').then(function (r) { if (r && r.ok) paintMemorySwitch(r); }).catch(function () {});
        }
        function applyMemorySwitch(on) {
          // `on` = 勾上的状态 = **在场**。灭掉它就是"她暂离" ⇒ 走二次确认(主人 2026-10-27 定:
          // 离场可逆,所以用一次确认,而不是手术门那套本机+票据+承诺句)。
          var away = !on;
          var prev = !away;         // 拨动前的状态:失败时回到它(盲审 F4:原来回的是"新值")
          if (away) {
            var sure = false;
            try {
              sure = (typeof window !== 'undefined' && typeof window.confirm === 'function')
                ? !!window.confirm('让她暂离?\n\n· 人格与记忆都不再注入\n· 记忆与图书馆的工具点不动\n· 后台停止整理与成长\n· 离场期间的新会话不入库\n\n她的一切都还在盘上,勾回来就回来 —— 暂时分别,回头见。')
                : false;
            } catch (e) {
              sure = false;       // 盲审 F4:确认这一步失败 ⇒ **不离场**(方向反了会变成静默离场)
            }
            if (!sure) {
              memBox.checked = prev;
              toast('没能弹出确认 —— 这次没有让她离场(再点一次试试)');
              return;
            }
          }
          memBox.disabled = true;
          api('/inject', { method: 'POST', body: { patch: { away: away } } }).then(function (r) {
            memBox.disabled = false;
            if (r && r.ok) {
              paintMemorySwitch(r);
              toast(away
                ? '她已暂离 —— 下一轮起:不注入人格与记忆、工具点不动、后台停写;离场期间的会话不入库'
                : '她回来了 —— 上一轮的设定照旧,记忆与工具都在(下一轮生效)');
            } else {
              // 失败:回到**拨动前**的值,并把服务端实况拉回来(不再靠本地猜)
              memBox.checked = prev;
              toast('保存失败:' + ((r && (r.message || r.error)) || '未知') + ' —— 状态未改变');
              loadMemorySwitch();
            }
          }).catch(function () {
            memBox.disabled = false;
            memBox.checked = prev;
            toast('保存失败(网关不可达)—— 状态未改变');
            loadMemorySwitch();
          });
        }

        var inputs = [enabledBox, toneSel, toneWorkSel, toneLifeSel, langSel, refs.userTitle, refs.aiName, refs.aiTitle, refs.hardRules, refs.bottomLines, refs.duty, refs.extraLore, refs.stylesWork, refs.stylesLife];
        inputs.forEach(function (n) {
          if (n.addEventListener) n.addEventListener('input', function () { schedulePreview(); blCount(); });
        });

        saveBtn.onclick = trySave;
        closeBtn.onclick = closeOverlays;
        memBox.addEventListener('change', function () { applyMemorySwitch(memBox.checked); });
        refill(false);
      }

      function openMenuNear(rect, store) {
        ensureStyle();
        closeOverlays();
        var m = el('div', 'dsh-ling-menu');
        m.dataset.dark = dark();
        var left = rect ? rect.left : window.innerWidth / 2 - 100;
        var top = rect ? rect.bottom + 6 : 60;
        m.style.left = Math.max(6, Math.min(left, window.innerWidth - 220)) + 'px';
        m.style.top = Math.max(6, Math.min(top, window.innerHeight - 230)) + 'px';
        var st = store.get();
        var mode = st.mode || 'life';
        var items = [
          ['记忆与数据中心(浏览/置顶/导入导出)', openMemoryCenter],
          ['人格中心(自称/语气/规矩·习惯·底线·定型)', openPersonaEditor],
          ['建议中心(语料提炼+点踩成长)', openFeedbackPanel],
          ['🌱 一键进入复盘', function () { startReviewFromMenu(); }, '与器灵互相复盘总结纠正:复制复盘开场白 + 解锁编辑 + 打开右侧复盘栏'],
          ['刷新记忆快照', function () { refreshMemory(store); }],
          ['状态 / L0·L1 现状', function () { openPanel(store); }],
        ];
        items.forEach(function (it) {
          var d = el('div', 'mi', it[0]);
          if (it[2]) d.title = it[2]; // 第三元素 = 悬浮说明(2026-09-22)
          d.onclick = function () { closeOverlays(); it[1](); };
          m.appendChild(d);
        });
        m.appendChild(el('div', 'sep'));
        m.appendChild(el('div', 'hint', st.kind === 'global' ? '无会话时管理全局默认;新会话自动跟随' : '运行中的会话不应用任何人格/记忆更新'));
        // 先隐藏渲染量尺寸,再定方位(下方放不下自动向上翻,水平夹紧)
        m.style.visibility = 'hidden';
        document.body.appendChild(m);
        var mw = m.offsetWidth;
        var mh = m.offsetHeight;
        var gap = 8;
        var anchor = rect || { left: Math.round((window.innerWidth - mw) / 2), top: Math.round(window.innerHeight / 2), bottom: Math.round(window.innerHeight / 2) };
        var spaceBelow = window.innerHeight - anchor.bottom;
        var spaceAbove = anchor.top;
        var top;
        if (spaceBelow >= mh + gap || spaceBelow >= spaceAbove) top = anchor.bottom + gap;
        else top = Math.max(6, anchor.top - mh - gap);
        var left = Math.max(6, Math.min(anchor.left, window.innerWidth - mw - 6));
        m.style.left = left + 'px';
        m.style.top = top + 'px';
        if (top + mh > window.innerHeight - 4) {
          m.style.maxHeight = Math.max(180, window.innerHeight - top - 8) + 'px';
          m.style.overflowY = 'auto';
        }
        m.style.visibility = '';
        armOverlays();
      }

      // ---------------- 记忆中心(浏览/置顶/删除/导入导出) ----------------
      function openMemoryCenter() {
        ensureStyle();
        closeOverlays();
        var st = {
          tab: 'overview', source: '', branch: '', category: '', sort: 'updated', q: '',
          items: [], total: 0, offset: 0, expanded: {},
          // D9-b 记忆树:treeData = /tree 原始返回;collapsed = 折叠状态;treeSel = 选中枝;conflicts = 矛盾列表
          // reviewMode = 复盘模式(设计稿 §3.3):平时树结构只读,进复盘才解锁改名/并脉/权重/连边
          treeData: null, collapsed: {}, treeSel: '', conflicts: null, reviewMode: false, reviewLog: null,
          // 1.5.2 收尾:`treeScroll` 原先**只写不声明**(onScroll 里写、重绘时 `if (st.treeScroll)` 读)。
          // 读 `undefined` 是假值、被 `if` 挡住,故无 NaN / 无实害 —— 但"字段从未初始化"会让下一个
          // 读它的人以为是笔误(或以为是别处初始化过)。显式置 0:行为完全一致(0 与 undefined 同假)。
          treeScroll: 0,
          // 审计 E12(1.5.1 红蓝对抗,2026-09-25):**Ctrl 多选整层删除**。
          // C#15 把记忆中心改成**只读视图**、删掉拖放之后,`extraSel`(Ctrl 加选集合)就只剩
          // "把行染色"这一个用处 —— 全文件再无任何消费者(没有任何批量动作读它)。
          // 于是它从"双真值缺陷"变成了**更坏的东西:一个骗人的提示** —— row.title 仍在教主人
          // 「Ctrl + 单击 = 加选/减选」,而加选之后什么也做不了(树里唯一的动作是"选中一行,
          // 看它的横向连边",那是单选语义)。
          // 判定:选"**删提示 + 删实现**"而不是"让它生效" —— 这个视图没有批量动作可挂,
          // 后端也没有被它调用的批量端点;若硬把 Ctrl 多选做成"真选中"却无后续动作,一样是骗人。
          // 故现在:treeSel 是**唯一**选中真值,点击 = 单选(再点本行 = 取消)。
          // 1.5.2 收尾:上一段注释里那行 `treeData: null, …, reviewLog: null,` 曾**逐字重复**
          // 出现一次(插注释时的编辑事故)。重复键后者胜、两份内容又完全相同 ⇒ 无行为差异,
          // 但会让下一个人以为两处字段不同、改错地方。已删掉多余的那份,只留上面一处。
          // 注意:`reviewLog` 字段本身**保留** —— 虽然全文件目前零读者,但它是状态字段(见报告)。
          // 一键生成记忆树(autotree):autoOpen=面板开关;autoData=preview 原始返回;
          // autoNames=bucketId→名字(可手改);autoBusy=防重入(命名/应用期间禁用按钮)
          autoOpen: false, autoData: null, autoNames: {}, autoBusy: false, autoExpand: {},
          // 「图书馆」标签的自己一格状态。**与上面任何记忆字段都不共用**:
          // 图书馆是另一套库(library.db),混用字段正是"两套东西看起来像一套"的起点。
          // 竞态三令牌(libSeq/libDetailSeq/libActionSeq)在函数作用域,不在这里(见下方注释)。
          //   · 例外:结论层标签的代次令牌 `seq` 就放在下面 st.deep 里 —— 它随面板重建
          //     (openMemoryCenter 每次都新建 st)⇒ 面板一重开,上一轮在飞的请求自动全部作废。
          // 结论层(B 档,2026-10-15):**只读**面的状态。它不放在 lib 里 —— 深层库与图书馆
          //   是两套东西(前者是"我记住的结论",后者是"有源可对账的源资料"),混进一个状态对象
          //   迟早会让某处 `st.lib.x` 读到一个属于结论层的值。
          deep: { data: null, busy: false, err: '', showRetired: false, limit: 500, seq: 0 },
          lib: {
            view: 'list', q: '', offset: 0, limit: 20, items: null,
            nextOffset: null, truncated: false, searchedOnce: false,
            status: null, statusLoaded: false, statusLoading: false, statusErr: '',
            itemId: '', item: null, detailErr: '', hist: null, checks: null,
            form: null, formMode: 'create', formItem: null,
            busy: false, checking: false, err: '', notice: '',
            checkResult: null, checkErr: '', withdrawReason: '',
            // 导入面的自己一格:源 → 候选 → 勾选 → 入库。
            // ⚠️ 它**必须**与维护面那几个字段分开:`imp.receipt` 是"候选清单",不是库里的条目 ——
            //   混用会让"分析过但没入库"的东西看起来像已经在库里了(§8 回执纪律要防的正是这个)。
            imp: null,
            // 浏览面(第七面)的自己一格:分组计数表 + 每个已展开组的一页条目 + 选中条的详情/谱系/核对史。
            // 与维护面字段分开的理由同导入面 —— 这一面**只读**,它的缓存不许被写动作改动。
            br: null,
          },
        };
        // ---- 迟到回画守卫(2026-10-06,加了「图书馆」标签之后补) ----
        // 四个记忆标签各自都有"请求在飞 → 回来再清 body 重画"的异步尾巴(概览的 Promise.all、
        // 记忆浏览的 sources、记忆树的 loadTreeAll/paintTree、autotree 的三段尾巴)。若请求在飞时
        // 主人切到了别的标签(尤其第五「图书馆」),旧尾巴回来照样**清空 body 并画旧标签的内容** ——
        // 顶部高亮停在图书馆、正文却变成记忆浏览,正是本文件反复出现的 C#8「内容与标签不符」。
        // 统一用一枚**绘制代次**:每次切标签 +1、每次派发渲染 +1;异步尾巴回来时代次不一致就
        // **连清都不清**,整条丢弃(不是"先画错再撤回"——那会闪一下,而且丢的是当前视图)。
        // 与 C#8 那处 `st.tab` 守卫是**互补**的,两者都留:
        //   · 代次挡住"同一个标签内,旧请求盖掉新渲染"(切走又切回时 st.tab 恰好相等,单靠它拦不住);
        //   · st.tab 挡住"代次恰好相等却已不在本标签"(双保险,不依赖调用顺序)。
        var drawGen = 0;
        // 注册同步钩子供模块级"一键进入复盘"使用(见 lingCenterSync 注释)
        lingCenterSync = function (td, conf) {
          st.treeData = td;
          st.conflicts = conf;
          // 数据一律同步(切回「记忆树」标签时要用),但**只在记忆树标签下才重绘** ——
          // 否则会把主人正在看的「概览/浏览/接入历史」内容顶掉(与 C#8 同一个坑)。
          if (st.tab === 'tree') {
            try { paintTree(); } catch (e) { console.warn('[dsh-ling] 记忆树重绘失败', e); }
          }
        };
        // 侧栏操作完成后调它 → 记忆中心重新拉数据,保证两侧显示一致(2026-09-22)
        lingCenterReload = function () {
          // 审计 C#8:必须有 st.tab 守卫 —— loadTreeAll() 会先清空 body 再画**记忆树**,
          // 侧栏里任何一次操作(改归属/连边/存快照)都会把主人正在看的「概览/浏览/接入历史」
          // 悄悄换成记忆树,而顶部标签高亮还停在原来那个 ⇒ 内容与标签不符。
          // 只有主人**正停在「记忆树」标签**时才重载(paintTree 只在 tree 标签下才是"当前视图")。
          if (st.tab !== 'tree') return;
          st.treeData = null;
          st.conflicts = null;
          try { loadTreeAll(); } catch (e) { console.warn('[dsh-ling] 记忆中心重载失败', e); }
        };
        var wrap = el('div', 'dsh-ling-panel ling-mc');
        // 审计 C#9(记忆中心侧):面板关闭后模块级钩子必须置空 —— 否则它们一直闭包着本面板的
        // st / body / DOM 节点(陈旧闭包),下一次「一键进入复盘」会往已销毁的 DOM 上写东西。
        // ⚠ 注意:initPanelDrag() 已经往同一个节点上装过 __lingCleanup(卸载拖动监听),
        //   所以这里是**链式追加**而不是覆盖 —— 直接赋值会把拖动监听的清理顶掉。
        var prevCleanup = wrap.__lingCleanup;
        wrap.__lingCleanup = function () {
          if (typeof prevCleanup === 'function') { try { prevCleanup(); } catch (e) { console.warn('[dsh-ling] 面板清理失败', e); } }
          lingCenterSync = null;
          lingCenterReload = null;
        };
        // E1(1.5.1 红蓝对抗):这里原有一个 Ctrl+Z 监听,调 undoLastDrop() 撤回"记忆中心的上一次拖动"。
        // 但记忆中心自 1.4.0 起**只读**(拖放落点 doDrop 已删),`st.lastDrop` 再无写入点 ⇒
        // 那个函数恒返回 false、早返,监听**从来没起过作用**(一直是浏览器原生撤销在兜底)。
        // 连同函数一起删除:记忆中心不产生可撤销的操作,撤回语义**归侧栏复盘栏**(见 undoRef)。
        wrap.tabIndex = 0;
        wrap.style.outline = 'none';
        wrap.dataset.dark = dark();
        // 中心标题:「记忆与数据中心」—— 六个面同住一个中心,但**分成三段**:
        //   ① 记忆相关的四面(2026-10-16 用户要求:把记忆的部分挨在一起)
        //   ② 「接入历史」= 会话接入与导入的流水
        //   ③ 「图书馆」= 另一套独立库:零注入、不与记忆条目混排
        var head = el('h3', null, '记忆与数据中心');
        head.appendChild(el('div', 'hint',
          '左边四面是记忆本身,挨在一起:概览(数据与后台开关)、浏览(置顶/删除/导入导出)、'
          + '记忆树(分枝与血缘)、结论层(深层库条目 —— 与开场注入直接相关,只读,'
          + '落条与作废走工具、面板不提供写入口);'
          + '「接入历史」是会话接入与导入的流水;'
          + '最后的「图书馆」是另一套独立库,只放有源可对账的资料,不参与开场注入、不与记忆条目混排。'));
        wrap.appendChild(head);

        var tabs = el('div', 'ling-tabs');
        var tabOverview = el('div', 'ling-tab on', '概览与数据');
        var tabBrowse = el('div', 'ling-tab', '记忆浏览');
        var tabAccess = el('div', 'ling-tab', '接入历史');
        var tabTree = el('div', 'ling-tab', '记忆树');
        // 图书馆(另一套库 —— 只读状态 + 检索 + 维护 + 核对留痕;零记忆依赖):2026-10-16 起排在最后
        var tabLib = el('div', 'ling-tab', '图书馆');
        // 结论层(深层库条目,**只读**)—— 用户 2026-10-15 拍板加这一面;2026-10-16 起紧挨「记忆树」;
        //   取名就三个字:与前五个标签同量级(4~5 字)才不会把标签条挤成一团,
        //   面内第一行再写全「深层库 · 结论层」。
        var tabDeep = el('div', 'ling-tab', '结论层');
        // 顺序(2026-10-16 用户要求):概览 · 浏览 · 记忆树 · 结论层 · 接入历史 · 图书馆
        //   ⇒ 记忆相关的四面相邻,接入历史与图书馆靠后。**只改这里的追加顺序** ——
        //   切换按名字(`switchTab('tree')`)不按下标,故换序不影响任何逻辑。
        tabs.appendChild(tabOverview);
        tabs.appendChild(tabBrowse);
        tabs.appendChild(tabTree);
        tabs.appendChild(tabDeep);
        tabs.appendChild(tabAccess);
        tabs.appendChild(tabLib);
        wrap.appendChild(tabs);

        var body = el('div', 'mc-body');
        wrap.appendChild(body);

        var foot = el('div', 'btnrow');
        var close = el('button', null, '关闭');
        foot.appendChild(close);
        wrap.appendChild(foot);
        document.body.appendChild(wrap);
        armOverlays();
        initPanelDrag(wrap, 'mc');
        close.onclick = closeOverlays;

        function switchTab(name) {
          // 切标签即作废上一次绘制:在飞的旧请求回来时代次对不上 ⇒ 不再清 body、不再画。
          drawGen += 1;
          st.tab = name;
          tabOverview.className = 'ling-tab' + (name === 'overview' ? ' on' : '');
          tabBrowse.className = 'ling-tab' + (name === 'browse' ? ' on' : '');
          tabAccess.className = 'ling-tab' + (name === 'access' ? ' on' : '');
          tabTree.className = 'ling-tab' + (name === 'tree' ? ' on' : '');
          // ⚠️ 高亮必须与内容同源:这里漏一行,切到图书馆后顶部高亮还停在「记忆树」上
          //   —— 本文件注释里反复出现的 C#8 那类"内容与标签不符"就是从这个缝里长出来的。
          tabLib.className = 'ling-tab' + (name === 'library' ? ' on' : '');
          tabDeep.className = 'ling-tab' + (name === 'deep' ? ' on' : '');
          render();
        }
        tabOverview.onclick = function () { switchTab('overview'); };
        tabBrowse.onclick = function () { switchTab('browse'); };
        tabAccess.onclick = function () { switchTab('access'); };
        tabTree.onclick = function () { switchTab('tree'); };
        tabLib.onclick = function () { switchTab('library'); };
        tabDeep.onclick = function () { switchTab('deep'); };

        function renderOverview() {
          // 本次绘制的代次(见文件内「迟到回画守卫」注):Promise.all 的尾巴只认这一枚。
          var gen = ++drawGen;
          body.textContent = '';
          body.appendChild(el('div', 'kv', '加载器灵概览…'));
          var g = el('div', null);
          var TONE = { natural: '自然亲切', literary: '文雅', concise: '简洁直接', playful: '活泼俏皮' };
          var LANG = { follow: '跟随用户', zh: '中文', en: 'English' };
          var counts = {};
          var meta = {};
          // 审计 E7(2026-09-25 红蓝对抗):概览页原来是**永久停在「加载器灵概览…」**的坑 ——
          // qOne 六路各自有 .catch,但 /state、/suggestions、/feedback、/deep/status 这**四路是裸调用**,
          // 任一 reject(网关不可达 / 宿主未重启)都会让整个 Promise.all 直接 reject,渲染 .then 永不执行。
          // 修法:四路各补 `.catch`(留 warn + 记进 ovFailed),让**能拿到的部分照常渲染**;
          // 拿不到的统计不再假装是 0,而是在面板底部用一行 m-meta 小字如实说明缺哪几项。
          // (呈现选择:面板内**行内小字**,不用顶部 toast —— 这是"页面状态"不是"一次操作的回执";
          //  与同文件建议中心/规矩区已有的 '网关不可达'/'加载失败...' 行内说明同一套语言。)
          var ovFailed = [];
          function ov(pathLabel) {
            return function () { if (ovFailed.indexOf(pathLabel) < 0) ovFailed.push(pathLabel); };
          }
          function qOne(key, url) {
            return api('/memories?limit=1' + (url || '')).then(function (r) {
              counts[key] = r && r.total != null ? r.total : 0;
            }).catch(function () { counts[key] = 0; });
          }
          function stat(label, n) {
            var s = el('div', 'stat');
            s.appendChild(el('b', null, String(n)));
            s.appendChild(el('span', null, label));
            return s;
          }
          Promise.all([
            qOne('all', ''), qOne('k', '&category=knowledge'), qOne('d', '&category=daily'), qOne('f', '&category=feeling'),
            qOne('w', '&source=dsweb'), qOne('dsh', '&source=dsh'), qOne('imp', '&source=import'),
            api('/state?scope=global&l0Preview=1').then(function (r) { meta.state = r; }).catch(ov('人格状态')),
            api('/suggestions').then(function (r) { meta.sugg = r; }).catch(ov('语料建议')),
            api('/feedback').then(function (r) { meta.fb = r; }).catch(ov('点踩反馈')),
            api('/deep/status').then(function (r) { meta.deep = r; }).catch(ov('深摘状态')),
            // 后台行为的生效值 + 来源(2026-10-16)。并进这一批而不是另起一次异步回画:
            // 下面的 `gen !== drawGen` 守卫已经把"请求在飞时切走标签"这条判据写在一处,
            // 另开一路就得再抄一遍 —— 抄两份的守卫迟早漏一份。
            api('/auto').then(function (r) { meta.auto = r; }).catch(ov('后台行为')),
          ]).then(function () {
            // ★迟到回画守卫:期间切走标签(或本标签又重画过一次)⇒ 整条丢弃,**连 body 都不清**。
            if (gen !== drawGen || st.tab !== 'overview') return;
            body.textContent = '';
            var st8 = meta.state || {};
            var per = st8.persona || {};
            var head = el('div', 'spirit-head');
            function chip(txt) { return el('span', 'm-chip', txt); }
            head.appendChild(chip('自称 ' + (per.aiName || '—')));
            head.appendChild(chip('称呼 ' + (per.userTitle || '—')));
            head.appendChild(chip('语气 ' + (TONE[per.tone] || per.tone || '—')));
            head.appendChild(chip('语言 ' + (LANG[per.language] || per.language || '—')));
            var rules = (per.hardRules || []).length;
            var habits = (per.habits || []).length;
            if (rules) head.appendChild(chip('规矩 ' + rules + ' 条'));
            if (habits) head.appendChild(chip('习惯 ' + habits + ' 条'));
            var bots = (per.bottomLines || []).length;
            if (bots) head.appendChild(chip('底线 ' + bots + ' 条'));
            if (per.sealed) head.appendChild(chip('🔒已定型'));
            head.appendChild(chip('当前默认模式 ' + (st8.lastMode === 'work' ? '工作' : '生活')));
            g.appendChild(head);
            // ── 推理档位卡(rc.4 · ALIGN-v2 §C-5 插入点:「当前默认模式」chip 之后、L0 预览之前) ──
            // 纪律三条(与本文件 autoZone 的老写法刻意不同):
            //  ① 值**只认服务端** `GET /mode/effort` 的回执:滑块下标由回执里的 `effort` 换算;
            //     字段缺失 / 取值不在四档内 / 请求失败 ⇒ 控件 disabled + 如实说"读不到",**绝不填猜测值**(C.6-7)。
            //  ② 屏幕上的字只有人类语言("推理档位"/省电|均衡|深入|极致),不把 off/low/high/max 原始值印出来。
            //  ③ 保存是**两次**(D-1 轻确认):第 1 次 POST 不带 `confirmEffort` ⇒ 服务端只预览、0 写,
            //     状态行念后果;同一按钮再点一次才带 `confirmEffort:true`。
            //     全程只走本端点(不碰模式切换的老路口),不写 localStorage。
            // 值表 / 标签表 / 下标换算只在 factory 作用域定义一次(见文件顶部「推理档位:四档映射」,
            // 并经 `exports.__test__` 挂在测试可读处);这里只**取用**,不在绘制函数里另写一份 ——
            // 两份表迟早漂移,而 MUT-C6 正是"顺序被换成 mode.js:16 那张从强到弱的表"的那种漂移。
            var cardEffort = el('div', 'effort-card');
            cardEffort.appendChild(el('div', 'effort-title', '推理档位'));
            cardEffort.appendChild(el('div', 'effort-note', '新会话与切换模式后生效;当前会话不受影响。'));
            // 原生滑块,等价于 `<input type="range" min="0" max="3" step="1">`(本文件一律用 createElement 建节点,
            // 不拼 HTML 字符串);四个刻度的下标就是 0…3,不额外写映射表。
            var sliderEffort = document.createElement('input');
            sliderEffort.type = 'range';
            sliderEffort.min = '0';
            sliderEffort.max = '3';
            sliderEffort.step = '1';
            sliderEffort.value = '0';
            sliderEffort.className = 'effort-range';
            sliderEffort.disabled = true;   // 读到值之前不许假装能调
            sliderEffort.setAttribute('aria-label', '新会话默认推理档位');
            var ticksEffort = el('div', 'effort-ticks');
            // 四个刻度**显式写出来**(不靠循环数):静态清点时"4 个 tick"在源码里直接看得见,
            // 从左到右 = off→low→high→max,index 2 = 深入(默认 life 档,见 C.6-1 index 2 = high)。
            var tick0 = el('span', 'effort-tick', EFFORT_TICKS[0]);
            var tick1 = el('span', 'effort-tick', EFFORT_TICKS[1]);
            var tick2 = el('span', 'effort-tick', EFFORT_TICKS[2]);
            var tick3 = el('span', 'effort-tick', EFFORT_TICKS[3]);
            var tickNodes = [tick0, tick1, tick2, tick3];
            tickNodes.forEach(function (n) { ticksEffort.appendChild(n); });
            var statusEffort = el('div', 'effort-status', '正在读取当前推理档位…');
            statusEffort.setAttribute('aria-live', 'polite');
            statusEffort.setAttribute('role', 'status');
            var bSaveEffort = el('button', 'effort-save', '保存');
            bSaveEffort.disabled = true;
            // 「取消」:轻确认念过后果之后必须有这个出口 —— 点了它**一个请求都不再发**,滑块放回
            // 已确认值。C.6-6 的「取消 ⇒ 只发 1 次 POST、盘上 0 写」判的就是这条路;没有它,
            // "取消"就只能靠主人再拖一次滑块去猜,而那次拖动同样会发出第二个请求。
            var bCancelEffort = el('button', 'effort-cancel', '取消');
            bCancelEffort.disabled = true;
            cardEffort.appendChild(sliderEffort);
            cardEffort.appendChild(ticksEffort);
            cardEffort.appendChild(bSaveEffort);
            cardEffort.appendChild(bCancelEffort);
            cardEffort.appendChild(statusEffort);
            g.appendChild(cardEffort);
            var effortMode = null;      // 回执里的 mode(work|life):保存时要带上,不能自己猜
            var effortLastGood = -1;    // 最近一次"服务端确认过"的下标 —— 失败回滚的锚(不是打开页面时的值)
            // ↑ M22-4 / C.6-9:只在"拿到服务端生效值"时前移(GET 首次读数 + 每次保存成功)。失败一律回它,
            //   连着成功两次再失败 ⇒ 回第二次成功的值。**不许**改回"画卡时的闭包快照"
            //   (`client.js:2987` 的 `var eff = …` / `:3084` 的 `paint(eff)` 那种写法)。
            var effortPending = -1;     // 已念过后果、等第二次点击的那个下标
            var effortSaving = false;   // 单飞:一次只允许一个请求在飞
            var effortWant = -1;        // 最新目标下标(-1 = 没有待办)。在飞期间又松手 ⇒ 只覆盖它(合并)
            var effortSeq = 0;          // 请求序号:迟到的旧回执按序号整条丢弃(配合上面的绘制代次)
            function effortLabel(i) { return effortLabelOf(i); }
            /**
             * 成功回执 ⇒ 服务端**生效值**的下标(rc.4 · M22-4 / ALIGN-v2 §C.5「成功用服务端 `effective` 回填并置 `lastGood`」)。
             * 取值顺序:`effective` → `effort`。B4 回执里两者同值同义(`m22-0/contract.md` §1.2:
             * `api.js:2328-2329` `effort: effective, effective`),但**先认 `effective`** ——
             * 它才是"服务端真的写成什么",`effort` 只是同一份读数;将来服务端若做夹取/归一,
             * 只有 `effective` 说真话,而 `effort` 可能只是"请求值回显"。
             * 判据(任一不满足 ⇒ **-1**,调用方按失败处理,绝不拿本地滑块值顶上 —— 同 C.6-7):
             *  · `ok === true`(失败回执里哪怕带 `effective` 也不许当成功画);
             *  · `efforts` 若回传,展示序必须与面板四档逐字一致(顺序不同 ⇒ 下标换算就是猜的);
             *  · 取值必须落在四档内。
             */
            function effortServerIdx(r) {
              if (!r || r.ok !== true) return -1;
              if (Array.isArray(r.efforts) && r.efforts.length && r.efforts.join(',') !== EFFORT_VALUES.join(',')) return -1;
              var idx = effortIndexOf(r.effective);
              if (idx < 0) idx = effortIndexOf(r.effort);
              return idx;
            }
            function effortPaint(i) {
              tickNodes.forEach(function (n, k) { n.className = 'effort-tick' + (k === i ? ' on' : ''); });
              var txt = effortLabel(i);   // 人类标签:与 tick 文案同表(标签表)
              if (txt) sliderEffort.setAttribute('aria-valuetext', txt);
              else sliderEffort.removeAttribute('aria-valuetext');
            }
            function effortSay(txt) { statusEffort.textContent = txt; }
            function effortReady() { return effortLastGood >= 0 && effortMode !== null; }
            /** 两侧按钮的文案 / 可用性跟着状态走(保存按钮的 disabled 仍由各分支自己决定,见下面各处)。 */
            function effortSync() {
              var idx = Number(sliderEffort.value);
              // 这一档已经念过后果 ⇒ 同一个按钮现在承担"确认",文案必须跟着变(否则主人以为再点还是预览)。
              bSaveEffort.textContent = (effortPending >= 0 && effortPending === idx) ? '确认保存' : '保存';
              // 「取消」只在真的有事可取消时可用:有待确认的档位,或滑块已经偏离了已确认值。
              bCancelEffort.disabled = effortSaving || !effortReady()
                || (effortPending < 0 && idx === effortLastGood);
            }
            /**
             * 服务端 `confirmation-required` 回执里的 `effort:{from,to}` ⇒ 一句人话。
             * 例:mode=life / from=high / to=low ⇒ 「生活模式从「深入」降到「均衡」,下一轮生效…」。
             * ⚠️ 只说**回执里给的值**:`from` 是服务端写前采样,拿不到/不认识就说"原来的档位",
             *    **绝不拿本地滑块值冒充服务端读数**(与 C.6-7「缺字段不猜」同一条口径)。
             *    `to` 那一头例外 —— 它就是本次请求要写下去的值(主人自己选的),可以说出来。
             */
            function effortConsequence(r, idx) {
              var pair = (r && r.effort && typeof r.effort === 'object') ? r.effort : null;
              var fromIdx = pair ? effortIndexOf(pair.from) : -1;
              var toIdx = pair ? effortIndexOf(pair.to) : -1;
              var who = (r && r.mode === 'work') ? '工作模式' : ((r && r.mode === 'life') ? '生活模式' : '这个模式');
              var fromTxt = fromIdx >= 0 ? '「' + effortLabel(fromIdx) + '」' : '原来的档位';
              var toTxt = toIdx >= 0 ? '「' + effortLabel(toIdx) + '」' : ('「' + effortLabel(idx) + '」');
              var how = (fromIdx >= 0 && toIdx >= 0 && toIdx !== fromIdx) ? (toIdx > fromIdx ? '升到' : '降到') : '调成';
              return who + '从' + fromTxt + how + toTxt + ',下一轮生效(下次切换模式 / 新会话时;当前会话不受影响)。'
                + '再点一次「确认保存」就写下去;不想改就点「取消」。';
            }
            /**
             * 失败回执 ⇒ 状态行里的"为什么"(rc.4 · M22-4「状态行不吞失败」)。
             * 只念**回执里真有的东西**(服务端 `reason` / `message` / `error`),拿不到就如实说没拿到:
             * 不编原因、不把 `JSON.stringify(r)` 糊上去、更不允许"失败但状态行还停在正在保存…"。
             * `local-only` 这一支的文案**逐字保留**(m22-3 `selfcheck.mjs` §4b 钉着它)。
             */
            function effortWhy(r) {
              if (!r || typeof r !== 'object') return '宿主没有返回可用的回执';
              if (r.reason === 'local-only') return '宿主只接受本机浏览器的直连请求';
              if (r.ok === true) return '宿主回执里没有可用的档位值';   // ok:true 但 effective/effort 都不可用
              if (typeof r.message === 'string' && r.message.trim()) return r.message.trim();
              if (typeof r.reason === 'string' && r.reason) return '宿主回了 ' + r.reason;
              if (r.error) return '宿主回了 ' + String(r.error);
              return '这次没拿到宿主的确认';
            }
            function effortFail(why) {
              // 失败不静默、也不改盘:滑块退回**最近一次服务端确认过的值**(`effortLastGood`),
              // 状态行说清发生了什么。
              // ⚠️ 这里**只许**回 `effortLastGood`(rc.4 · M22-4):不许拿打开面板那一刻的闭包快照、
              //    也不许拿失败回执里可能夹带的 `effective`(那正是 `client.js:2987/:3084/:3089` 的
              //    `paint(eff)` 缺陷 —— 连续成功后一次失败会退回"打开页面时"的值)。
              effortSaving = false;
              effortPending = -1;
              effortWant = -1;            // 失败后不自动重试:等下一个手势重新走一遍
              sliderEffort.value = String(effortLastGood >= 0 ? effortLastGood : 0);
              effortPaint(effortLastGood);
              bSaveEffort.disabled = !effortReady();
              effortSync();
              effortSay('保存失败:' + (why || '这次没拿到宿主的确认') + ',已退回上次成功的值。');
            }
            /**
             * 保存成功 ⇒ 用**服务端生效值**回填滑块与标签,并把 `lastGood` 前移到这一档
             * (rc.4 · M22-4 / C.6-9):连续保存两次后第三次失败 ⇒ 回到**第二次**成功的值,
             * 不是打开面板时的值 —— 判据就是这里每成功一次都改 `effortLastGood`。
             * `idx` 由调用方从回执的 `effective` 换算(见 `effortServerIdx`),**不是**本地 `want`:
             * 服务端若把请求值夹取/归一,屏幕跟的是服务端的读数。
             */
            function effortTake(idx) {
              effortLastGood = idx;
              effortPending = -1;
              effortSaving = false;
              sliderEffort.value = String(idx);
              effortPaint(idx);
              bSaveEffort.disabled = false;
              effortSync();
              effortSay('已保存:「' + effortLabel(idx) + '」· 下次切换模式 / 新会话时生效。');
              // 落笔期间主人又拖过一档 ⇒ 那一档服务端还没看过:合并跑一次(仍只是"预览",0 写)。
              effortPump();
            }
            sliderEffort.oninput = function () {
              effortPending = -1;   // 换了档位 ⇒ 上一次念过的后果作废
              var i = Number(sliderEffort.value);
              effortPaint(i);
              if (effortReady()) effortSay('已选「' + effortLabel(i) + '」,松手后向宿主确认。');
              effortSync();
            };
            // ⚠️ 请求**只由 `change` 发起**(松手 / 键盘改动提交)。拖动途中的 oninput 只画字、不动盘:
            //    每移动一格发一次 POST 就是拿宿主的写面当输入法(ALIGN-v2 §C.5「拖动风暴」)。
            sliderEffort.onchange = function () {
              if (!effortReady()) return;
              effortWant = Number(sliderEffort.value);   // 在飞时会被下一次 change 覆盖(合并,不排队)
              effortPump();
            };
            /**
             * 保存流程的**唯一**出口(`change` / 保存按钮 / 落笔后的收尾都汇到这一处):
             *  · 单飞:`effortSaving` 为真时直接返回 ⇒ 同一时间最多一个 POST 在飞;在飞期间又松手
             *    只覆盖 `effortWant`(最新目标),回执落地后合并跑一次 —— 不是排队发 N 个请求;
             *  · 目标 == 已确认值 ⇒ 一个请求都不发(拖回原值 / 取消,盘上 0 写);
             *  · `effortPending === idx` ⇒ 这一档已经念过后果,这一次点击就是**确认** ⇒ 第 2 次带
             *    `confirmEffort:true` 落笔;否则第 1 次**不带** `confirmEffort`(服务端只预览、0 写,
             *    回 `confirmation-required`),念完后果停下等主人表态。
             */
            function effortPump() {
              if (effortSaving || effortWant < 0 || !effortReady()) return;
              var idx = effortWant;
              effortWant = -1;
              if (idx === effortLastGood) {
                // 拖回已确认值 = 取消:请求一个都不发(服务端 0 写),界面回那个值。
                effortPending = -1;
                sliderEffort.value = String(idx);
                effortPaint(idx);
                effortSay('已取消:仍是「' + effortLabel(idx) + '」,这次没有改动。');
                effortSync();
                return;
              }
              var want = EFFORT_VALUES[idx];
              if (!want) { effortSync(); return; }
              effortSaving = true;
              bSaveEffort.disabled = true;
              var seq = ++effortSeq;   // 本次请求的序号:更晚的请求一发出,这一条回执就作废
              effortSync();
              if (effortPending !== idx) {
                // 第 1 次:只预览(不带 confirmEffort ⇒ 服务端 0 写)
                effortSay('正在向宿主确认…');
                api('/mode/effort', { method: 'POST', body: { mode: effortMode, effort: want } }).then(function (r) {
                  if (seq !== effortSeq) return;
                  if (gen !== drawGen || st.tab !== 'overview') return;
                  if (r && r.ok === false && r.reason === 'confirmation-required') {
                    effortSaving = false;
                    effortPending = idx;
                    bSaveEffort.disabled = false;
                    effortSay(effortConsequence(r, idx));
                    effortSync();
                    effortPump();   // 预览在飞时主人又松过手 ⇒ 合并跑最新那一档(仍然只是预览)
                    return;
                  }
                  if (r && r.ok === true && effortServerIdx(r) >= 0) {
                    effortTake(effortServerIdx(r));   // 只认服务端 effective(见 effortServerIdx 注释)
                    return;
                  }
                  effortFail(effortWhy(r));
                }).catch(function () {
                  if (seq !== effortSeq) return;
                  effortFail('没能连上宿主');
                });
                return;
              }
              // 第 2 次:带 confirmEffort:true 才落笔
              effortSay('正在保存…');
              api('/mode/effort', { method: 'POST', body: { mode: effortMode, effort: want, confirmEffort: true } }).then(function (r) {
                if (seq !== effortSeq) return;
                if (gen !== drawGen || st.tab !== 'overview') return;
                if (r && r.ok === true && effortServerIdx(r) >= 0) {
                  effortTake(effortServerIdx(r));   // 只认服务端 effective(见 effortServerIdx 注释)
                  return;
                }
                // 落笔失败:`effortFail` 把滑块/刻度/`aria-valuetext` 一起退回 `effortLastGood`
                // (最近一次**服务端确认过**的值),状态行按回执说清原因 —— 不吞失败、不猜值。
                effortFail(effortWhy(r));
              }).catch(function () {
                if (seq !== effortSeq) return;
                effortFail('没能连上宿主');
              });
            }
            /** 「取消」:一个请求都不发(盘上 0 写),滑块与状态行回到最近一次服务端确认过的值。 */
            function effortCancel() {
              if (effortSaving || !effortReady()) return;
              effortWant = -1;
              effortPending = -1;
              sliderEffort.value = String(effortLastGood);
              effortPaint(effortLastGood);
              effortSync();
              effortSay('已取消:仍是「' + effortLabel(effortLastGood) + '」,这次没有改动。');
            }
            bSaveEffort.onclick = function () {
              if (effortSaving || !effortReady()) return;
              // 待确认的那一档 ⇒ 这一次点击就是"确认"(带 confirmEffort:true);否则只是第 1 次预览。
              effortWant = Number(sliderEffort.value);
              effortPump();
            };
            bCancelEffort.onclick = effortCancel;
            // 初始值:只认服务端回执。`effort` 缺失 / 不在四档内 / `mode` 不认识 / 请求失败
            // ⇒ 滑块与保存都禁用 + 状态行说"读不到"(C.6-7:不显示猜测值)。
            api('/mode/effort').then(function (r) {
              if (gen !== drawGen || st.tab !== 'overview') return;
              var idx = effortIndexOf(r && r.effort);
              var m = r ? r.mode : null;
              if (r && r.ok === false) idx = -1;
              // 宿主回的展示序若与面板上四个刻度的顺序不一致,下标换算就成了猜的 ⇒ 同样按"读不到"处理
              // (RUNBOOK:端点字段与契约不一致时停下对齐,不许前端兼容两种形状)。
              if (r && Array.isArray(r.efforts) && r.efforts.length && r.efforts.join(',') !== EFFORT_VALUES.join(',')) idx = -1;
              if (idx < 0 || (m !== 'work' && m !== 'life')) {
                sliderEffort.disabled = true;
                bSaveEffort.disabled = true;
                effortSay('读不到当前推理档位(这次没拿到宿主设置),滑块已禁用 —— 不显示猜测值。');
                return;
              }
              effortMode = m;
              effortLastGood = idx;
              sliderEffort.disabled = false;
              sliderEffort.value = String(idx);
              effortPaint(idx);
              bSaveEffort.disabled = false;
              effortSync();
              effortSay('当前为「' + effortLabel(idx) + '」· 新会话与切换模式后生效。');
            }).catch(function () {
              if (gen !== drawGen || st.tab !== 'overview') return;
              sliderEffort.disabled = true;
              bSaveEffort.disabled = true;
              effortSay('读不到当前推理档位(请求失败),滑块已禁用 —— 不显示猜测值。');
            });
            var l0Row = el('div', 'm-acts');
            l0Row.appendChild(el('span', 'm-meta', 'L0 只读预览'));
            var bEdit = el('button', 'primary', '✎ 人格中心');
            bEdit.onclick = openPersonaEditor;
            l0Row.appendChild(bEdit);
            g.appendChild(l0Row);
            var l0 = el('div', 'ling-preview', (st8.l0PreviewText || '(L0 为空 — 人格开关关闭时仅注入最小身份段)'));
            l0.style.maxHeight = '150px';
            g.appendChild(l0);
            var grid = el('div', 'stat-grid');
            grid.appendChild(stat('概述总数', counts.all || 0));
            grid.appendChild(stat('历史网页端', counts.w || 0));
            grid.appendChild(stat('DSH 会话', counts.dsh || 0));
            grid.appendChild(stat('文件导入', counts.imp || 0));
            grid.appendChild(stat('知识', counts.k || 0));
            grid.appendChild(stat('日常', counts.d || 0));
            grid.appendChild(stat('生活', counts.f || 0));
            grid.appendChild(stat('待确认语料建议', (meta.sugg && meta.sugg.stats ? meta.sugg.stats.new : 0)));
            grid.appendChild(stat('已深摘', (meta.deep && meta.deep.done != null ? meta.deep.done : '?')));
            g.appendChild(grid);
            var line = el('div', 'spirit-note', [
              'L1 记忆:每次新会话开场按模式加权加载 Top-K 概述(置顶条目权重更高);可到「记忆浏览」置顶/删除/深摘。',
              meta.fb && meta.fb.stats && meta.fb.stats.new ? ('点踩待确认 ' + meta.fb.stats.new + ' 条,可在「建议中心」处理。') : '',
            ].filter(Boolean).join('\n'));
            g.appendChild(line);
            // 审计 E7:上面四路若没拿到,不能假装数字是 0 —— 行内如实说缺哪几项。
            if (ovFailed.length) {
              var missRow = el('div', 'm-meta', '⚠ 以下数据本次没读到(' + ovFailed.join(' / ')
                + '),牌子上的 0 或「?」不代表真实值 —— 网关不可达时点「刷新」或在宿主重启后再看。');
              missRow.style.cssText = 'margin-top:6px;line-height:1.6;opacity:.85;color:#d9a441;';
              g.appendChild(missRow);
            }
            var acts = el('div', 'panel-actions');
            var bExp = el('button', 'primary', '⬇ 导出记忆包');
            bExp.onclick = exportMemory;
            var bImp = el('button', null, '⬆ 导入记忆包…');
            var fileInput = document.createElement('input');
            fileInput.type = 'file';
            fileInput.accept = '.json,.dshling.json,application/json';
            fileInput.style.display = 'none';
            fileInput.onchange = function () {
              var f = fileInput.files && fileInput.files[0];
              if (!f) return;
              var reader = new FileReader();
              reader.onload = function () {
                try {
                  var bundle = JSON.parse(String(reader.result));
                  var applyPersona = window.confirm('该包包含人格/风格设置。\n\n确定 = 同时覆盖本机人格与风格(备份恢复用)\n取消 = 只并入记忆/建议/队列,人格保持现状');
                  // 已定型标记:只有它会触发服务端的定型门(未定型的人不该被多问一句)。
                  var impSealed = per.sealed === true;
                  // 发请求这一段只写一次(以前内联在 then 里,加一条分支就得复制一遍整段回执处理)。
                  function sendImport(payload) {
                    api('/import', { method: 'POST', body: payload }).then(function (r) {
                      if (r && r.ok) {
                        var rp = r.report || {};
                        toast('导入完成:概述新增 ' + rp.added + ' · 跳过 ' + rp.skipped + ' · 覆盖 ' + rp.overwritten +
                          (rp.queueAdded ? ' · 反馈 ' + rp.queueAdded : '') +
                          (rp.suggAdded ? ' · 建议 ' + rp.suggAdded : '') +
                          (rp.deepRestored ? ' · 深摘恢复 ' + rp.deepRestored : '') +
                          (r.personaApplied ? ' · 人格已覆盖' : ''));
                      } else if (r && r.reason === 'sealed') {
                        toast('导入失败：' + (r.surgery === 'surgery-phrase' ? '承诺句与定型时的那句不一致 —— 人格没有覆盖。' : (r.message || '定型状态下导入需要通过手术门。'))
                          + ' 本次记忆一个字节都没落库。重新选择文件时，选「取消」可只并入记忆；定型状态下两种选择都需要承诺句。');
                      } else if (r && r.reason === 'too-large') {
                        // B(2026-09-29,主人原话「文案改成人话,说明清楚发生啥了就行」):旧代码走的是最后那条
                        // 兜底 —— `JSON.stringify(r).slice(0,120)` 把回执原文(含 `"reason":"too-large"` 这种
                        // 机器话)直接糊到 toast 上,看得见字段、看不出"发生了什么、上限是多少、我该干什么"。
                        // 这条文案必须说清三件事,且三件事**各有出处、都不许猜**:
                        //   ① 整包太大、**不是包坏了** —— 判据是服务端回的 `reason === 'too-large'`:
                        //      它是**体量**闸门(readBody 的 4 MiB 上限),不是 JSON 解析失败/包结构坏;
                        //   ② 上限是多少 —— 判据是回执的 `limit`,用 fmtLimitMB 换算;**绝不写死**(见该函数注释);
                        //   ③ 怎么办 —— 换成**不含原文**的包重导:界面「⬇ 导出记忆包」走的 /export 默认
                        //      `includeRaw` 不为 1(`exportMemory()` 不带该参数)⇒ 那条路**本来就不含原文**、
                        //      体积小得多,是主人自己能走通的一条路;并如实说明"整包一次发不完"是**当前通道的
                        //      结构限制**(记忆包导入是整包一 POST,没有分批 —— 分批是 1.6 的活,不在这里顺手做)。
                        // ⚠️ 体量报的是**这份文件多大**(f.size,缩进过的 JSON),与 limit(压缩后的请求体口径)不同尺,
                        //    所以只说"这份包 ≈X / 整包超了上限"这个方向性事实,不假装两个数能直接相减。
                        var sizeHint = (f && f.size > 0) ? '(≈' + fmtBytes(f.size) + ')' : '';
                        toast('导入失败:这份包' + sizeHint + '整包超过了服务端单次上限 ' + fmtLimitMB(r.limit) + ' —— 不是包坏了。\n'
                          + '· 「导入记忆包」是把整份文件一次发出去,带对话原文的包很容易超过它(当前通道的结构限制:整包一次发不完)。\n'
                          + '· 怎么办:改用「⬇ 导出记忆包」重新导出一份不含原文的包(那个按钮默认就不含原文,体积小得多),再导入一次即可 —— 记忆/建议/队列都在,只是不含对话原文。',
                          12000, true);
                      } else {
                        // 其余失败:优先用服务端给的 `message`(它是一句中文),只有连 message 都没有时
                        // 才退回 JSON 摘要 —— 兜底可以有,但不许当主路(旧代码就是无条件 JSON)。
                        var whyImp = r && (r.message || r.error || r.reason);
                        toast('导入失败:' + (whyImp ? String(whyImp) : JSON.stringify(r || {}).slice(0, 120)));
                      }
                      if (st.tab === 'overview') renderOverview();
                    }).catch(function () {
                      // 拿不到回执 ⇒ **不猜**成确定结论(网关真不可达 / 体量大到连接被直接断开,浏览器这一侧
                      // 长得一模一样)⇒ 只说"无从判断" + 一条已知可能 + 一条主人能自己走的路。
                      toast('导入失败(网关不可达):没拿到回执,具体原因无从判断。\n'
                        + '已知的一种可能:这份包太大 —— 数据量大到超出服务端的排空余量时,连接会被直接断开,连说明情况的回执都送不出来。\n'
                        + '可以先改用「⬇ 导出记忆包」重导一份不含原文的小包,再试一次。', 12000, true);
                    });
                  }
                  if (!impSealed) { sendImport(importPayloadOf(bundle, applyPersona, '', { sealed: false })); return; }
                  // 定型后，无论是否覆盖人格，导入前都要过门。
                  lingAsk({
                    title: applyPersona ? '导入并覆盖人格' : '只并入记忆',
                    body: '导入会整体合并/替换本机记忆库，定型状态下需要承诺句；人格是否覆盖由你自己的选择决定。\n\n'
                      + '请亲手逐字敲出你的定型承诺句（输入框禁粘贴，可到「人格中心」查看原句）。',
                    placeholder: '手动敲出定型承诺句…',
                    minLen: 10, noPaste: true, okLabel: '带着承诺句导入',
                  }).then(function (v) {
                    var payload = importPayloadOf(bundle, applyPersona, v, { sealed: true });
                    if (!payload) {
                      toast('已取消：未发出导入请求，记忆与人格均未更改。');
                      return;
                    }
                    sendImport(payload);
                  });
                } catch (e) {
                  toast('文件不是有效的记忆包 JSON');
                }
              };
              reader.readAsText(f);
              fileInput.value = '';
            };
            bImp.onclick = function () { fileInput.click(); };
            var bPer = el('button', null, '✎ 人格中心');
            bPer.onclick = openPersonaEditor;
            var bFb = el('button', null, '建议中心');
            bFb.onclick = openFeedbackPanel;
            var bDeep = el('button', null, '深度摘要');
            bDeep.onclick = function () {
              bDeep.disabled = true;
              bDeep.textContent = '摘要中…';
              api('/deep/run', { method: 'POST', body: {} }).then(function (r) {
                bDeep.disabled = false;
                bDeep.textContent = '深度摘要';
                if (r && r.ok) {
                  var okN = (r.done || []).filter(function (d) { return d.ok; }).length;
                  toast('深摘要完成:' + okN + '/' + (r.done || []).length + ' 个会话' + (r.candidates > okN ? '(其余候选达标但未达输出或已在队列)' : ''));
                } else {
                  toast('深摘要不可用:' + ((r && r.reason) || '').slice(0, 120));
                }
              }).catch(function () { bDeep.disabled = false; bDeep.textContent = '深度摘要'; toast('调用失败(网关)'); });
            };
            acts.appendChild(bExp);
            acts.appendChild(bImp);
            acts.appendChild(bPer);
            acts.appendChild(bFb);
            acts.appendChild(bDeep);
            g.appendChild(fileInput);
            g.appendChild(acts);
            // 网页端历史库增量扫描(源:ds-search 生成的 deepseek_library.db)
            var scanZone = el('div', 'scan-zone');
            scanZone.style.cssText = 'margin-top:10px;padding:10px 12px;border:1px dashed var(--lg-border);border-radius:11px;';
            var scanHead = el('div', 'm-meta');
            scanHead.style.cssText = 'font-weight:700;opacity:.9;margin-bottom:6px;';
            scanHead.textContent = '网页端历史增量扫描(ds-search 库)';
            var pathWrap = el('div', null);
            pathWrap.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;';
            var pathInput = document.createElement('input');
            pathInput.type = 'text';
            pathInput.style.cssText = 'flex:1;min-width:220px;padding:6px 10px;border:1px solid var(--lg-input);border-radius:9px;background:transparent;color:var(--lg-text);font-size:13px;';
            var savedPath = '';
            try { savedPath = sessionStorage.getItem('dsh-ling-dsweb-db') || ''; } catch (e) {}
            pathInput.value = savedPath;
            pathInput.placeholder = '聊天记录库文件(.db)的完整路径,例如 …/deepseek_library.db';
            var bScan = el('button', null, '扫描并增量入库');
            bScan.type = 'button';
            var scanRes = el('div', 'm-meta', '');
            scanRes.style.cssText = 'width:100%;margin-top:6px;';
            bScan.onclick = function () {
              bScan.disabled = true;
              var old = bScan.textContent;
              bScan.textContent = '扫描中…';
              scanRes.textContent = '';
              try { sessionStorage.setItem('dsh-ling-dsweb-db', pathInput.value.trim()); } catch (e) {}
              api('/dsweb/scan', { method: 'POST', body: { db: pathInput.value.trim() } }).then(function (r) {
                bScan.disabled = false;
                bScan.textContent = old;
                if (r && r.ok) {
                  var msg = '源库 ' + r.seen + ' 条:新增 ' + r.added + ' · 元数据刷新 ' + r.refreshed + ' · 库内 dsweb 共 ' + r.total + ' 条';
                  scanRes.textContent = '✓ ' + msg;
                  toast('网页端历史扫描完成:' + msg);
                  if (st.tab === 'overview') renderOverview();
                } else {
                  scanRes.textContent = '✗ ' + ((r && r.message) || JSON.stringify(r || {}).slice(0, 160));
                }
              }).catch(function () {
                bScan.disabled = false;
                bScan.textContent = old;
                scanRes.textContent = '✗ 扫描失败(网关不可达)';
              });
            };
            pathWrap.appendChild(pathInput);
            pathWrap.appendChild(bScan);
            scanZone.appendChild(scanHead);
            scanZone.appendChild(pathWrap);
            scanZone.appendChild(scanRes);
            g.appendChild(scanZone);
            // 网页端历史「补摘要」:候选预览 + 双引擎 + 进度(CLI 之外的图形入口)
            // 纪律:引擎选择是**显式动作** —— 小助手探测失败只提示,不静默改用大模型(那等于替用户花钱)。
            var sumZone = el('div', 'scan-zone');
            sumZone.style.cssText = 'margin-top:10px;padding:10px 12px;border:1px dashed var(--lg-border);border-radius:11px;';
            var sumHead = el('div', 'm-meta');
            sumHead.style.cssText = 'font-weight:700;opacity:.9;margin-bottom:6px;';
            sumHead.textContent = '为历史会话补摘要(只补"没有摘要"的行)';
            var sumWrap = el('div', null);
            sumWrap.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;';
            var sumDb = document.createElement('input');
            sumDb.type = 'text';
            sumDb.style.cssText = 'flex:1;min-width:200px;padding:6px 10px;border:1px solid var(--lg-input);border-radius:9px;background:transparent;color:var(--lg-text);font-size:13px;';
            sumDb.value = savedPath;
            sumDb.placeholder = '同上:聊天记录库(.db)路径(可留空 = 用扫描那栏填的路径)';
            var sumEng = makeSel([
              { v: 'assistant', l: '本机小助手(零成本)' },
              { v: 'global', l: '当前全局大模型(会花额度)' },
            ], 'assistant', function () {});
            var bSumPrev = el('button', null, '预览候选');
            bSumPrev.type = 'button';
            var bSumRun = el('button', null, '开始补摘要');
            bSumRun.type = 'button';
            var sumRes = el('div', 'm-meta', '');
            sumRes.style.cssText = 'width:100%;margin-top:6px;white-space:pre-wrap;line-height:1.7;max-height:200px;overflow:auto;';
            var sumTimer = null;
            function sumDbPath() {
              var v = (sumDb.value || '').trim() || (pathInput.value || '').trim();
              try { if (v) sessionStorage.setItem('dsh-ling-dsweb-db', v); } catch (e) {}
              return v;
            }
            function sumStatus() {
              api('/dsweb/summary/status').then(function (r) {
                if (!r || !r.ok) return;
                if (r.running) {
                  sumRes.textContent = '补摘要中… ' + r.finished + '/' + r.total +
                    (r.current ? '(' + r.current + ')' : '') + ' · 成功 ' + r.okCount + ' · 失败 ' + r.failCount;
                  bSumRun.disabled = true;
                  if (!sumTimer) sumTimer = setInterval(sumStatus, 2000);
                  return;
                }
                if (sumTimer) { clearInterval(sumTimer); sumTimer = null; }
                bSumRun.disabled = false;
                if (r.total) {
                  sumRes.textContent = '✓ 补摘要完成:成功 ' + r.okCount + ' · 失败 ' + r.failCount +
                    ' · 共 ' + r.total + (r.lastError ? ' · 最后错误:' + r.lastError : '') +
                    '\n(长会话会在下次空闲时自动追平这批新摘要)';
                }
              }).catch(function () {});
            }
            bSumPrev.onclick = function () {
              var db = sumDbPath();
              if (!db) { sumRes.textContent = '✗ 还没填聊天记录库路径 —— 可在本卡片填写,或先在上方「网页端历史增量扫描」栏填一次(那栏的路径会被复用)'; return; }
              bSumPrev.disabled = true;
              sumRes.textContent = '读取候选…';
              api('/dsweb/summary/preview?db=' + encodeURIComponent(db) + '&limit=15').then(function (r) {
                bSumPrev.disabled = false;
                if (!r || !r.ok) { sumRes.textContent = '✗ ' + ((r && r.message) || '读取失败'); return; }
                var lines = ['候选 ' + r.total + ' 条(轮次 ≥' + r.minTurns + ')· 小助手:' +
                  (r.assistant && r.assistant.ok ? '在线(' + (r.assistant.models || []).join('/') + ')' : '未探测到(' + ((r.assistant && r.assistant.reason) || '?') + ')')];
                (r.items || []).forEach(function (it) {
                  lines.push('  · ' + String(it.title || it.conv_id).slice(0, 34) + ' · ' + it.n_user + ' 轮' + (it.hit_count ? ' · 命中 ' + it.hit_count : ''));
                });
                if (r.total > (r.items || []).length) lines.push('  … 仅列前 ' + (r.items || []).length + ' 条');
                sumRes.textContent = lines.join('\n');
              }).catch(function () { bSumPrev.disabled = false; sumRes.textContent = '✗ 读取失败(网关)'; });
            };
            bSumRun.onclick = function () {
              var db = sumDbPath();
              if (!db) { sumRes.textContent = '✗ 还没填聊天记录库路径 —— 可在本卡片填写,或先在上方「网页端历史增量扫描」栏填一次(那栏的路径会被复用)'; return; }
              bSumRun.disabled = true;
              sumRes.textContent = '启动…';
              api('/dsweb/summary/run', { method: 'POST', body: { db: db, engine: sumEng.value } }).then(function (r) {
                if (!r || !r.ok) {
                  bSumRun.disabled = false;
                  sumRes.textContent = '✗ ' + ((r && r.message) || '启动失败');
                  return;
                }
                if (r.busy) { sumRes.textContent = '已有一轮在跑,附上进度…'; }
                sumStatus();
                if (!sumTimer) sumTimer = setInterval(sumStatus, 2000);
              }).catch(function () { bSumRun.disabled = false; sumRes.textContent = '✗ 启动失败(网关)'; });
            };
            sumWrap.appendChild(sumDb);
            sumWrap.appendChild(sumEng.node);
            sumWrap.appendChild(bSumPrev);
            sumWrap.appendChild(bSumRun);
            sumZone.appendChild(sumHead);
            sumZone.appendChild(sumWrap);
            sumZone.appendChild(sumRes);
            g.appendChild(sumZone);
            sumStatus();

            // ---- 后台行为(2026-10-16):自动深摘 / 启动探活 / 反馈回路的总闸 ----
            // 为什么单开这张卡片:这三件事**默认全开着**,而此前既没文档也没开关 ——
            // 自动深摘只认插件配置里的旧键(deepSummaryAuto / deepIntervalMin / deepMaxPerRun),
            // 探活延时干脆是硬编码的 12000ms;主人想看或想关,只能去手改 settings.json。
            // 两条纪律写进这张卡片:
            //   · 每个值都标"是谁定的"(后端 resolveAuto 的 source:你设的 / 插件配置 / 默认)——
            //     看不出处,就没法判断"我改了到底有没有用";
            //   · 生效时机**如实说**:探活延时与反馈回路是启动期读的(要重启宿主),间隔与每轮上限
            //     对已挂上的定时器不回溯 —— 写"立即生效"是谎话,比不写更坏。
            function autoZone(r) {
              var zone = el('div', 'scan-zone');
              zone.style.cssText = 'margin-top:10px;padding:10px 12px;border:1px dashed var(--lg-border);border-radius:11px;';
              var head = el('div', 'm-meta', '⚙ 后台行为(下面几项默认都开着)');
              head.style.cssText = 'font-weight:700;opacity:.9;margin-bottom:4px;';
              zone.appendChild(head);
              var eff = (r && r.effective) ? r.effective : null;
              var res = el('div', 'm-meta', '');
              res.style.cssText = 'margin-top:8px;line-height:1.7;white-space:pre-wrap;';
              if (!eff) {
                // 读不到就说读不到:这里**不显示**任何"看起来像默认值"的数字 —— 把猜的当生效值
                // 比空着更坏(主人会以为屏幕上那个 30 分钟就是后台真在跑的间隔)。
                var miss = el('div', 'hint', '读不到当前的生效值(宿主可能是旧版本,或本次没连上网关)—— '
                  + '重启宿主后回到本页重看。');
                miss.style.cssText = 'margin:6px 0 0;line-height:1.7;color:#d9a441;';
                zone.appendChild(miss);
                return zone;
              }
              var SRC = { settings: '你设的', config: '插件配置', default: '默认' };
              var srcMap = eff.source || {};
              function srcLabel(k) { return SRC[srcMap[k]] || '默认'; }
              /** 一行控件 + 一行 hint。返回节点引用:保存成功后要就地改来源标签。 */
              function row(label, ctrl, hintText, key) {
                var box = el('div', null);
                box.style.cssText = 'margin-top:9px;';
                var line = el('div', 'btnrow');
                line.style.cssText = 'justify-content:flex-start;gap:8px;align-items:center;margin-top:0;';
                var lab = el('span', 'm-meta', label);
                lab.style.cssText = 'min-width:126px;font-weight:600;';
                line.appendChild(lab);
                line.appendChild(ctrl);
                var src = el('span', 'm-meta', '(' + srcLabel(key) + ')');
                src.style.cssText = 'opacity:.7;font-size:12px;';
                line.appendChild(src);
                var hint = el('div', 'hint', hintText);
                hint.style.cssText = 'margin:3px 0 0 0;line-height:1.65;opacity:.8;';
                box.appendChild(line);
                box.appendChild(hint);
                return { box: box, src: src };
              }
              /** 数字输入 + 保存按钮同排(不引新类,走既有 .btnrow 的左对齐写法)。 */
              function pair(input, btn) {
                var d = el('div', null);
                d.style.cssText = 'display:flex;gap:8px;align-items:center;';
                d.appendChild(input);
                d.appendChild(btn);
                return d;
              }
              function numInput(val, min, max) {
                var n = document.createElement('input');
                n.type = 'number';
                n.min = String(min); n.max = String(max); n.step = '1';
                n.value = String(val);
                n.style.cssText = 'width:112px;padding:5px 9px;border:1px solid var(--lg-input);border-radius:9px;background:transparent;color:var(--lg-text);font-size:13px;';
                return n;
              }
              var cbDeep = document.createElement('input');
              cbDeep.type = 'checkbox';
              cbDeep.checked = eff.deepSummary === true;
              var cbFb = document.createElement('input');
              cbFb.type = 'checkbox';
              cbFb.checked = eff.feedbackAuto === true;
              var inInt = numInput(eff.deepIntervalMin, 10, 1440);
              var inMax = numInput(eff.deepMaxPerRun, 1, 20);
              var inProbe = numInput(eff.bootProbeDelayMs, 0, 600000);
              var bInt = el('button', null, '保存'); bInt.type = 'button';
              var bMax = el('button', null, '保存'); bMax.type = 'button';
              var bProbe = el('button', null, '保存'); bProbe.type = 'button';
              var rows = {
                deepSummary: row('自动深摘', cbDeep,
                  '默认开着:宿主启动探活通过后,按下面「间隔」的节奏自动挑达标的会话深摘(每次真花模型额度)。'
                  + '关掉后只有你点「深摘 / 深度摘要」时才调用模型;已经深摘过的会话不受影响,只是不再自动跑新的。',
                  'deepSummary'),
                deepIntervalMin: row('间隔(分钟)', pair(inInt, bInt), '默认 30 分钟;可填 ≥10(上限 1440 = 一天)。'
                  + '改动对已经挂上的定时器不回溯 —— 重启宿主后才按新间隔走。', 'deepIntervalMin'),
                deepMaxPerRun: row('每轮上限', pair(inMax, bMax), '默认 2:一轮最多深摘几个会话。'
                  + '调大 = 一轮多摘几个(每个都要真花模型额度);调小 = 更省、追平更慢。同样重启后按新值走。', 'deepMaxPerRun'),
                bootProbeDelayMs: row('启动探活(ms)', pair(inProbe, bProbe),
                  '默认 12000ms(12 秒):宿主启动后先等这么久,再做一次 LLM 探活,探通了才挂自动深摘。'
                  + '0 = 立即(刚启动时模型可能还没就绪,探活更容易失败)。这一项是启动时读的 ⇒ 下次重启才生效。',
                  'bootProbeDelayMs'),
                feedbackAuto: row('反馈回路', cbFb,
                  '默认开着:宿主收到反馈事件就当场处理,不去轮询文件。关掉后反馈本身照样被平台记下来,'
                  + '只是器灵不再自动把它们变成建议(你仍可在「建议中心」手动处理)。这一项也是启动时读的 ⇒ 下次重启才生效。',
                  'feedbackAuto'),
              };
              /** 把一份 effective 铺回控件与来源标签(保存成功后用;保存失败时用它回滚视觉状态)。 */
              function paint(e) {
                cbDeep.checked = e.deepSummary === true;
                cbFb.checked = e.feedbackAuto === true;
                inInt.value = String(e.deepIntervalMin);
                inMax.value = String(e.deepMaxPerRun);
                inProbe.value = String(e.bootProbeDelayMs);
                srcMap = e.source || srcMap;
                for (var k in rows) rows[k].src.textContent = '(' + srcLabel(k) + ')';
              }
              function save(patch, what) {
                res.textContent = '保存中…';
                api('/auto', { method: 'POST', body: { patch: patch } }).then(function (rr) {
                  // ★迟到回画守卫:保存期间切走标签(或本标签又重画过一次)⇒ 这枚节点已经不是屏幕上的
                  //   那张卡片,一个字都不许再写(写进去主人也看不见,还会把新卡片的状态搅乱)。
                  if (gen !== drawGen || st.tab !== 'overview') return;
                  if (!rr || !rr.ok) {
                    paint(eff);   // 没能落盘 ⇒ 视觉状态退回"存着的那个值",不假装已改
                    res.textContent = '✗ ' + ((rr && (rr.message || rr.error)) || '保存失败');
                    return;
                  }
                  var e2 = rr.effective || {};
                  paint(e2);
                  var parts = ['自动深摘 ' + (e2.deepSummary ? '开' : '关'),
                    '间隔 ' + e2.deepIntervalMin + ' 分钟', '每轮 ' + e2.deepMaxPerRun + ' 个',
                    '探活延时 ' + e2.bootProbeDelayMs + 'ms', '反馈回路 ' + (e2.feedbackAuto ? '开' : '关')];
                  var extra = [];
                  if ((rr.clamped || []).length) extra.push('填的值被夹到允许范围内:' + rr.clamped.join(' / '));
                  if ((rr.dropped || []).length) extra.push('忽略了不认识的字段:' + rr.dropped.join(' / '));
                  res.textContent = '✓ 已保存(' + what + ')· 现在:' + parts.join(' · ')
                    + (extra.length ? '\n(' + extra.join(';') + ')' : '');
                  toast('后台行为已保存(' + what + ')。\n'
                    + '· 现在:' + parts.join(' · ') + '\n'
                    + '· 探活延时与反馈回路是宿主启动时读的 ⇒ 下次重启后生效;\n'
                    + '· 间隔与每轮上限对已经挂上的定时器不回溯 ⇒ 同样是重启后按新值走(已存下的记忆不受影响)。',
                    9000, true);
                }).catch(function () {
                  if (gen !== drawGen || st.tab !== 'overview') return;
                  paint(eff);
                  res.textContent = '✗ 保存失败(网关不可达)';
                });
              }
              cbDeep.onchange = function () {
                save({ deepSummary: cbDeep.checked }, cbDeep.checked ? '打开自动深摘' : '关掉自动深摘');
              };
              cbFb.onchange = function () {
                save({ feedbackAuto: cbFb.checked }, cbFb.checked ? '打开反馈回路' : '关掉反馈回路');
              };
              // 三个数字行各自的保存按钮:非数字在前端就拦下(后端对类型不符是**丢弃**并回报 ——
              // 让主人当场看见"填的不是数字",比让它静默消失更清楚)。
              function numSave(input, key, what, hint) {
                return function () {
                  var v = Number(input.value);
                  if (String(input.value).trim() === '' || !isFinite(v)) {
                    res.textContent = '✗ ' + hint;
                    return;
                  }
                  var p = {}; p[key] = v;
                  save(p, what);
                };
              }
              bInt.onclick = numSave(inInt, 'deepIntervalMin', '间隔', '「间隔」请填一个数字(分钟,≥10)');
              bMax.onclick = numSave(inMax, 'deepMaxPerRun', '每轮上限', '「每轮上限」请填一个数字(≥1)');
              bProbe.onclick = numSave(inProbe, 'bootProbeDelayMs', '启动探活延时', '「启动探活」请填一个毫秒数(≥0)');
              zone.appendChild(rows.deepSummary.box);
              zone.appendChild(rows.deepIntervalMin.box);
              zone.appendChild(rows.deepMaxPerRun.box);
              zone.appendChild(rows.bootProbeDelayMs.box);
              // 只读一行:未设置时的兜底(你没设过、且读不到你当前模型选择时才会用到,插件不改你的模型选择)。
              // rc.4 / M22-7 文案对齐 ALIGN-v2 §B.6-4:只说「未设置时的兜底」——
              // 旧文案把兜底写成"唯一那个",下面两键又说"可配置、可清除、空了跟随平台",
              // 两句并排像是互相矛盾(验收:页面上不许这两种相反说法并存)。
              var note = el('div', 'hint', '后台模型未设置时的兜底 deepseek-official/deepseek-v4-flash(只在你没设过、且读不到当前模型选择时使用)。');
              note.style.cssText = 'margin:9px 0 0;line-height:1.65;opacity:.8;';
              zone.appendChild(note);
              zone.appendChild(rows.feedbackAuto.box);
              // ── 后台模型两键(rc.4 · ALIGN-v2 §B-6 / B.7-10;M22-6)────────────────────────────
              // 落点:本卡片「反馈回路」行之后、状态行 `res` 之前(RUNBOOK M22-6 的插入点)。
              // 四条纪律写死在这里,后面改文案别松:
              //  ① 值只认服务端:`GET /model/background` 回执里的 `configured`(settings 里主人真的写过的
              //     两键,trim 后非空才算——契约见 m22-0/contract.md §2.1)。读不到 ⇒ 两个框留空 + 状态行
              //     如实说"读不到",**不填猜测值**(不拿 `effective` 反推"你设过什么")。
              //  ② 两键要一起填:只填一个 ⇒ 前端当场拦下,**一个请求都不发**(B.7-10)。后端对单键的口径是
              //     "整对忽略、回落平台",但让主人当场看见"两键要一起填"比让它静默回落更清楚。
              //     两键都空 = 清除该对 = 跟随平台当前选择(后端把空串当清除)。
              //  ③ 回执只写本卡自己的状态行 `mbRes`:不塞进上面 `/auto` 的 `parts` 五项(自动深摘/间隔/
              //     每轮/探活延时/反馈回路,评审 §7-3 明令不许混),也不改写 `res`。
              //  ④ 来源标签用本卡自己的 `MB_SRC`:`/model/background` 的 `source` 是**字符串**、值域
              //     settings|platform|fallback;老 `srcMap` 是 auto 各键的**对象**(settings|config|default),
              //     复用它会把"平台当前选择"和"兜底"都显示成"默认"(ALIGN-v2 §B.6-3)。
              var MB_SRC = { settings: '你设的', platform: '平台当前选择', fallback: '兜底' };
              var inBgProv = document.createElement('input');
              inBgProv.type = 'text';
              inBgProv.value = '';
              inBgProv.placeholder = 'provider,例如 deepseek-official(留空 = 跟随平台当前选择)';
              inBgProv.setAttribute('aria-label', '后台模型的 provider');
              // 缺值不猜(M22b MF-5):读到服务端 `configured` 之前两格**不可编辑**,与滑块卡同一口径
              // ("控件禁用",不只是"保存禁用");GET 成功才放开,读不到 / 失败一律再禁回去。
              inBgProv.disabled = true;
              inBgProv.style.cssText = 'flex:1;min-width:170px;padding:6px 10px;border:1px solid var(--lg-input);border-radius:9px;background:transparent;color:var(--lg-text);font-size:13px;';
              var inBgModel = document.createElement('input');
              inBgModel.type = 'text';
              inBgModel.value = '';
              inBgModel.placeholder = 'model,例如 deepseek-v4-flash(留空 = 跟随平台当前选择)';
              inBgModel.setAttribute('aria-label', '后台模型的 model');
              inBgModel.disabled = true;   // 同上(M22b MF-5):读到值之前不许编辑
              inBgModel.style.cssText = 'flex:1;min-width:170px;padding:6px 10px;border:1px solid var(--lg-input);border-radius:9px;background:transparent;color:var(--lg-text);font-size:13px;';
              var bBgSave = el('button', null, '保存');
              bBgSave.type = 'button';
              bBgSave.disabled = true;   // 读到当前设置之前不许假装能保存
              var mbRes = el('div', 'm-meta', '');
              mbRes.style.cssText = 'margin-top:8px;line-height:1.7;white-space:pre-wrap;';
              mbRes.setAttribute('aria-live', 'polite');
              mbRes.setAttribute('role', 'status');
              var bgBox = el('div', null);
              bgBox.style.cssText = 'margin-top:9px;';
              var bgLine = el('div', 'btnrow');
              bgLine.style.cssText = 'justify-content:flex-start;gap:8px;align-items:center;margin-top:0;flex-wrap:wrap;';
              var bgLab = el('span', 'm-meta', '后台模型');
              bgLab.style.cssText = 'min-width:126px;font-weight:600;';
              var bgPair = el('div', null);
              bgPair.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;';
              bgPair.appendChild(inBgProv);
              bgPair.appendChild(inBgModel);
              bgPair.appendChild(bBgSave);
              bgLine.appendChild(bgLab);
              bgLine.appendChild(bgPair);
              var mbSrc = el('span', 'm-meta', '');
              mbSrc.style.cssText = 'opacity:.7;font-size:12px;';
              bgLine.appendChild(mbSrc);
              var bgHint = el('div', 'hint', '两键要一起填:只填一个键时不发请求、当场报错;两个都留空 = 清除,'
                + '回到「跟随平台当前选择」。这两个键只管走平台的后台调用(自动深摘等);本机小助手用的 '
                + 'persona.assistant.model 是另一套坐标,互不回退、互不覆盖。');
              bgHint.style.cssText = 'margin:3px 0 0 0;line-height:1.65;opacity:.8;';
              bgBox.appendChild(bgLine);
              bgBox.appendChild(bgHint);
              var bgSaving = false;
              var bgLoaded = false;   // 读到过服务端回执才允许保存(读不到就不许覆盖)
              function bgSrcText(src) { return MB_SRC[src] || ''; }
              function bgSay(t) { mbRes.textContent = t; }
              /** `effective` 的展示文本:两键都非空才算"有生效值",否则空串(由调用方说"读不到")。 */
              function bgEffText(eff) {
                if (!eff || typeof eff !== 'object') return '';
                if (typeof eff.provider !== 'string' || typeof eff.model !== 'string') return '';
                if (!eff.provider || !eff.model) return '';
                return eff.provider + '/' + eff.model;
              }
              /** 用一份回执铺回两框 + 来源标签。框里只放 `configured`(你写过的),不拿 effective 反推。 */
              function bgPaint(r) {
                var cfg = (r && r.configured && typeof r.configured === 'object') ? r.configured : {};
                inBgProv.value = (typeof cfg.provider === 'string') ? cfg.provider : '';
                inBgModel.value = (typeof cfg.model === 'string') ? cfg.model : '';
                var lab = bgSrcText((r && typeof r.source === 'string') ? r.source : '');
                mbSrc.textContent = lab ? '(' + lab + ')' : '(来源读不到)';
              }
              bBgSave.onclick = function () {
                if (bgSaving) return;
                var p = String(inBgProv.value || '').trim();
                var m = String(inBgModel.value || '').trim();
                // 只填一键 ⇒ 先拦下:**一个请求都不发**(B.7-10)。判据用 trim 后的空/非空,
                // 因为后端对"全空白串"是丢弃、对单键是"整对忽略"——两种都别悄悄发出去。
                if ((p === '') !== (m === '')) {
                  bgSay('✗ 两键要一起填:' + (p === '' ? 'provider' : 'model') + ' 这一格是空的,'
                    + '只填一个键时不发请求。要么两键都填(用你指定的后台模型),要么两个都留空(跟随平台当前选择)。');
                  return;
                }
                if (!bgLoaded) {
                  bgSay('还没读到当前的后台模型设置 ⇒ 先不动盘;重启宿主后回到本页重读一次。');
                  return;
                }
                bgSaving = true;
                bBgSave.disabled = true;
                bgSay('正在保存…');
                api('/model/background', { method: 'POST', body: { provider: p, model: m } }).then(function (r) {
                  if (gen !== drawGen || st.tab !== 'overview') return;
                  bgSaving = false;
                  bBgSave.disabled = false;
                  if (!r || r.ok !== true) {
                    // 失败不改框、也不假装已保存:如实说宿主怎么回的(本机判据 / 键被拒 / 类型不符)。
                    var why = (r && (r.message || r.reason || r.error)) || '这次没拿到宿主的确认';
                    var dropped2 = (r && (r.dropped || []).length) ? '(被丢掉的键:' + r.dropped.join(' / ') + ')' : '';
                    bgSay('✗ 保存失败:' + why + dropped2 + ' —— 盘上没改。');
                    return;
                  }
                  bgPaint(r);   // 回执里的 configured = 宿主 trim 后真正落盘的值(不是我们填的那份)
                  var extra = (r.dropped || []).length ? '\n(忽略了不认识的字段:' + r.dropped.join(' / ') + ')' : '';
                  bgSay('✓ 已保存后台模型 · 生效:' + (bgEffText(r.effective) || '读不到')
                    + ' · 来源:' + (bgSrcText(typeof r.source === 'string' ? r.source : '') || '读不到')
                    + (p === '' && m === '' ? '(两键已清除 = 跟随平台当前选择)' : '')
                    + ' · 下一次后台调用生效。' + extra);
                }).catch(function () {
                  if (gen !== drawGen || st.tab !== 'overview') return;
                  bgSaving = false;
                  bBgSave.disabled = false;
                  bgSay('✗ 保存失败(网关不可达)—— 盘上没改。');
                });
              };
              // 初始值:另取一路 `GET /model/background`(autoZone 的入参 `r` 是 `/auto` 的回执,
              // 里面没有后台模型字段)。读不到就不许保存、也不显示猜测值。
              api('/model/background').then(function (r) {
                if (gen !== drawGen || st.tab !== 'overview') return;
                if (!r || r.ok !== true || !r.configured || typeof r.configured !== 'object') {
                  bgLoaded = false;
                  bBgSave.disabled = true;
                  inBgProv.disabled = true;   // M22b MF-5:读不到 ⇒ 控件禁用(不留下可编辑的空框)
                  inBgModel.disabled = true;
                  mbSrc.textContent = '(读不到)';
                  bgSay('读不到当前的后台模型设置(这次没拿到宿主回执)—— 两格保持空着,不显示猜测值;'
                    + '重启宿主后回到本页重看。');
                  return;
                }
                bgLoaded = true;
                bgPaint(r);
                bBgSave.disabled = false;
                inBgProv.disabled = false;   // M22b MF-5:读到了 ⇒ 两格恢复可编辑
                inBgModel.disabled = false;
                var srcLab = bgSrcText(typeof r.source === 'string' ? r.source : '');
                var both = (inBgProv.value !== '' && inBgModel.value !== '');
                bgSay('当前生效:' + (bgEffText(r.effective) || '读不到')
                  + (srcLab ? ' · 来源:' + srcLab : '') + '。'
                  + (both ? '' : '两键为空 = 跟随平台当前选择。'));
              }).catch(function () {
                if (gen !== drawGen || st.tab !== 'overview') return;
                bgLoaded = false;
                bBgSave.disabled = true;
                inBgProv.disabled = true;   // M22b MF-5:请求失败 ⇒ 控件禁用
                inBgModel.disabled = true;
                mbSrc.textContent = '(读不到)';
                bgSay('读不到当前的后台模型设置(请求失败)—— 两格保持空着,不显示猜测值。');
              });
              zone.appendChild(bgBox);
              zone.appendChild(mbRes);
              zone.appendChild(res);
              return zone;
            }
            g.appendChild(autoZone(meta.auto));
            // 2026-12-02:整块包进一个 m-row 卡片。此前说明文字是 `g` 的**裸子元素** ——
            //   而 `m-meta` 的间距只写在 `.m-row .m-meta` 这个后代选择器里(margin:4px 0 8px),
            //   不在卡片内就零间距,于是三段说明挤在一起、几乎贴着标题行。
            //   勾选行本身改用既有的 `.ling-check`(inline-flex + gap),与"器灵在场"那个勾同一视觉规格。
            var maskRow = el('div', 'm-row');
            var maskLabel = el('label', 'ling-check');
            var maskBox = document.createElement('input');
            maskBox.type = 'checkbox';
            maskBox.setAttribute('role', 'switch');
            maskBox.disabled = true;
            maskLabel.appendChild(maskBox);
            maskLabel.appendChild(el('span', null, '按模式紧缩工具面'));
            maskRow.appendChild(maskLabel);
            maskRow.appendChild(el('div', 'm-meta', '工作模式不注入记忆整理类工具（改树 / 遗忘 / 回灌 / 习惯提议）；生活模式全部注入。只影响器灵自己的工具，不影响宿主工具。'));
            maskRow.appendChild(el('div', 'm-meta', '已打开的会话在下一个新会话生效。'));
            var maskStatus = el('div', 'm-meta', '正在读取工具面设置…');
            maskStatus.setAttribute('role', 'status');
            maskRow.appendChild(maskStatus);
            g.appendChild(maskRow);
            api('/toolmask').then(function (r) {
              if (!r || !r.ok) throw new Error();
              maskBox.checked = r.maskByMode !== false;
              maskBox.disabled = false;
              maskStatus.textContent = '';
            }).catch(function () { maskStatus.textContent = '未能读取工具面设置，请刷新后重试。'; });
            maskBox.onchange = function () {
              var requested = maskBox.checked;
              maskBox.disabled = true;
              api('/toolmask', { method: 'POST', body: { maskByMode: requested } }).then(function (r) {
                if (!r || !r.ok || r.maskByMode !== requested) throw new Error();
                maskBox.disabled = false;
                maskStatus.textContent = '已保存。';
              }).catch(function () {
                maskBox.checked = !requested;
                maskStatus.textContent = '未能确认保存结果，请刷新后重试。';
              });
            };
            body.appendChild(g);
          });
        }

        // D8(2026-09-17):先取各来源条数,筛选栏直接显示「历史网页端 (1523)」——
        // 否则 95% 的库(dsweb 1523/1599)在默认视图里沉底,主人无从知道库里到底有什么。
        function renderBrowse() {
          // 本次绘制的代次(见文件内「迟到回画守卫」注)。
          var gen = ++drawGen;
          body.textContent = '';
          body.appendChild(el('div', 'm-empty', '加载中…'));
          api('/memories/sources').then(function (sc) {
            // ★迟到回画守卫:两路(.then/.catch)**都要** —— 失败路径同样会清 body 重画,
            //   只守成功那一路的话,"请求在飞时切走、回来时失败"照样把第五面板顶掉。
            if (gen !== drawGen || st.tab !== 'browse') return;
            body.textContent = '';
            renderBrowseInner(sc && sc.ok ? sc : null);
          }).catch(function () {
            if (gen !== drawGen || st.tab !== 'browse') return;
            body.textContent = '';
            renderBrowseInner(null);
          });
        }

        function renderBrowseInner(counts) {
          var tools = el('div', 'm-tools');
          function selChange(apply) {
            return function (v) { apply(v); run(); };
          }
          function cnt(v, base) {
            if (!counts) return base;
            var n = v ? (counts.bySource || {})[v] : counts.total;
            return n == null ? base : base + ' (' + n + ')';
          }
          var sSource = makeSel([
            { v: '', l: cnt('', '全部来源') }, { v: 'dsweb', l: cnt('dsweb', '历史网页端') },
            { v: 'dsh', l: cnt('dsh', 'DSH 会话') }, { v: 'import', l: cnt('import', '文件导入') },
            { v: 'vein', l: cnt('vein', '主脉提炼') },
          ], st.source, selChange(function (v) { st.source = v; st.offset = 0; }));
          // D9-a 记忆分枝:枝下拉。主干常驻首位,其余枝按记忆数排。
          var branchList = counts && counts.branch && counts.branch.list ? counts.branch.list : [];
          var branchOpts = [{ v: '', l: counts && counts.branch ? '全部枝 (' + (counts.branch.total || 0) + ')' : '全部枝' }];
          for (var bi = 0; bi < branchList.length; bi++) {
            var bb = branchList[bi];
            branchOpts.push({ v: bb.id, l: (bb.name || bb.id) + ' (' + (bb.memories || 0) + ')' });
          }
          var sBranch = makeSel(branchOpts, st.branch, selChange(function (v) { st.branch = v; st.offset = 0; }));
          var sCat = makeSel([
            { v: '', l: '全部分类' }, { v: 'knowledge', l: '知识' }, { v: 'daily', l: '日常' }, { v: 'feeling', l: '生活' },
          ], st.category, selChange(function (v) { st.category = v; st.offset = 0; }));
          var sSort = makeSel([
            { v: 'updated', l: '最近活跃' }, { v: 'heat', l: '热度' }, { v: 'created', l: '创建时间' },
          ], st.sort, selChange(function (v) { st.sort = v; st.offset = 0; }));
          var search = document.createElement('input');
          search.type = 'search';
          search.placeholder = '搜索标题/摘要/关键词…';
          search.value = st.q;
          var reload = el('button', null, '查询');
          var totalLbl = el('span', null, '');
          totalLbl.style.cssText = 'opacity:.6;font-size:12px;';
          tools.appendChild(sSource.node);
          tools.appendChild(sBranch.node);
          tools.appendChild(sCat.node);
          tools.appendChild(sSort.node);
          tools.appendChild(search);
          tools.appendChild(reload);
          tools.appendChild(totalLbl);
          body.appendChild(tools);

          var list = el('div', null);
          body.appendChild(list);
          var sentinel = el('div', 'm-empty', '');
          sentinel.style.cssText = 'padding:10px;text-align:center;opacity:.55;font-size:12.5px;';
          body.appendChild(sentinel);

          var qTimer = null;
          var busy = false;
          function run() {
            if (qTimer) clearTimeout(qTimer);
            qTimer = setTimeout(function () { load(true); }, 320);
          }
          reload.onclick = function () { load(true); };
          search.oninput = function () { st.q = search.value; run(); };
          search.onkeydown = function (e) { if (e.key === 'Enter') load(true); };

          function qsParts() {
            return (st.source ? '&source=' + st.source : '') +
              (st.branch ? '&branch=' + encodeURIComponent(st.branch) : '') +
              (st.category ? '&category=' + st.category : '') +
              '&sort=' + st.sort +
              (st.q ? '&q=' + encodeURIComponent(st.q) : '');
          }

          // reset=true 从首页重载;否则按已显示条数续页(继续下滑加载更早)
          function load(reset) {
            if (busy) return;
            busy = true;
            if (reset) {
              st.items = [];
              st.offset = 0;
              list.textContent = '';
              sentinel.textContent = '加载中…';
            } else {
              sentinel.textContent = '加载更早的记忆…';
            }
            api('/memories?limit=80&offset=' + st.offset + qsParts()).then(function (r) {
              busy = false;
              if (!r || !r.ok) {
                sentinel.textContent = '加载失败 — 点击重试';
                sentinel.onclick = function () { sentinel.onclick = null; load(reset); };
                return;
              }
              sentinel.onclick = null;
              var got = r.items || [];
              st.total = r.total || 0;
              if (!got.length && !st.items.length) {
                totalLbl.textContent = '共 0 条';
                sentinel.textContent = '';
                list.appendChild(el('div', 'm-empty', '没有匹配的记忆。'));
                return;
              }
              got.forEach(function (it) { list.appendChild(rowEl(it)); });
              st.items = st.items.concat(got);
              st.offset = st.items.length;
              totalLbl.textContent = '共 ' + st.total + ' 条 · 已显示 ' + st.items.length;
              sentinel.textContent = st.items.length >= st.total && st.total > 0 ? '— 已到最早 —' : '';
            }).catch(function () {
              busy = false;
              sentinel.textContent = '加载失败(网关不可达)';
            });
          }
          // 滚动容器是 mc-body(即本函数里的 body):接近底部自动续页
          function onBrowseScroll() {
            if (busy) return;
            var c = body;
            if (!c.scrollHeight || st.total <= st.items.length) return;
            if (c.scrollTop + c.clientHeight >= c.scrollHeight - 170) load(false);
          }
          if (body.__lingScroll) body.removeEventListener('scroll', body.__lingScroll);
          body.__lingScroll = onBrowseScroll;
          body.addEventListener('scroll', body.__lingScroll);

          // D2:这把锁锁住的是**自动重写**,不是主人 —— 悬浮说明避免新用户误以为"锁住了用户"。
          // 2026-09-17 用户定稿(标题层的总基调):
          //   ① 三条定名路径(主人手改 / 模型自动 / 来历未记录)**不制造等级感** ——
          //      看到的是同一个「已定名」,分类只藏在水下(仅服务于悬浮说明);
          //   ② 不用「暂定」二字:人对一段记忆的概括本就是暂定的(会随阅历改变),
          //      但界面要让人确认"它已经落了笔",故取「已定名」;
          //   ③ 用词不得写死"小助手" —— 起名可能走本机小助手、也可能回落当前全局大模型,
          //      没配小助手/多模型的环境里写死就是错话。
          // 更远的基调:标题层是器灵的"修枝剪叶"式自我复盘,器灵与主人同级;
          // 远期或可全交器灵,现阶段因经验与长程记忆规模仍保留人审(人审是安全阀,不是权限)。
          var LOCK_TIP = {
            user: '你起的名字。已定名,自动重写不会再覆盖;点击「改名」换成新的。',
            ai: '自动起的名字。已定名,自动重写不会再覆盖;点击「改名」换成你自己的。',
            legacy: '已定名(来历未记录),自动重写不会再覆盖;点击「改名」换成你自己的。',
          };
          function rowEl(it) {
            var card = el('div', 'm-row');
            var titleLine = el('div', 'm-title', it.title || '(无标题)');
            if (it.importance >= 1) titleLine.appendChild(el('span', 'm-chip', '📌置顶（概述）'));
            if (it.title_locked) {
              var who = it.title_by === 'ai' ? 'ai' : it.title_by === 'user' ? 'user' : 'legacy';
              // 三条路径同一个标记:定名者只在水下的悬浮说明里出现(见上面的总基调)
              var lockChip = el('span', 'm-chip', '🔒 已定名');
              lockChip.title = LOCK_TIP[who];
              lockChip.style.cursor = 'help';
              titleLine.appendChild(lockChip);
            }
            // 修 A:历史遗留的数字时间戳(如 "1789006881011.0")不能直接 slice,先归一
            var rawDate = String(it.updated_at || it.started_at || '');
            var date = /^\d+(?:\.\d+)?$/.test(rawDate)
              ? new Date(Number(rawDate)).toISOString().slice(0, 10)
              : rawDate.slice(0, 10);
            var metaTxt = (date ? date + ' · ' : '') +
              (it.category === 'knowledge' ? '知识' : it.category === 'feeling' ? '生活' : '日常') +
              ' · ' + (it.source === 'dsh' ? 'DSH 会话' : it.source === 'import' ? '文件导入' : '历史会话') +
              ' · 命中 ' + (it.hit_count || 0) + (it.origin ? ' · ' + it.origin : '');
            var meta = el('div', 'm-meta', metaTxt);
            var acts = el('div', 'm-acts');
            var bPin = el('button', it.importance >= 1 ? 'primary' : null, it.importance >= 1 ? '取消置顶' : '置顶');
            bPin.onclick = function () {
              api('/memories/pin', { method: 'POST', body: { source: it.source, conv_id: it.conv_id, pin: it.importance < 1 } }).then(function (r2) {
                if (r2 && r2.ok) toast('已' + (it.importance < 1 ? '置顶(提升 L1 权重)' : '取消置顶'));
                load(true);
              });
            };
            var bDel = el('button', null, '删除');
            bDel.onclick = function () {
              if (!window.confirm('删除这条记忆概述?' + (it.source === 'dsh' ? '\n(原始会话记录不受影响)' : ''))) return;
              api('/memories/delete', { method: 'POST', body: { source: it.source, conv_id: it.conv_id } }).then(function (r2) {
                if (r2 && r2.ok) { toast('已删除'); load(true); }
              });
            };
            var bDet = el('button', null, '详情');
            bDet.onclick = function () {
              var key = it.source + ':' + it.conv_id;
              var detail = card.querySelector('.m-detail');
              if (detail) { detail.remove(); return; }
              var d = el('div', 'm-detail', '');
              var lines = [];
              // 三段式:① 给人看的摘要(缺则说明原因)② 原文片段摘录 ③ 检索索引(系统用)
              if (it.summary && String(it.summary).trim()) {
                lines.push('摘要: ' + it.summary);
              } else {
                lines.push('摘要: (暂无 — 短会话属正常;达标的长会话将由深摘陆续补充)');
              }
              var kw = (it.keywords || []).filter(Boolean);
              if (kw.length) {
                var raw = kw.join('');
                lines.push('片段摘录(自动拼回原文,供快速浏览):');
                lines.push('  ' + (raw.length > 320 ? raw.slice(0, 320) + '…' : raw));
                var idxShow = kw.slice(0, 20).join(' / ');
                lines.push('检索索引(系统检索用,不必以人话读): ' + idxShow + (kw.length > 20 ? ' …' : ''));
              }
              lines.push('ID: ' + it.conv_id + ' · 类别:' + it.category + ' · 来源:' + it.origin);
              d.textContent = lines.join('\n');
              card.appendChild(d);
            };
            acts.appendChild(bPin);
            // D2(2026-09-17):标题是记忆的"名字" —— 主人可手改(改后上锁,机器不再覆盖),
            // 也可让小助手起名(本机零成本;原文/摘要作材料)。
            var bName = el('button', null, '改名');
            bName.onclick = function () {
              var next = window.prompt('给这条记忆起个名字(改名后机器不再覆盖):', it.title || '');
              if (next === null) return;
              var t = String(next).trim();
              if (!t) return;
              api('/memories/rename', { method: 'POST', body: { source: it.source, conv_id: it.conv_id, title: t } }).then(function (r2) {
                if (r2 && r2.ok) { toast('已改名并锁定'); load(true); }
                else toast('改名失败:' + ((r2 && r2.error) || '未知'));
              }).catch(function () { toast('改名失败(网关)'); });
            };
            var bAi = el('button', null, 'AI 起名');
            bAi.onclick = function () {
              bAi.disabled = true;
              bAi.textContent = '起名中…';
              api('/memories/retitle', { method: 'POST', body: { source: it.source, conv_id: it.conv_id } }).then(function (r2) {
                bAi.disabled = false;
                bAi.textContent = 'AI 起名';
                if (r2 && r2.ok) { toast('新名字:' + r2.title); load(true); }
                else toast('起名失败:' + ((r2 && (r2.error || r2.title)) || '未知'));
              }).catch(function () {
                bAi.disabled = false;
                bAi.textContent = 'AI 起名';
                toast('起名失败(网关)');
              });
            };
            acts.appendChild(bName);
            acts.appendChild(bAi);
            acts.appendChild(bDel);
            if (it.source === 'dsh') {
              var bDeep = el('button', null, '重摘');
              bDeep.onclick = function () {
                bDeep.disabled = true;
                api('/deep/one', { method: 'POST', body: { sessionId: it.conv_id } }).then(function (r2) {
                  bDeep.disabled = false;
                  if (r2 && r2.ok) toast('深摘要已更新(' + r2.chars + ' 字);点击详情查看');
                  else toast((r2 && r2.message) || '重摘失败:' + ((r2 && (r2.reason || r2.error)) || '未知'));
                  load(true);
                }).catch(function () { bDeep.disabled = false; toast('重摘失败(网关)'); });
              };
              acts.appendChild(bDeep);
            }
            acts.appendChild(bDet);
            card.appendChild(titleLine);
            card.appendChild(meta);
            card.appendChild(acts);
            return card;
          }

          load(true);
        }

        // ---------------- 记忆树 · 复盘(D9-b,2026-09-19) ----------------
        // 树形结构 + 复盘驱动的操作:并脉(归类) / 连边 / 调权重 / 矛盾裁定。
        // 「一键复盘」按用户定的设计约束(§10.1)把开场材料一次备齐 —— 复盘的门槛必须接近 0,
        // 否则它会像"整理房间"一样被无限推迟。树的任何操作都**不改写记忆内容**。
        var TREE_KIND = { trunk: '主干', branch: '枝', vein: '主脉' };
        var TREE_COLOR = { trunk: 'var(--lg-primary)', branch: 'var(--lg-cyan)', vein: '#c58b2f' };
        var TREE_INPUT_CSS = 'padding:5px 8px;border:1px solid var(--lg-input);border-radius:8px;'
          + 'background:transparent;color:var(--lg-text);font-size:13px;';

        function flatBranches(nodes, out) {
          out = out || [];
          (nodes || []).forEach(function (n) { out.push(n); flatBranches(n.children, out); });
          return out;
        }
        function treeAll() { return flatBranches((st.treeData && st.treeData.roots) || []); }
        function branchById(id) {
          var hit = null;
          treeAll().forEach(function (n) { if (n.id === id && !hit) hit = n; });
          return hit;
        }
        function linkFrom(l) { return String(l.fromBranch || l.from_branch || l.from || ''); }
        function linkTo(l) { return String(l.toBranch || l.to_branch || l.to || ''); }
        function labelOf(id) {
          var n = branchById(id);
          return n ? (n.name || n.id) : id;
        }
        function mkInput(ph, css) {
          var i = document.createElement('input');
          i.type = 'text';
          i.placeholder = ph || '';
          i.style.cssText = css || TREE_INPUT_CSS;
          return i;
        }

        function loadTreeAll() {
          // ★迟到回画守卫第一层:本函数**先清 body 再拉数据**,而它的调用点里有异步尾巴
          //   (autotree 应用完成后的 loadTreeAll、侧栏 lingCenterReload)。已不在记忆树标签就
          //   直接不进 —— 否则会把主人正在看的标签(含第五「图书馆」)清成"正在读取记忆树…"。
          if (st.tab !== 'tree') return;
          var gen = ++drawGen;
          body.textContent = '';
          body.appendChild(el('div', 'kv', '正在读取记忆树…'));
          Promise.all([
            api('/tree').catch(function () { return null; }),
            api('/conflicts').catch(function () { return null; }),
          ]).then(function (rs) {
            // ★迟到回画守卫第二层:代次对不上(切走过,或又发起过一次 loadTreeAll)整条丢弃 ——
            //   连 st.treeData 都不写:写进去会让下一次 paintTree 拿旧数据画,比不画更坏(看着像最新)。
            if (gen !== drawGen || st.tab !== 'tree') return;
            st.treeData = (rs[0] && rs[0].ok) ? rs[0] : { roots: [], links: [], total: 0, failed: true };
            st.conflicts = (rs[1] && rs[1].ok) ? (rs[1].conflicts || []) : [];
            if (st.treeSel && !branchById(st.treeSel)) st.treeSel = '';
            paintTree();
          });
        }

        function nodeRow(n, depth) {
          var kids = n.children || [];
          var box = el('div', null);
          var row = el('div', null);
          row.style.cssText = 'display:flex;align-items:center;gap:6px;padding:4px;border-radius:7px;'
            + 'padding-left:' + (4 + depth * 15) + 'px;cursor:pointer;'
            + (st.treeSel === n.id ? 'background:rgba(77,107,254,.14);' : '');
          var tri = el('span', null, kids.length ? (st.collapsed[n.id] ? '▶' : '▼') : '');
          tri.style.cssText = 'width:12px;font-size:9px;opacity:.65;flex:none;';
          if (kids.length) {
            tri.onclick = function (ev) {
              ev.stopPropagation();
              st.collapsed[n.id] = !st.collapsed[n.id];
              paintTree();
            };
          }
          row.appendChild(tri);
          // 显示层(用户 2026-09-21 定):前端不写运算层级名;主干用一句话表示"还在生长"。
          var isTrunk = n.id === ((st.treeData && st.treeData.trunk) || 'trunk');
          var badge = el('span', null, isTrunk ? '🌱 你们的故事正在生长' : (TREE_KIND[n.kind] || n.kind));
          badge.style.cssText = 'font-size:11px;padding:1px 6px;border-radius:6px;flex:none;'
            + 'border:1px solid ' + (TREE_COLOR[n.kind] || 'var(--lg-border)') + ';'
            + 'color:' + (TREE_COLOR[n.kind] || 'inherit') + ';';
          row.appendChild(badge);
          var nm = el('span', null, n.name || n.id);
          nm.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
          row.appendChild(nm);
          var meta = el('span', 'm-meta', n.memories + ' 记忆 · ' + n.sessions + ' 会话'
            + (n.weightScale && Number(n.weightScale) !== 1 ? ' · ×' + n.weightScale : ''));
          meta.style.cssText = 'flex:none;opacity:.72;';
          row.appendChild(meta);
          // ---- 连边小标记(用户 2026-09-25) ----
          // 与侧栏记忆树同款:行内只留一个 ⇄N,不在这里铺开"连到哪里" ——
          // 选中本行后,下方"横向连边"区块才展开它的详情。
          var myLinks = (st.linkIndex && st.linkIndex[n.id]) || [];
          if (myLinks.length) {
            var lk = el('span', null, '⇄' + myLinks.length);
            lk.style.cssText = 'flex:none;font-size:11px;opacity:.9;color:#c58b2f;';
            lk.title = '与 ' + myLinks.length + ' 条枝横向关联 —— 选中本行可看连到哪里';
            row.appendChild(lk);
          }
          // ---- 选中:单击选中(唯一真值 treeSel);再点本行 = 取消选中 ----
          // 审计 E12:Ctrl 加选/减选那一套连同 `st.extraSel` 一起删除(理由见 st 初始化处的长注释):
          // 这个视图只读、没有批量动作,多选既无消费者又在骗人。行内高亮只由 treeSel 决定。
          var isPrimary = (st.treeSel === n.id);
          if (isPrimary) {
            row.style.cssText += 'background:rgba(197,139,47,.20);outline:1px solid rgba(197,139,47,.55);';
          }
          row.onclick = function () {
            // 单选:直接点击 = 选中本行;再点本行 = 取消选中。
            // (Ctrl/⌘ + 单击不再有特殊含义 —— 2026-09-25 与提示文案同步删除,避免"按了没反应")
            var wasPrimary = (st.treeSel === n.id);
            st.treeSel = wasPrimary ? '' : n.id;
            paintTree();
          };
          // 审计 C#15(无效拖拽):记忆中心已改为**只读视图**,doDrop() 首行就 return →
          // 这一整层 ondragstart/dragover/ondrop(以及它写进 st.dragIds 的拖动集合)全是死代码,
          // 还让每一行看起来能拖。整层删除,并明确告知改归属的地方。
          row.title = '记忆中心始终只读;点击一行 = 选中它(再点一次取消选中),选中后下方会展开它的横向连边。想改归属请到右侧复盘栏「🔓 解锁编辑」后拖动。';
          box.appendChild(row);
          if (kids.length && !st.collapsed[n.id]) {
            kids.forEach(function (c) { box.appendChild(nodeRow(c, depth + 1)); });
          }
          return box;
        }

        /**
         * E1(1.5.1 红蓝对抗):**这个函数已删除**。
         * 它读 `st.lastDrop`(注释称"由侧栏复盘栏写入"),但**全文件没有任何写入点** ——
         * 1.4.1 清 `doDrop` 死代码时把赋值一起删了、却留下了读取侧,于是 `if (!u) return false`
         * 恒真早返:记忆中心的 Ctrl+Z 从来没有生效过(连 `preventDefault` 都不会执行,
         * 一直是浏览器原生撤销在兜底)。既然记忆中心已按 1.4.0 的裁决**只读**,
         * "撤回记忆中心的一次拖动"就没有语义了 —— 撤回归侧栏(见 undoRef)。
         */

        function buildReviewPrompt() {
          var all = treeAll();
          var links = (st.treeData && st.treeData.links) || [];
          var conf = st.conflicts || [];
          var pend = conf.filter(function (c) { return c.status === 'pending'; });
          var out = [];
          out.push('我们现在做一次记忆树复盘。');
          out.push('');
          out.push('【当前树】共 ' + all.length + ' 个节点');
          all.forEach(function (n) {
            out.push('- [' + (TREE_KIND[n.kind] || n.kind) + '] ' + (n.name || n.id)
              + ' —— ' + n.memories + ' 条记忆 / ' + n.sessions + ' 个会话'
              + (n.parentId ? '（挂在 ' + labelOf(n.parentId) + ' 下）' : ''));
          });
          if (links.length) {
            out.push('');
            out.push('【横向连边】');
            links.forEach(function (l) {
              out.push('- ' + labelOf(linkFrom(l)) + ' ↔ ' + labelOf(linkTo(l)) + '（' + (l.kind || 'related') + '）');
            });
          }
          out.push('');
          out.push('【待处理矛盾】' + (pend.length ? pend.length + ' 条' : '暂无'));
          // 交叉复核补丁(2026-09-26,复核第 3 项):上一行如实写「N 条」,这里只列 12 条且无声。
          // 这段是**交给器灵的开场材料** —— 它少看到的那几条,会直接影响它对"该并哪两条"的判断,
          // 所以截断可以留(整篇 prompt 不宜无限长),但必须自报截了多少。
          var PEND_LIST_MAX = 12;
          if (pend.length > PEND_LIST_MAX) {
            out.push('（下面只列前 ' + PEND_LIST_MAX + ' 条,还有 ' + (pend.length - PEND_LIST_MAX) + ' 条未列出）');
          }
          pend.slice(0, PEND_LIST_MAX).forEach(function (c) {
            out.push('- 「' + (c.aTitle || (c.a && c.a.convId) || '?') + '」 ⟷ 「'
              + (c.bTitle || (c.b && c.b.convId) || '?') + '」（' + c.kind + ' / ' + (c.detectedBy || '') + '）');
          });
          out.push('');
          out.push('请你先说出你看到的树的结构问题:哪些枝该并到一起、哪些该连边、哪些该改名;矛盾该以哪条为准。');
          out.push('我会逐条对齐 —— 你也可以纠正我。');
          return out.join('\n');
        }

        // ---------------- 一键生成记忆树(autotree,2026-09-20) ----------------
        // 三阶段:① 机械分段(零模型调用) ② 器灵批量命名 ③ 主人改名字后应用。
        // 用户的设计约束:模型只做"命名"这一件语义活;分段是机械活,不烧 token,也不该由模型做。
        function loadAutoPreview() {
          if (st.autoBusy) return;
          st.autoBusy = true;
          toast('正在机械分段…');
          api('/tree/autobuild/preview').then(function (r) {
            st.autoBusy = false;
            if (!r || !r.ok) { toast('✗ 分段失败:' + ((r && r.reason) || '未知')); paintTree(); return; }
            st.autoData = r;
            st.autoOpen = true;
            (r.buckets || []).forEach(function (b) {
              if (st.autoNames[b.id] === undefined) st.autoNames[b.id] = b.name || '';
            });
            toast('分好 ' + (r.buckets || []).length + ' 簇 —— 点「✦ 批量命名」让器灵起名');
            paintTree();
          }).catch(function () { st.autoBusy = false; paintTree(); toast('✗ 分段失败(网关)'); });
        }

        function runAutoName() {
          if (st.autoBusy || !st.autoData) { toast('先点「🌳 一键生成树」'); return; }
          var ids = (st.autoData.buckets || [])
            .filter(function (b) { return !String(st.autoNames[b.id] || '').trim(); })
            .map(function (b) { return b.id; });
          if (!ids.length) { toast('每一簇都有名字了 —— 可以直接应用,也可以先改名字'); return; }
          var total = ids.length;
          st.autoBusy = true;
          var done = 0;
          var step = function () {
            var batch = ids.splice(0, 2); // 每批 2 条:小助手单条命名要 10~20 秒,批次太大易被网关断开
            if (!batch.length) {
              st.autoBusy = false;
              paintTree();
              toast('命名完成 ' + total + ' 簇 —— 可改名字,再点「✓ 应用建枝」');
              return;
            }
            // 网关偶发抖动时重试一次,不要整批中断
            var attempt = function (left) {
              return api('/tree/autobuild/name', { method: 'POST', body: { bucketIds: batch, limit: batch.length } })
                .catch(function (e) {
                  if (left > 0) {
                    return new Promise(function (ok) { setTimeout(ok, 1200); }).then(function () { return attempt(left - 1); });
                  }
                  throw e;
                });
            };
            attempt(1).then(function (r) {
              if (!r || !r.ok) {
                st.autoBusy = false;
                paintTree();
                toast('✗ 命名中断(' + done + '/' + total + '):' + ((r && r.reason) || '未知'));
                return;
              }
              // ⚠ 字段名:端点返回的 named 是**计数**,名字数组在 items。
              // 写成 r.named.forEach 会抛 TypeError 并被 .catch 吞成"命名失败(网关)" —— 已中过一次。
              var items = r.items || [];
              items.forEach(function (n) { if (n && n.ok) st.autoNames[n.bucketId] = n.name; });
              var bad = items.filter(function (n) { return n && !n.ok; });
              done += batch.length;
              toast('命名中… ' + done + '/' + total + (bad.length ? '（本批 ' + bad.length + ' 条失败）' : ''));
              paintTree();
              step();
            }).catch(function (e) { st.autoBusy = false; paintTree(); toast('✗ 命名失败:' + ((e && e.message) || '网关')); });
          };
          step();
        }

        function applyAutoPlan() {
          if (st.autoBusy || !st.autoData) { toast('先点「🌳 一键生成树」'); return; }
          var plan = (st.autoData.buckets || [])
            .filter(function (b) { return String(st.autoNames[b.id] || '').trim(); })
            .map(function (b) {
              // 审计 C#12:**不要传 parentId** —— 后端只在 `!p.parentId` 时才把名字含「零散」的簇
              // 归并到主脉「零散会话」;旧写法硬传 'trunk' 让那条分支永不触发(零散枝散在主干下)。
              return { bucketId: b.id, mode: 'branch', name: String(st.autoNames[b.id]).trim() };
            });
          if (!plan.length) { toast('还没有名字 —— 先点「✦ 批量命名」'); return; }
          st.autoBusy = true;
          toast('正在建枝…');
          api('/tree/autobuild/apply', { method: 'POST', body: { plan: plan } }).then(function (r) {
            st.autoBusy = false;
            if (!r || !r.ok) { paintTree(); toast('✗ 应用失败:' + ((r && r.reason) || '未知')); return; }
            st.autoOpen = false; st.autoData = null; st.autoNames = {};
            // 审计 C#7(同型:把数组当计数):端点返回的 `created` 是**数组**、`unassigned` 字段不存在,
            // 旧写法 `r.created` 会渲染成「已建 [object Object],… 条枝」。
            var nCreated = Array.isArray(r.created) ? r.created.length : 0;
            toast('已建 ' + nCreated + ' 条枝'
              + (r.skipped ? '(跳过 ' + r.skipped + ' 条)' : '')
              + (r.note ? ' —— ' + r.note : ''));
            // 先作废树缓存再重载:loadTreeAll 在"已不在记忆树标签"时会直接不进(迟到回画守卫),
            // 若不作废,切回来时 renderTree 会拿**建枝之前**的旧缓存重画(看着像最新的)。
            st.treeData = null;
            loadTreeAll();
          }).catch(function () { st.autoBusy = false; paintTree(); toast('✗ 应用失败(网关)'); });
        }

        function paintAuto() {
          if (!st.autoOpen || !st.autoData) return;
          var d = st.autoData;
          var list = d.buckets || [];
          var box = el('div', null);
          box.style.cssText = 'margin-top:10px;padding:8px 10px;border:1px solid var(--lg-border);border-radius:11px;';
          var head = el('div', null, '🌳 一键生成记忆树 —— 机械分段 ' + list.length + ' 簇');
          head.style.cssText = 'font-weight:700;margin-bottom:4px;';
          box.appendChild(head);
          box.appendChild(el('div', 'm-meta', '① 机械分段(零模型) → ② 器灵批量命名 → ③ 你改名字后应用。应用只建结构,不改写任何记忆内容。'));
          var bySrc = d.bySource || {};
          box.appendChild(el('div', 'm-meta', '来源分布:' + Object.keys(bySrc).map(function (k) { return k + ' ' + bySrc[k]; }).join(' · ')
            + ' ⚠ dsweb / import 的历史条目不是 DSH 会话,应用时挂不到枝上(会如实回报条数)'));

          var btnRow = el('div', 'btnrow');
          btnRow.style.cssText = 'margin:6px 0;flex-wrap:wrap;';
          var bName = el('button', null, '✦ 批量命名');
          var bApply = el('button', null, '✓ 应用建枝');
          var bClose = el('button', null, '✕ 收起');
          [bName, bApply, bClose].forEach(function (b) { b.type = 'button'; btnRow.appendChild(b); });
          if (st.autoBusy) [bName, bApply, bClose].forEach(function (b) { b.disabled = true; });
          bName.onclick = function () { runAutoName(); };
          bApply.onclick = function () { applyAutoPlan(); };
          bClose.onclick = function () { st.autoOpen = false; paintTree(); };
          box.appendChild(btnRow);

          var holder = el('div', null);
          holder.style.cssText = 'max-height:30vh;overflow:auto;border:1px solid var(--lg-border);border-radius:9px;padding:4px 6px;';
          list.forEach(function (b) {
            var row = el('div', null);
            row.style.cssText = 'display:flex;gap:6px;align-items:center;padding:3px 0;flex-wrap:wrap;';
            var tag = el('span', null, String(b.source || ''));
            tag.style.cssText = 'font-size:11px;opacity:.75;flex:none;min-width:46px;';
            row.appendChild(tag);
            row.appendChild(el('span', 'm-meta', String(b.from || '?').slice(0, 10) + ' ~ ' + String(b.to || '?').slice(0, 10)
              + ' · ' + b.count + ' 条'));
            var inp = mkInput('(还没起名)', TREE_INPUT_CSS + 'flex:1;min-width:140px;');
            inp.value = st.autoNames[b.id] || '';
            inp.oninput = function () { st.autoNames[b.id] = inp.value; };
            row.appendChild(inp);
            // 「看内容」:展开这一簇实际包含哪些标题 —— 只给一个名字(如"零散记录")时
            //   主人无从判断该不该采纳(用户实测反馈)。内容来自 /tree/autobuild/preview 的 sample。
            var bPeek = el('button', null, st.autoExpand[b.id] ? '▾ 收起' : '▸ 看内容');
            bPeek.type = 'button';
            bPeek.style.cssText = 'flex:none;font-size:11px;padding:1px 7px;';
            bPeek.onclick = function () { st.autoExpand[b.id] = !st.autoExpand[b.id]; paintTree(); };
            row.appendChild(bPeek);
            holder.appendChild(row);
            if (st.autoExpand[b.id]) {
              var peek = el('div', null);
              peek.style.cssText = 'margin:0 0 7px 52px;padding:4px 8px;border-left:2px solid var(--lg-border);'
                + 'font-size:11px;line-height:1.55;opacity:.88;';
              var smp = b.sample || [];
              if (!smp.length) peek.appendChild(el('div', 'm-meta', '（这一簇没有可显示的标题）'));
              else {
                smp.forEach(function (t, i) { peek.appendChild(el('div', null, (i + 1) + '. ' + String(t || '（无标题）'))); });
                if (Number(b.count) > smp.length) {
                  peek.appendChild(el('div', 'm-meta', '…共 ' + b.count + ' 条,已显示前 ' + smp.length + ' 条'));
                }
              }
              holder.appendChild(peek);
            }
          });
          box.appendChild(holder);
          body.appendChild(box);
        }

        function paintTree() {
          // ★迟到回画守卫第三层(一处覆盖全部 14 个调用点):autotree 的三段流程里有多处
          //   `.then(... paintTree())` 与 setTimeout 重试尾巴,它们可能在主人切走之后才回来。
          //   不在记忆树标签 ⇒ 一个字节都不画。数据仍留在 st 里,切回来时 renderTree 会重画。
          if (st.tab !== 'tree') return;
          body.textContent = '';
          var td = st.treeData || { roots: [], links: [], total: 0 };
          var all = treeAll();
          var links = td.links || [];
          var conf = st.conflicts || [];
          var pend = conf.filter(function (c) { return c.status === 'pending'; });
          // ---- 连边索引(用户 2026-09-25):节点 id → 挂在它身上的连边 ----
          // 用途两个:① nodeRow 行内画小标记(⇄N),让"这条枝有横向连边"平时可见;
          // ② 下方"横向连边"区块改为**只显示选中项**那几条 —— 原先是无条件铺开全部,
          //    连边一多这块就越来越臃肿,把真正该看的矛盾区挤下去。
          // 建在 paintTree、读在 nodeRow(共享 st 闭包),选中/重绘自动跟着更新。
          st.linkIndex = {};
          links.forEach(function (l) {
            var lf = linkFrom(l), lt = linkTo(l);
            if (lf) { (st.linkIndex[lf] = st.linkIndex[lf] || []).push(l); }
            if (lt) { (st.linkIndex[lt] = st.linkIndex[lt] || []).push(l); }
          });

          var tools = el('div', 'btnrow');
          // 左对齐(用户 2026-09-25):`.btnrow` 的全局 CSS 是 justify-content:flex-end(对"保存/取消"
          // 这类按钮行合适),但树工具条挂在面板左上,右对齐会让它飘到面板另一头,与下方树列表脱节。
          // 就地覆盖,不动全局 class(它被另外 15 处按钮行复用)。
          tools.style.cssText = 'margin:0 0 4px;flex-wrap:wrap;justify-content:flex-start;';
          // 记忆中心已改为**只读视图**(2026-09-22 用户裁决):扫重复 / 模型判定 / 归并零散枝 /
          // 解锁编辑等**复盘操作**全部移到右侧「器灵 · 复盘」栏 —— 这里只留「看」与一个总入口。
          var bRefresh = el('button', null, '刷新');
          var bReview = el('button', null, '🌱 一键复盘');
          bReview.title = '复制复盘开场白 + 解锁树编辑 + 打开右侧复盘栏 —— 复盘是"左会话 + 右侧栏"那个状态,不是一个开关。';
          var bAuto = el('button', null, st.autoOpen ? '🌳 收起生成面板' : '🌳 一键生成树');
          bReview.onclick = function () { startReviewFromMenu(); };
          [bRefresh, bReview, bAuto].forEach(function (b) { b.type = 'button'; tools.appendChild(b); });
          bAuto.onclick = function () {
            if (st.autoBusy) { toast('正在跑,稍等…'); return; }
            if (st.autoOpen) { st.autoOpen = false; paintTree(); return; }
            loadAutoPreview();
          };
          body.appendChild(tools);
          // 审计 C#15(死代码):原先这里还建了一行「＋ 建主脉」的 veinRow(veinName/bVein + 一句
          // 说明),但自从「＋建主脉」搬到右侧复盘栏后 **veinRow 再也不挂进 body** ——
          // 控件建了没人用,只有末尾那个 bVein.onclick 还引用着它。整块删除(能力在侧栏保留)。
          var treeHead = el('div', 'm-meta', '记忆树 —— 点击选中;点 ▶/▼ 折叠收起' + (td.failed ? ' ⚠ 读取失败' : ''));
          treeHead.style.cssText = 'margin:2px 0 4px;font-weight:700;opacity:.9;';
          body.appendChild(treeHead);
          var treeBox = el('div', null);
          // 选中/重绘时保持滚动位置(否则每次重建 DOM 都会跳回顶部 —— 用户 2026-09-22 反馈)
          treeBox.onscroll = function () { st.treeScroll = treeBox.scrollTop; };
          treeBox.style.cssText = 'border:1px solid var(--lg-border);border-radius:11px;padding:6px 8px;'
            + 'max-height:34vh;overflow:auto;';
          if (!all.length) {
            treeBox.appendChild(el('div', 'm-meta', td.failed ? '（读取失败,请刷新）' : '（还没有枝：主干应在这里,若为空说明库未迁移到 v6）'));
          } else {
            (td.roots || []).forEach(function (n) { treeBox.appendChild(nodeRow(n, 0)); });
          }
          body.appendChild(treeBox);
          if (st.treeScroll) treeBox.scrollTop = st.treeScroll;
          paintAuto();

          // ---- 选中节点的操作区(记忆中心只读,故这里只有提示,没有编辑控件) ----
          // 审计 C#15(死代码):原先这里跟着一个 `} else if (true) { ... } else { ...编辑控件... }`,
          // 那个 else 分支永远不可达(条件恒真),里面 130 行改名/并脉/连边/权重控件连同它们的
          // onclick(引用 rnIn/repSel/bRen/bLk 等只在该分支里声明的变量)整段是死代码 —— 一并删除。
          // 真正的编辑能力在右侧复盘栏(LingReviewBody),这里只负责"看"。
          var ops = el('div', null);
          ops.style.cssText = 'margin-top:10px;padding:8px 10px;border:1px dashed var(--lg-border);border-radius:11px;';
          ops.appendChild(el('div', 'm-meta', st.treeSel
            ? '🔒 树始终只读 —— 修改请点「🌱 一键复盘」,在右侧复盘栏「🔓 解锁编辑」后进行。'
            : '🔒 树平时只读 —— 进入复盘模式后可修改。(先点一条枝 / 主脉选中它)'));
          body.appendChild(ops);

          // ---- 横向连边(用户 2026-09-25 改):只显示**选中项**的连边 ----
          // 原先是无条件铺开全部连边 ⇒ 连边一多这块就越来越臃肿,把真正该看的矛盾区挤到下面。
          // 现在:行内只留 ⇄N 小标记(nodeRow 里画),选中哪条才展开它的详情;
          // 未选中时只给一行"共 N 条"的提示,可发现性不丢。
          var selLinks = (st.treeSel && st.linkIndex && st.linkIndex[st.treeSel]) || [];
          if (selLinks.length) {
            var lkHead = el('div', 'm-meta', '横向连边（' + selLinks.length + '）—— ' + labelOf(st.treeSel));
            lkHead.style.cssText = 'margin:10px 0 4px;font-weight:700;opacity:.9;';
            body.appendChild(lkHead);
            selLinks.forEach(function (l) {
              var other = (linkFrom(l) === st.treeSel) ? linkTo(l) : linkFrom(l);
              var row = el('div', 'm-meta', '↔ ' + labelOf(other)
                + '（' + (l.kind || 'related') + (l.note ? '：' + l.note : '') + '）');
              row.style.cssText = 'padding:3px 0;';
              var bUn = el('button', null, '断开');
              bUn.type = 'button';
              bUn.style.cssText = 'margin-left:8px;font-size:12px;';
              bUn.onclick = function () {
                // 审计 E6(2026-09-25 红蓝对抗):此前**不看 r.ok、也无 .catch** ——
                // 后端在边不存在时明确回 400 `{ok:false, reason:'no-match'}`(见 tree-ops `opVeinUnlink`),
                // 旧写法照样 toast「已断开」并重载 ⇒ 主人以为断了、其实一条没断(假回执)。
                // 呈现选择:与同面板 delSnapshot 的既有风格一致 —— 顶部 toast 前缀「✗」+ 中文原因,不新增红条。
                var UNLINK_REASON = {
                  'no-match': '这条连边已经不存在了(可能刚在别处断过)',
                  'bad-id': '枝 id 不对 —— 刷新后重试',
                  'db': '记忆库写入错误',
                };
                api('/veins/unlink', { method: 'POST', body: { from: linkFrom(l), to: linkTo(l) } })
                  .then(function (r) {
                    var j = apiOk(r, UNLINK_REASON);
                    if (!j.ok) { toast('✗ 断开失败:' + j.err); return; }
                    toast('已断开');
                    st.treeData = null;
                    loadTreeAll();
                  })
                  .catch(function (e) {
                    console.warn('[dsh-ling] 断边失败', l, e);
                    toast('✗ 断开失败:' + ((e && e.message) || '网关不可达'));
                  });
              };
              row.appendChild(bUn);
              body.appendChild(row);
            });
          } else if (links.length) {
            var lkHint = el('div', 'm-meta', '横向连边（共 ' + links.length + ' 条,分布在 '
              + Object.keys(st.linkIndex).length + ' 个节点上）—— 带 ⇄ 标记的节点之间有横向关联,选中它就能看连到哪里。');
            lkHint.style.cssText = 'margin:10px 0 4px;opacity:.75;line-height:1.6;';
            body.appendChild(lkHint);
          }

          // ---- 矛盾区 ----
          var cHead = el('div', 'm-meta', '矛盾标记（待复盘 ' + pend.length + ' / 全部 ' + conf.length + '）');
          cHead.style.cssText = 'margin:12px 0 4px;font-weight:700;opacity:.9;';
          body.appendChild(cHead);
          var cHint = el('div', 'm-meta', '检出但未复盘时 —— 检索以较新的那条为准(旧的一条降权,不删除、不改写内容)。');
          cHint.style.cssText = 'margin-bottom:6px;opacity:.8;line-height:1.6;';
          body.appendChild(cHint);
          if (!conf.length) {
            body.appendChild(el('div', 'm-meta', '（暂无矛盾记录。点上面的「🕵 扫疑似重复」先捞一批措辞高度重复的候选,再用「✦ 模型判定」让模型读摘要定性质。）'));
          }
          // 交叉复核补丁(2026-09-26,复核第 3 项 —— 与 E3 **同一个根因**,只是阈值从 6 换成了 30):
          // 上面 cHead 如实写「待复盘 N / 全部 M」,这里却硬截 30 条,且**没有任何"还有 N 条"的提示**
          // ⇒ 第 31 条之后的矛盾在界面上不可见(既看不到裁定状态,也无从处理)。
          // 与同文件 `SIDE_TREE_MAX`(C#14)、下方 `PEND_SHOWN` 同款修法:保留截断(免得一次铺几百张卡),
          // 但**把截掉的数量说出来** —— 标题与卡片数于是不再互相矛盾。
          var CONF_SHOWN = 30;
          if (conf.length > CONF_SHOWN) {
            var cMore = el('div', 'm-meta', '…共 ' + conf.length + ' 条,这里只画前 ' + CONF_SHOWN
              + ' 条(还有 ' + (conf.length - CONF_SHOWN) + ' 条未显示)');
            cMore.style.cssText = 'opacity:.6;margin-bottom:6px;';
            body.appendChild(cMore);
          }
          conf.slice(0, CONF_SHOWN).forEach(function (c) {
            var card = el('div', null);
            card.style.cssText = 'border:1px solid var(--lg-border);border-radius:10px;padding:8px 10px;margin:6px 0;';
            var stTag = { pending: '待复盘', confirmed: '已裁定', dismissed: '已驳回' }[c.status] || c.status;
            var badge = el('div', 'm-meta', (c.kind || 'conflict') + ' · ' + stTag
              + ' · ' + (c.detectedBy || '')
              + (c.score ? ' · 相似度 ' + Number(c.score).toFixed(2) : '')
              + (c.winner ? ' · 以 ' + (c.winner === 'a' ? 'A' : 'B') + ' 为准' : ''));
            badge.style.cssText = 'opacity:.75;margin-bottom:4px;';
            card.appendChild(badge);
            // 2026-09-21:每侧标题可点开看**摘要全文** —— 只给标题时人判不出"到底哪矛盾"(用户实测反馈)。
            function sideLine(tag, title, summary, convId) {
              var wrap = el('div', null);
              var head = el('div', null, tag + '：' + (title || convId || '?'));
              head.style.cssText = 'cursor:pointer;';
              wrap.appendChild(head);
              var sum = String(summary || '');
              if (!sum) return wrap;
              var hint = el('span', 'm-meta', '  [展开概述]');
              hint.style.cssText = 'opacity:.6;';
              head.appendChild(hint);
              var box = el('div', 'm-meta', sum);
              box.style.cssText = 'display:none;margin:2px 0 6px 12px;padding:6px 8px;'
                + 'border-left:2px solid var(--lg-border);opacity:.9;line-height:1.6;white-space:pre-wrap;';
              wrap.appendChild(box);
              head.onclick = function () {
                var open = box.style.display !== 'none';
                box.style.display = open ? 'none' : 'block';
                hint.textContent = open ? '  [展开概述]' : '  [收起]';
              };
              return wrap;
            }
            card.appendChild(sideLine('A', c.aTitle, c.aSummary, c.a && c.a.convId));
            card.appendChild(sideLine('B', c.bTitle, c.bSummary, c.b && c.b.convId));
            if (c.reason) card.appendChild(el('div', 'm-meta', '理由：' + c.reason));
            if (c.status === 'pending') {
              // 记忆中心只读:裁定动作搬到右侧复盘栏(2026-09-22)
              card.appendChild(el('div', 'm-meta', '  [待复盘] 裁定请到右侧复盘栏「器灵 · 复盘」进行(记忆中心只读)'));
            }
            body.appendChild(card);
          });

          // ---- 工具行为 ----
          bRefresh.onclick = function () { st.treeData = null; loadTreeAll(); };
        }

        function renderTree() {
          if (!st.treeData || !st.conflicts) return loadTreeAll();
          paintTree();
        }

        // S7(2026-09-18):小助手地址配置区(三级覆盖:界面配置 → 环境变量 → 内置默认)。
        // 挂在「接入历史」——诞生仪式也在这里,第一次上手的人必然经过,顺手就把小助手填了;
        // 填写频率极低,所以不做常驻入口。(放哪个 tab 属于还要一起打磨的事,不是定论。)
        function assistantZone() {
          var zone = el('div', 'scan-zone');
          zone.style.cssText = 'margin-top:10px;padding:10px 12px;border:1px dashed var(--lg-border);border-radius:11px;';
          var head = el('div', 'm-meta', '⚙ 小助手(本机小模型)地址');
          head.style.cssText = 'font-weight:700;opacity:.9;margin-bottom:4px;';
          var desc = el('div', 'm-meta', '补摘要、给记忆起名都走它。这里填的是「服务地址」(HTTP 端点),不是文件夹:'
            + '单机自用就填 http://127.0.0.1:11434/v1;小助手跑在别的机器上,把 IP 换成那台机器(例 http://192.168.1.10:11434/v1)。'
            + '留空则依次回落到环境变量 DSH_LING_ASSISTANT 与内置默认。');
          desc.style.cssText = 'margin:0 0 8px;line-height:1.7;opacity:.85;';
          var asstWrap = el('div', null);
          asstWrap.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;';
          var asstUrl = document.createElement('input');
          asstUrl.type = 'text';
          asstUrl.style.cssText = 'flex:1;min-width:220px;padding:6px 10px;border:1px solid var(--lg-input);border-radius:9px;background:transparent;color:var(--lg-text);font-size:13px;';
          asstUrl.placeholder = '例如 http://127.0.0.1:11434/v1(服务地址,不是文件夹;留空 = 环境变量 / 内置默认)';
          var asstModel = document.createElement('input');
          asstModel.type = 'text';
          asstModel.style.cssText = 'width:180px;padding:6px 10px;border:1px solid var(--lg-input);border-radius:9px;background:transparent;color:var(--lg-text);font-size:13px;';
          asstModel.placeholder = '模型名(如 qwen3.5:9b)';
          var bAsstSave = el('button', null, '保存地址');
          bAsstSave.type = 'button';
          var bAsstTest = el('button', null, '测试连通');
          bAsstTest.type = 'button';
          var asstRes = el('div', 'm-meta', '');
          asstRes.style.cssText = 'width:100%;margin-top:6px;white-space:pre-wrap;line-height:1.7;';
          function asstSourceLabel(s) {
            return s === 'settings' ? '界面配置' : s === 'env' ? '环境变量' : '内置默认';
          }
          function loadAsst() {
            api('/assistant/config').then(function (r) {
              if (!r || !r.ok) return;
              asstUrl.value = (r.configured && r.configured.baseUrl) || '';
              asstModel.value = (r.configured && r.configured.model) || '';
              asstRes.textContent = '小助手生效地址: ' + r.baseUrl + ' · ' + r.model +
                '(来源:' + asstSourceLabel(r.source) + ';内置默认 ' + r.defaults.baseUrl + ')' +
                (r.env && r.env.baseUrl ? '\n环境变量 DSH_LING_ASSISTANT = ' + r.env.baseUrl : '');
            }).catch(function () {});
          }
          bAsstSave.onclick = function () {
            bAsstSave.disabled = true;
            api('/assistant/config', { method: 'POST', body: { baseUrl: asstUrl.value, model: asstModel.value } }).then(function (r) {
              bAsstSave.disabled = false;
              if (!r || !r.ok) { asstRes.textContent = '✗ ' + ((r && r.message) || (r && r.error) || '保存失败'); return; }
              asstRes.textContent = '✓ 已保存 · 生效: ' + r.baseUrl + ' · ' + r.model + '(' + asstSourceLabel(r.source) + ')';
            }).catch(function () { bAsstSave.disabled = false; asstRes.textContent = '✗ 保存失败(网关)'; });
          };
          bAsstTest.onclick = function () {
            bAsstTest.disabled = true;
            asstRes.textContent = '探测中…';
            api('/assistant/test', { method: 'POST', body: { baseUrl: asstUrl.value, model: asstModel.value } }).then(function (r) {
              bAsstTest.disabled = false;
              asstRes.textContent = (r && r.ok)
                ? ('✓ 在线:' + ((r.models || []).join('/') || '(未报模型名)') + ' @ ' + r.baseUrl)
                : ('✗ 未探测到(' + ((r && r.reason) || '?') + ') @ ' + ((r && r.baseUrl) || '?') + '\n' + ((r && r.hint) || ''));
            }).catch(function () { bAsstTest.disabled = false; asstRes.textContent = '✗ 探测失败(网关)'; });
          };
          asstWrap.appendChild(asstUrl);
          asstWrap.appendChild(asstModel);
          asstWrap.appendChild(bAsstSave);
          asstWrap.appendChild(bAsstTest);
          zone.appendChild(head);
          zone.appendChild(desc);
          zone.appendChild(asstWrap);
          zone.appendChild(asstRes);
          loadAsst();
          return zone;
        }

        // ---------------- 接入历史(ACCESS-DESIGN):通道 A 本机扫描 + 通道 B 契约文件 ----------------
        function renderAccess() {
          body.textContent = '';
          var g = el('div', null);
          // —— 通道 A:DSH 本机存量会话 ——
          var cardA = el('div', 'scan-zone');
          cardA.style.cssText = 'margin-bottom:14px;padding:12px 14px;border:1px dashed var(--lg-border);border-radius:12px;';
          cardA.appendChild(el('div', 'm-meta', 'A · 用本机 DSH 会话培养'));
          var descA = el('div', 'm-meta', '');
          descA.style.cssText = 'margin:2px 0 8px;line-height:1.7;opacity:.85;';
          descA.textContent = '扫描你在这台电脑上 DeepSeek Harness 里的历史会话(捕捉功能上线之前的存量)。只读会话文件,不入原文,只提炼成"记忆概述"。';
          cardA.appendChild(descA);
          var rowA = el('div', 'm-acts');
          var bScan = el('button', 'primary', '扫描本机 DSH 历史会话');
          var resA = el('div', 'm-meta', '');
          resA.style.cssText = 'width:100%;margin-top:6px;';
          bScan.onclick = function () {
            bScan.disabled = true;
            var old = bScan.textContent;
            bScan.textContent = '扫描中…(需要几秒到几十秒)';
            resA.textContent = '';
            api('/dsh/backfill', { method: 'POST', body: {} }).then(function (r) {
              bScan.disabled = false;
              bScan.textContent = old;
              if (r && r.ok) {
                // BUG-2:0 候选 ≠ 这台机器没历史。宿主在零候选时会带 reason/note 回来,这里必须显式说出来,
                // 否则「文件名代次变了导致全漏」与「确实没存量」在界面上长得一模一样(静默两周的根因)。
                var noneScanned = !r.scanned;
                resA.style.cssText = 'width:100%;margin-top:6px;white-space:pre-wrap;';
                resA.textContent = (noneScanned ? '⚠ ' : '✓ ') + '候选 ' + r.scanned + ' · 顶层 ' + r.topLevel + ' · 新增 ' + r.created +
                  ' · 已存在跳过 ' + r.skippedExists + ' · 弱会话跳过 ' + r.skippedWeak +
                  (r.failed ? ' · 解码失败 ' + r.failed : '') +
                  // N-1(2.1):缺身份证据的条数**必须显式说出来** —— 不改判据(离线扫描仍按顶层收),
                  //   但不许静默:用户有权知道这批里有多少条"无法确认是不是子代理"。
                  (r.identityMissing ? ' · 无身份证据 ' + r.identityMissing : '') +
                  ' · 库内 DSH 共 ' + r.totalDsh + ' 条' +
                  (r.identityMissing
                    ? '\n注:其中 ' + r.identityMissing + ' 条的会话头里没有身份字段 —— 无法确认它们是不是子代理,已按顶层会话收下(离线扫描的既有语义,本版未收紧)。'
                    : '') +
                  (noneScanned ? '\n' + (r.note || '这台机器没有可导入的 DSH 历史会话') : '');
                toast(noneScanned ? ('没扫到 DSH 会话文件:' + (r.note || '本机没有历史')) : ('DSH 历史扫描完成:新增 ' + r.created + ' 条记忆'));
              } else {
                resA.textContent = '✗ ' + ((r && r.message) || JSON.stringify(r || {}).slice(0, 140));
              }
            }).catch(function () {
              bScan.disabled = false;
              bScan.textContent = old;
              resA.textContent = '✗ 扫描失败(网关不可达)';
            });
          };
          rowA.appendChild(bScan);
          cardA.appendChild(rowA);
          cardA.appendChild(resA);
          g.appendChild(cardA);

          // —— 通道 B:会话契约文件(JSON / JSONL)——
          var cardB = el('div', 'scan-zone');
          cardB.style.cssText = 'margin-bottom:8px;padding:12px 14px;border:1px dashed var(--lg-border);border-radius:12px;';
          cardB.appendChild(el('div', 'm-meta', 'B · 用导出的对话文件培养(JSON / JSONL 契约)'));
          var descB = el('div', 'm-meta', '');
          descB.style.cssText = 'margin:2px 0 8px;line-height:1.7;opacity:.85;white-space:pre-wrap;';
          descB.textContent = '文件里每个会话可带 messages(完整对话)或只有 title/时间/summary(轻量档)。\n支持两种形态:\n  ① 纯 JSON:{"sessions":[...]} 或数组 [ ... ]\n  ② JSONL:每行一个会话对象\n字段:id / startedAt / updatedAt / title / category / messages[{role:"user|assistant",text,at}] / summary / keywords。';
          cardB.appendChild(descB);
          var rowB = el('div', 'm-acts');
          var fileInput = document.createElement('input');
          fileInput.type = 'file';
          fileInput.accept = '.json,.jsonl,.txt,application/json';
          fileInput.style.display = 'none';
          var bPick = el('button', 'primary', '选择对话文件…');
          bPick.onclick = function () { fileInput.click(); };
          var bGo = el('button', null, '解析并预览');
          bGo.disabled = true;
          rowB.appendChild(bPick);
          rowB.appendChild(bGo);
          cardB.appendChild(rowB);
          var resB = el('div', 'm-meta', '');
          resB.style.cssText = 'width:100%;margin-top:8px;white-space:pre-wrap;line-height:1.7;';
          cardB.appendChild(fileInput);
          cardB.appendChild(resB);
          g.appendChild(cardB);

          // —— S7:小助手(本机小模型)地址 —— 补摘要与记忆起名都走它,是通道 A/B 之后的共同底座 ——
          var cardAsst = assistantZone();
          cardAsst.style.cssText = 'margin-bottom:14px;padding:12px 14px;border:1px dashed var(--lg-border);border-radius:12px;';
          g.appendChild(cardAsst);

          // —— 诞生仪式:让她读这段历史 + 第一次自我介绍 ——
          var cardC = el('div', 'scan-zone');
          cardC.style.cssText = 'padding:12px 14px;border:1px dashed var(--lg-border);border-radius:12px;';
          cardC.appendChild(el('div', 'm-meta', she('🌱 诞生仪式:让她认识你')));
          var descC = el('div', 'm-meta', '');
          descC.style.cssText = 'margin:2px 0 8px;line-height:1.7;opacity:.85;';
          descC.textContent = she('她会先"读"长会话(逐条深摘需几秒;短会话无需深摘,自会以原文片段参与),然后试着做第一次自我介绍。初稿默认按"生活与情感优先"取材——她首先是伴侣,其次才是同事。');
          cardC.appendChild(descC);
          var rowC = el('div', 'm-acts');
          var bRun = el('button', 'primary', she('让她读未读过的会话'));
          var bGen = el('button', null, she('🌱 让她第一次自我介绍'));
          bGen.style.display = 'none';
          bGen.type = 'button';
          var selScope = makeSel([
            { v: 'all', l: '读全部记忆(含网页端/DSH)' },
            { v: 'import', l: '只读刚导入的这段' },
          ], 'all', function () {});
          rowC.appendChild(selScope.node);
          rowC.appendChild(bRun);
          rowC.appendChild(bGen);
          cardC.appendChild(rowC);
          var resC = el('div', 'm-meta', '');
          resC.style.cssText = 'width:100%;margin-top:8px;white-space:pre-wrap;line-height:1.7;';
          var genOut = el('div', 'ling-draft-out', '');
          genOut.style.cssText = 'width:100%;';
          cardC.appendChild(resC);
          cardC.appendChild(genOut);
          g.appendChild(cardC);

          // —— 导入记录:每次把历史请进门都留一笔账 ——
          var cardD = el('div', 'scan-zone');
          cardD.style.cssText = 'padding:12px 14px;border:1px dashed var(--lg-border);border-radius:12px;';
          var logHead = el('div', 'm-meta');
          logHead.style.cssText = 'display:flex;align-items:center;gap:8px;';
          logHead.appendChild(el('span', null, '📜 导入记录(最近 50 条,自动留档)'));
          var bLogRefresh = el('button', null, '刷新');
          bLogRefresh.type = 'button';
          bLogRefresh.style.cssText = 'min-height:24px;padding:0 10px;font-size:12px;';
          logHead.appendChild(bLogRefresh);
          cardD.appendChild(logHead);
          var logOut = el('div', 'm-meta', '');
          logOut.style.cssText = 'width:100%;margin-top:6px;white-space:pre-wrap;line-height:1.7;max-height:190px;overflow:auto;';
          cardD.appendChild(logOut);
          g.appendChild(cardD);
          body.appendChild(g);

          var importLogSeq = 0;   // F-06 修复:导入日志世代守卫(照抄 libSeq 模式,见 :4445)
          function renderImportLog() {
            var token = ++importLogSeq;
            api('/import/history').then(function (r) {
              if (token !== importLogSeq) return;   // 迟到的旧应答:丢弃(不把上一次的结果画进这一次)
              logOut.textContent = '';
              if (!r || !r.ok || !r.items || !r.items.length) {
                logOut.appendChild(el('div', 'm-empty', '还没有导入记录 —— 从上面把一段历史请进来,这里就会留账。'));
                return;
              }
              r.items.slice(0, 20).forEach(function (it) {
                logOut.appendChild(el('div', null, it.line || ''));
              });
              if (r.items.length > 20) logOut.appendChild(el('div', 'm-meta', '(仅显示最近 20 条)'));
            }).catch(function () {
              if (token !== importLogSeq) return;   // 同理:迟到的失败也不许凭空写新视图
              logOut.textContent = '记录加载失败(网关不可达)';
            });
          }
          bLogRefresh.onclick = renderImportLog;
          renderImportLog();

          // 深摘(轮询)与 genesis 流程;草稿制:候选加入草稿 → 带去人格中心人审(乙方案)
          var pollTimer = null;
          var draftIntro = null;   // {aiTitle}
          var draftName = null;    // {aiName}
          var draftDuty = null;    // {duty}(第 5 键 duties → 单选一条;仍是草稿,终审在人格中心)
          var draftHints = [];     // {label,text}(语气建议/相处观察)
          var hintBtns = [];
          var introBtns = [];
          var nameBtns = [];
          var dutyBtns = [];
          // ⚠️ 必须**每次现取**:这个标签在异步流程里会被反复写回按钮(见 runBatch/poll/finishBatch)。
          //    存成一个常量 = 把旧代词钉死在里面,重画过的按钮会被下一次赋值再写回旧代词。
          function RUN_LABEL() { return she('让她读未读过的会话'); }
          function draftSummary() {
            var parts = [];
            if (draftIntro) parts.push('自述(1)');
            if (draftName) parts.push('名字:' + draftName.aiName);
            if (draftDuty) parts.push('职责:' + draftDuty.duty);
            if (draftHints.length) parts.push(she('她的话:') + draftHints.map(function (h) { return h.label; }).join('+'));
            return parts.length ? parts.join(' · ') : '';
          }
          function statusLine(st) {
            var okN = (st.done || []).filter(function (d) { return d.ok; }).length;
            var bad = (st.done || []).filter(function (d) { return !d.ok; }).map(function (d) {
              return d.id + (d.reason === 'below-min' ? '(短会话,无需深摘)' : '(' + (d.reason || '?') + ')');
            }).slice(0, 4).join('、');
            return { okN: okN, bad: bad };
          }
          function runBatch() {
            bRun.disabled = true;
            bRun.textContent = '启动中…';
            resC.textContent = '';
            api('/deep/run-import', { method: 'POST', body: {} }).then(function (r) {
              if (!r || !r.ok) {
                bRun.disabled = false;
                if (r && r.reason === 'none') {
                  // 全部已读不是失败:直接可让她介绍自己(短会话以片段参与,无需深摘)
                  bRun.textContent = '已全部读过';
                  bRun.disabled = true;
                  bGen.style.display = '';
                  resC.textContent = she('她已读过(或无需浓缩)这段历史里的所有会话 —— 让她试着介绍自己吧。');
                  return;
                }
                bRun.textContent = RUN_LABEL();
                resC.textContent = '✗ ' + ((r && r.message) || '启动失败');
                return;
              }
              poll();
            }).catch(function () {
              bRun.disabled = false;
              bRun.textContent = RUN_LABEL();
              resC.textContent = '✗ 启动失败(网关不可达)';
            });
          }
          function poll() {
            api('/deep/run-status').then(function (st) {
              if (!st || !st.ok) { bRun.disabled = false; bRun.textContent = RUN_LABEL(); resC.textContent = '状态不可达,请重试'; return; }
              if (st.running) {
                var doneN = st.done ? st.done.length : 0;
                var pct = st.total > 0 ? Math.round((doneN / st.total) * 100) : 0;
                // 整句一起过 she()(中间两个是数字)⇒ 这一段进 SHE_VALS,换代词时这条读数就地重画
                resC.textContent = she('她正在读这段历史… 已完成 ' + doneN + ' / 本轮共 ' + st.total + ' · ' + pct + '%(每条约几秒,请稍候)');
                pollTimer = setTimeout(poll, 1500);
                return;
              }
              finishBatch(st);
            }).catch(function () {
              pollTimer = setTimeout(poll, 1500);
            });
          }
          function finishBatch(st) {
            bRun.disabled = false;
            bRun.textContent = RUN_LABEL();
            var s = statusLine(st);
            var lines = ['✓ 读完 ' + st.total + ' 条长会话:成功 ' + s.okN + ' 条' + (s.bad ? ' · ' + s.bad : '')];
            lines.push(s.okN > 0
              ? she('她已读过其中的一部分 —— 现在可以让她试着介绍自己了(短会话会以原文片段参与,不会缺席)。')
              : she('历史多为短会话(无需深摘)—— 仍可让她按已有记忆试着介绍自己。'));
            bGen.style.display = '';
            resC.textContent = lines.join('\n');
          }
          bRun.onclick = runBatch;
          bGen.onclick = function () {
            bGen.disabled = true;
            var old = bGen.textContent;
            bGen.textContent = she('她在想怎么开口…');
            resC.textContent = '';
            genOut.textContent = '';
            draftIntro = null;
            draftName = null;
            draftDuty = null;
            draftHints = [];
            hintBtns = [];
            api('/persona/genesis', { method: 'POST', body: { scope: selScope.value } }).then(function (r) {
              bGen.disabled = false;
              bGen.textContent = old;
              if (!r || !r.ok) {
                resC.textContent = '✗ ' + ((r && r.message) || '仪式失败');
                // 显式选了「只读刚导入的这段」而它为空:只**建议**,不替他把来源切过去 ——
                // 读哪几段历史是他的主权,程序自动扩大范围就是越界(红队审计 2026-10-27)。
                if (r && r.suggested && r.suggested.scope === 'all') {
                  resC.textContent += '\n\n「刚导入的历史」里没有可用素材,但「全部记忆」里有 ' + r.suggested.sampled + ' 条 —— 把上面的来源切到「读全部记忆」,再点一次即可。';
                }
                return;
              }
              resC.textContent = (r.scope === 'all'
                ? she('她翻遍了全部记忆,按生活/情感加权选出 ' + r.sampled + ' 条样本 —— 以下是她想对你说的话;挑中意的加入草稿,带去人格中心人审:')
                : she('她读了刚导入的这段历史(' + r.sampled + ' 条)—— 以下是她想对你说的话;挑中意的加入草稿,带去人格中心人审:'));
              renderGenesis(r.result);
            }).catch(function () { bGen.disabled = false; bGen.textContent = old; resC.textContent = '✗ 仪式失败(网关)'; });
          };
          function renderGenesis(result) {
            if (!result) return;
            genOut.textContent = '';
            introBtns = [];
            nameBtns = [];
            dutyBtns = [];
            hintBtns = [];
            var rst = result;
            function head(t) {
              var d = el('div', 'm-meta');
              d.style.cssText = 'font-weight:700;opacity:.95;margin:10px 0 4px;';
              d.textContent = t;
              return d;
            }
            function pickBtn(isSel, label, onToggle) {
              var b = el('button', isSel ? 'primary' : null, label);
              b.type = 'button';
              b.onclick = function () { onToggle(); };
              return b;
            }
            function setPickState(btn, picked) {
              btn.textContent = picked ? '已选 · 点此取消' : '加入草稿';
              btn.className = picked ? 'primary' : '';
            }
            if (rst.self_intros && rst.self_intros.length) {
              genOut.appendChild(head(she('她对自己的介绍(单选一段加入草稿)')));
              var introPicked = [false, false, false];
              rst.self_intros.forEach(function (s, i) {
                var line = el('div', 'ling-draft-item');
                line.style.cssText = 'display:flex;gap:8px;align-items:flex-start;margin:5px 0;font-size:13px;';
                var txt = el('span', null, '自述 ' + (i + 1) + ': ' + s);
                txt.style.cssText = 'flex:1;line-height:1.6;opacity:.95;white-space:pre-wrap;';
                var bt = el('button', null, '加入草稿');
                bt.onclick = function () {
                  if (introPicked[i]) {
                    introPicked[i] = false;
                    if (draftIntro && draftIntro.aiTitle === s) draftIntro = null;
                  } else {
                    introPicked.forEach(function (_, j) { introPicked[j] = j === i; });
                    draftIntro = { aiTitle: s };
                  }
                  introPicked.forEach(function (p, j) {
                    var btn = introBtns[j];
                    if (btn) setPickState(btn, p);
                  });
                  refreshDraftBar();
                };
                introBtns.push(bt);
                line.appendChild(txt);
                line.appendChild(bt);
                genOut.appendChild(line);
              });
            }
            if (rst.name_pairs && rst.name_pairs.length) {
              genOut.appendChild(head(she('她建议的名字(单选一组加入草稿)')));
              var namePicked = [false, false, false];
              rst.name_pairs.forEach(function (p, i) {
                var line = el('div', 'ling-draft-item');
                line.style.cssText = 'display:flex;gap:8px;align-items:center;margin:5px 0;font-size:13px;';
                var txt = el('span', null, '正式名「' + p.formal + '」 / 昵称「' + (p.nick || '—') + '」');
                txt.style.cssText = 'flex:1;opacity:.95;';
                var bt = el('button', null, '加入草稿');
                bt.onclick = function () {
                  if (namePicked[i]) {
                    namePicked[i] = false;
                    draftName = null;
                  } else {
                    namePicked.forEach(function (_, j) { namePicked[j] = j === i; });
                    draftName = { aiName: p.formal + (p.nick ? '/' + p.nick : '') };
                  }
                  namePicked.forEach(function (p2, j) {
                    var btn = nameBtns[j];
                    if (btn) setPickState(btn, p2);
                  });
                  refreshDraftBar();
                };
                nameBtns.push(bt);
                line.appendChild(txt);
                line.appendChild(bt);
                genOut.appendChild(line);
              });
            }
            // 第 5 类草稿:职责(1.5.2 I-5)。起草权在她,终审在你 —— 这里只做候选挑选,
            // 选中的仍只是草稿,要带去人格中心填进「职业 / 职责 / 责任」并保存才算数(约束 A:机制不落盘)。
            if (rst.duties && rst.duties.length) {
              genOut.appendChild(head(she('她承担的/擅长的事(单选一条加入草稿)')));
              var dutyPicked = [false, false, false];
              rst.duties.forEach(function (d, i) {
                var line = el('div', 'ling-draft-item');
                line.style.cssText = 'display:flex;gap:8px;align-items:flex-start;margin:5px 0;font-size:13px;';
                var txt = el('span', null, d);
                txt.style.cssText = 'flex:1;line-height:1.6;opacity:.95;white-space:pre-wrap;';
                var bt = el('button', null, '加入草稿');
                bt.onclick = function () {
                  if (dutyPicked[i]) {
                    dutyPicked[i] = false;
                    if (draftDuty && draftDuty.duty === d) draftDuty = null;
                  } else {
                    dutyPicked.forEach(function (_, j) { dutyPicked[j] = j === i; });
                    draftDuty = { duty: d };
                  }
                  dutyPicked.forEach(function (p, j) {
                    var btn = dutyBtns[j];
                    if (btn) setPickState(btn, p);
                  });
                  refreshDraftBar();
                };
                dutyBtns.push(bt);
                line.appendChild(txt);
                line.appendChild(bt);
                genOut.appendChild(line);
              });
              var dutyNote = el('div', 'm-meta', '');
              dutyNote.style.cssText = 'margin:2px 0 4px;opacity:.8;';
              dutyNote.textContent = she('若某条读起来像"我应当/我必须/我的任务/我的责任是/我被要求/请让我负责",那是授权口吻(把她写成"被授权者",不是"她自己是什么")—— 别人的话不该长在她身上,建议不选它。');
              genOut.appendChild(dutyNote);
            }
            function hintRow(label, text) {
              if (!text) return;
              genOut.appendChild(head(she(label + '(可加入草稿,到人格中心后作为"她的话"记入习惯)')));
              var line = el('div', 'ling-draft-item');
              line.style.cssText = 'display:flex;gap:8px;align-items:flex-start;margin:5px 0;font-size:13px;';
              var txt = el('span', null, text);
              txt.style.cssText = 'flex:1;line-height:1.6;opacity:.95;white-space:pre-wrap;';
              var picked = false;
              var bt = el('button', null, '加入草稿');
              bt.onclick = function () {
                picked = !picked;
                if (picked) draftHints.push({ label: label, text: text });
                else draftHints = draftHints.filter(function (h) { return h.text !== text; });
                setPickState(bt, picked);
                refreshDraftBar();
              };
              hintBtns.push(bt);
              line.appendChild(txt);
              line.appendChild(bt);
              genOut.appendChild(line);
            }
            hintRow('语气建议', rst.tone_advice);
            hintRow('相处观察', rst.observations);
            // 草稿条 + 去人格中心
            var draftBar = el('div', 'ling-seal');
            draftBar.style.cssText = 'margin:12px 0 2px;';
            var barTxt = el('span', 'st', '草稿:尚未选择');
            draftBar.appendChild(barTxt);
            var bCarry = el('button', 'primary', '带着草稿去人格中心人审');
            bCarry.type = 'button';
            bCarry.disabled = true;
            bCarry.onclick = function () {
              openPersonaEditor({
                aiName: draftName ? draftName.aiName : undefined,
                aiTitle: draftIntro ? draftIntro.aiTitle : undefined,
                duty: draftDuty ? draftDuty.duty : undefined,
                hints: draftHints.slice(),
              });
            };
            draftBar.appendChild(bCarry);
            genOut.appendChild(draftBar);
            function refreshDraftBar() {
              var t = draftSummary();
              barTxt.textContent = t ? '草稿:' + t : '草稿:尚未选择';
              bCarry.disabled = !(draftIntro || draftName || draftDuty || draftHints.length);
            }
            var guide2 = el('div', 'm-meta', '');
            guide2.style.cssText = 'margin-top:6px;opacity:.8;';
            guide2.textContent = she('tips:自述/名字会在人格中心对应字段旁显示「她建议 … [填入]」;语气建议与相处观察会作为"她的话"出现在人格中心,可一键「认可这条习惯」(自由成长,无需手术)。已定型字段填入前需先手术。');
            genOut.appendChild(guide2);
            refreshDraftBar();
          }
          var pendingItems = null; // 客户端只做结构切分,schema 校验在服务端
          var currentFileName = ''; // 记文件名,导入记录里留账
          function splitDoc(text) {
            var t = String(text || '');
            if (!t.trim()) return { items: [], note: '文件为空' };
            var first = t.trim().charAt(0);
            if (first === '[' || first === '{') {
              var obj = JSON.parse(t); // 抛错向上报
              if (Array.isArray(obj)) return { items: obj, note: '' };
              if (obj && Array.isArray(obj.sessions)) return { items: obj.sessions, note: '' };
              throw new Error('JSON 需为数组或 {"sessions":[...]}');
            }
            var items = [];
            var bad = 0;
            t.split('\n').forEach(function (line) {
              var s = line.trim();
              if (!s) return;
              try { items.push(JSON.parse(s)); } catch { bad += 1; }
            });
            if (!items.length) throw new Error('JSONL 中没有可解析的行' + (bad ? '(损坏 ' + bad + ' 行)' : ''));
            return { items: items, note: bad ? ('忽略损坏行 ' + bad + ' 条') : '' };
          }
          function preview() {
            var f = fileInput.files && fileInput.files[0];
            if (!f) return;
            currentFileName = f.name || '';
            resB.textContent = '读取文件…';
            var reader = new FileReader();
            reader.onload = function () {
              try {
                var doc = splitDoc(String(reader.result));
                if (doc.note) resB.textContent = doc.note + '\n';
                pendingItems = doc.items;
                resB.textContent = (resB.textContent || '') + '解析到会话 ' + doc.items.length + ' 条 —— 点击下方「确认导入」分批写入(按体量切批,单批 ≤' + (BATCH_MAX_BYTES / 1024 / 1024) + ' MB)。';
                bGo.textContent = '确认导入(' + doc.items.length + ' 条)';
                bGo.disabled = false;
              } catch (e) {
                resB.textContent = '✗ 解析失败:' + e.message;
                pendingItems = null;
                bGo.disabled = true;
              }
            };
            reader.readAsText(f);
          }
          bGo.onclick = function () {
            if (!pendingItems || !pendingItems.length) return;
            bGo.disabled = true;
            var old = bGo.textContent;
            var items = pendingItems;
            pendingItems = null;
            // tooBig = 单条自身超限被跳过的条数(C-1):**已知且可解释**,与 errors(意外)分开记,
            // 但必须在 finish() 汇总里如实显示 —— 不显示就是静默丢数据。
            // foldSkippedRaw(A,2026-09-30)= 折叠时"因为目标会话**已有原文**而**没有替换**的轮数":
            // 同一档"已知且可解释的跳过",同样必须说出来(finish() 里有一行专门交代它)。
            var totals = { newRows: 0, refreshed: 0, upgraded: 0, folded: 0, removedImport: 0, foldSkippedRaw: 0, accepted: 0, rejected: 0, degraded: 0, degradedReasons: {}, errors: 0, tooBig: 0 };
            var rejPreview = [];
            var sentBytes = 0; // 已送字节(累计;C2 双口径进度用)
            // 一次导入 = 一条账:runId 贯穿全部批,at = 导入开始时刻(服务端固定后不再变动)
            var runId = 'imp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
            var startedAt = Date.now();
            var idx = 0;
            function reportError() {
              api('/import/log', {
                method: 'POST',
                body: { runId: runId, at: startedAt, file: currentFileName, errors: 1 },
              }).catch(function () {});
            }
            // #10(2026-09-29):被跳过的"单条过大"要进**持久账本**(「接入历史 → 导入记录」)。
            //   ⚠️ 语义:它记的是"**跳过**"、不是"失败" —— 所以这一笔**不带 `errors`**
            //   (端点里 `errors` 的旧语义是 `max(1, ...)`:带上它就等于把"已知跳过"混成"失败批";
            //   而当初正是因为那条通路只认 errors,C-1 只能**故意不报** ⇒ 账本上完全看不出有东西被跳过)。
            //   名字与界面点名**同源**(同一个三级退路 title → name →「未命名」),最多 5 条(端点还会再截一次)。
            //   收尾时发**一次**(不是每条一发);失败不重试、不影响界面 —— 与 reportError 同款"尽力而为"。
            var skippedNames = [];
            function reportTooBig() {
              if (!totals.tooBig) return;
              api('/import/log', {
                method: 'POST',
                body: {
                  runId: runId, at: startedAt, file: currentFileName,
                  tooBig: totals.tooBig, tooBigNames: skippedNames.slice(0, 5),
                },
              }).catch(function () {});
            }
            function next() {
              var chunk = takeChunk(items, idx); // C1:条数 × 字节双限(字节口径见 takeChunk 注释)
              if (!chunk.list.length) return finish();
              var chunkStart = idx; // C4:本批起始下标(0-based)⇒ 拒绝序号 = chunkStart + rj.i + 1
              idx = chunk.next;
              sentBytes += chunk.bytes;
              resB.textContent = '导入中…' + Math.min(idx, items.length) + '/' + items.length + ' 条 · 已送 ' + fmtBytes(sentBytes);
              api('/import/file/batch', {
                method: 'POST',
                body: { items: chunk.list, file: currentFileName, runId: runId, at: startedAt },
              }).then(function (r) {
                if (r && r.ok) {
                  totals.accepted += r.accepted || 0;
                  totals.newRows += r.newRows || 0;
                  totals.refreshed += r.refreshed || 0;
                  totals.upgraded += r.upgraded || 0;
                  totals.folded += r.folded || 0;
                  totals.removedImport += r.removedImport || 0;
                  // A(2026-09-30):折叠时"目标已有原文 ⇒ 这一轮没替换"的计数,照 upgraded/folded 同一写法累加
                  totals.foldSkippedRaw += r.foldSkippedRaw || 0;
                  totals.degraded += r.degraded || 0;
                  if (r.degradedReasons) {
                    Object.keys(r.degradedReasons).forEach(function (k) {
                      totals.degradedReasons[k] = (totals.degradedReasons[k] || 0) + (r.degradedReasons[k] || 0);
                    });
                  }
                  if (r.rejected && r.rejected.length) {
                    totals.rejected += r.rejected.length;
                    r.rejected.slice(0, 3).forEach(function (rj) {
                      var at = chunkStart + rj.i + 1; // C4:以【本批起始下标】为准(batch 已不存在)
                      if (rejPreview.length < 5) rejPreview.push('第 ' + at + ' 条:' + rj.reason);
                    });
                  }
                } else {
                  // C5:超限是可自愈的确定性失败,给可执行的人话(而不是让它烂成「(网关)」)。
                  // 上限数字**取自服务端回执**(413 体里带 limit),不在这边再写死一个 ——
                  // 两个地方各写一个"4 MB",将来改上限时必漂移;`4` 只作回执缺 limit 时的兜底。
                  var limMb = Number(r && r.limit) > 0 ? Math.round(Number(r.limit) / 1024 / 1024) : 4;
                  // C-1(2026-09-29):同一个 413 其实有两种,必须分开说 ——
                  //   ① 本批**只有 1 条** ⇒ 是【这一条自己】太大:takeChunk 已保证超限条单独成批,
                  //      所以"再切细一点"物理上不存在(单条不可再分)。它是**已知且可解释**的,
                  //      不是意外 ⇒ 记 totals.tooBig,不混进 errors;并且要点名报到哪一条、多大,
                  //      再说清"这条跳过、其余照常导入"(后面照常 next(),绝不因一条太大中止整次导入)。
                  //   ② 本批**多于 1 条** ⇒ 是切批没生效(真异常)⇒ 沿用旧文案,计入 errors。
                  // 判据只用**服务端回执**(reason==='too-large' + limit)与本批条数;
                  // 客户端**不镜像**服务端的字节上限(将来放宽上限不用改这里)。
                  if (r && r.reason === 'too-large' && chunk.list.length === 1) {
                    var one = chunk.list[0] || {};
                    var oneTitle = String(one.title || one.name || '').trim() || '未命名';
                    var oneBytes = chunk.bytes; // 退路:本批自报字节(含封套近似)
                    try { oneBytes = utf8Len(JSON.stringify(one)); } catch (e) { /* 循环引用等:用退路 */ }
                    totals.tooBig += 1;
                    if (skippedNames.length < 5) skippedNames.push(oneTitle);   // #10:账本点名用(最多 5 条)
                    if (rejPreview.length < 5) {
                      rejPreview.push('单条过大跳过:「' + oneTitle + '」这一条 ' + fmtBytes(oneBytes) + '(' + oneBytes + ' B)'
                        + ' —— 它自己就在单次上限 ' + limMb + ' MB 之上,导入通道装不下(不是文件坏了,是这条太长,拆文件也拆不开它);'
                        + '这条已跳过,其余会话照常导入');
                    }
                  } else {
                    totals.errors += 1;
                    reportError();
                    if (rejPreview.length < 5) {
                      if (r && r.reason === 'too-large') {
                        rejPreview.push('批失败:这一批太大(服务端单次上限 ' + limMb + ' MB),请把导出文件拆小后再导');
                      } else {
                        rejPreview.push('批失败:' + ((r && (r.message || r.error || r.reason)) || '未知'));
                      }
                    }
                  }
                }
                next();
              }).catch(function () {
                totals.errors += 1;
                reportError();
                if (rejPreview.length < 5) rejPreview.push('批失败(网关)');
                next();
              });
            }
            function finish() {
              bGo.disabled = false;
              bGo.textContent = old;
              // S5(2026-09-17 导入诚实化):「有壳无肉」时绝不说"✓ 导入完成"。
              // 旧文案把"对话解析不出来"说成"降级为轻量",用户以为导入成功了,其实正文一条没进。
              // C-1(2026-09-29)按同一口径补一档:**有会话因单条过长被跳过**时,同样绝不说"✓ 导入完成"。
              var shell = totals.degraded || 0;
              var skipped = totals.tooBig || 0;
              // A(2026-09-30):折叠时"因为目标会话已有原文而**没有替换**的轮数"。
              // 它不是失败、也没有丢东西(保住的是对方原有的真原文),但**必须说出来** —— 静默不可接受。
              var notReplaced = totals.foldSkippedRaw || 0;
              var why = Object.keys(totals.degradedReasons).map(function (k) {
                return k + ' ×' + totals.degradedReasons[k];
              }).join(';');
              var lines = [];
              if (shell) {
                lines.push('⚠ 导入不完全:写入 ' + totals.newRows + ' 条 · 刷新 ' + totals.refreshed + ' 条,其中 ' +
                  shell + ' 条只有标题、没有对话正文');
                lines.push('  原因:' + (why || '文件里的对话格式没能认出来') +
                  ' —— 这些记忆暂时只有壳,深摘也补不出内容。');
              } else if (skipped) {
                lines.push('⚠ 导入不完全:写入新记忆 ' + totals.newRows + ' 条 · 刷新已有 ' + totals.refreshed + ' 条,另有 ' +
                  skipped + ' 条会话单条太长、没能通过导入通道(已跳过,见下)');
                lines.push('  这不是文件坏了:是那几条会话自己就超过了单次上限 —— 拆小导出文件也拆不开单条。');
              } else {
                lines.push('✓ 导入完成:写入新记忆 ' + totals.newRows + ' 条 · 刷新已有 ' + totals.refreshed + ' 条' +
                  (totals.upgraded ? ' · 补全对话原文 ' + totals.upgraded + ' 条' : '') +
                  (totals.folded ? ' · 并入网页端历史 ' + totals.folded + ' 条(含对话原文)' : '') +
                  (totals.removedImport ? ' · 清理重复副本 ' + totals.removedImport + ' 条' : ''));
              }
              lines.push('  校验通过 ' + totals.accepted + ' · 拒绝 ' + totals.rejected + (totals.errors ? ' · 批错误 ' + totals.errors : '') + (skipped ? ' · 单条过大跳过 ' + skipped : ''));
              // A(2026-09-30):折叠时"没替换"的那几轮必须有一行人话(静默不可接受)。
              // 措辞要点:① 说清**为什么**(该会话在网页端旧库里已经有原文);② 说清**不是失败、也没丢东西**
              // (保住的是原有的真原文,是**更安全**的那一边);③ 与 `⚠` 那两档分开 —— 那两档是真的不完全,这档不是。
              if (notReplaced) {
                lines.push('  ⓘ 另有 ' + notReplaced + ' 轮原文没有替换:这些会话在网页端旧库里已经有原文了 —— '
                  + '保留原有的那份、不覆盖它(不是失败,也没有丢东西)。');
              }
              rejPreview.forEach(function (x) { lines.push('  ⚠ ' + x); });
              // 收尾句只在"全好"时打(S5/C-1 的诚实化口径)。
              // A(2026-09-30):有"没替换"的轮次同样不算全好 —— 那几轮的正文确实没进这一侧的库,
              // 不能一边少进一边说"她开始读这些日子了"。⚠️ 这一层**写成内层判断**而不是往上面那行
              // 守卫里再加一个 `&&`:那一行的字面形态被 `tests/client-batch.test.mjs:219` 的 T7 源码护栏
              // 逐字盯着(`!totals.errors && !skipped && totals.accepted && !shell`),往里塞条件会让那条
              // 既有断言变红 —— 而它守的正是同一个口径(有跳过就不打"全都好"的收尾句)。
              if (!totals.errors && !skipped && totals.accepted && !shell) {
                if (!notReplaced) lines.push(she('她开始读这些日子了 —— 深摘要会在后台按热度慢慢补齐。'));
              }
              resB.textContent = lines.join('\n');
              renderImportLog();
              reportTooBig();   // #10:有跳过就记一笔账(不带 errors;见 reportTooBig 上方的注释)
            }
            next();
          };
          fileInput.onchange = preview;
        }

        // ---------------- 图书馆(独立库,不与记忆混排) ----------------
        // 为什么另立一格状态(见 st.lib)而不是塞进既有字段:图书馆是**另一套存储**
        // (library.db / LibraryStore)——判据是"有源可对账":条目 = 值 + 出处 + 取数时间 + 核对规格。
        // 它零注入(不参与开场装配、不进 L1、不与记忆条目混排),所以本标签**不读任何记忆端点**,
        // 也不做迁移/种子填充(契约 §Permanent Boundary:存进记忆库的数据永不迁进图书馆)。
        //
        // 三条从契约直接落下来的界面口径(写在这里,免得后来的人"顺手"改掉):
        //   ① 只读字段(content_hash / state / checked_state / checked_at / 修订链)只**展示**;
        //      提交体里绝不带它们 —— 带了会被 store 以 readonly_field 拒(拒绝而非静默剥离,
        //      所以"顺手清掉再提交"这条路不存在)。
        //   ② 检索回执**没有 total**(只有 count/nextOffset/truncated,library-store.js:1298-1309)
        //      ⇒ 界面只说"本页几条 + 还有没有更多",绝不把本页条数说成"共 N 条"。
        //   ③ state=ok 只代表"**声明的那一处比较**与源一致"(契约 §Checker Surface 末句),
        //      不代表正文/解释/整条资料为真 —— 这句原文照搬到界面上。
        // 安全:全部资料文本与错误都经 el() 的 textContent 出口(本文件一处 innerHTML 都没有);
        //      资料里写 <img onerror=…> 只会是**字符**,不会变成节点。
        var LIB_CAT = { 'standard-value': '标准值', boundary: '边界', 'project-spec': '项目规格', 'external-api': '外部接口' };
        var LIB_SRC = { standard: '标准', 'official-doc': '官方文档', manual: '人工', 'our-code': '自有代码', web: '网页' };
        var LIB_ST = { active: '有效', superseded: '已被新版取代', withdrawn: '已撤下' };
        var LIB_CK = { ok: '一致', wrong: '不一致', unknown: '未能判定' };
        var LIB_CMP = { exact: 'exact(逐字节)', 'text-lf': 'text-lf(只归一 CRLF/CR)' };
        // 三个竞态令牌(单调递增整数)。为什么必须有:一次点击 = 一个异步往返,而面板是**同一个
        // body 反复重画**的 —— 没有令牌时,先发的慢应答会后到,把后来那份内容顶掉(串条目/串列表)。
        var libSeq = 0;        // 检索
        var libDetailSeq = 0;  // 条目详情 / 修订链 / 核对留痕
        var libActionSeq = 0;  // 写操作(新建/修订/撤下/核对)

        function libMap(map, key, fallback) {
          if (key === null || key === undefined || key === '') return fallback || '—';
          return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : String(key);
        }
        /** 失败回执的人话:`message` 优先(后端写得更准),`reason` 是机器码,**两个都留着**。 */
        function libWhy(r, fallback) {
          if (!r) return fallback;
          var m = r.message ? String(r.message) : '';
          var c = r.reason ? String(r.reason) : '';
          if (m && c) return m + '(' + c + ')';
          return m || c || fallback;
        }
        function libHash(h) {
          var s = String(h || '');
          return s === '' ? '—' : (s.length > 26 ? (s.slice(0, 18) + '…' + s.slice(-6)) : s);
        }
        function libShow(v) {
          return String(v === null || v === undefined || v === '' ? '—' : v);
        }
        function libKV(grid, label, value, mono) {
          grid.appendChild(el('div', 'k', label));
          grid.appendChild(el('div', mono ? 'lib-mono' : null, libShow(value)));
          return grid;
        }
        function libStat() {
          var L = st.lib;
          var s = L.status && L.status.store ? L.status.store : null;
          var t = s && s.items ? Number(s.items.total) : null;
          return Number.isFinite(t) ? t : null;
        }
        function libSpecText(spec) {
          if (spec === null || spec === undefined) return '(null —— 这条不可核对:没有声明任何可机械比较的东西)';
          try { return JSON.stringify(spec, null, 2); } catch (e) { return '(规格无法序列化)'; }
        }

        // ---- 状态栏:不可用/未启用必须**显式**,且与"零命中"分开说 ----
        function libStatusBox() {
          var L = st.lib;
          if (!L.statusLoaded) return el('div', 'lib-status', '正在读取图书馆状态…');
          var r = L.status, tone = 'ok', text = '';
          if (L.statusErr || !r) {
            tone = 'bad';
            text = '图书馆状态读不到(' + (L.statusErr || '网关没有回执') + ')。若下面的检索也失败,说明网关/运行时整体不可达,而不是"图书馆是空的"。';
          } else if (r.ok === false) {
            tone = 'bad';
            text = '图书馆不可用:' + libWhy(r, '运行时未给出原因');
          } else if (r.enabled === false) {
            tone = 'warn';
            text = '图书馆未启用(配置 library.enabled = false)—— 记忆与其余四个标签不受影响。';
          } else if (r.available === false) {
            tone = 'bad';
            text = '图书馆不可用:' + libWhy(r, '存储或裁判员未就绪');
          } else {
            var s = (r.store && r.store.ok !== false) ? r.store : null;
            var c = r.checker || null;
            var bits = [];
            if (s && s.items) {
              bits.push('条目 ' + Number(s.items.total || 0)
                + '(有效 ' + Number(s.items.active || 0) + ' / 已取代 ' + Number(s.items.superseded || 0)
                + ' / 已撤下 ' + Number(s.items.withdrawn || 0) + ')');
            }
            if (s && s.checks) bits.push('核对留痕 ' + Number(s.checks.total || 0) + ' 条(已采纳 ' + Number(s.checks.adopted || 0) + ')');
            if (c) {
              bits.push('裁判员' + (c.closed ? '已关闭' : '就绪')
                + (Number(c.activeCount) > 0 ? '(在飞 ' + Number(c.activeCount) + ')' : '')
                + ' · 传输 ' + (c.transport || '?')
                + ' · 源根 ' + Number(c.codeRootCount || 0) + ' 个 / 官方 URL ' + Number(c.officialUrlCount || 0) + ' 条');
            }
            text = '图书馆可用' + (bits.length ? ' · ' + bits.join(' · ') : '');
          }
          var box = el('div', 'lib-status ' + tone);
          box.appendChild(el('div', null, text));
          box.appendChild(el('div', 'm-meta',
            '图书馆是独立于记忆库的另一套存储:不参与开场注入、不与记忆条目混排。'
            + '这里只放"有源可对账"的资料(值 + 出处 + 取数时间 + 核对规格),'
            + '核对只认证声明的那一处比较,不认证正文或解释。'));
          return box;
        }
        function libLoadStatus(force) {
          var L = st.lib;
          // 读在飞时又来了写动作 ⇒ 记一笔"读完再补一次":直接 return 会把这次失效请求**吞掉**,
          // 屏幕上就留下"写之后统计不动"(2026-10-07 真机缺陷的同一个缝)。
          if (L.statusLoading) { if (force) L.statusAgain = true; return; }
          if (L.statusLoaded && !force) return;
          L.statusLoading = true;
          var done = function (r, err) {
            L.statusLoading = false;
            L.statusLoaded = true;
            L.status = r || null;
            L.statusErr = err || (r ? '' : '网关没有回执');
            if (st.tab === 'library') renderLibrary();
            if (L.statusAgain) { L.statusAgain = false; libLoadStatus(true); }
          };
          api('/library/status').then(function (r) { done(r, ''); })
            .catch(function () { done(null, '网关不可达'); });
        }

        // ---- 表单:字段值一律存在 st.lib.form 里 ⇒ 出错重画**不抹掉**主人填的东西 ----
        function libBlankForm() {
          return {
            title: '', body: '', category: 'standard-value', source_kind: 'manual',
            source_ref: '', as_of: '', version: '', conditions: '',
            specMode: 'builder', specKind: 'none', start: '1', end: '1', pointer: '',
            expectedText: '', expectedJson: '', comparison: 'exact', specJson: '',
          };
        }
        function libFormFromItem(it) {
          var f = libBlankForm();
          f.title = it.title || '';
          f.body = it.body || '';
          f.category = it.category || 'standard-value';
          f.source_kind = it.source_kind || 'manual';
          f.source_ref = it.source_ref || '';
          f.as_of = it.as_of || '';
          f.version = it.version === null || it.version === undefined ? '' : String(it.version);
          f.conditions = it.conditions === null || it.conditions === undefined
            ? '' : (typeof it.conditions === 'string' ? it.conditions : JSON.stringify(it.conditions, null, 2));
          var sp = it.check_spec;
          if (sp && sp.locator) {
            f.comparison = sp.comparison === 'text-lf' ? 'text-lf' : 'exact';
            if (sp.locator.kind === 'lines') {
              f.specKind = 'lines';
              f.start = String(sp.locator.start);
              f.end = String(sp.locator.end);
              f.expectedText = typeof sp.expected === 'string' ? sp.expected : JSON.stringify(sp.expected);
            } else if (sp.locator.kind === 'json-pointer') {
              f.specKind = 'json-pointer';
              f.pointer = String(sp.locator.pointer === undefined ? '' : sp.locator.pointer);
              f.expectedJson = JSON.stringify(sp.expected === undefined ? null : sp.expected, null, 2);
            }
          }
          f.specJson = (sp === null || sp === undefined) ? 'null' : JSON.stringify(sp, null, 2);
          return f;
        }
        /** 必填 + as_of 形状(客户端先拦一道,免得把"我以为填了"发出去;服务端仍会再判一次)。 */
        function libFormProblems(f) {
          var out = [];
          if (!String(f.title || '').trim()) out.push('title 必填');
          if (String(f.body || '') === '') out.push('body 必填(正文不能为空)');
          if (!String(f.source_ref || '').trim()) out.push('source_ref 必填(没有出处就不许进图书馆)');
          var asOf = String(f.as_of || '').trim();
          if (asOf === '') out.push('as_of 必填(显式 ISO 日期或带 Z 的 UTC 时刻,不由创建时间推断)');
          else if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z)?$/.test(asOf)) {
            out.push('as_of 形状不对:要 YYYY-MM-DD,或带 Z 的 UTC 时刻(如 2026-10-06T00:00:00Z)');
          }
          return out;
        }
        /** conditions:空 = 不写;以 { 或 [ 开头按 JSON 解析,否则按纯文本(store 两种都收)。 */
        function libConditionsOf(f) {
          var raw = String(f.conditions || '').trim();
          if (raw === '') return { ok: true, value: undefined };
          if (raw.charAt(0) === '{' || raw.charAt(0) === '[') {
            try { return { ok: true, value: JSON.parse(raw) }; }
            catch (e) { return { ok: false, message: 'conditions JSON 解析失败:' + ((e && e.message) || '语法错误') }; }
          }
          return { ok: true, value: raw };
        }
        /** 核对规格:{ok:true,value}(null = 不可核)或 {ok:false,message}。**提交前**就要能报错。 */
        function libSpecProblems(f) {
          if (f.specMode === 'json') {
            var raw = String(f.specJson || '').trim();
            if (raw === '') return { ok: true, value: null };
            var v;
            try { v = JSON.parse(raw); }
            catch (e) { return { ok: false, message: '核对规格 JSON 解析失败:' + ((e && e.message) || '语法错误') }; }
            if (v === null) return { ok: true, value: null };
            if (typeof v !== 'object' || Array.isArray(v)) {
              return { ok: false, message: '核对规格只能是 JSON 对象或 null;有限格式:{locator:{kind,start,end|pointer},expected,comparison}' };
            }
            return { ok: true, value: v };
          }
          if (f.specKind === 'none') return { ok: true, value: null };
          if (f.specKind === 'lines') {
            var s = String(f.start === undefined ? '' : f.start).trim();
            var e2 = String(f.end === undefined ? '' : f.end).trim();
            if (!/^\d+$/.test(s) || !/^\d+$/.test(e2) || Number(s) < 1 || Number(e2) < Number(s)) {
              return { ok: false, message: 'lines 定位要 1 ≤ start ≤ end 的整数行号(现在是 start=' + libShow(s) + ' end=' + libShow(e2) + ')' };
            }
            if (f.comparison === 'text-lf' && typeof f.expectedText !== 'string') {
              return { ok: false, message: 'text-lf 只用于文本:expected 必须是文本' };
            }
            return {
              ok: true,
              value: {
                locator: { kind: 'lines', start: Number(s), end: Number(e2) },
                expected: String(f.expectedText === undefined ? '' : f.expectedText),
                comparison: f.comparison,
              },
            };
          }
          var p = String(f.pointer === undefined ? '' : f.pointer).trim();
          if (p !== '' && p.charAt(0) !== '/') return { ok: false, message: 'RFC 6901 指针必须以 / 开头(空串 = 整篇)' };
          if (/~(?![01])/.test(p)) return { ok: false, message: 'RFC 6901 指针里 ~ 只能出现在 ~0 / ~1 中' };
          var rawJ = String(f.expectedJson === undefined ? '' : f.expectedJson).trim();
          if (rawJ === '') return { ok: false, message: 'json-pointer 规格必须显式给 expected(JSON 值;null 也算显式)' };
          var ev;
          try { ev = JSON.parse(rawJ); }
          catch (e3) { return { ok: false, message: 'expected JSON 解析失败:' + ((e3 && e3.message) || '语法错误') }; }
          if (f.comparison === 'text-lf' && typeof ev !== 'string') {
            return { ok: false, message: 'text-lf 只用于文本:json-pointer 的 expected 得是 JSON 字符串(要逐字节比就用 exact)' };
          }
          return {
            ok: true,
            value: { locator: { kind: 'json-pointer', pointer: p }, expected: ev, comparison: f.comparison },
          };
        }

        // ---- 检索 ----
        function libSearch(offset) {
          var L = st.lib;
          var q = String(L.q || '').trim();
          L.err = '';
          L.notice = '';
          if (q === '') {
            // 服务端口径:空查询是**参数错误**(library-store.js:1268),不是"返回全部"。
            // 客户端先拦:不发这个注定失败、且容易被误读成"没有数据"的请求。
            L.err = '检索需要一个关键词:图书馆的检索不接受空查询(空查询会返回全部条目,那不是检索)。';
            if (st.tab === 'library') renderLibrary();
            return;
          }
          var token = ++libSeq;
          var off = Number(offset);
          L.offset = Number.isFinite(off) && off >= 0 ? off : 0;
          L.busy = true;
          if (st.tab === 'library') renderLibrary();
          api('/library/search?q=' + encodeURIComponent(q) + '&offset=' + L.offset + '&limit=' + L.limit)
            .then(function (r) {
              if (token !== libSeq) return;   // 迟到的旧应答:丢弃(不把上一次查询的结果画进这一次)
              L.busy = false;
              L.searchedOnce = true;
              if (!r || !r.ok) {
                L.items = [];
                L.nextOffset = null;
                L.truncated = false;
                L.err = '检索没有成功:' + libWhy(r, '网关没有回执') + '(这不等于"图书馆是空的")';
                if (st.tab === 'library') renderLibrary();
                return;
              }
              L.items = Array.isArray(r.items) ? r.items : [];
              L.nextOffset = r.nextOffset === null || r.nextOffset === undefined ? null : Number(r.nextOffset);
              L.truncated = !!r.truncated;
              L.offset = Number(r.offset === undefined ? L.offset : r.offset);
              if (st.tab === 'library') renderLibrary();
            })
            .catch(function () {
              if (token !== libSeq) return;
              L.busy = false;
              L.searchedOnce = true;
              L.items = [];
              L.nextOffset = null;
              L.truncated = false;
              L.err = '检索失败(网关不可达)—— 这不等于"图书馆是空的"。';
              if (st.tab === 'library') renderLibrary();
            });
        }

        // ---- 条目详情 + 修订链 + 核对留痕 ----
        function libOpenItem(id, keepNotice) {
          var L = st.lib;
          var token = ++libDetailSeq;
          L.view = 'item';
          L.itemId = id;
          L.item = null;
          L.detailErr = '';
          L.hist = null;
          L.checks = null;
          L.checkResult = null;
          L.checkErr = '';
          L.err = '';
          if (!keepNotice) L.notice = '';
          if (st.tab === 'library') renderLibrary();
          api('/library/item?id=' + encodeURIComponent(id)).then(function (r) {
            if (token !== libDetailSeq) return;
            if (!r || !r.ok) L.detailErr = '读取条目失败:' + libWhy(r, '网关没有回执');
            else if (!r.found) L.detailErr = '这条已不在库里(found=false)—— 可能已被物理处置或 id 不对。';
            else L.item = r.item || null;
            if (st.tab === 'library') renderLibrary();
          }).catch(function () {
            if (token !== libDetailSeq) return;
            L.detailErr = '读取条目失败(网关不可达)。';
            if (st.tab === 'library') renderLibrary();
          });
          libLoadHistory(id, 0, token);
          libLoadChecks(id, 0, token);
        }
        function libLoadHistory(id, offset, token) {
          var L = st.lib;
          var t = token === undefined ? ++libDetailSeq : token;
          api('/library/history?id=' + encodeURIComponent(id) + '&offset=' + offset + '&limit=' + L.limit)
            .then(function (r) {
              if (t !== libDetailSeq || L.itemId !== id) return;   // 已经切到别的条目:丢弃
              L.hist = (r && r.ok) ? r : null;
              if (r && !r.ok) L.detailErr = L.detailErr || ('读取修订链失败:' + libWhy(r, '网关没有回执'));
              if (st.tab === 'library') renderLibrary();
            })
            .catch(function () {
              if (t !== libDetailSeq || L.itemId !== id) return;
              L.hist = null;
              if (st.tab === 'library') renderLibrary();
            });
        }
        function libLoadChecks(id, offset, token) {
          var L = st.lib;
          var t = token === undefined ? ++libDetailSeq : token;
          api('/library/checks?id=' + encodeURIComponent(id) + '&offset=' + offset + '&limit=' + L.limit)
            .then(function (r) {
              if (t !== libDetailSeq || L.itemId !== id) return;
              L.checks = (r && r.ok) ? r : null;
              if (r && !r.ok) L.detailErr = L.detailErr || ('读取核对留痕失败:' + libWhy(r, '网关没有回执'));
              if (st.tab === 'library') renderLibrary();
            })
            .catch(function () {
              if (t !== libDetailSeq || L.itemId !== id) return;
              L.checks = null;
              if (st.tab === 'library') renderLibrary();
            });
        }
        /** status 是**一次性缓存**(见 libLoadStatus 的 `if (L.statusLoaded && !force) return;`)。
         *  所以**任何写动作之后都必须让它失效** —— 否则顶部「条目 / 留痕」统计会一直停在写之前的值,
         *  同页出现"结果盒是新的、统计还是旧的"两套读数(2026-10-07 真机实测的界面缺陷)。 */
        function libInvalidateStatus() {
          st.lib.statusLoaded = false;
          libLoadStatus(true);
        }
        /** 写动作之后把**同一条**受影响的三份读数(条目 / 修订链 / 留痕)重读一遍。
         *  ⚠️ 代次(token)必须**共享**:libLoadHistory / libLoadChecks 在缺 token 时各自 `++libDetailSeq`,
         *     连着调两次会让先发的那次当场作废(`t !== libDetailSeq` 直接 return)——
         *     实测会表现为"重读了但屏幕上没变",比不重读更难查。
         *  ⚠️ 本函数**不动** L.checkResult:那是本次操作的结果盒,清掉等于把刚做完的事从屏幕上撤了。
         *  条目重读失败**不改写**既有视图(下一次点开即真值),不在这里编一个折中状态。 */
        function libReloadDetail(id) {
          var L = st.lib;
          var token = ++libDetailSeq;
          api('/library/item?id=' + encodeURIComponent(id)).then(function (r) {
            if (token !== libDetailSeq || L.itemId !== id) return;   // 已经切走:丢弃
            if (r && r.ok && r.found) L.item = r.item || null;
            if (st.tab === 'library') renderLibrary();
          }).catch(function () { /* 读不到就保持现有视图,不猜 */ });
          libLoadHistory(id, 0, token);
          libLoadChecks(id, 0, token);
        }
        /** 列表那张「认证:未核对」标签是从 `L.items` 画的(renderLibList → libRow),
         *  而 `L.items` **只在 libSearch 里更新** ⇒ 重读详情/统计**不足以**让列表跟上:
         *    · 在**列表行**上点「核对」⇒ 行上的标签仍旧;
         *    · 从详情「← 返回列表」⇒ 返回的是一个**写之前的旧页**(撤下的还挂在列表里)。
         *  所以两处都要重跑当前检索。详情视图里不重跑:那会把主人正在看的条目连同滚动位置换掉。 */
        function libReloadList() {
          var L = st.lib;
          if (L.view === 'item') return;
          if (String(L.q || '').trim() === '') return;   // 检索不接受空查询:不发注定失败的请求
          libSearch(L.offset);
        }

        // ---- 核对(按钮;取消绝不伪成功)----
        function libCheck(it) {
          var L = st.lib;
          if (!it || !it.id || L.checking) return;
          var token = ++libActionSeq;
          L.checking = true;
          L.checkResult = null;
          L.checkErr = '';
          L.err = '';
          L.notice = '';
          if (st.tab === 'library') renderLibrary();
          api('/library/check', { method: 'POST', body: { id: it.id } }).then(function (r) {
            if (token !== libActionSeq) return;
            L.checking = false;
            if (!r) {
              L.checkErr = '核对没有回执(网关不可达)—— 不知道有没有写入,请刷新「核对留痕」再判断,不当作已核对。';
            } else if (r.cancelled) {
              L.checkErr = '已取消 —— 契约保证取消不写认证;界面不把它当成功(没有伪造一个 state)。';
            } else if (r.state === undefined || r.ok === false) {
              // 被拒(closed / in_flight / concurrency_limit / 存储面失败):**不算一次核对**。
              // 即使运行时给了 state(拒绝时它也是 'unknown'),也不把它当成"核对结果"渲染 ——
              // 那会把"没查"读成"查了但没判定"。recorded=false 一并写出来。
              L.checkErr = '核对未执行(这次没有写入任何认证):' + libWhy(r, '运行时未给出原因')
                + ' · recorded=' + (r.recorded ? 'true' : 'false');
            } else {
              L.checkResult = r;
              // 写动作之后把受影响的读数**全部**重读(2026-10-07 真机缺陷:只重读「留痕」会让同页
              // 出现两套读数 —— 结果盒/留痕是新的,条目标签、明细 checked_state、修订链计数、顶部统计还是旧的)。
              libReloadDetail(it.id);
              libInvalidateStatus();
              libReloadList();          // 在列表行上核对时:那一行的标签也要跟上(详情视图里自动跳过)
            }
            if (st.tab === 'library') renderLibrary();
          }).catch(function () {
            if (token !== libActionSeq) return;
            L.checking = false;
            L.checkErr = '核对失败(网关不可达)—— 不知道有没有写入,请刷新「核对留痕」再判断。';
            if (st.tab === 'library') renderLibrary();
          });
        }
        function libResultBox(r) {
          var box = el('div', 'lib-card');
          box.appendChild(el('div', 'm-title', '核对结果:' + libMap(LIB_CK, r.state, '未给 state')));
          var meta = [];
          meta.push('state=' + libShow(r.state));
          meta.push('recorded=' + (r.recorded ? 'true' : 'false'));
          if (r.adopted !== undefined) meta.push('adopted=' + (r.adopted ? 'true' : 'false'));
          if (r.adoption_reason) meta.push('adoption_reason=' + r.adoption_reason);
          if (r.reason) meta.push('reason=' + r.reason);
          box.appendChild(el('div', 'm-meta', meta.join(' · ')));
          box.appendChild(el('div', 'm-meta',
            '口径:state=ok 只说明"声明的那一处比较与源一致"—— 不说明这条资料的正文、解释或结论为真。'
            + '顶层 reason 是「这次比较」的结论(不一致时是 declared_comparison_mismatch);'
            + '"为什么没被采纳"看 record.reason(通常是 stale_or_inactive),采纳与否另由 adopted 表示。'));
          if (r.record && r.record.reason) {
            box.appendChild(el('div', 'm-meta', 'record.reason=' + r.record.reason
              + (r.record.check_sequence !== undefined ? ' · check_sequence=' + r.record.check_sequence : '')));
          }
          box.appendChild(el('div', 'm-meta', '核对凭据(evidence)—— 全部字段为文本,不解释执行'));
          box.appendChild(el('div', 'lib-pre',
            r.evidence ? JSON.stringify(r.evidence, null, 2) : '(这次没有凭据)'));
          return box;
        }

        // ---- 新建 / 修订 ----
        function libSaveForm() {
          var L = st.lib;
          var f = L.form || libBlankForm();
          if (L.busy) return;
          L.err = '';
          L.notice = '';
          var problems = libFormProblems(f);
          var cond = libConditionsOf(f);
          var spec = libSpecProblems(f);
          if (!cond.ok) problems.push(cond.message);
          if (!spec.ok) problems.push(spec.message);
          if (problems.length) {
            L.err = '没有发出任何请求(先在界面上改好):' + problems.join(' · ') + '。你填的内容一个字段都没动。';
            if (st.tab === 'library') renderLibrary();
            return;
          }
          var item = {
            title: String(f.title).trim(),
            body: String(f.body),
            category: f.category,
            source_kind: f.source_kind,
            source_ref: String(f.source_ref).trim(),
            as_of: String(f.as_of).trim(),
            check_spec: spec.value,
          };
          if (String(f.version === undefined ? '' : f.version).trim() !== '') item.version = String(f.version).trim();
          if (cond.value !== undefined) item.conditions = cond.value;
          // ⚠️ 提交体里**只有**可编辑字段:content_hash/state/checked_state/checked_at 一个都不带
          //   (带了会被 store 以 readonly_field 拒;旧 id 也不是"顺手覆盖"的凭据)。
          var revising = L.formMode === 'revise' && L.formItem && L.formItem.id;
          var id = revising ? L.formItem.id : '';
          var expectedHash = revising ? L.formItem.content_hash : '';
          var token = ++libActionSeq;
          L.busy = true;
          if (st.tab === 'library') renderLibrary();
          var req = revising
            ? api('/library/revise', { method: 'POST', body: { id: id, item: item, expectedHash: expectedHash } })
            : api('/library/create', { method: 'POST', body: { item: item } });
          req.then(function (r) {
            if (token !== libActionSeq) return;
            L.busy = false;
            if (!r) {
              L.err = '提交没有回执(网关不可达)—— 你的填写还在,可以直接重试。';
              if (st.tab === 'library') renderLibrary();
              return;
            }
            if (!r.ok) {
              if (r.reason === 'hash_mismatch') { libStale(id, r); return; }
              L.err = '提交被拒:' + libWhy(r, '未给出原因') + ' —— 你的填写还在,改完可以直接再提交。';
              if (st.tab === 'library') renderLibrary();
              return;
            }
            var saved = r.item || null;
            toast(revising ? '已提交修订(新版本换了新 id,认证状态已重置)' : '已新建资料', 4800);
            L.form = null;
            L.formItem = null;
            // 新建 / 修订都改变库的读数(条数、修订链、留痕)⇒ status 必须失效重读,
            // 否则顶部「条目 / 留痕」统计会一直显示写之前的值(2026-10-07 真机实测)。
            libInvalidateStatus();
            if (saved && saved.id) libOpenItem(saved.id);
            else { L.view = 'list'; libSearch(L.offset); }
          }).catch(function () {
            if (token !== libActionSeq) return;
            L.busy = false;
            L.err = '提交失败(网关不可达)—— 你的填写还在,可以直接重试。';
            if (st.tab === 'library') renderLibrary();
          });
        }
        /** 陈旧冲突:报告实情 + 重新载入当前版本,**绝不覆盖**主人填的内容、也不重发。 */
        function libStale(id, r) {
          var L = st.lib;
          L.busy = false;
          L.err = '';
          var cur = r && r.current_hash ? ('库中当前 content_hash = ' + String(r.current_hash) + ';') : '';
          L.notice = '陈旧冲突(hash_mismatch):提交时用的 content_hash 与库中当前值不一致 —— '
            + '没有覆盖任何内容,也没有重发。' + cur + '已按下述方式重新载入当前版本,请对照差异后重填或重试。';
          if (id) {
            api('/library/item?id=' + encodeURIComponent(id)).then(function (rr) {
              if (rr && rr.ok && rr.found && rr.item) {
                L.formItem = rr.item;      // 只更新"当前版本是什么",不动表单里主人填的字段
                L.item = rr.item;
              }
              if (st.tab === 'library') renderLibrary();
            }).catch(function () { if (st.tab === 'library') renderLibrary(); });
          }
          if (st.tab === 'library') renderLibrary();
        }
        function libWithdraw(it) {
          var L = st.lib;
          var reason = String(L.withdrawReason || '').trim();
          L.err = '';
          L.notice = '';
          if (!reason) {
            L.err = '没有发出请求:撤下必须给出原因(撤下不是静默删除)。';
            if (st.tab === 'library') renderLibrary();
            return;
          }
          if (it.state !== 'active') {
            L.err = '这条当前是「' + libMap(LIB_ST, it.state, it.state) + '」—— 只有有效最新版才能撤下。';
            if (st.tab === 'library') renderLibrary();
            return;
          }
          var ask = '撤下《' + it.title + '》?\n\n· 撤下是终态:之后不能再修订\n'
            + '· 不物理删除:修订链与核对留痕都保留\n· 原因:' + reason;
          var agreed = false;
          try { agreed = (typeof window.confirm === 'function') ? !!window.confirm(ask) : false; }
          catch (e) { agreed = false; }
          if (!agreed) {
            L.notice = '已取消撤下 —— 没有发出任何请求,条目一个字节都没动。'
              + (typeof window.confirm === 'function' ? '' : '(本环境没有确认框,按取消处理。)');
            if (st.tab === 'library') renderLibrary();
            return;
          }
          var token = ++libActionSeq;
          L.busy = true;
          if (st.tab === 'library') renderLibrary();
          api('/library/withdraw', { method: 'POST', body: { id: it.id, reason: reason, expectedHash: it.content_hash } })
            .then(function (r) {
              if (token !== libActionSeq) return;
              L.busy = false;
              if (!r) {
                L.err = '撤下没有回执(网关不可达)—— 不知道有没有生效,请刷新这条再判断。';
                if (st.tab === 'library') renderLibrary();
                return;
              }
              if (!r.ok) {
                if (r.reason === 'hash_mismatch') { libStale(it.id, r); return; }
                L.err = '撤下被拒:' + libWhy(r, '未给出原因');
                if (st.tab === 'library') renderLibrary();
                return;
              }
              toast('已撤下《' + it.title + '》(留痕不删)', 4800);
              L.withdrawReason = '';
              // 撤下改变「有效 / 已撤下」计数 ⇒ 同 create / revise,status 也要失效重读。
              libInvalidateStatus();
              libOpenItem(it.id, false);
            })
            .catch(function () {
              if (token !== libActionSeq) return;
              L.busy = false;
              L.err = '撤下失败(网关不可达)—— 请刷新这条再判断是否生效。';
              if (st.tab === 'library') renderLibrary();
            });
        }

        // ---- 三个视图 ----
        function libPageRow(items, meta, onGo) {
          var row = el('div', 'm-acts');
          var prev = el('button', null, '上一页');
          var next = el('button', null, '下一页');
          var off = Number(meta.offset) || 0;
          var lim = Number(meta.limit) || 20;
          var nextOff = meta.nextOffset === null || meta.nextOffset === undefined ? null : Number(meta.nextOffset);
          prev.disabled = off <= 0;
          next.disabled = nextOff === null;
          prev.onclick = function () { onGo(Math.max(0, off - lim)); };
          next.onclick = function () { if (nextOff !== null) onGo(nextOff); };
          row.appendChild(prev);
          row.appendChild(next);
          row.appendChild(el('span', 'm-meta', '本页 ' + items.length + ' 条 · 偏移 ' + off + ' · '
            + (meta.truncated ? ('还有更多(下一批从 ' + libShow(nextOff) + ' 开始)') : '没有更多了')));
          return row;
        }
        function renderLibList() {
          var L = st.lib;
          var tools = el('div', 'm-tools');
          var search = document.createElement('input');
          search.type = 'search';
          search.placeholder = '搜索标题 / 正文 / 类目…(服务端不接受空查询)';
          search.value = L.q;
          search.oninput = function () { L.q = search.value; };
          search.onkeydown = function (ev) { if (ev && ev.key === 'Enter') libSearch(0); };
          var bGo = el('button', 'primary', '查询');
          bGo.onclick = function () { libSearch(0); };
          var bNew = el('button', null, '＋ 新建资料');
          bNew.onclick = function () {
            L.form = libBlankForm();
            L.formItem = null;
            L.formMode = 'create';
            L.view = 'form';
            L.err = '';
            L.notice = '';
            if (st.tab === 'library') renderLibrary();
          };
          var bSt = el('button', null, '刷新状态');
          bSt.onclick = function () { libLoadStatus(true); };
          // 导入面入口(图书馆):从"源"进来,而不是从"一条条手敲"进来。
          var bImp = el('button', null, '⬆ 导入(粘贴 / 文件)');
          bImp.onclick = function () { libImpOpen(); };
          // 浏览面入口(第七面,2026-10-13):**不搜也能翻** —— 上面那张检索要求关键词,
          // 这里按「类目 → 来源」自己走进去(服务端的检索不接受空查询,所以这一条是必需的)。
          var bBr = el('button', null, '🗂 浏览(不搜也能翻)');
          bBr.onclick = function () { libBrOpen(); };
          tools.appendChild(search);
          tools.appendChild(bGo);
          tools.appendChild(bNew);
          tools.appendChild(bImp);
          tools.appendChild(bBr);
          tools.appendChild(bSt);
          body.appendChild(tools);
          if (L.err) body.appendChild(el('div', 'lib-err', L.err));
          if (L.notice) body.appendChild(el('div', 'lib-note', L.notice));
          var items = L.items;
          if (L.busy) {
            // 在飞时如实说"正在检索":首查时不留"还没有查询"这种误导(那会让人以为请求没发出去),
            // 续查时说明下面那块是**上一次**的结果(不是本次的)。
            body.appendChild(el('div', 'm-meta', items ? '正在检索…(下面是上一次的结果)' : '正在检索…'));
          }
          if (!items) {
            if (L.busy) return;
            var total = libStat();
            body.appendChild(el('div', 'm-empty', total === 0
              ? '图书馆里还没有资料。这里不预置种子资料、也不从记忆库迁移 —— 资料靠「＋ 新建资料」或官方文档核对一条条进来。'
              : (total === null
                ? '还没有查询。填一个关键词后点「查询」。'
                : '还没有查询。图书馆现有 ' + total + ' 条资料(含已取代/已撤下的历史版本):填关键词后点「查询」——服务端的检索不接受空查询。')));
            return;
          }
          if (!items.length) {
            body.appendChild(el('div', 'm-empty', L.searchedOnce
              ? ('没有匹配「' + String(L.q).trim() + '」的资料 —— 这是本轮检索为空,不代表图书馆是空的(换词再查)。')
              : '正在检索…'));
            return;
          }
          for (var i = 0; i < items.length; i++) body.appendChild(libRow(items[i]));
          body.appendChild(libPageRow(items, {
            offset: L.offset, limit: L.limit, nextOffset: L.nextOffset, truncated: L.truncated,
          }, function (off) { libSearch(off); }));
          body.appendChild(el('div', 'm-meta',
            '回执只给本页条数与"还有没有更多",不给总数 —— 所以这里不写"共 N 条"。'
            + '默认检索只看有效最新版:已取代/已撤下的版本不出现在结果里,但它们的留痕在条目的修订链与核对历史里。'));
        }
        function libRow(it) {
          var L = st.lib;
          var row = el('div', 'm-row');
          row.appendChild(el('div', 'm-title', libShow(it.title)));
          var chips = el('div', null);
          chips.appendChild(el('span', 'lib-chip', libMap(LIB_CAT, it.category, it.category)));
          chips.appendChild(el('span', 'lib-chip', libMap(LIB_SRC, it.source_kind, it.source_kind)));
          chips.appendChild(el('span', 'lib-chip', '认证:' + libMap(LIB_CK, it.checked_state, '未核对')));
          chips.appendChild(el('span', 'lib-chip', libMap(LIB_ST, it.state, it.state)));
          row.appendChild(chips);
          row.appendChild(el('div', 'm-meta', 'r' + libShow(it.revision) + ' · as_of ' + libShow(it.as_of)
            + ' · 核对时间 ' + libShow(it.checked_at) + ' · 更新 ' + libShow(it.updated_at)));
          row.appendChild(el('div', 'm-meta lib-mono', 'source_ref ' + libShow(it.source_ref)));
          row.appendChild(el('div', 'm-meta lib-mono', 'content_hash ' + libShow(it.content_hash)));
          var acts = el('div', 'm-acts');
          var bOpen = el('button', null, '详情 / 修订链 / 核对');
          bOpen.onclick = function () { libOpenItem(it.id, false); };
          var bCk = el('button', null, L.checking ? '核对中…' : '核对');
          bCk.disabled = !!L.checking;
          bCk.onclick = function () { libCheck(it); };
          acts.appendChild(bOpen);
          acts.appendChild(bCk);
          row.appendChild(acts);
          return row;
        }
        function renderLibItem() {
          var L = st.lib;
          var top = el('div', 'm-acts');
          var back = el('button', null, '← 返回列表');
          back.onclick = function () {
            L.view = 'list';
            L.item = null;
            L.hist = null;
            L.checks = null;
            L.err = '';
            L.notice = '';
            if (st.tab === 'library') renderLibrary();
            // 返回列表时重跑当前检索:否则返回的是一页**写之前**的旧数据
            // (撤下的还挂在列表里、刚核对过的行标签还是「未核对」)。
            libReloadList();
          };
          top.appendChild(back);
          var bRefresh = el('button', null, '刷新这条');
          bRefresh.onclick = function () { if (L.itemId) libOpenItem(L.itemId, true); };
          top.appendChild(bRefresh);
          if (L.item) {
            var bRe = el('button', null, '修订这条');
            bRe.disabled = L.item.state !== 'active';
            bRe.onclick = function () {
              L.form = libFormFromItem(L.item);
              L.formItem = L.item;
              L.formMode = 'revise';
              L.view = 'form';
              L.err = '';
              L.notice = '';
              if (st.tab === 'library') renderLibrary();
            };
            var bCk = el('button', 'primary', L.checking ? '核对中…' : '核对这条');
            bCk.disabled = !!L.checking;
            bCk.onclick = function () { libCheck(L.item); };
            top.appendChild(bRe);
            top.appendChild(bCk);
          }
          body.appendChild(top);
          if (L.err) body.appendChild(el('div', 'lib-err', L.err));
          if (L.notice) body.appendChild(el('div', 'lib-note', L.notice));
          if (L.detailErr) body.appendChild(el('div', 'lib-err', L.detailErr));
          if (!L.item) {
            body.appendChild(el('div', 'm-empty', L.detailErr ? '' : '正在读取条目…'));
            return;
          }
          var it = L.item;
          var card = el('div', 'lib-card');
          card.appendChild(el('div', 'm-title', libShow(it.title)));
          var chips = el('div', null);
          chips.appendChild(el('span', 'lib-chip', libMap(LIB_CAT, it.category, it.category)));
          chips.appendChild(el('span', 'lib-chip', libMap(LIB_SRC, it.source_kind, it.source_kind)));
          chips.appendChild(el('span', 'lib-chip', '状态:' + libMap(LIB_ST, it.state, it.state)));
          chips.appendChild(el('span', 'lib-chip', '认证:' + libMap(LIB_CK, it.checked_state, '未核对')));
          card.appendChild(chips);
          var grid = el('div', 'lib-grid');
          libKV(grid, '出处 source_ref', it.source_ref, true);
          libKV(grid, '取数时间 as_of', it.as_of);
          libKV(grid, 'content_hash', it.content_hash, true);
          libKV(grid, 'state', libShow(it.state) + (it.superseded_by ? (' → 新版 ' + it.superseded_by) : ''));
          libKV(grid, '修订 revision', 'r' + libShow(it.revision) + (it.previous_id ? (' · 上一版 ' + it.previous_id) : ' · 初版'));
          libKV(grid, '认证 checked_state', libShow(it.checked_state) + ' · ' + libShow(it.checked_at));
          libKV(grid, 'version', it.version);
          libKV(grid, 'conditions', it.conditions === null || it.conditions === undefined
            ? '—' : (typeof it.conditions === 'string' ? it.conditions : JSON.stringify(it.conditions)));
          libKV(grid, 'id', it.id, true);
          libKV(grid, 'lineage_id', it.lineage_id, true);
          libKV(grid, 'created_at', it.created_at);
          libKV(grid, 'updated_at', it.updated_at);
          if (it.withdrawn_at) libKV(grid, '撤下', it.withdrawn_at + ' · 原因:' + libShow(it.withdrawn_reason));
          card.appendChild(grid);
          card.appendChild(el('div', 'm-meta', '正文(body)——纯文本渲染,不解释 HTML'));
          card.appendChild(el('div', 'lib-pre', libShow(it.body)));
          card.appendChild(el('div', 'm-meta', '核对规格(check_spec)——声明要机械比较的那一处'));
          card.appendChild(el('div', 'lib-pre', libSpecText(it.check_spec)));
          body.appendChild(card);

          // 撤下:原因 + 确认(缺一样都不发请求)
          var wRow = el('div', 'm-tools');
          var wIn = document.createElement('input');
          wIn.type = 'text';
          wIn.placeholder = '撤下原因(必填:撤下不是静默删除)';
          wIn.value = L.withdrawReason;
          wIn.oninput = function () { L.withdrawReason = wIn.value; };
          var bW = el('button', null, '撤下这条');
          bW.disabled = it.state !== 'active';
          bW.onclick = function () { libWithdraw(it); };
          wRow.appendChild(wIn);
          wRow.appendChild(bW);
          body.appendChild(wRow);

          if (L.checkErr) body.appendChild(el('div', 'lib-err', L.checkErr));
          if (L.checkResult) body.appendChild(libResultBox(L.checkResult));
          else if (L.checking) body.appendChild(el('div', 'm-empty', '正在核对(取源 / 定位 / 比较)…'));

          // 修订链
          var hCard = el('div', 'lib-card');
          var hd = L.hist;
          hCard.appendChild(el('div', 'm-title', '修订链'));
          if (!hd) hCard.appendChild(el('div', 'm-meta', '正在读取修订链…'));
          else {
            var revs = Array.isArray(hd.revisions) ? hd.revisions : [];
            hCard.appendChild(el('div', 'm-meta', '本谱系共 ' + libShow(hd.revision_count)
              + ' 个版本(有效 ' + libShow(hd.counts && hd.counts.active) + ' / 已取代 '
              + libShow(hd.counts && hd.counts.superseded) + ' / 已撤下 ' + libShow(hd.counts && hd.counts.withdrawn)
              + ')—— 这是版本数,不是检索结果数。'));
            for (var hi = 0; hi < revs.length; hi++) {
              var rv = revs[hi];
              var line = el('div', 'm-meta lib-mono', 'r' + libShow(rv.revision) + (rv.is_current ? ' (当前)' : '')
                + ' · ' + libShow(rv.id) + ' · ' + libMap(LIB_ST, rv.state, rv.state)
                + ' · 认证 ' + libShow(rv.checked_state) + ' · ' + libShow(rv.created_at)
                + ' · 核对 ' + libShow(rv.check_count) + ' 次');
              hCard.appendChild(line);
              var revActs = el('div', 'm-acts');
              var bOpenRev = el('button', null, '看这一版');
              bOpenRev.onclick = (function (rid) {
                return function () { libOpenItem(rid, false); };
              })(rv.id);
              revActs.appendChild(bOpenRev);
              hCard.appendChild(revActs);
            }
            if (!revs.length) hCard.appendChild(el('div', 'm-meta', '这一页没有版本。'));
            hCard.appendChild(libPageRow(revs, {
              offset: hd.offset, limit: hd.limit, nextOffset: hd.nextOffset, truncated: hd.truncated,
            }, function (off) { libLoadHistory(L.itemId, off); }));
          }
          body.appendChild(hCard);

          // 核对留痕(checks 有精确 total,可以如实写"共 N 次")
          var cCard = el('div', 'lib-card');
          var ck = L.checks;
          cCard.appendChild(el('div', 'm-title', '核对留痕'));
          if (!ck) cCard.appendChild(el('div', 'm-meta', '正在读取核对留痕…'));
          else {
            var rows = Array.isArray(ck.checks) ? ck.checks : [];
            cCard.appendChild(el('div', 'm-meta', '共 ' + libShow(ck.total) + ' 次核对(这一页 ' + rows.length
              + ' 条)· 每次完成都留档;只有"仍是有效最新版且哈希未变"才采纳为当前认证。'));
            for (var ci = 0; ci < rows.length; ci++) {
              var cr = rows[ci];
              cCard.appendChild(el('div', 'm-meta lib-mono', '第 ' + libShow(cr.check_sequence) + ' 次 · '
                + libMap(LIB_CK, cr.state, cr.state) + ' · ' + libShow(cr.checked_at)
                + ' · adopted=' + (cr.adopted ? 'true' : 'false')
                + (cr.reason ? (' · reason=' + cr.reason) : '')
                + ' · item_hash ' + libHash(cr.item_hash)));
            }
            if (!rows.length) cCard.appendChild(el('div', 'm-meta', '还没有核对过这条。'));
            cCard.appendChild(libPageRow(rows, {
              offset: ck.offset, limit: ck.limit, nextOffset: ck.nextOffset, truncated: ck.truncated,
            }, function (off) { libLoadChecks(L.itemId, off); }));
          }
          body.appendChild(cCard);
        }
        function renderLibForm() {
          var L = st.lib;
          var f = L.form || (L.form = libBlankForm());
          var editing = L.formMode === 'revise';
          var top = el('div', 'm-acts');
          var back = el('button', null, editing ? '← 返回这条' : '← 返回列表');
          back.onclick = function () {
            L.view = editing && L.formItem ? 'item' : 'list';
            L.err = '';
            L.notice = '';
            if (st.tab === 'library') renderLibrary();
          };
          top.appendChild(back);
          var bSave = el('button', 'primary', L.busy ? '提交中…' : (editing ? '提交修订' : '新建'));
          bSave.disabled = !!L.busy;
          bSave.onclick = function () { libSaveForm(); };
          top.appendChild(bSave);
          body.appendChild(top);
          body.appendChild(el('div', 'm-title', editing ? ('修订《' + libShow(L.formItem && L.formItem.title) + '》') : '新建资料'));
          body.appendChild(el('div', 'm-meta', editing
            ? ('修订拿的是发起时观测到的 content_hash(' + libShow(L.formItem && L.formItem.content_hash)
              + ');服务端会用它与库中当前值对账 —— 不一致就拒(hash_mismatch),不会覆盖。'
              + '提交成功后是新 id、新版本,认证状态重置(checked_state/checked_at 不由这里写)。')
            : '只读字段(id / revision / content_hash / state / checked_state / checked_at)由存储层与裁判员写,'
              + '表单里不带它们;带了会被服务端以 readonly_field 拒。'));

          var card = el('div', 'lib-card lib-form');
          if (L.err) card.appendChild(el('div', 'lib-err', L.err));
          if (L.notice) card.appendChild(el('div', 'lib-note', L.notice));
          function label(text) { card.appendChild(el('label', null, text)); }
          var liveCheck = null;   // 提交前即时校验的入口(在下面装配完 checkLine 后指向 refreshCheck)
          function bindInput(node, key) {
            node.value = f[key] === undefined || f[key] === null ? '' : String(f[key]);
            // ⚠️ 这里只写 f 并**就地**刷新校验行,**绝不整页重绘** —— 重绘会重建输入框,
            //   主人正在输入的字符与光标会被吃掉(本文件处处在意这件事,如 sheRefreshNode)。
            node.oninput = function () { f[key] = node.value; if (liveCheck) liveCheck(); };
            return node;
          }
          label('title(必填)');
          var tIn = document.createElement('input');
          tIn.type = 'text';
          tIn.placeholder = '这条资料叫什么(一句话)';
          card.appendChild(bindInput(tIn, 'title'));
          label('body(必填:值本身,不是对值的解释)');
          var taB = document.createElement('textarea');
          taB.placeholder = '正文。核对比的是 check_spec 声明的那一处,不是这段话;但正文是给人读的,请写清"这是什么、从哪来"。';
          card.appendChild(bindInput(taB, 'body'));
          label('category(受控枚举)');
          card.appendChild(makeSel([
            { v: 'standard-value', l: '标准值' }, { v: 'boundary', l: '边界' },
            { v: 'project-spec', l: '项目规格' }, { v: 'external-api', l: '外部接口' },
          ], f.category, function (v) { f.category = v; }).node);
          label('source_kind(受控枚举)');
          card.appendChild(makeSel([
            { v: 'standard', l: '标准' }, { v: 'official-doc', l: '官方文档(HTTPS 文档)' },
            { v: 'manual', l: '人工' }, { v: 'our-code', l: '自有代码(绝对路径)' }, { v: 'web', l: '网页' },
          ], f.source_kind, function (v) { f.source_kind = v; }).node);
          label('source_ref(必填:出处。our-code = 绝对路径;official-doc = 管理员登记的精确 HTTPS URL)');
          var refIn = document.createElement('input');
          refIn.type = 'text';
          refIn.placeholder = 'our-code: /abs/path/file.mjs · official-doc: https://…';
          card.appendChild(bindInput(refIn, 'source_ref'));
          label('as_of(必填:显式 ISO 日期或带 Z 的 UTC 时刻;不由创建时间推断)');
          var asIn = document.createElement('input');
          asIn.type = 'text';
          asIn.placeholder = '2026-10-06 或 2026-10-06T00:00:00Z';
          card.appendChild(bindInput(asIn, 'as_of'));
          label('version(可选:显式适用版本)');
          var verIn = document.createElement('input');
          verIn.type = 'text';
          verIn.placeholder = '留空 = 不声明版本';
          card.appendChild(bindInput(verIn, 'version'));
          label('conditions(可选:以 { 或 [ 开头按 JSON 解析,否则按纯文本)');
          var condTa = document.createElement('textarea');
          condTa.placeholder = '例:{"platform":"win32"} 或 纯文本条件';
          card.appendChild(bindInput(condTa, 'conditions'));
          label('核对规格:输入方式');
          card.appendChild(makeSel([
            { v: 'builder', l: '分项填写(lines / json-pointer)' }, { v: 'json', l: '完整 JSON(有限格式)' },
          ], f.specMode, function (v) { f.specMode = v; if (st.tab === 'library') renderLibrary(); }).node);
          if (f.specMode === 'builder') {
            label('定位方式');
            card.appendChild(makeSel([
              { v: 'none', l: '不对账(不可核对,check_spec = null)' },
              { v: 'lines', l: 'lines(UTF-8 文本行段)' },
              { v: 'json-pointer', l: 'json-pointer(JSON 里的位置,RFC 6901)' },
            ], f.specKind, function (v) { f.specKind = v; if (st.tab === 'library') renderLibrary(); }).node);
            if (f.specKind === 'lines') {
              label('起止行(1 ≤ start ≤ end;行终止符不算在选中内容里)');
              var sIn = document.createElement('input');
              sIn.type = 'text';
              var eIn = document.createElement('input');
              eIn.type = 'text';
              card.appendChild(bindInput(sIn, 'start'));
              card.appendChild(bindInput(eIn, 'end'));
              label('expected(这段文本要逐字/按行尾归一比较)');
              var exTa = document.createElement('textarea');
              exTa.placeholder = '期望在这几行里读到的原文';
              card.appendChild(bindInput(exTa, 'expectedText'));
            } else if (f.specKind === 'json-pointer') {
              label('JSON 指针(空串 = 整篇;/a/b 这样的 RFC 6901 指针)');
              var pIn = document.createElement('input');
              pIn.type = 'text';
              pIn.placeholder = '/tool/version';
              card.appendChild(bindInput(pIn, 'pointer'));
              label('expected(JSON 值;null 也算显式给出)');
              var ejTa = document.createElement('textarea');
              ejTa.placeholder = '"1.2.3" 或 42 或 {"a":1} —— 这里写的是 JSON,null 必须显式写';
              card.appendChild(bindInput(ejTa, 'expectedJson'));
            }
            label('comparison');
            card.appendChild(makeSel([
              { v: 'exact', l: 'exact(逐字节;类型敏感:数字 1 ≠ 字符串 "1")' },
              { v: 'text-lf', l: 'text-lf(只把 CRLF/CR 归一成 LF,不 trim、不折叠大小写)' },
            ], f.comparison, function (v) { f.comparison = v; if (liveCheck) liveCheck(); }).node);
          } else {
            label('完整 JSON(唯一被接受的形状;只这些键,别的键会被服务端拒,不会静默剥离)');
            var sjTa = document.createElement('textarea');
            sjTa.placeholder = '{\n  "locator": {"kind": "lines", "start": 1, "end": 2},\n'
              + '  "expected": "文本…",\n  "comparison": "exact"\n}';
            card.appendChild(bindInput(sjTa, 'specJson'));
            card.appendChild(el('div', 'm-meta',
              '有限格式:{"locator":{"kind":"lines","start":N,"end":M} 或 {"kind":"json-pointer","pointer":"/a/b"},'
              + ' "expected":<文本或 JSON 值>, "comparison":"exact"|"text-lf"}。'
              + '要"不可核对"就写 null。别的形状(未知字段、缺 expected、别的 comparison)一律被拒 —— 不会被改写后接受。'));
          }
          body.appendChild(card);

          // 提交前的即时校验(JSON/必填错了就**在提交前**显示,并且提交时不会再发请求)。
          // 它是**就地更新的一行**(不是每次按键整页重绘):输入时立刻说清错在哪,同时保住光标。
          var checkLine = el('div', 'm-meta', '');
          function refreshCheck() {
            var problems = libFormProblems(f);
            var cond2 = libConditionsOf(f);
            var spec2 = libSpecProblems(f);
            if (!cond2.ok) problems.push(cond2.message);
            if (!spec2.ok) problems.push(spec2.message);
            if (problems.length) {
              checkLine.className = 'lib-err';
              checkLine.textContent = '提交前检查(现在提交不会发出任何请求):' + problems.join(' · ');
            } else {
              checkLine.className = 'm-meta';
              checkLine.textContent = '提交前检查通过。提交体只含可编辑字段;核对规格 = '
                + (spec2.value === null ? 'null(不可核对)' : '按上面填写构造的对象') + '。';
            }
          }
          liveCheck = refreshCheck;
          refreshCheck();
          body.appendChild(checkLine);
          body.appendChild(el('div', 'm-meta',
            '为什么会"提交前就有错":JSON 与必填在本地先判一次,是为了不把"我以为填了"发出去;'
            + '服务端仍会独立再判一次(界面通过 ≠ 服务端接受)。出错时你填的字段一个都不会被抹掉。'));
        }
        // ---------------- 图书馆 · 导入面(源 → 候选 → 人审 → 入库) ----------------
        // 三条口径从契约直接落下来(写在这里,免得后来的人"顺手"改掉):
        //   ① **分析不写库**(契约 §9.1):点「分析」只换来一份候选清单;每一条都要**人勾了**才可能进库。
        //   ② 引擎是**显式动作**(与「接入历史」那栏同一条纪律,见 2616 行注释):默认「不用模型」,
        //      选了哪档才真调哪档;调了就必须在回执里如实说出模型名(§3:不许把"两次结果不一样"藏起来)。
        //   ③ 上限**只许来自回执**:客户端不镜像服务端的字节/条数常量(与 fmtLimitMB 同一条命门)——
        //      所以这里只说"当前多少字节",绝不说"上限是多少"。
        function libImpToday() {
          try { return new Date().toISOString().slice(0, 10); } catch (e) { return ''; }
        }
        // 导入面的装载口径(2026-10-13,D12;与浏览面同一套):
        //   默认一页 = 服务端的 `importBatchMaxItems`(200 个内容单元);人往下翻就继续加载(**追加**);
        //   但这份源的内容单元到 1000 个 ⇒ 切**分页**(只留当前页),免得一路翻下去把会话缓存撑爆。
        //   ⚠️ 跨页**必须保住已勾的条目**:`sel` 按**全局下标**(在 `all` 里的位置)记,不跟着当前页走 ——
        //   否则"在第 1 页勾了 3 条、翻到第 2 页再提交",那 3 条会人间蒸发。
        var IMP_PAGE = 200;
        var IMP_PAGE_SWITCH = 1000;
        function libImpBlank() {
          return {
            kind: 'csv', name: '', text: '', path: '', table: '', engine: '',
            category: '', source_kind: '', as_of: libImpToday(),
            busy: false, receipt: null, commit: null, err: '', notice: '',
            all: [], sel: {}, src: null, mode: 'append', page: 1, ranges: {}, loading: false,
          };
        }
        /** 换源(改文本 / 重选文件)时把**取数账**清干净 —— 否则旧候选会跟着新源一起被提交。 */
        function libImpReset(im) {
          im.receipt = null;
          im.commit = null;
          im.all = [];
          im.sel = {};
          im.src = null;
          im.mode = 'append';
          im.page = 1;
          im.ranges = {};
          im.loading = false;
        }
        function libImpGet() {
          var L = st.lib;
          if (!L.imp) L.imp = libImpBlank();
          return L.imp;
        }
        function libImpOpen() {
          var L = st.lib;
          L.imp = libImpBlank();
          L.view = 'import';
          L.err = '';
          L.notice = '';
          if (st.tab === 'library') renderLibrary();
        }
        function libImpPaint() { if (st.tab === 'library') renderLibrary(); }
        /** 勾选状态:按**全局下标**(在 `im.all` 里的位置)记 —— 跨页、跨次加载都作数。
         *  默认值**只认服务端的 `selected`**(定位没回查到 / 有阻断问题的不预设勾选)。 */
        function libImpPickedCount() {
          var im = libImpGet();
          var n = 0;
          var keys = Object.keys(im.sel || {});
          for (var i = 0; i < keys.length; i++) if (im.sel[keys[i]] === true) n++;
          return n;
        }
        /** 提交要送的是**所有勾过的**条 —— 不只是当前显示的这一页。 */
        function libImpPickedItems() {
          var im = libImpGet();
          var out = [];
          for (var i = 0; i < im.all.length; i++) if (im.sel[i] === true) out.push(im.all[i]);
          return out;
        }
        /** 当前该显示哪一段:分页模式看当前页,渐进模式就是全部已取的。 */
        function libImpView() {
          var im = libImpGet();
          var all = Array.isArray(im.all) ? im.all : [];
          if (im.mode === 'page') {
            var rg = im.ranges[im.page];
            if (!rg) return { list: [], base: 0 };
            return { list: all.slice(rg.base, rg.base + rg.count), base: rg.base };
          }
          return { list: all, base: 0 };
        }
        /** 分析(可带 `offset` = 从第几个内容单元开始 ⇒ "继续加载" / "翻页")。
         *  `offset` 缺省 0 = 从头读一份新源(此时才清旧候选)。
         *  `replaceFrom`(D11 重试用)= 成功后**先把已取候选截到这一条之前**再放本页:续页重试
         *  走的是同一条追加路径,不截就会追加出重复候选。失败时**一个字节都不截**(重试失败不该丢东西)。 */
        function libImpAnalyze(offset, replaceFrom) {
          var im = libImpGet();
          if (im.busy) return;
          var off = Math.max(0, Math.floor(Number(offset) || 0));
          var rf = Number.isFinite(Number(replaceFrom)) ? Math.max(0, Math.floor(Number(replaceFrom))) : null;
          if (off > 0 && !im.src) {
            im.err = '还没有分析过这一份源 —— 先点「① 分析」。';
            libImpPaint();
            return;
          }
          im.err = '';
          im.notice = '';
          im.commit = null;
          var name = String(im.name || '').trim();
          var text = String(im.text == null ? '' : im.text);
          var isSqlite = im.kind === 'sqlite';
          if (name === '') {
            im.err = '源名必填(它是 source_ref 的前半截)—— 没有向服务端发出任何请求。';
            libImpPaint();
            return;
          }
          // SQLite 的源不是文本框里的东西 ⇒ 空文本不是错,空路径/空表名才是。
          if (!isSqlite && text === '') {
            im.err = '源文本是空的 —— 没有发出任何请求(空源不是"导入 0 条",是没有东西可读)。';
            libImpPaint();
            return;
          }
          if (isSqlite) {
            if (String(im.path || '').trim() === '') {
              im.err = 'SQLite 通道要填库文件路径 —— 没有向服务端发出任何请求。';
              libImpPaint();
              return;
            }
            if (String(im.table || '').trim() === '') {
              im.err = 'SQLite 通道要点名一张表(服务端不替你猜哪张)—— 没有向服务端发出任何请求。';
              libImpPaint();
              return;
            }
          }
          var payload = { kind: im.kind, name: name, text: text };
          if (isSqlite) { payload.path = String(im.path || '').trim(); payload.table = String(im.table || '').trim(); }
          if (String(im.as_of || '').trim() !== '') payload.as_of = String(im.as_of).trim();
          if (im.category) payload.category = im.category;
          if (im.source_kind) payload.source_kind = im.source_kind;
          // ⚠️ 引擎为空 ⇒ **根本不带 model 字段**(服务端把空串判成"没选引擎")。
          //   不要在这里补一个默认引擎顶上 —— 那等于替主人决定花不花算力/额度。
          if (im.engine) payload.model = im.engine;
          if (off > 0) payload.offset = off;
          im.busy = true;
          libImpPaint();
          api('/library/import/analyze', { method: 'POST', body: payload }).then(function (r) {
            im.busy = false;
            if (!r) {
              im.err = '分析没有回执(网关不可达)—— 你填的源还在,可以直接重试。';
              libImpPaint();
              return;
            }
            if (!r.ok) {
              // 失败回执里**不该有**候选:有的话说明"没跑成的模型段"和规则段被搅在了一起。
              // 首读失败 ⇒ 全清;续读失败 ⇒ **保住已取的那几页** —— 否则一次翻页失败会把你在前面
              // 勾好的东西一起抹掉(那是最气人的一种"安全")。
              if (off === 0) libImpReset(im);
              im.err = '分析被拒:' + libWhy(r, '未给出原因') + ' —— 没有写任何东西进库(分析是纯读)。';
              libImpPaint();
              return;
            }
            var list = Array.isArray(r.candidates) ? r.candidates : [];
            var st = r.stats || {};
            // ⚠️ `units_total` 可能是 null(SQLite 大表不跑 COUNT(*)——服务端如实说"没数"):
            //   当成 0 会让界面显示"共 0 个内容单元"、还会误判走渐进还是翻页。
            var unitsTotal = (st.units_total === null || st.units_total === undefined)
              ? null : Number(st.units_total || 0);
            // 继续加载时源摘要变了(主人改过文本)⇒ 当成**新源**:旧候选全清,这一页就是第 1 页。
            if (off > 0 && im.src && r.source_hash !== im.src.hash) {
              libImpReset(im);
              im.notice = '源内容变了(摘要不同)⇒ 旧候选已清,这一页当成第一页重来。';
            }
            // 重试(rf !== null)时**不清**:那一页占的正是原来那段下标,重新填回来即可
            // (见下面的截断 + 剪枝)。
            if (off === 0 && rf === null) {
              im.all = [];
              im.sel = {};
              im.ranges = {};
              im.page = 1;
              im.mode = (unitsTotal !== null && unitsTotal > IMP_PAGE_SWITCH) ? 'page' : 'append';
            }
            // 重试:成功之后才截到本页起点(失败路径不截,已取候选原样保留)。
            if (rf !== null) im.all = im.all.slice(0, rf);
            var base = im.all.length;
            for (var i = 0; i < list.length; i++) {
              im.all.push(list[i]);
              if (list[i].selected === true) im.sel[base + i] = true;
            }
            // 重试后按新长度剪一次勾选:本页候选数变少时,越界的勾不该留着(它们指向不存在的条)。
            if (rf !== null) {
              for (var kk in im.sel) { if (Number(kk) >= im.all.length) delete im.sel[kk]; }
            }
            // 页表**两种模式都记**(2026-10-14,D11):重试某一页时必须知道它的起点,否则续页重试
            // 走同一条追加路径会追加出重复候选。`im.page` 只在翻页模式用于显示,记下来无副作用。
            im.page = Math.floor(Number(st.offset || 0) / IMP_PAGE) + 1;
            im.ranges[im.page] = { base: base, count: list.length };
            im.receipt = r;
            im.src = {
              hash: r.source_hash,
              next: st.next_offset === undefined ? null : st.next_offset,
              unitsTotal: unitsTotal,
              loaded: im.all.length,
            };
            im.notice = list.length === 0
              ? (off > 0
                ? '这一页没有候选(后面还有页)。'
                : '源里没有可成为条目的东西(空文本 / 只有表头)—— 这是"没有候选",不是"导入成功 0 条"。')
              : ((off > 0 ? '又取到 ' : '读到 ') + list.length + ' 条候选:累计 ' + im.all.length
                + ' 条,其中 ' + libImpPickedCount() + ' 条勾着。');
            libImpPaint();
          }).catch(function () {
            im.busy = false;
            im.err = '分析失败(网关不可达)—— 你填的源还在,可以直接重试。';
            libImpPaint();
          });
        }
        /** 重试**回执里那一页**(D11)。算出它的起始下标交给 `libImpAnalyze` 的 `replaceFrom`;
         *  取不到页表时退回"从当前累计长度续"(等价于把最后取到的东西再取一遍)。 */
        function libImpRetry() {
          var im = libImpGet();
          var st = (im.receipt && im.receipt.stats) || {};
          var off = Math.max(0, Math.floor(Number(st.offset) || 0));
          if (off === 0) { libImpAnalyze(0, 0); return; }
          var rg = im.ranges[Math.floor(off / IMP_PAGE) + 1];
          var base = rg && Number.isFinite(Number(rg.base)) ? Number(rg.base) : im.all.length;
          libImpAnalyze(off, base);
        }
        function libImpCommit() {
          var im = libImpGet();
          if (im.busy) return;
          im.err = '';
          im.notice = '';
          var rec = im.receipt;
          if (!rec || !im.src || !im.all.length) {
            im.err = '还没有可提交的东西 —— 先点「分析」。';
            libImpPaint();
            return;
          }
          // 送的是**所有勾过的**条:跨页勾的也算(`sel` 按全局下标记,理由见 `libImpBlank` 上头那段)。
          var items = libImpPickedItems();
          if (!items.length) {
            im.err = '一条都没勾 —— 没有发出任何请求(分析不会自动入库,必须由你逐条点名)。';
            libImpPaint();
            return;
          }
          var token = ++libActionSeq;
          im.busy = true;
          im.commit = null;
          libImpPaint();
          api('/library/import/commit', { method: 'POST', body: { source_hash: im.src.hash, items: items } })
            .then(function (r) {
              if (token !== libActionSeq) return;
              im.busy = false;
              if (!r) {
                im.err = '入库没有回执(网关不可达)—— 勾选还在,可以直接重试。';
                libImpPaint();
                return;
              }
              if (!r.ok) {
                im.err = '这批没能处理:' + libWhy(r, '未给出原因') + ' —— 勾选还在,改完可以直接重试。';
                libImpPaint();
                return;
              }
              im.commit = r;
              // 入库改变库的读数(条数 / 留痕)⇒ status 必须失效重读,否则顶部统计停在写之前的值。
              libInvalidateStatus();
              var written = Number(r.committed || 0);
              var rejectedN = Array.isArray(r.rejected) ? r.rejected.length : 0;
              var sk = Number(r.skipped || 0);
              im.notice = '写入 ' + written + ' 条'
                + (sk ? ' · 跳过 ' + sk + ' 条(同一份源、同一个定位已经入过库 —— 幂等命中,这是成功不是失败)' : '')
                + (rejectedN ? ' · 被拒 ' + rejectedN + ' 条(逐条原因见下)' : '')
                + (written === 0 && !sk && !rejectedN ? '(这一批什么都没写)' : '');
              toast('导入:' + im.notice, 6000);
              libImpPaint();
            }).catch(function () {
              if (token !== libActionSeq) return;
              im.busy = false;
              im.err = '入库失败(网关不可达)—— 勾选还在,可以直接重试。';
              libImpPaint();
            });
        }
        function libImpCand(it, gi) {
          var im = libImpGet();
          var box = el('div', 'lib-card');
          var head = el('div', null);
          head.style.cssText = 'display:flex;gap:8px;align-items:flex-start;';
          var cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = im.sel[gi] === true;
          cb.onchange = function () { im.sel[gi] = !!cb.checked; libImpPaint(); };
          head.appendChild(cb);
          var main = el('div', null);
          main.style.cssText = 'flex:1;min-width:0;';
          main.appendChild(el('div', 'm-title', libShow(it.title)));
          var chips = el('div', null);
          chips.appendChild(el('span', 'lib-chip', '#' + libShow(it.index)));
          chips.appendChild(el('span', 'lib-chip', '定位 ' + libShow(it.locator)));
          chips.appendChild(el('span', 'lib-chip', libMap(LIB_CAT, it.category, it.category)));
          chips.appendChild(el('span', 'lib-chip', libMap(LIB_SRC, it.source_kind, it.source_kind)));
          chips.appendChild(el('span', 'lib-chip', it.origin === 'model' ? '模型提的' : '规则读的'));
          chips.appendChild(el('span', 'lib-chip', it.locator_verified === true ? '定位回查通过' : '定位存疑'));
          main.appendChild(chips);
          main.appendChild(el('div', 'm-meta', 'as_of ' + libShow(it.as_of) + ' · source_ref ' + libShow(it.source_ref)));
          if (it.evidence) main.appendChild(el('div', 'lib-pre', String(it.evidence)));
          var issues = Array.isArray(it.issues) ? it.issues : [];
          if (issues.length) {
            main.appendChild(el('div', 'm-meta', '问题:' + issues.map(function (s) {
              return typeof s === 'string' ? s : String((s && s.reason) || '');
            }).join(' · ')));
          }
          if (it.selected !== true) {
            main.appendChild(el('div', 'm-meta',
              '默认不勾:这一条的定位或字段没能过闸 —— 勾它等于由你担保它(闸拦下的是"机器判不了",不是"这条一定错")。'));
          }
          head.appendChild(main);
          box.appendChild(head);
          return box;
        }
        function renderLibImport() {
          var L = st.lib;
          var im = libImpGet();
          var tools = el('div', 'm-tools');
          var bBack = el('button', null, '← 回到列表');
          bBack.onclick = function () {
            L.view = 'list';
            L.err = '';
            L.notice = '';
            libImpPaint();
          };
          tools.appendChild(bBack);
          body.appendChild(tools);
          body.appendChild(el('div', 'm-meta',
            '导入 = 源 → 候选 → 你逐条点名 → 入库。第一步「分析」一个字都不写库;'
            + '第二条路「＋ 新建资料」是手敲一条 —— 两者写进的是同一套库、同一套闸。'));
          if (im.err) body.appendChild(el('div', 'lib-err', im.err));
          if (im.notice) body.appendChild(el('div', 'lib-note', im.notice));

          // ① 源
          var box = el('div', 'lib-card');
          box.appendChild(el('div', 'm-title', '① 源(要导入什么)'));
          var r1 = el('div', null);
          r1.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;';
          r1.appendChild(el('span', 'm-meta', '源类型'));
          r1.appendChild(makeSel([
            { v: 'csv', l: 'CSV 表格(第 1 行是表头)' },
            { v: 'text', l: '粘贴文本(空行分段)' },
            { v: 'json', l: 'JSON / JSONL(数组一元素一条)' },
            { v: 'sqlite', l: 'SQLite 库(选一张表;填路径)' },
          ], im.kind, function (v) { if (v !== im.kind) { im.kind = v; libImpReset(im); } libImpPaint(); }).node);
          var inpName = document.createElement('input');
          inpName.type = 'text';
          inpName.placeholder = '源名(必填,如 GB-T1800.1-2020.csv / 数据集.json / 源库.db)';
          inpName.value = im.name;
          inpName.oninput = function () { im.name = inpName.value; };
          inpName.style.cssText = 'flex:1;min-width:200px;padding:6px 10px;border:1px solid var(--lg-input);border-radius:9px;background:transparent;color:var(--lg-text);font-size:13px;';
          r1.appendChild(inpName);
          box.appendChild(r1);
          var r2 = el('div', null);
          r2.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:6px;';
          // SQLite 通道(路 A,2026-10-15):源在盘上 ⇒ 填路径 + 表名,不走文本框。
          // ⚠️ 浏览器给不了真实路径(`input.files[0]` 只有 name,没有 path)⇒ 这里只能手敲 / 粘贴。
          var isSqlite = im.kind === 'sqlite';
          if (isSqlite) {
            var rp = el('div', null);
            rp.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:6px;';
            rp.appendChild(el('span', 'm-meta', '库文件路径'));
            var inpPath = document.createElement('input');
            inpPath.type = 'text';
            inpPath.placeholder = '例如 D:\\资料\\源库.db(必须是插件配置里登记过的根目录下的文件)';
            inpPath.value = im.path || '';
            inpPath.oninput = function () { im.path = inpPath.value; };
            inpPath.style.cssText = 'flex:1;min-width:260px;padding:6px 10px;border:1px solid var(--lg-input);border-radius:9px;background:transparent;color:var(--lg-text);font-size:13px;';
            rp.appendChild(inpPath);
            rp.appendChild(el('span', 'm-meta', '表'));
            var inpTable = document.createElement('input');
            inpTable.type = 'text';
            inpTable.placeholder = '表名(必填:不许猜)';
            inpTable.value = im.table || '';
            inpTable.oninput = function () { im.table = inpTable.value; };
            inpTable.style.cssText = 'width:180px;padding:6px 10px;border:1px solid var(--lg-input);border-radius:9px;background:transparent;color:var(--lg-text);font-size:13px;';
            rp.appendChild(inpTable);
            box.appendChild(rp);
            box.appendChild(el('div', 'm-meta',
              '源库只读打开(插件不写它一个字节),而且拒开本插件自己的库;表必须你点名 —— '
              + '这一路不进文本框:文本量由服务端按页取(SQL 的 LIMIT/OFFSET),大表也不会一次读满。'));
          }
          var fileIn = document.createElement('input');
          fileIn.type = 'file';
          fileIn.accept = '.csv,.txt,.md,.json,.jsonl,.ndjson,text/*,application/json';
          fileIn.onchange = function () {
            var f = fileIn.files && fileIn.files[0];
            if (!f) return;
            if (typeof f.text !== 'function') {
              im.err = '这个浏览器读不了文件内容(没有 File.text())—— 请把内容粘贴到下面的框里。';
              libImpPaint();
              return;
            }
            f.text().then(function (t) {
              im.text = String(t == null ? '' : t);
              if (String(im.name || '').trim() === '' && f.name) im.name = String(f.name);
              libImpReset(im);
              im.err = '';
              im.notice = '已读入 ' + String(f.name || '文件') + '(' + fmtBytes(utf8Len(im.text)) + ')—— 内容还能在下面的框里改。';
              libImpPaint();
            }).catch(function () {
              im.err = '读文件失败 —— 也可以直接把内容粘到下面的框里。';
              libImpPaint();
            });
          };
          r2.appendChild(fileIn);
          r2.appendChild(el('span', 'm-meta', '选文件 = 把内容读进下面的框(不发送文件本身);读不到就粘贴'));
          if (isSqlite) r2.style.display = 'none';   // SQLite 走路径,不走文件
          box.appendChild(r2);
          var ta = document.createElement('textarea');
          ta.rows = 8;
          ta.placeholder = '把 CSV / 一段资料原文粘在这里…';
          ta.value = im.text;
          // 2026-10-13 真机发现修正:原先这里只写 im.text 不刷新字节数 ⇒ 计数恒停在 0.0 KB。
          // 只就地改那一行文字的 textContent,**不**整块重绘(textarea 重建会丢光标)。
          ta.oninput = function () { im.text = ta.value; paintBytes(); };
          ta.style.cssText = 'width:100%;margin-top:6px;padding:8px 10px;border:1px solid var(--lg-input);border-radius:9px;background:transparent;color:var(--lg-text);font-size:13px;box-sizing:border-box;';
          box.appendChild(ta);
          var byteNote = el('div', 'm-meta', '当前 ' + fmtBytes(utf8Len(im.text))
            + ' —— 服务端按字节封顶;真超了会拒,并在回执里写明它的上限(客户端不镜像那个数字)');
          var paintBytes = function () {
            byteNote.textContent = '当前 ' + fmtBytes(utf8Len(im.text))
              + ' —— 服务端按字节封顶;真超了会拒,并在回执里写明它的上限(客户端不镜像那个数字)';
          };
          if (isSqlite) { ta.style.display = 'none'; byteNote.style.display = 'none'; }
          box.appendChild(byteNote);

          // ② 交给谁读
          var r3 = el('div', null);
          r3.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:6px;';
          r3.appendChild(el('span', 'm-meta', '引擎'));
          r3.appendChild(makeSel([
            { v: '', l: '不用模型(只用规则段)' },
            { v: 'assistant', l: '本机小助手(零成本)' },
            { v: 'global', l: '当前全局大模型(会花额度)' },
          ], im.engine, function (v) { im.engine = v; libImpPaint(); }).node);
          r3.appendChild(el('span', 'm-meta',
            '粘贴人话 / 乱格式时才需要模型(它只干"把散段读成条目"这一件);表格类源不必用。'
            + '模型读出来的每一条仍要过定位回查 + 字段闸,而且照样要你勾。'));
          box.appendChild(r3);
          var r4 = el('div', null);
          r4.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:6px;';
          r4.appendChild(el('span', 'm-meta', '取数时间'));
          var inpAsOf = document.createElement('input');
          inpAsOf.type = 'text';
          inpAsOf.placeholder = 'YYYY-MM-DD';
          inpAsOf.value = im.as_of;
          inpAsOf.oninput = function () { im.as_of = inpAsOf.value; };
          inpAsOf.style.cssText = 'width:130px;padding:6px 10px;border:1px solid var(--lg-input);border-radius:9px;background:transparent;color:var(--lg-text);font-size:13px;';
          r4.appendChild(inpAsOf);
          r4.appendChild(el('span', 'm-meta', '类目'));
          r4.appendChild(makeSel([
            { v: '', l: '不指定(用服务端默认)' },
            { v: 'standard-value', l: '标准值' }, { v: 'boundary', l: '边界' },
            { v: 'project-spec', l: '项目规格' }, { v: 'external-api', l: '外部接口' },
          ], im.category, function (v) { im.category = v; }).node);
          r4.appendChild(el('span', 'm-meta', '来源'));
          r4.appendChild(makeSel([
            { v: '', l: '不指定(用服务端默认)' },
            { v: 'standard', l: '标准' }, { v: 'official-doc', l: '官方文档' },
            { v: 'manual', l: '人工' }, { v: 'our-code', l: '自有代码' }, { v: 'web', l: '网页' },
          ], im.source_kind, function (v) { im.source_kind = v; }).node);
          box.appendChild(r4);
          box.appendChild(el('div', 'm-meta',
            'as_of 是"这份资料的取数时间",绝不由创建时间推断(契约 §4)—— 粘贴一份去年的标准就填去年那份的日期。'));
          var btnRow = el('div', 'btnrow');
          var bRun = el('button', 'primary', im.busy ? '分析中…' : '① 分析(不写库)');
          bRun.disabled = !!im.busy;
          bRun.onclick = function () { libImpAnalyze(); };
          btnRow.appendChild(bRun);
          box.appendChild(btnRow);
          body.appendChild(box);

          var rec = im.receipt;
          if (!rec) return;

          // ③ 候选清单的读数(只在有回执时出现)
          var stat = rec.stats || {};
          var card = el('div', 'lib-card');
          card.appendChild(el('div', 'm-title', '② 候选(勾谁才进谁)'));
          card.appendChild(el('div', 'm-meta', '源摘要 ' + libHash(rec.source_hash)
            + ' · 数据行 ' + Number(stat.rows || 0) + ' · 候选 ' + Number(stat.candidates || 0) + ' 条'));
          var mb = [];
          mb.push(stat.model_used === true
            ? ('模型段:跑了 ' + libShow(stat.model))
            : '模型段:没跑(只用规则段)');
          if (stat.model_used === true) {
            mb.push('送模型 ' + Number(stat.model_rows || 0) + ' 条'
              + (stat.model_rows_capped ? '(触到成本闸,超出的行只走规则段)' : ''));
          }
          if (stat.dropped_by_batch_limit) {
            mb.push('超单批上限被丢下 ' + Number(stat.dropped_by_batch_limit) + ' 条(不静默截断,如实记账)');
          }
          card.appendChild(el('div', 'm-meta', mb.join(' · ')));
          if (im.src) {
            card.appendChild(el('div', 'm-meta', '这份源' + libImpUnitsText(im.src.unitsTotal) + ' · 已取 '
              + im.all.length + ' 条候选' + (im.mode === 'page'
                ? '(单元数超过 ' + IMP_PAGE_SWITCH + ' ⇒ 走翻页,一页 ' + IMP_PAGE + ' 个单元)'
                : '(往下滚到底会自动继续加载)')));
          }
          if (Number(stat.rejected || 0) > 0) {
            card.appendChild(el('div', 'm-meta', '默认未勾 ' + Number(stat.rejected)
              + ' 条:定位没回查到 / 有阻断性问题 —— 它们不会自己进库。'));
          }
          // ── 降级告警(D11,2026-10-14 放行)──────────────────────────────────────────
          // 判据:`stats.model_error` 在场就**必须有这一块**,而且**不许**是一行灰字。
          //   ① 模型段没跑成 ≠ 分析失败(规则段候选照给),所以不能说"分析被拒";
          //   ② 但 "model_used:true + model_error"(分批里部分成功)**同样必须告警** ——
          //      只看 model_used 会把"半份模型结果"读成"模型全跑完了";
          //   ③ 「重试」重发的是**这一页**(同一个 offset),不回到第一页、不动别的页的勾。
          if (stat.model_error) {
            var me = stat.model_error;
            var warn = el('div', 'lib-warn');
            warn.appendChild(el('div', 't', '⚠ 模型段没跑成'
              + (me.engine ? '(引擎 ' + String(me.engine) + ')' : '')));
            warn.appendChild(el('div', null, String(me.message || '未给出原因')));
            var wf = [];
            if (Number(me.rows_offered || 0) > 0) wf.push('本来要送模型 ' + Number(me.rows_offered) + ' 行');
            if (Array.isArray(me.batches_failed) && me.batches_failed.length) {
              wf.push('第 ' + me.batches_failed.join('、') + ' / ' + Number(me.batches_total || 1)
                + ' 批炸了(已成功的批结果保留)');
            }
            warn.appendChild(el('div', 'm-meta', wf.join(' · ') + ' —— 规则段候选照常给你,进不进库由你勾,不由模型定。'));
            var bRetry = el('button', null, '重试这一页(含模型段)');
            bRetry.onclick = function () { libImpRetry(); };
            var wrow = el('div', 'btnrow');
            wrow.appendChild(bRetry);
            warn.appendChild(wrow);
            body.appendChild(warn);
          }
          body.appendChild(card);

          // ④ 上一批的入库回执(贴在勾选区上面:提交完不用往下翻)
          if (im.commit) {
            var cc = el('div', 'lib-card');
            cc.appendChild(el('div', 'm-title', '③ 入库回执'));
            var rj = Array.isArray(im.commit.rejected) ? im.commit.rejected : [];
            cc.appendChild(el('div', 'm-meta', '写入 ' + Number(im.commit.committed || 0)
              + ' 条 · 跳过(幂等命中,算成功)' + Number(im.commit.skipped || 0)
              + ' 条 · 被拒 ' + rj.length + ' 条'));
            if (im.commit.no_key) {
              cc.appendChild(el('div', 'm-meta', '其中 ' + Number(im.commit.no_key)
                + ' 条没有定位 ⇒ 没有幂等键(重复导入它挡不住)—— 这是如实记账,不是失败。'));
            }
            rj.forEach(function (x) {
              cc.appendChild(el('div', 'lib-err', '被拒 #' + libShow(x.index) + ':' + libShow(x.reason)
                + (x.message ? '(' + String(x.message) + ')' : '')));
            });
            var ids = Array.isArray(im.commit.ids) ? im.commit.ids : [];
            if (ids.length) cc.appendChild(el('div', 'lib-pre lib-mono', ids.join('\n')));
            body.appendChild(cc);
          }

          var view = libImpView();
          var list = view.list;
          /** 装载控制条 + 滚到底自动续页(与记忆浏览同款)。空段也要出:空的是**这一页**,不是这份源。 */
          function impTail() {
            if (im.src) body.appendChild(libImpMoreUI(im, list.length));
            if (body.__lingImpScroll) body.removeEventListener('scroll', body.__lingImpScroll);
            body.__lingImpScroll = function () {
              if (im.busy || im.mode === 'page') return;
              if (!im.src || im.src.next === null) return;
              if (!body.scrollHeight) return;
              if (body.scrollTop + body.clientHeight >= body.scrollHeight - 170) libImpAnalyze(im.src.next);
            };
            body.addEventListener('scroll', body.__lingImpScroll);
          }
          if (!list.length) {
            body.appendChild(el('div', 'm-empty',
              '这一段没有候选 —— 源里没有可成为条目的东西(空文本 / 只有表头),或者这一页本来就是空的。'
              + '这不是"导入成功 0 条"。'));
            // ⚠️ 空的时候**不出现提交按钮**(没有可勾的东西就不该递一个"提交(0 条)");翻页/续页控件照给。
            impTail();
            return;
          }
          var pickRow = el('div', 'btnrow');
          var bAll = el('button', null, '全选(这一段)');
          bAll.onclick = function () {
            for (var i = 0; i < list.length; i++) im.sel[view.base + i] = true;
            libImpPaint();
          };
          var bNone = el('button', null, '全不选(这一段)');
          bNone.onclick = function () {
            for (var i = 0; i < list.length; i++) im.sel[view.base + i] = false;
            libImpPaint();
          };
          var bCommit = el('button', 'primary', im.busy ? '提交中…' : ('② 提交入库(' + libImpPickedCount() + ' 条)'));
          bCommit.disabled = !!im.busy;
          bCommit.onclick = function () { libImpCommit(); };
          pickRow.appendChild(bAll);
          pickRow.appendChild(bNone);
          pickRow.appendChild(bCommit);
          body.appendChild(pickRow);
          for (var i = 0; i < list.length; i++) body.appendChild(libImpCand(list[i], view.base + i));
          body.appendChild(el('div', 'm-meta',
            '提交只走既有的 create(与「＋ 新建资料」同一条路、同一套闸)。'
            + '每条都带 import_key(= 源摘要 + 定位)⇒ 同一份源、同一个定位再提交两次,第二次是跳过,不会写第二行。'));
          impTail();
        }
        /** 内容单元数怎么念:`null` = 服务端没数(SQLite 大表不跑 `COUNT(*)`)——
         *  如实说"没数",不许显示成 0(那会让人以为源是空的)。 */
        function libImpUnitsText(n) {
          return (n === null || n === undefined) ? '内容单元数没数(SQLite 大表不跑 COUNT(*))' : ('共 ' + n + ' 个内容单元');
        }
        /** 装载控制条:渐进(往下翻续页)/ 分页(源太大,只留当前页)—— 与浏览面同一套口径(2026-10-13,D12)。 */
        function libImpMoreUI(im, shownCount) {
          var bar = el('div', 'm-acts lib-imp-more');
          if (im.mode === 'page') {
            var pages = Math.max(1, Math.ceil(im.src.unitsTotal / IMP_PAGE));
            var bPrev = el('button', null, '‹ 上一页');
            var bNext = el('button', null, '下一页 ›');
            bPrev.disabled = !!im.busy || im.page <= 1;
            bNext.disabled = !!im.busy || im.page >= pages;
            bPrev.onclick = function () { libImpGoPage(im.page - 1); };
            bNext.onclick = function () { libImpGoPage(im.page + 1); };
            bar.appendChild(bPrev);
            bar.appendChild(el('span', 'm-meta', '第 ' + im.page + ' / ' + pages + ' 页 · 这一段 '
              + shownCount + ' 条 · 这份源 ' + im.src.unitsTotal + ' 个内容单元'));
            bar.appendChild(bNext);
          } else if (im.src.next !== null) {
            var bMore = el('button', null, im.busy ? '读取中…' : '继续加载 ▾');
            bMore.disabled = !!im.busy;
            bMore.onclick = function () { libImpAnalyze(im.src.next); };
            bar.appendChild(bMore);
            bar.appendChild(el('span', 'm-meta', '已取 ' + im.all.length + ' 条 / 这份源'
              + libImpUnitsText(im.src.unitsTotal) + '(往下滚到底会自动继续加载)'));
          } else {
            bar.appendChild(el('span', 'm-meta', '— 已到最早 —(已取 ' + im.all.length
              + ' 条 / ' + libImpUnitsText(im.src.unitsTotal) + ')'));
          }
          return bar;
        }
        /** 翻到第 page 页:取过的页直接切(**不重复请求、不重复入列**),没取过才去取。 */
        function libImpGoPage(page) {
          var im = libImpGet();
          if (im.busy || !im.src) return;
          var pages = Math.max(1, Math.ceil(im.src.unitsTotal / IMP_PAGE));
          var p = Math.min(pages, Math.max(1, page));
          if (im.ranges[p]) { im.page = p; libImpPaint(); return; }
          im.page = p;
          libImpAnalyze((p - 1) * IMP_PAGE);
        }

        // ── 浏览面(第七面,2026-10-13):**只读** —— 不搜也能翻 ────────────────────────────
        // 形态 A(用户 2026-10-13 拍板):左树「类目 → 来源 → 条目」+ 右侧详情(谱系链 + 核对史)。
        // 三条自我约束:
        //   ① **这一面一个写按钮都没有**(新建 / 修订 / 撤下 / 核对全在维护面)—— "能翻一翻看"与
        //      "能改"是两种授权,混在同一面里迟早有人误点;
        //   ② 树的骨架来自服务端回的 `groups`(恒定全量),**不是**从"当前这一页条目"反推的 ——
        //      否则翻一页骨架就跟着变一次;
        //   ③ 只有**展开某个组**时才去取那一组(懒加载):进这一面总共 1 个请求。
        // 服务端为什么不给总数:两个列表端点都不报 total(契约禁止误导性 total)⇒ 这里只写
        // "本页几条 / 还有更多",**不写"共 N 条"**。
        function libBrBlank() {
          return {
            groups: null, loading: false, err: '',
            catOpen: {}, node: {},
            sel: '', detail: null, hist: null, checks: null, selErr: '', selLoading: false,
            gen: 0, scroll: 0,
          };
        }
        // 浏览面的装载口径(2026-10-13 主人定,形状沿用「记忆浏览」那一套):
        //   默认一页 200 条;人往下翻(滚到底)就继续加载;
        //   但某组总量到 1000 条 ⇒ 切**分页**(只留当前页,替换不累积),免得一路翻下去把会话缓存撑爆。
        var BR_PAGE = 200;
        var BR_PAGE_SWITCH = 1000;
        function libBrGet() {
          var L = st.lib;
          if (!L.br) L.br = libBrBlank();
          return L.br;
        }
        function libBrOpen() {
          var L = st.lib;
          var br = libBrGet();
          L.view = 'browse';
          L.err = '';
          L.notice = '';
          br.sel = '';
          br.detail = null;
          br.hist = null;
          br.checks = null;
          br.selErr = '';
          libBrPaint();
          if (!br.groups) libBrLoadGroups();
        }
        function libBrPaint() { if (st.tab === 'library') renderLibrary(); }
        /** 迟到回画守卫(与记忆树 / 导入面同款):标签切走、视图切走、或换了对象 ⇒ 整条丢弃,
         *  **连清都不清** —— 先画错再撤回会闪一下,而且丢的是当前视图。 */
        function libBrAlive(br) {
          var L = st.lib;
          return st.tab === 'library' && L.view === 'browse' && L.br === br;
        }
        function libBrWhy(j, fallback) {
          if (!j) return fallback;
          return (j.message || j.reason || fallback);
        }
        function libBrLoadGroups() {
          var br = libBrGet();
          var gen = br.gen;
          br.loading = true;
          br.err = '';
          libBrPaint();
          api('/library/browse').then(function (j) {
            if (!libBrAlive(br) || gen !== br.gen) return;
            br.loading = false;
            if (!j || j.ok !== true) {
              br.err = '读取分组失败:' + libBrWhy(j, '网关没有回执');
              libBrPaint();
              return;
            }
            br.groups = Array.isArray(j.groups) ? j.groups : [];
            libBrPaint();
          }).catch(function () {
            if (!libBrAlive(br) || gen !== br.gen) return;
            br.loading = false;
            br.err = '读取分组失败(网关不可达)。';
            libBrPaint();
          });
        }
        function libBrNodeKey(cat, src) { return cat + '|' + src; }
        /** 取某一组(类目 + 来源)的一页。`replace` = 换页(替换列表);否则按 offset 追加。
         *  `fields:'row'` 不是可选优化:**列表行不带正文** —— 单条正文上限 64 KiB,而一次响应总共
         *  只有 256 KiB ⇒ 200 条带正文必然被字节闸截成几条,"翻到底再加载"就名存实亡。
         *  正文由详情面按 id 单取(`/library/item`)。 */
        function libBrLoadNode(cat, src, offset, replace) {
          var br = libBrGet();
          var key = libBrNodeKey(cat, src);
          if (!br.node[key]) {
            br.node[key] = { items: [], offset: 0, nextOffset: null, truncated: false, loading: false, err: '', total: 0, mode: 'append' };
          }
          var nd = br.node[key];
          var gen = br.gen;
          var off = Math.max(0, offset || 0);
          nd.loading = true;
          nd.err = '';
          libBrPaint();
          api('/library/browse' + qs({ category: cat, source_kind: src, limit: BR_PAGE, offset: off, fields: 'row' })).then(function (j) {
            if (!libBrAlive(br) || gen !== br.gen) return;
            nd.loading = false;
            if (!j || j.ok !== true) {
              nd.err = '读取条目失败:' + libBrWhy(j, '网关没有回执');
              libBrPaint();
              return;
            }
            var got = Array.isArray(j.items) ? j.items : [];
            nd.items = (replace || off === 0) ? got : nd.items.concat(got);
            nd.offset = off;
            nd.nextOffset = (j.nextOffset === undefined ? null : j.nextOffset);
            nd.truncated = j.truncated === true;
            libBrPaint();
          }).catch(function () {
            if (!libBrAlive(br) || gen !== br.gen) return;
            nd.loading = false;
            nd.err = '读取条目失败(网关不可达)。';
            libBrPaint();
          });
        }
        /** 渐进模式:续下一页(追加)。 */
        function libBrMore(cat, src) {
          var br = libBrGet();
          var nd = br.node[libBrNodeKey(cat, src)];
          if (!nd || nd.loading || nd.nextOffset === null) return;
          libBrLoadNode(cat, src, nd.nextOffset, false);
        }
        /** 分页模式:跳到第 page 页(替换当前页)。 */
        function libBrGoPage(cat, src, page) {
          var br = libBrGet();
          var nd = br.node[libBrNodeKey(cat, src)];
          if (!nd || nd.loading) return;
          var pages = Math.max(1, Math.ceil((nd.total || 0) / BR_PAGE));
          var p = Math.min(pages, Math.max(1, page));
          libBrLoadNode(cat, src, (p - 1) * BR_PAGE, true);
        }
        /** 滚到底自动续页(与记忆浏览同款:距底 170px 内就续)。
         *  树里可能同时展开好几组 ⇒ 一次只给"还没取完的第一组"续一页,不一口气砸出一串请求;
         *  分页模式的组不在此列(它要人点页码 —— 正是为了不累积)。 */
        function libBrAutoMore(box) {
          if (!box || !box.scrollHeight) return;
          if (box.scrollTop + box.clientHeight < box.scrollHeight - 170) return;
          var br = libBrGet();
          var keys = Object.keys(br.node);
          for (var i = 0; i < keys.length; i++) {
            var nd = br.node[keys[i]];
            if (nd.mode === 'page' || nd.loading || nd.nextOffset === null) continue;
            var parts = keys[i].split('|');
            libBrLoadNode(parts[0], parts[1], nd.nextOffset, false);
            return;
          }
        }
        /** 选中一条:三个只读面并行取(条目本体 / 谱系链 / 核对史)。三条各自独立落地,
         *  谁先回来先显示 —— 但不允许"旧选中"的回执盖到新选中上(比 `sel` 令牌)。 */
        function libBrSelect(id) {
          var br = libBrGet();
          var gen = br.gen;
          br.sel = id;
          br.detail = null;
          br.hist = null;
          br.checks = null;
          br.selErr = '';
          br.selLoading = true;
          libBrPaint();
          api('/library/item' + qs({ id: id })).then(function (j) {
            if (!libBrAlive(br) || gen !== br.gen || br.sel !== id) return;
            br.selLoading = false;
            if (!j || j.ok !== true || !j.found) {
              br.selErr = '读取条目失败:' + libBrWhy(j, '网关没有回执');
              libBrPaint();
              return;
            }
            br.detail = j.item || null;
            libBrPaint();
          }).catch(function () {
            if (!libBrAlive(br) || gen !== br.gen || br.sel !== id) return;
            br.selLoading = false;
            br.selErr = '读取条目失败(网关不可达)。';
            libBrPaint();
          });
          api('/library/history' + qs({ id: id })).then(function (j) {
            if (!libBrAlive(br) || gen !== br.gen || br.sel !== id) return;
            br.hist = (j && j.ok) ? j : null;
            libBrPaint();
          }).catch(function () {});
          api('/library/checks' + qs({ id: id })).then(function (j) {
            if (!libBrAlive(br) || gen !== br.gen || br.sel !== id) return;
            br.checks = (j && j.ok) ? j : null;
            libBrPaint();
          }).catch(function () {});
        }
        /** 类目层。计数**只**来自 groups(恒定全量);空类目不展开、也不假装能点。 */
        function libBrCatNode(br, cat) {
          var box = el('div', null);
          var gs = (br.groups || []).filter(function (g) { return g.category === cat; });
          var count = 0;
          for (var i = 0; i < gs.length; i++) count += Number(gs[i].count || 0);
          // 默认**展开有内容的类目**:骨架(`groups`)是一次取回的全量表,展开它不花任何请求,
          // 而"两级都收起"会让第一次进来的人面对四个 ▶ 不知道点哪儿。真正的懒加载在**来源组**
          // 那一层(那才是会发请求的层)。空类目照样是死的(见下面的 count 分支)。
          var open = br.catOpen[cat] !== false;
          var head = el('div', 'lib-br-head', (open ? '▼ ' : '▶ ') + libMap(LIB_CAT, cat, cat) + '(' + count + ' 条)');
          head.style.cssText = 'padding:3px 4px;font-weight:700;' + (count ? 'cursor:pointer;' : 'opacity:.45;');
          if (count) {
            head.onclick = function () { br.catOpen[cat] = !open; libBrPaint(); };
          } else {
            head.title = '这个类目下还没有资料。';
          }
          box.appendChild(head);
          if (!open || !count) return box;
          for (var j = 0; j < gs.length; j++) box.appendChild(libBrSrcNode(br, cat, gs[j]));
          return box;
        }
        /** 来源层(叶子组)。展开 = 取这一组第一页;收起 = 丢掉缓存(下次展开重新取,宁可新不要旧)。 */
        function libBrSrcNode(br, cat, g) {
          var box = el('div', null);
          box.style.cssText = 'margin-left:14px;';
          var key = libBrNodeKey(cat, g.source_kind);
          var nd = br.node[key];
          var head = el('div', 'lib-br-head', (nd ? '▼ ' : '▶ ') + libMap(LIB_SRC, g.source_kind, g.source_kind)
            + '(' + g.count + ' 条 · 有效 ' + g.active + ')');
          head.style.cssText = 'padding:2px 4px;cursor:pointer;opacity:.92;';
          head.onclick = function () {
            if (nd) { delete br.node[key]; libBrPaint(); return; }
            var total = Number(g.count || 0);
            br.node[key] = {
              items: [], offset: 0, nextOffset: null, truncated: false, loading: false, err: '',
              total: total,
              // 装载策略在**展开这一刻**就定下来:总量超过阈值就一路走页码,不再累积。
              mode: total > BR_PAGE_SWITCH ? 'page' : 'append',
            };
            libBrPaint();
            libBrLoadNode(cat, g.source_kind, 0, true);
          };
          box.appendChild(head);
          if (!nd) return box;
          if (nd.err) box.appendChild(el('div', 'lib-err', nd.err));
          if (nd.loading && !nd.items.length) box.appendChild(el('div', 'm-meta', '正在读取这一组…'));
          for (var i = 0; i < nd.items.length; i++) box.appendChild(libBrLeaf(br, nd.items[i]));
          if (!nd.items.length && !nd.loading && !nd.err) box.appendChild(el('div', 'm-meta', '这一组这一页没有条目。'));
          var shown = nd.items.length;
          if (nd.mode === 'page') {
            // 分页模式:总量太大 ⇒ 只留当前页(替换,不累积)
            var pages = Math.max(1, Math.ceil((nd.total || 0) / BR_PAGE));
            var cur = Math.floor(nd.offset / BR_PAGE) + 1;
            var bar = el('div', 'm-acts lib-br-page');
            var bPrev = el('button', null, '‹ 上一页');
            var bNext = el('button', null, '下一页 ›');
            bPrev.disabled = !!nd.loading || cur <= 1;
            bNext.disabled = !!nd.loading || cur >= pages;
            bPrev.onclick = function () { libBrGoPage(cat, g.source_kind, cur - 1); };
            bNext.onclick = function () { libBrGoPage(cat, g.source_kind, cur + 1); };
            bar.appendChild(bPrev);
            bar.appendChild(el('span', 'm-meta', '第 ' + cur + ' / ' + pages + ' 页 · 本页 ' + shown
              + ' 条 · 这一组 ' + (nd.total || 0) + ' 条'));
            bar.appendChild(bNext);
            box.appendChild(bar);
          } else if (nd.nextOffset !== null) {
            // 渐进模式:往下滚到底自动续页;这里给一个明确的按钮当兜底(也让人知道还有多少没看)
            var acts = el('div', 'm-acts lib-br-sentinel');
            var bMore = el('button', null, nd.loading ? '读取中…' : '继续加载 ▾');
            bMore.disabled = !!nd.loading;
            bMore.onclick = function () { libBrMore(cat, g.source_kind); };
            acts.appendChild(bMore);
            acts.appendChild(el('span', 'm-meta', '已显示 ' + shown + ' / ' + (nd.total || 0)
              + ' 条(往下滚到底会自动继续加载)'));
            box.appendChild(acts);
          } else if (shown) {
            box.appendChild(el('div', 'm-meta lib-br-sentinel', '— 已到最早 —(已显示 ' + shown + ' / ' + (nd.total || 0) + ' 条)'));
          }
          return box;
        }
        function libBrLeaf(br, it) {
          var row = el('div', 'lib-br-leaf');
          row.style.cssText = 'margin-left:16px;padding:3px 5px;border-radius:8px;cursor:pointer;'
            + (br.sel === it.id ? 'background:rgba(127,127,127,.18);' : '');
          var t = el('div', null, libShow(it.title));
          t.style.cssText = 'font-size:13px;';
          row.appendChild(t);
          var chips = el('div', null);
          chips.appendChild(el('span', 'lib-chip', 'r' + libShow(it.revision)));
          chips.appendChild(el('span', 'lib-chip', libMap(LIB_ST, it.state, it.state)));
          chips.appendChild(el('span', 'lib-chip', '认证:' + libMap(LIB_CK, it.checked_state, '未核对')));
          if (it.import_key) chips.appendChild(el('span', 'lib-chip', '导入的'));
          row.appendChild(chips);
          row.onclick = function () { libBrSelect(it.id); };
          return row;
        }
        function libBrDetail(box, br) {
          box.appendChild(el('div', 'm-title', '详情(这一面只读)'));
          if (br.selErr) { box.appendChild(el('div', 'lib-err', br.selErr)); return; }
          if (!br.sel) {
            box.appendChild(el('div', 'm-meta', '点左边任意一条 —— 这里显示它的字段、谱系链(历史版本)与核对史。'));
            return;
          }
          if (br.selLoading && !br.detail) { box.appendChild(el('div', 'm-empty', '正在读取这条…')); return; }
          var it = br.detail;
          if (!it) return;
          var card = el('div', 'lib-card');
          card.appendChild(el('div', 'm-title', libShow(it.title)));
          var chips = el('div', null);
          chips.appendChild(el('span', 'lib-chip', libMap(LIB_CAT, it.category, it.category)));
          chips.appendChild(el('span', 'lib-chip', libMap(LIB_SRC, it.source_kind, it.source_kind)));
          chips.appendChild(el('span', 'lib-chip', '状态:' + libMap(LIB_ST, it.state, it.state)));
          chips.appendChild(el('span', 'lib-chip', '认证:' + libMap(LIB_CK, it.checked_state, '未核对')));
          card.appendChild(chips);
          var grid = el('div', 'lib-grid');
          libKV(grid, '出处 source_ref', it.source_ref, true);
          libKV(grid, '取数时间 as_of', it.as_of);
          libKV(grid, '修订 revision', 'r' + libShow(it.revision)
            + (it.previous_id ? (' · 上一版 ' + it.previous_id) : ' · 初版'));
          libKV(grid, 'content_hash', it.content_hash, true);
          libKV(grid, 'import_key', it.import_key ? it.import_key : '(无 —— 不是导入进来的)', true);
          libKV(grid, '认证时间', libShow(it.checked_at));
          libKV(grid, 'id', it.id, true);
          libKV(grid, 'lineage_id', it.lineage_id, true);
          libKV(grid, 'created_at', it.created_at);
          libKV(grid, 'updated_at', it.updated_at);
          if (it.withdrawn_at) libKV(grid, '撤下', it.withdrawn_at + ' · 原因:' + libShow(it.withdrawn_reason));
          card.appendChild(grid);
          card.appendChild(el('div', 'm-meta', '正文(body)——纯文本渲染,不解释 HTML'));
          card.appendChild(el('div', 'lib-pre', libShow(it.body)));
          box.appendChild(card);
          var hCard = el('div', 'lib-card');
          hCard.appendChild(el('div', 'm-title', '谱系链'));
          var hd = br.hist;
          if (!hd) hCard.appendChild(el('div', 'm-meta', '正在读取谱系链…'));
          else {
            var revs = Array.isArray(hd.revisions) ? hd.revisions : [];
            hCard.appendChild(el('div', 'm-meta', '本谱系共 ' + libShow(hd.revision_count) + ' 个版本(有效 '
              + libShow(hd.counts && hd.counts.active) + ' / 已取代 ' + libShow(hd.counts && hd.counts.superseded)
              + ' / 已撤下 ' + libShow(hd.counts && hd.counts.withdrawn) + ')'));
            for (var i = 0; i < revs.length; i++) {
              var rv = revs[i];
              hCard.appendChild(el('div', 'm-meta lib-mono', 'r' + libShow(rv.revision)
                + (rv.is_current ? ' (当前)' : '') + ' · ' + libMap(LIB_ST, rv.state, rv.state)
                + ' · 认证 ' + libShow(rv.checked_state) + ' · 核对 ' + libShow(rv.check_count)
                + ' 次 · ' + libShow(rv.created_at)));
            }
            if (!revs.length) hCard.appendChild(el('div', 'm-meta', '没有版本。'));
          }
          box.appendChild(hCard);
          var cCard = el('div', 'lib-card');
          cCard.appendChild(el('div', 'm-title', '核对史'));
          var ck = br.checks;
          if (!ck) cCard.appendChild(el('div', 'm-meta', '正在读取核对史…'));
          else {
            var crows = Array.isArray(ck.checks) ? ck.checks : [];
            cCard.appendChild(el('div', 'm-meta', '共 ' + libShow(ck.total) + ' 次(这一页 ' + crows.length + ' 条)'));
            for (var k = 0; k < crows.length; k++) {
              var cr = crows[k];
              cCard.appendChild(el('div', 'm-meta lib-mono', '第 ' + libShow(cr.check_sequence) + ' 次 · '
                + libMap(LIB_CK, cr.state, cr.state) + ' · ' + libShow(cr.checked_at)
                + ' · adopted=' + (cr.adopted ? 'true' : 'false')
                + (cr.reason ? (' · reason=' + cr.reason) : '')));
            }
            if (!crows.length) cCard.appendChild(el('div', 'm-meta', '还没有核对过这条。'));
          }
          box.appendChild(cCard);
        }
        function renderLibBrowse() {
          var L = st.lib;
          var br = libBrGet();
          var tools = el('div', 'm-tools');
          var bBack = el('button', null, '← 回到列表(维护面)');
          bBack.onclick = function () {
            L.view = 'list';
            L.err = '';
            L.notice = '';
            libBrPaint();
          };
          var bRe = el('button', null, '刷新');
          bRe.onclick = function () {
            // 刷新 = 换一代:在飞的旧回执全部作废(否则它们会把新骨架盖回旧的)。
            br.gen += 1;
            br.groups = null;
            br.node = {};
            br.catOpen = {};
            br.sel = '';
            br.detail = null;
            br.hist = null;
            br.checks = null;
            br.selErr = '';
            libBrPaint();
            libBrLoadGroups();
          };
          tools.appendChild(bBack);
          tools.appendChild(bRe);
          body.appendChild(tools);
          body.appendChild(el('div', 'm-meta',
            '浏览面 —— 只读:这一面没有任何写按钮(新建 / 修订 / 撤下 / 核对都在上一面的列表里)。'
            + '左边按「类目 → 来源」分组,展开哪一组才去取哪一组;右边是选中条目的字段、谱系链与核对史。'));
          if (br.err) body.appendChild(el('div', 'lib-err', br.err));
          if (!br.groups) {
            body.appendChild(el('div', 'm-empty', br.loading ? '正在读取分组…' : '还没有读到分组。'));
            return;
          }
          var wrap = el('div', null);
          wrap.style.cssText = 'display:flex;gap:10px;flex-wrap:wrap;align-items:flex-start;margin-top:6px;';
          var treeBox = el('div', null);
          // 重绘保持滚动位置(否则每次重建 DOM 都跳回顶部 —— 与记忆树同一条教训);
          // 同一条 scroll 上还挂着"滚到底续页"(与记忆浏览同款)。
          treeBox.onscroll = function () { br.scroll = treeBox.scrollTop; libBrAutoMore(treeBox); };
          treeBox.style.cssText = 'flex:1 1 320px;min-width:280px;border:1px solid var(--lg-border);'
            + 'border-radius:11px;padding:6px 8px;max-height:46vh;overflow:auto;';
          var cats = Object.keys(LIB_CAT);
          for (var i = 0; i < cats.length; i++) treeBox.appendChild(libBrCatNode(br, cats[i]));
          wrap.appendChild(treeBox);
          var detailBox = el('div', null);
          detailBox.style.cssText = 'flex:1 1 380px;min-width:300px;max-height:46vh;overflow:auto;';
          libBrDetail(detailBox, br);
          wrap.appendChild(detailBox);
          body.appendChild(wrap);
          body.appendChild(el('div', 'm-meta',
            '分组计数是服务端一次给全的真实计数;每组怎么取数:总量到 ' + BR_PAGE_SWITCH
            + ' 条就切成页码(只留当前页),否则一页 ' + BR_PAGE + ' 条、往下滚到底自动继续加载。'
            + '撤下与被取代的版本也会在树里出现 —— 留痕也是馆藏,靠每行那枚状态标签区分。'));
          treeBox.scrollTop = br.scroll || 0;
        }

        function renderLibrary() {
          var L = st.lib;
          body.textContent = '';
          body.appendChild(libStatusBox());
          libLoadStatus(false);
          if (L.view === 'item') { renderLibItem(); return; }
          if (L.view === 'form') { renderLibForm(); return; }
          if (L.view === 'import') { renderLibImport(); return; }
          if (L.view === 'browse') { renderLibBrowse(); return; }
          renderLibList();
        }

        function render() {
          if (st.tab === 'overview') renderOverview();
          else if (st.tab === 'browse') renderBrowse();
          else if (st.tab === 'tree') renderTree();
          else if (st.tab === 'library') renderLibrary();
          else if (st.tab === 'deep') renderDeep();
          else renderAccess();
        }

        // ── 结论层页签(深层库条目)──────────────────────────────────────────────
        //   为什么要有这一面(2026-10-15,B 档,用户拍板):`deep_item` 411 条在面板里
        //   **一条出口都没有** —— 开场注入、recall 检索、加固信号都在用它,而主人看不见
        //   "我正在被注入什么"。他要"加一个只读页签",这一面就是它。
        //   面板只允许切换置顶；落条与作废仍走经主人授权的 `deep_item` 工具。
        function deepLoad(force) {
          var D = st.deep;
          if (D.busy) return;
          if (D.data && !force) return;
          // 代次令牌:取号在**发请求之前**,这一号就代表"这一发请求"。
          //   · 应答迟到(切了筛选 / 面板重开之后才回来)⇒ 号对不上,整条丢弃:不写 data、不写 err、不重绘;
          //   · **失败那支也要挡** —— 否则一个已作废的请求会在新筛选的视图上报一个不属于它的错。
          var token = ++D.seq;
          D.busy = true;
          D.err = '';
          var q = '/deep/items?limit=' + D.limit + (D.showRetired ? '&includeSuperseded=1' : '');
          api(q).then(function (r) {
            if (token !== D.seq) return;   // 迟到的旧应答:丢弃(连"忙"都不动它 —— 那是新请求的状态)
            D.busy = false;
            if (!r || r.ok !== true) {
              D.err = '网关回了不带 ok 的应答';
              if (st.tab === 'deep') renderDeep();
              return;
            }
            D.data = r;
            if (st.tab === 'deep') renderDeep();
          }).catch(function () {
            if (token !== D.seq) return;   // 同理:作废的请求失败回来,不许凭空报错
            D.busy = false;
            D.err = '网关不可达(宿主重启后 GUI cookie 会失效,刷新页面即可)';
            if (st.tab === 'deep') renderDeep();
          });
        }
        // 「可能过时」标记(2026-10-15,用户问「过时条目怎么弄」之后加):判据与工具 `tools/deep-import-docs.mjs`
        //   的 STALE_* 同源,**那边是权威**(这里只是把它摆到面板上)。WHY:结论层条目直接影响开场,
        //   含读数/时点状态的条过时了没人提醒 —— 让它可见,比在库里躺着强。
        function deepLooksStale(t) { return /(\d+\s*(ms|毫秒|秒|分钟|小时|天|周|个月|年|个会话|条|行|字节|KB|MB|GB|%|倍|次))|(当前|目前|现在|暂时|计划中|待做|待办|尚未|还没|即将|正在|下一步|先按|暂定)|(本次|这次|本轮|今天|昨天|今晚|刚才|明天|本周|这几天)/.test(String(t || '')); }
        function deepRow(it) {
          var row = el('div', 'm-row');
          row.appendChild(el('div', 'm-title', it.text));
          var chips = el('div', null);
          chips.appendChild(el('span', 'lib-chip', it.kind || '未分类'));
          chips.appendChild(el('span', 'lib-chip',
            it.durability === 'ephemeral' ? '硬度:ephemeral(不进开场)' : ('硬度:' + (it.durability || '—'))));
          if (it.durability !== 'ephemeral' && deepLooksStale(it.text)) chips.appendChild(el('span', 'lib-chip', '可能过时'));
          if (Number(it.pinned)) chips.appendChild(el('span', 'lib-chip', '置顶（结论）'));
          chips.appendChild(el('span', 'lib-chip', '加固 ' + Number(it.hit_count || 0)));
          if (it.superseded_by) {
            chips.appendChild(el('span', 'lib-chip', it.superseded_by === 'retracted' ? '已作废' : '已被取代'));
          }
          row.appendChild(chips);
          row.appendChild(el('div', 'm-meta lib-mono',
            it.id + ' · 来源 ' + (it.conv_id || it.src || '—')
            + (it.at ? (' · ' + it.at) : '')
            + (it.branch_id ? (' · 气根 ' + it.branch_id) : '')));
          var pinned = !!Number(it.pinned);
          var action = pinned ? '取消置顶' : '置顶';
          var acts = el('div', 'm-acts');
          var bPin = el('button', pinned ? 'primary' : null, action);
          bPin.onclick = function () {
            bPin.disabled = true;
            api('/deep/pin', { method: 'POST', body: { id: it.id, pin: !pinned } }).then(function (r) {
              if (!r || !r.ok) { bPin.disabled = false; toast(action + '失败：' + ((r && (r.reason || r.error)) || '无有效回执')); return; }
              toast('已' + action);
              st.deep.busy = false; // 强制发起写后读取，让早于置顶的列表请求失效。
              deepLoad(true);
            }).catch(function () { bPin.disabled = false; toast(action + '失败：网关不可达'); });
          };
          acts.appendChild(bPin);
          row.appendChild(acts);
          return row;
        }
        function renderDeep() {
          var D = st.deep;
          body.textContent = '';
          var tools = el('div', 'm-tools');
          var bR = el('button', null, D.busy ? '读取中…' : '刷新');
          bR.disabled = !!D.busy;
          bR.onclick = function () { deepLoad(true); };
          var bAll = el('button', null, D.showRetired ? '只看在役' : '连已退役一起看');
          // 换筛选 = **作废在飞的那一发**(D.seq++)、放开忙标志,再按新筛选重发。
          //   只翻 showRetired 是不够的:老请求还在飞时 `if (D.busy) return;` 会把这次"按新筛选重发"
          //   **挡回**,于是老应答回来写的是**旧筛选**的数据,而按钮文字已经是新状态 ⇒ 列表与按钮相反。
          bAll.onclick = function () {
            D.showRetired = !D.showRetired; D.data = null;
            D.seq++; D.busy = false;                 // 作废在飞的那一发(否则下面这发会被忙标志挡回)
            deepLoad(true);
            if (st.tab === 'deep') renderDeep();     // 立刻按新筛选重画:不留"按钮已翻、列表还是旧的"空窗
          };
          tools.appendChild(bR);
          tools.appendChild(bAll);
          body.appendChild(tools);
          if (D.err) body.appendChild(el('div', 'lib-err', D.err));
          deepLoad(false);
          var d = D.data;
          if (!d) { body.appendChild(el('div', 'm-empty', '正在读结论层…')); return; }
          // ⚠️ 两个计数**分开报**:把退役的算进"有多少条结论"会让人以为它们还在参与开场选择。
          body.appendChild(el('div', 'm-meta',
            '在役 ' + libShow(d.all) + ' 条 · 已退役 ' + libShow(d.retired)
            + ' 条(退役 = 被取代或已作废:不再参与开场选择与检索排序,但留痕留在库里)'
            + ' —— 面板可置顶或取消置顶；落条与作废仍走工具。'));
          if (Array.isArray(d.missingSeq)) {
            var missing = d.missingSeq;
            var label = '有 ' + missing.length + ' 条在役条目缺原文区间，永远不会累积加固';
            if (missing.length) {
              var details = el('details', 'm-meta');
              details.appendChild(el('summary', null, label));
              missing.forEach(function (r) { details.appendChild(el('div', 'lib-mono', r.id + ' · ' + r.preview)); });
              body.appendChild(details);
            } else body.appendChild(el('div', 'm-meta', '所有在役条目均有原文区间。'));
          }
          var items = d.items || [];
          if (!items.length) {
            body.appendChild(el('div', 'm-empty', D.showRetired
              ? '结论层是空的。'
              : ('在役条目为空(退役的还有 ' + libShow(d.retired) + ' 条,点上面那枚按钮一起看)。')));
            return;
          }
          for (var i = 0; i < items.length; i++) body.appendChild(deepRow(items[i]));
          body.appendChild(el('div', 'm-meta',
            '列出 ' + items.length + ' 条(上限 ' + D.limit + ')。条目是装配单元:'
            + '开场与新会话按加权从这里挑;加固只在"真被采用"时 +1(被注入不算,否则会自我强化)。'));
        }

        render();
      }

      // ---------------- 建议中心(语料提炼 + 点踩成长) ----------------
      function openFeedbackPanel() {
        ensureStyle();
        closeOverlays();
        var KIND_NAME = { aiName: '自称', userTitle: '称呼', hardrule: '习惯' };
        var wrap = el('div', 'dsh-ling-panel');
        wrap.dataset.dark = dark();
        var h = el('h3', null, '建议中心 · 语料提炼 + 成长回路');
        h.appendChild(el('div', 'hint', she('规矩:你的指令,可直接加(也可在会话里说"记进规矩");习惯:只能由她长出来,你点头才定。下半是语料提炼与点踩素材。')));
        wrap.appendChild(h);
        var body = el('div', 'kv', '加载中…');
        wrap.appendChild(body);
        var btnRow = el('div', 'btnrow');
        var close = el('button', null, '关闭');
        var refresh = el('button', null, '刷新');
        btnRow.appendChild(refresh);
        btnRow.appendChild(close);
        wrap.appendChild(btnRow);
        document.body.appendChild(wrap);
        armOverlays();
        initPanelDrag(wrap, 'advice');
        close.onclick = closeOverlays;
        refresh.onclick = render;

        function blockTitle(t) {
          var d = el('div', 'm-meta');
          d.style.cssText = 'font-weight:700;opacity:.9;margin:10px 0 4px;';
          d.textContent = t;
          return d;
        }
        function card(it) {
          var c = el('div', 'dsh-ling-panel');
          c.style.cssText = 'position:static;box-shadow:none;border:1px solid var(--lg-border-soft);margin:5px 0;padding:8px 10px;max-height:none;width:auto;';
          c.dataset.dark = dark();
          return c;
        }

        // ---- 规矩 / 习惯(2026-09-15 定稿:指令直达,人格不直达)----
        function renderTiers(fragOuter) {
          var box = el('div', null);
          fragOuter.appendChild(box);   // 同步挂进 fragment:之后异步填充才不会被丢掉
          var frag = box;
          api('/persona/rules').then(function (r) {
            if (!r || !r.ok) {
              frag.appendChild(blockTitle('◈ 规矩 / 习惯'));
              frag.appendChild(el('div', 'm-empty', '读不到规矩/习惯 —— 多半是宿主(host)还没重启(新接口未生效)。重启宿主后再点「刷新」。'));
              return;
            }
            // ① 规矩:可直接追加(面板写入不需另附原话)
            frag.appendChild(blockTitle('◈ 规矩(你的指令 · 可直接加)'));
            var rules = r.rules || [];
            if (!rules.length) frag.appendChild(el('div', 'm-empty', '还没有规矩。'));
            rules.forEach(function (it) {
              var c = card(it);
              c.appendChild(el('div', null, it.text));
              var meta = [];
              if (it.source === 'panel') meta.push('面板写入');
              else if (it.quote) meta.push('原话:' + String(it.quote).slice(0, 36));
              if (it.at) meta.push(String(new Date(Number(it.at)).toISOString()).slice(0, 10));
              if (meta.length) c.appendChild(el('div', 'm-meta', meta.join(' · ')));
              var row = el('div', 'btnrow');
              var del = el('button', null, '删掉');
              del.onclick = function () {
                del.disabled = true;
                api('/persona/rule', { method: 'POST', body: { action: 'remove', rule: it.text } }).then(function (x) {
                  if (x && x.ok) { toast('已删掉这条规矩'); render(); } else { del.disabled = false; toast('删除失败'); }
                });
              };
              row.appendChild(del);
              c.appendChild(row);
              frag.appendChild(c);
            });
            var addBox = el('div', null);
            addBox.style.cssText = 'display:flex;gap:8px;align-items:center;margin:6px 0 2px;flex-wrap:wrap;';
            var ruleInput = document.createElement('input');
            ruleInput.type = 'text';
            ruleInput.placeholder = '写一条规矩(≤40 字,一条一事)…';
            ruleInput.style.cssText = 'flex:1;min-width:200px;padding:6px 10px;border:1px solid var(--lg-input);border-radius:9px;background:transparent;color:var(--lg-text);font-size:13px;';
            var addBtn = el('button', 'primary', '＋ 加进规矩');
            addBtn.onclick = function () {
              var text = ruleInput.value.trim();
              if (!text) return;
              addBtn.disabled = true;
              api('/persona/rule', { method: 'POST', body: { action: 'add', rule: text } }).then(function (x) {
                addBtn.disabled = false;
                if (x && x.ok) { toast('已加进规矩' + (x.warning === 'over-cap' ? '(超过建议上限,考虑合并)' : '')); render(); }
                else toast((x && x.message) || '未写入');
              }).catch(function () { addBtn.disabled = false; toast('网关不可达'); });
            };
            addBox.appendChild(ruleInput);
            addBox.appendChild(addBtn);
            frag.appendChild(addBox);

            // ② 习惯:只能由她提议 → 你确认
            // ①②习惯生成器的两个入口:数出来的(A)/ 想出来的(B)
            var genRow = el('div', 'btnrow');
            var bScan = el('button', null, '扫描纠正记录(零模型)');
            var bReflect = el('button', null, she('✨ 让她回想最近的相处'));
            var genOut = el('div', 'm-meta', '');
            genOut.style.cssText = 'margin:2px 0 8px;white-space:pre-wrap;line-height:1.7;';
            // 上一次生成的结果消息:**跨 render 保留**(render 会重建 DOM,否则"读了多少材料"一闪就没)
            var GEN_MSG_KEY = 'dsh-ling-habit-gen-msg';
            function takeGenMsg() { try { var v = sessionStorage.getItem(GEN_MSG_KEY) || ''; sessionStorage.removeItem(GEN_MSG_KEY); return v; } catch (e) { return ''; } }
            function keepGenMsg(v) { try { sessionStorage.setItem(GEN_MSG_KEY, String(v || '')); } catch (e) {} }
            var carried = takeGenMsg();
            if (carried) genOut.textContent = carried;
            function runGen(btn, path, busy) {
              btn.disabled = true;
              genOut.textContent = busy;
              keepGenMsg('');
              api(path, { method: 'POST', body: {} }).then(function (x) {
                btn.disabled = false;
                if (x && x.ok && x.found) {
                  var msg = x.message || ('新提出 ' + x.proposed + ' 条候选');
                  keepGenMsg(msg);            // 先存,render 之后还会显示
                  toast('新提出 ' + x.proposed + ' 条候选' + (x.skipped && x.skipped.length ? '(跳过 ' + x.skipped.length + ')' : ''));
                  render();
                } else if (x && x.ok) {
                  var msg2 = x.message || '没有新的候选。';
                  keepGenMsg(msg2);
                  genOut.textContent = msg2;
                  render();
                } else {
                  genOut.textContent = (x && x.message) || '失败';
                }
              }).catch(function () { btn.disabled = false; genOut.textContent = '网关不可达。'; });
            }
            bScan.onclick = function () { runGen(bScan, '/persona/habits/scan', '正在数你纠正过的次数…'); };
            bReflect.onclick = function () { runGen(bReflect, '/persona/habits/reflect', she('她在回想最近的相处…(一次模型调用)')); };
            genRow.appendChild(bScan); genRow.appendChild(bReflect);
            frag.appendChild(genRow);
            frag.appendChild(genOut);
            var pending = r.pending || [];
            var habits = r.habits || [];
            var pendMax = (r.caps && r.caps.pending) || 5;
            frag.appendChild(blockTitle(she('◈ 习惯(她长出来的 · 需你点头)')
              + (pending.length ? '(' + pending.length + '/' + pendMax + ' 条待确认)' : '')));
            // 满了要说明白:珍贵的东西不排队 —— 挡下新的,并告诉你为什么(2026-09-16 定案)
            if (pending.length >= pendMax) {
              frag.appendChild(el('div', 'm-meta', '待确认已经满了(' + pendMax + ' 条)—— 先把手上的处理完(认可 / 先不要),新的提议会被挡下。'));
            }
            if (!pending.length) frag.appendChild(el('div', 'm-empty', '暂无待确认的习惯提议。'));
            pending.forEach(function (p) {
              var c = card(p);
              var amended = p.amendedBy === 'ling';
              c.appendChild(el('div', null, p.text));
              c.appendChild(el('div', 'm-meta',
                (p.byUser
                  ? (amended ? she('你提议的 · 她建议改为上面这句,等你确认') : she('你提议的 · 等她回应(她下次会看到)'))
                  : she('她提议的 · 等你确认'))
                + (p.evidence ? ' · 依据:' + String(p.evidence).slice(0, 60) : '')));
              var row = el('div', 'btnrow');
              function resolve(action, btn) {
                btn.disabled = true;
                api('/persona/habit', { method: 'POST', body: { action: action, id: p.id } }).then(function (x) {
                  if (x && x.ok) { toast(action === 'confirm' ? '已认可这条习惯' : (action === 'reject' ? (p.byUser ? '已撤回' : '先不记了') : '已处理')); render(); }
                  else { btn.disabled = false; toast((x && x.reason) || '失败'); }
                });
              }
              if (p.byUser && !amended) {
                // 你刚提的:她还没表态 —— 只能由你撤回(收不收下是她的那一下)
                var wd = el('button', null, '撤回');
                wd.onclick = function () { resolve('reject', wd); };
                row.appendChild(wd);
              } else {
                var yes = el('button', 'primary', amended ? she('就按她说的来') : '认可这条习惯');
                var no = el('button', null, '先不要');
                yes.onclick = function () { resolve('confirm', yes); };
                no.onclick = function () { resolve('reject', no); };
                row.appendChild(yes); row.appendChild(no);
              }
              c.appendChild(row);
              if (amended && p.amendNote) {
                // 界面前缀与**数据尾巴**(她自己的改法说明,后端来的原文)必须分成两个文本节点:
                // 前缀能被 she() 重画、尾巴永远进不了 SHE_VALS ⇒ 换代词时数据一个字都不动。
                // (混在同一个节点里就只能二选一:要么数据被改,要么前缀永远停在旧代词。)
                var amLine = el('div', 'm-meta', she('她的话:'));
                amLine.appendChild(document.createTextNode(String(p.amendNote).slice(0, 80)));
                c.appendChild(amLine);
              }
              frag.appendChild(c);
            });

            // ③ (已撤销)「你也可以提一条习惯等她回应」的入口 —— 2026-09-16 按用户判断撤掉:
            // 现实里没人会对朋友说"我向你提议一条习惯去养成",观感与"尽量少支配感、可有监护人的保护感"的主旨不符。
            // 后端通道(byUser 提议 + 注入面「待我回应」+ habit_resolve 工具)保留未删:将来若需要,放开这一处即可。
            // 已认可的习惯不在「建议中心」重复列出 —— 这里只做"待确认";查看在人格中心「习惯」栏(只读,删改走手术门)。
            frag.appendChild(el('div', 'm-meta', '已认可的习惯在人格中心「习惯」栏(只读;删改需先「🔓 对人格做手术…」解锁)。'));
          }).catch(function () {
            // 规矩区块失败不影响其它区块,但**必须可见**(静默失败查起来最贵)
            try {
              frag.appendChild(blockTitle('◈ 规矩 / 习惯'));
              frag.appendChild(el('div', 'm-empty', '规矩/习惯加载失败(网关不可达或宿主未重启)。'));
            } catch (e) { /* 提示本身不得影响其它区块 */ }
          });
        }

        function render() {
          body.textContent = '加载中…';
          var frag = document.createDocumentFragment();
          renderTiers(frag);
          // 1) 语料提炼建议
          api('/suggestions').then(function (sg) {
            if (!sg || !sg.ok) {
              body.textContent = '获取失败';
              return;
            }
            frag.appendChild(blockTitle('◈ 语料提炼(' + sg.items.length + ' 条待确认;已采纳 ' + sg.stats.adopted + ' / 忽略 ' + sg.stats.dismissed + ')'));
            if (!sg.items.length) {
              var empty = el('div', 'm-empty', '暂无 — 可在工具里重跑 tools/suggest-persona.mjs 重新提炼。');
              frag.appendChild(empty);
            }
            sg.items.forEach(function (it) {
              var c = card(it);
              c.appendChild(el('div', 'hint', '#' + it.id + ' · ' + (KIND_NAME[it.kind] || it.kind) + ' · ' + String(it.evidence.count || 0) + ' 次证据,最近 ' + String(it.evidence.recent || '').slice(0, 10)));
              c.appendChild(el('div', null, it.note));
              var evLine = '';
              if (it.evidence && it.evidence.samples && it.evidence.samples.length) {
                var s0 = it.evidence.samples[0];
                evLine = '例(' + String(s0.date || '').slice(0, 10) + '): ' + String(s0.excerpt || '').slice(0, 90);
                c.appendChild(el('div', 'm-meta', evLine));
              }
              var row = el('div', 'btnrow');
              var take = el('button', 'primary', '采纳');
              var drop = el('button', null, '忽略');
              function tryApply(unlock) {
                return api('/suggestions/apply', { method: 'POST', body: unlock ? { id: it.id, unlock: unlock } : { id: it.id } });
              }
              take.onclick = function () {
                take.disabled = true;
                tryApply(null).then(function (a) {
                  if (a && a.ok) {
                    toast('已采纳(' + (a.kindName || a.kind) + ' = ' + a.value + ');空闲会话已刷新');
                    render();
                    return;
                  }
                  if (a && a.reason === 'sealed' && (it.kind === 'aiName' || it.kind === 'userTitle')) {
                    // 定型门:自称/称呼属身份保护区 → 就地输入定型承诺句重试(惯例类不受限)
                    return lingAsk({
                      title: '定型门:' + (it.kind === 'aiName' ? '自称' : '称呼') + ' 建议需解锁',
                      body: '人格已定型。这条建议会改写' + (it.kind === 'aiName' ? '自称' : '对用户的称呼') + '(身份保护区)。\n\n请输入定型承诺句后重试(输入框禁粘贴,需手动输入)。规矩/习惯类建议不受此限制。',
                      placeholder: '手动输入定型承诺句…',
                      minLen: 10, noPaste: true, okLabel: '解锁并采纳',
                    }).then(function (v) {
                      if (!v) { take.disabled = false; return; }
                      return tryApply(v).then(function (a2) {
                        take.disabled = false;
                        if (a2 && a2.ok) {
                          toast('已解锁并采纳(' + (a2.kindName || a2.kind) + ' = ' + a2.value + ')');
                          render();
                        } else {
                          toast('仍失败:' + ((a2 && (a2.message || a2.reason)) || '未知'));
                        }
                      });
                    });
                  }
                  toast('采纳失败:' + ((a && (a.message || a.reason || a.error)) || '未知'));
                  take.disabled = false;
                }).catch(function () { take.disabled = false; toast('采纳失败(网关不可达)'); });
              };
              drop.onclick = function () {
                // 审计 E13(2026-09-25 红蓝对抗):此前 `api(...).then(function () { render(); })` ——
                // 不看 r.ok、无 .catch。后端 dismissCorpusSuggestion 为空 id 时回 `{ok:false, reason:...}`,
                // 旧写法会静默无反应(卡片还在,主人不知道为什么点不动)。
                // 呈现选择:与同面板「采纳」按钮完全一致的双路(成功/失败都 toast,失败带中文原因),
                // 让"忽略"和"采纳"两个按钮的反馈风格不再一轻一重。
                api('/suggestions/dismiss', { method: 'POST', body: { id: it.id } })
                  .then(function (r) {
                    var j = apiOk(r, { 'not-found': '这条建议已经不在了(可能刚被处理过)' });
                    if (!j.ok) { toast('✗ 忽略失败:' + j.err); render(); return; }
                    render();
                  }, function (e) {
                    console.warn('[dsh-ling] 忽略语料建议失败', it.id, e);
                    toast('✗ 忽略失败:' + ((e && e.message) || '网关不可达'));
                  });
              };
              row.appendChild(take);
              row.appendChild(drop);
              c.appendChild(row);
              frag.appendChild(c);
            });
            // 2) 点踩成长建议
            frag.appendChild(blockTitle('◈ 平台点踩反馈'));
            return api('/feedback');
          }).then(function (r) {
            if (!r || !r.ok) return;
            if (!r.items.length) {
              var e = el('div', 'm-empty', '暂无待确认(已采纳 ' + r.stats.applied + ' · 忽略 ' + r.stats.dismissed + ')。用法:回复上点踩并填理由。');
              frag.appendChild(e);
            } else {
              r.items.forEach(function (it) {
                var c = card(it);
                c.appendChild(el('div', 'hint', '#' + it.id + ' · 会话 ' + String(it.session_id || '').slice(0, 8)));
                c.appendChild(el('div', null, it.note));
                var row = el('div', 'btnrow');
                var take = el('button', 'primary', '认可这条习惯');
                var drop = el('button', null, '忽略');
                take.onclick = function () {
                  api('/feedback/apply', { method: 'POST', body: { id: it.id } }).then(function (a) {
                    toast(a && a.ok ? '已认可为习惯(共 ' + (a.habits ?? '?') + ' 条)' : ('采纳失败:' + ((a && a.reason) || '')));
                    render();
                  });
                };
                drop.onclick = function () {
                  // 审计 E13:同「忽略语料建议」—— 此前不看 r.ok、无 .catch ⇒ 点「忽略」失败静默。
                  api('/feedback/dismiss', { method: 'POST', body: { id: it.id } })
                    .then(function (r) {
                      var j = apiOk(r, { 'not-found': '这条反馈已经不在了(可能刚被处理过)' });
                      if (!j.ok) { toast('✗ 忽略失败:' + j.err); render(); return; }
                      render();
                    }, function (e) {
                      console.warn('[dsh-ling] 忽略点踩反馈失败', it.id, e);
                      toast('✗ 忽略失败:' + ((e && e.message) || '网关不可达'));
                    });
                };
                row.appendChild(take);
                row.appendChild(drop);
                c.appendChild(row);
                frag.appendChild(c);
              });
            }
            body.textContent = '';
            body.appendChild(frag);
          }).catch(function () { body.textContent = '网关不可达'; });
        }
        render();
      }

      // ---------------- React component (store-kind aware) ----------------
      function mount(store) {
        if (!React) return null;
        var h = React.createElement;
        var useEffect = React.useEffect;
        var useRef = React.useRef || function () { return { current: null }; };
        var useState = React.useState || function (v) { return [v, function () {}]; };

        function LingButton(props) {
          var isGlobal = store.get().kind === 'global';
          var sidFromProps = (!isGlobal && props && (props.sessionId || props.runtimeSessionId)) || null;
          var st = store.get();
          var btnRef = useRef(null);
          var hoverTimer = useRef(null);
          var bump = useState(0)[1];

          // ── U4(1.7.3,2026-10-27):把"按 props 校正 sessionId"搬出**渲染期** ─────────────
          // 旧写法是渲染中直接 `store.set({sessionId})`:store 的订阅者(含本组件自己的 bump)
          // 会在渲染过程中被通知 ⇒ React 报 "Cannot update a component while rendering a
          // different component",并把这次写入当成一次渲染中的状态更新(1.7.x 遗留清单里的那条)。
          // 搬进 effect 后语义不变(props 优先),代价只是最多一帧用旧会话的展示态,
          // 而轮询在 effect 之后立刻按新 sessionId 拉数据。依赖 [sidFromProps] 而不是 []:
          // 同一实例被复用到另一个会话时也要跟着校正。
          useEffect(function () {
            if (!sidFromProps) return;
            if (store.get().sessionId !== sidFromProps) store.set({ sessionId: sidFromProps });
          }, [sidFromProps]);

          useEffect(function () {
            var unsub = store.subscribe(function () { bump(function (x) { return x + 1; }); });
            // A+B:不再「一个组件实例一个 setInterval」—— 改订模块级共享 ticker
            // (同一个 store 一拍只发一次请求;后台停表、空闲降频都在那里)。
            // 退订即停表,与 mount 对称。
            var unpoll = subscribePoll(store);
            return function () {
              unsub();
              unpoll();
              if (hoverTimer.current) { clearTimeout(hoverTimer.current); hoverTimer.current = null; }
              hideTip();
            };
          }, []);

          function clearHover() {
            if (hoverTimer.current) { clearTimeout(hoverTimer.current); hoverTimer.current = null; }
          }

          st = store.get();
          var mode = st.mode || 'life';
          // C-07 访问日志**停写**时的常驻警示 —— 唯一「不主动查也看得见」的形态(2026-09-27 静默 41.6 分钟那次)。
          // 只动 label 文本 / 文字颜色 / title / aria-label:不新增 DOM、不加动画、不改尺寸(这一格挤不起)。
          // audit 缺失(老后端)⇒ false ⇒ 与改动前逐字节相同。
          // C-07c(2026-09-27):判据从"只有 degraded"扩成两类 ——
          //   ① state==='degraded'(写了但停写);
          //   ② installed===false **且** reason 是 patch-missing / not-mounted(应为但未装 = 静默失败)。
          //   ⚠️ 'disabled-by-config' **不染红**:那是主人有意关的。天天挂个假警报,红点就没人看了。
          var auditOffBad = !!(st.audit && st.audit.installed === false
            && (st.audit.reason === 'patch-missing' || st.audit.reason === 'not-mounted'));
          var auditBad = !!((st.audit && st.audit.state === 'degraded') || auditOffBad);
          // 侧栏窄轨(收起)时官方只给极窄的一格:按 { wide } 切换为方图标态,避免溢出。
          // ⚠️ 窄轨是 34px 定宽方图标(padding:0;white-space:nowrap),"⚠ + 模式图标"两个字形会溢出格子
          //    ⇒ 窄轨下**用 ⚠ 顶替模式图标**(模式仍由 title / aria-label / 悬停菜单给出);
          //    宁可暂时少一个字形,也不把侧栏挤坏。
          var rail = !!(props && props.wide === false);
          var label = rail
            ? (auditBad ? '⚠' : (mode === 'work' ? '⚙' : '☾'))
            : ((auditBad ? '⚠ ' : '') + (mode === 'work' ? '⚙ 工作' : '☾ 生活'));
          // ⚠️ 原生 `title` 只留**一行**(2026-09-27 用户反馈:原来四行太罗嗦,且浏览器 tooltip 不会自动
          //   消失,悬停 1.5s 菜单一开就和它叠成两层)。完整提醒改走自绘气泡 `showTip` ——
          //   悬停即现、3s 自隐、菜单一开就收,见 `tipText`。
          var title = (isGlobal
            ? ('器灵默认模式:' + modeName(mode) + '(新会话跟随) ｜ 左键切换 · 悬停 1.5s 菜单')
            : ('器灵 · ' + (st.running ? '运行中(冻结):' : '') + '左键切换为' + modeName(otherMode(mode)) + '模式;悬停 1.5 秒打开菜单'))
            + (auditBad ? (auditOffBad ? ' ｜ ⚠ 访问日志未启用(应为但没装上)' : ' ｜ ⚠ 访问日志已停写') : '');   // 只在真出故障时追加,平时 title 仍是一行
          var tipText = isGlobal
            ? '⚠ 这是全局默认,新会话都跟随(推理等级同步推进,模型不变)。想只切一个会话,用该会话右上角的按钮。'
            : '';
          return h('button', {
            ref: btnRef,
            className: 'dsh-ling-btn' + (isGlobal ? ' dim' : '') + (rail ? ' rail' : ''),
            // 只有真出故障才染红(走既有主题变量 --lg-danger,明/暗两套都在);style:null = 不设内联样式
            style: auditBad ? { color: 'var(--lg-danger)' } : null,
            title: title,
            'aria-label': '器灵控制器:' + (isGlobal ? '默认' : '当前') + modeName(mode) + '模式'
              + (auditOffBad ? '(⚠ 访问日志未启用:应为但没装上)' : (auditBad ? '(⚠ 访问日志已停写)' : '')),
            onClick: function () {
              clearHover(); hideTip();
              // 点击后**立即**补一次 /state(不等共享 ticker 的下一拍 —— 空闲时它可能正在 5s 慢节拍上)。
              // 刻意等这一发 POST 落定再补:抢在写入前面发 GET 会读回旧模式,把刚设好的标签盖回去。
              var p = toggleMode(store);
              if (p && typeof p.then === 'function') p.then(function () { kickPoll(store, true); });
            },
            onMouseEnter: function () {
              clearHover();
              if (tipText) showTip(btnRef && btnRef.current, tipText);
              hoverTimer.current = setTimeout(function () {
                hoverTimer.current = null;
                hideTip();   // 菜单与气泡永不同屏(用户反馈的"窗口叠加"就是这两层)
                var node = btnRef && btnRef.current;
                openMenuNear(node ? node.getBoundingClientRect() : null, store);
              }, HOVER_MS);
            },
            onMouseLeave: clearHover,
            onMouseDown: clearHover,
            onContextMenu: function (e) {
              if (e && e.preventDefault) e.preventDefault();
              if (e && e.stopPropagation) e.stopPropagation();
            },
            onKeyDown: function (e) {
              if (e.key === 'Enter' && !e.shiftKey) {
                clearHover();
                var pk = toggleMode(store);   // 键盘等价于左键点击:同样落定后立即补一拍
                if (pk && typeof pk.then === 'function') pk.then(function () { kickPoll(store, true); });
              }
              else if (e.key === 'Enter' && e.shiftKey) {
                var node = btnRef && btnRef.current;
                openMenuNear(node ? node.getBoundingClientRect() : null, store);
              }
            },
          }, label);
        }
        return LingButton;
      }

      // -------- 右侧栏面板:器灵 · 复盘模式(D9-b,2026-09-20) --------
      // 侧栏是"左对话、右状态"的复盘位:对话在左,树与待办在右。
      // 注册分两阶段(官方契约):① sidebarRightTabs.register 声明类型;② keyed 槽 sidebar.right.pane.tab 供正文。
      // 两个坑必须避开:key 必须 === definition.id(不是 kind);
      // 必须等服务 provide 后再注册 —— 用槽声明触发注册会永久失败(官方 seat 先 declare 槽、后 provide 服务)。
      var LING_REVIEW_ID = 'dsh-ling:review';
      var LING_REVIEW_KIND = 'ling-review';
      var lingCtx = null; // apply 时赋值,供"打开侧栏"按钮使用

      /** 把树拍平成 [节点,深度](侧栏窄,不做递归组件)。 */
      function reviewFlat(td) {
        var out = [];
        (function walk(list, d) {
          (list || []).forEach(function (n) {
            out.push({ n: n, d: d });
            walk(n.children, d + 1);
          });
        })((td && td.roots) || [], 0);
        return out;
      }

      /** 复盘开场材料(侧栏版:不依赖记忆中心的 st)。 */
      function reviewPromptOf(td, conf) {
        var flat = reviewFlat(td);
        var pend = (conf || []).filter(function (c) { return c.status === 'pending'; });
        var out = ['我们现在做一次记忆树复盘。', '', '【当前树】共 ' + flat.length + ' 个节点'];
        flat.forEach(function (x) {
          out.push(new Array(x.d + 1).join('  ') + '- ' + (x.n.name || x.n.id)
            + ' —— ' + x.n.memories + ' 条记忆 / ' + x.n.sessions + ' 个会话');
        });
        out.push('');
        out.push('【待处理矛盾】' + (pend.length ? pend.length + ' 条' : '暂无'));
        // 交叉复核补丁(2026-09-26,复核第 3 项):与 `buildReviewPrompt`(记忆中心版)同一处缺陷 ——
        // 标题写 N 条、正文只列 12 条、无声。这两份 prompt 是**并存的两套实现**(复核第 5 项),
        // 已各自漂移(这里少了「横向连边」与 detectedBy);本次只统一补上同一句自报截断的披露,
        // 不做合并 —— 合并属结构性改动,风险独立,留给主人裁决。
        var PEND_LIST_MAX = 12;
        if (pend.length > PEND_LIST_MAX) {
          out.push('（下面只列前 ' + PEND_LIST_MAX + ' 条,还有 ' + (pend.length - PEND_LIST_MAX) + ' 条未列出）');
        }
        pend.slice(0, PEND_LIST_MAX).forEach(function (c) {
          out.push('- 「' + (c.aTitle || '?') + '」 ⟷ 「' + (c.bTitle || '?') + '」（' + c.kind + '）');
        });
        out.push('');
        out.push('请你先说出你看到的树的结构问题:哪些枝该并到一起、哪些该连边、哪些该改名;矛盾该以哪条为准。');
        out.push('我会逐条对齐 —— 你也可以纠正我。');
        return out.join('\n');
      }

      /** 复盘解锁:跨面板共享的真值 —— 记忆中心与右侧复盘栏读同一个变量(用户 2026-09-21)。
       *  「复盘模式」不是一个 UI 开关,而是"左会话 + 右侧栏"这个状态;树编辑解锁只是它的附属。*/
      var lingUnlocked = false;
      /** 解锁状态订阅者(2026-09-22 审计 C#3):侧栏是 React 组件,useState 只在**首次渲染**取值,
       *  记忆中心改 lingUnlocked 后它不会重渲染 ⇒ 出现"点了「🌱 开始复盘」但侧栏仍显示锁定"。
       *  用最简订阅模式:本模块持有订阅者,setLingUnlocked 时逐个通知。 */
      var lingUnlockSubs = [];
      /**
       * 记忆中心 ↔ 复盘入口 的数据同步钩子(2026-09-22)。
       * 记忆中心的 st 是**面板函数内的局部变量**,模块级函数访问不到它 —— 上一版 startReviewFromMenu
       * 直接写 st.treeData 会抛 ReferenceError,被外层 catch 吞成「准备复盘材料失败(网关)」。
       * 正解:由面板注册钩子,入口通过钩子间接同步(顺带解决"记忆中心的树不跟着刷新")。
       */
      var lingCenterSync = null;
var lingCenterReload = null;   // 侧栏改完树后通知记忆中心重载(两侧同源,2026-09-22)
      function setLingUnlocked(v, silent) {
        lingUnlocked = !!v;
        for (var i = 0; i < lingUnlockSubs.length; i += 1) {
          try { lingUnlockSubs[i](lingUnlocked); } catch (e) {
          // 审计 C#17:这里曾把 ReferenceError/TypeError 一起吞掉 —— 订阅者内部写错变量名时
          // 表现只是"解锁状态没同步",极难定位。至少把真实异常打到 console。
          console.warn('[dsh-ling] 解锁状态订阅者抛错', e);
        }
        }
        if (!silent) {
          toast(lingUnlocked
            ? '复盘已开始 —— 树编辑解锁(每步留痕);右侧栏看状态,左会话讨论'
            : '复盘已结束 —— 树结构回到只读');
        }
      }

      /**
       * 复制文本(clipboard 不可用时回退 execCommand)。
       * silent=true 时不再单独 toast「已复制」—— 调用方自己会报一句完整的结果,
       * 否则会出现两个 toast 叠加(2026-09-22 用户实测:『已复制复盘开场白 —— 已复制 …』)。
       */
      function reviewCopy(text, silent) {
        // 审计 C#13:改成**回报是否成功**(Promise) —— clipboard 是异步的,只有 `.then` 才知道结果;
        // 旧实现不看结果就让调用方宣称"已复制",而浏览器完全可能拒绝(非用户手势 / 无权限)。
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            return navigator.clipboard.writeText(text).then(
              function () { if (!silent) toast('已复制'); return true; },
              function () { return reviewCopyFallback(text, silent); },
            );
          }
        } catch (e) { /* fallthrough */ }
        return Promise.resolve(reviewCopyFallback(text, silent));
      }
      function reviewCopyFallback(text, silent) {
        try {
          var ta = document.createElement('textarea');
          ta.value = text;
          ta.style.cssText = 'position:fixed;left:-9999px;';
          document.body.appendChild(ta);
          ta.select();
          var ok = document.execCommand('copy');
          document.body.removeChild(ta);
          if (!silent) toast('已复制');
          return ok !== false;
        } catch (e) {
          toast('复制失败 —— 请手动选中');
          return false;
        }
      }

      /** 侧栏正文组件。React 不可用时返回 null 而非崩溃。 */
      // ---- M1(2026-09-27 修):侧栏「最近改动」的溢出自报 ----------------------------------
      // 缺陷:取数写死 limit=6、渲染再钉 slice(0,6),溢出时**一个字都不说** ⇒ 主人看到的现象
      // 是"正好少一条"。对照:注入面**会自报**「…另有 N 笔改动」(host/memory.js:1190-1195)。
      // 主人裁决(逐字):「保留 6 行 + 加一行『…另有 N 笔』」。
      var LOG_SHOWN = 6;          // 列表只列这么多行(= 下方 slice(0, 6);探针断言两者同值)
      // 取数页大小:端点默认就是 100、上限 500(host/memory.js:1206;api.js:684)⇒ 客户端不再
      // 自己传 6 把列表掐住。**只放大取数,不放大渲染**(仍只列 LOG_SHOWN 行)。
      var LOG_FETCH_LIMIT = 100;

      /** 「最近改动」溢出笔数(纯函数 —— 抽出来是为了能在假 DOM 上真跑,
       *  已由一次性运行时探针在假 DOM 上实跑核对过)。
       *
       *  主路:用**服务端真计数**。`/branch-log/pending` 的 `pending` 就是
       *  `COUNT(id > 水位 AND action <> 'snapshot')`(host/memory.js:1257-1263),再把列表里
       *  **已经列出来**的那几笔(水位之上、且不是"保存快照")减掉 ⇒ N 精确;它与同一块里那句
       *  红字「有 N 笔改动还没跟器灵说过」是**同一个数、同一个界**,两块永远不会互相打脸。
       *
       *  ⚠️ 为什么不按"页面条数 − 6"算(那样更省事,原计划也是这么写的):侧栏只取**一页**
       *  (`ORDER BY id DESC`),而 branch_log 是**全量留痕** —— 2026-09-27 只读实测已有 **404 行**
       *  ⇒ 页面恒满,`data.log.length - 6` 恒等于 `limit - 6`(limit=100 ⇒ 恒 94),与主人看到的
       *  改动笔数无关。那正是 1.5.1 在注入面修掉的"两个写死上限的差值"
       *  (作者的开发台账 §A,该台账不随包公开;host/memory.js:1016-1029 明写"不需要把 limit 调大去凑数")。
       *
       *  退路(真计数问不到时 `pend` 为 null):退回页面口径;页面满(`log.length >= limit`)
       *  说明可能还有更多行没取到 ⇒ 只说「N 笔**以上**」,不冒充确切数。
       *  @returns {{n:number, atLeast:boolean}} n<=0 ⇒ 调用方**整行不渲染**(与注入面"零明细
       *  不渲染任何东西"同口径)。 */
      function branchLogMore(log, pend, shown, limit) {
        var rows = Array.isArray(log) ? log : [];
        var top = rows.slice(0, shown);
        if (pend && Number.isFinite(Number(pend.pending)) && Number.isFinite(Number(pend.watermark))) {
          var wm = Number(pend.watermark) || 0;
          var listed = 0;
          top.forEach(function (l) {
            // 与 pending 同口径:水位之上的、且不是"保存快照"(保存不改树,不计债)。
            // ⚠️ id 读不出来的行**当作"已列出"**:宁可少报一笔,也不谎报"另有"
            //   (与 host/memory.js:1029「摘要宁可少报,也不能整段消失」同向)。
            var id = Number(l && l.id);
            if ((!Number.isFinite(id) || id > wm) && String((l && l.action) || '') !== 'snapshot') listed += 1;
          });
          return { n: Math.max(0, Number(pend.pending) - listed), atLeast: false };
        }
        var extra = rows.length - top.length;
        return { n: extra > 0 ? extra : 0, atLeast: extra > 0 && rows.length >= limit };
      }

      function LingReviewBody() {
        if (!React) return null;
        var h = React.createElement;
        var s1 = React.useState(null);
        var data = s1[0];
        var setData = s1[1];
        var s2 = React.useState(0);
        var nonce = s2[0];
        var setNonce = s2[1];
        // 侧栏操作完成后的统一刷新:侧栏自身 + 记忆中心(两侧同源,2026-09-22)
        function sideReload() {
          s2[1](function (n) { return n + 1; });
          if (lingCenterReload) {
          try { lingCenterReload(); } catch (e) {
            // 审计 C#17:同 lingUnlockSubs —— 钩子是跨面板调用,吞异常会让"侧栏改了但记忆中心没跟着更新"
            // 变成一个没有任何线索的现象。
            console.warn('[dsh-ling] 记忆中心重载钩子抛错', e);
          }
        }
        }
        // 复盘解锁开关(与记忆中心共享 lingUnlocked):侧栏才是"复盘状态"的所在地。
        var s3 = React.useState(lingUnlocked);
        var unlocked = s3[0];
        var setUnlocked = s3[1];
        // 审计 C#3:订阅模块级解锁状态 —— 否则记忆中心点「🌱 开始复盘」后,本面板的 useState
        // 仍是首次渲染时的旧值,界面继续显示"锁定",与真实状态不符。
        React.useEffect(function () {
          var fn = function (v) { s3[1](v); };
          lingUnlockSubs.push(fn);
          return function () {
            var i = lingUnlockSubs.indexOf(fn);
            if (i >= 0) lingUnlockSubs.splice(i, 1);
          };
        }, []);
        // 选中态统一(2026-09-22 用户):单选与多选共用 s8 的集合,selId 由它派生。
        // 原先 selId(蓝) 与 dragIds(橙) 是两套状态,表现为"一蓝一橙"且拖动只有橙的会动。
        var refName = React.useRef(null);
        var refRep = React.useRef(null);
        var refRepNew = React.useRef(null);
        var refW = React.useRef(null);
        var refLk = React.useRef(null);
        var refLkNote = React.useRef(null);
        var refVein = React.useRef(null);
        // R1 树的保存/恢复:快照列表(侧栏是操作台,故快照入口也在这里)
        var s5 = React.useState([]);
        var snapshots = s5[0];
        var setSnapshots = s5[1];
        var refSnap = React.useRef(null);
        // R2 会话级展开:哪些枝展开了、该枝的成员缓存(懒加载)
        // C(2026-09-25 用户):此前 openId 是**单个字符串** ⇒ 打开一个就把上一个关掉(独占式)。
        // 复盘的场景恰恰是"同时对照几条枝",独占等于逼人来回点。改用集合(每节点独立),
        // 可同时展开多个;Shift+C 一键全折叠(见下方 keydown effect)。
        var s6 = React.useState({});
        var openIds = s6[0];
        var setOpenIds = s6[1];
        var s7 = React.useState({});
        var memberMap = s7[0];
        var setMemberMap = s7[1];
        var memberLoads = React.useRef(new Set());
        // 审计 C#10:成员读取失败的枝 id → 错误信息(原先失败被 `.catch(noop)` 吞掉,
        // 该节点永远停在「读取中…」,看起来像卡死,实际请求早就结束了)。
        var s7b = React.useState({});
        var memberFail = s7b[0];
        var setMemberFail = s7b[1];
        // 选中集合(单选/多选共用同一个):拖动时整个集合一起动,高亮只有一种颜色。
        var s8 = React.useState([]);
        var dragIds = s8[0];
        var setDragIds = s8[1];
        // 拖动悬停目标:松手前就给出"会落到哪"的预提示(青色虚线框)
        var s9 = React.useState('');
        var dropTarget = s9[0];
        var setDropTarget = s9[1];
        // 审计 C#4:本次拖动的**来源枝 id**。会话条目的 id 只有 `conv|<source>|<convId>`,
        // 不含"我原来在哪条枝" —— 所以必须在 onDragStart 时记下它所属的枝,
        // 否则落库前的撤回信息里记不到这一项 ⇒ Ctrl+Z 报「已撤回:恢复了 0 项的位置」。
        // 用 ref 而不是 state:拖拽期间不需要重渲染,drop 时读最新值即可。
        var refDragFrom = React.useRef('');
        // 滚动位置自保(2026-09-22 用户:点主脉级会跳回顶部)
        // 点选节点会触发整块重渲染,内容高度变化时浏览器会把视口弹回顶部;
        // 故实时记录 scrollTop,并在每次渲染后恢复 —— 与记忆中心 st.treeScroll 同思路。
        var boxRef = React.useRef(null);
        var sScroll = React.useRef(0);
        React.useEffect(function () {
          var el = boxRef.current;
          if (el && sScroll.current) el.scrollTop = sScroll.current;
        });
        // 编辑区只在"恰好选中一个"时生效(多选时显示提示)
        var selId = (dragIds.length === 1) ? dragIds[0] : '';
        // 复盘守门(2026-09-22 用户:「互相复盘不应该被我绕过,动记忆树不能是随意的」):
        // 记录"自器灵上次开口以来累积了多少笔结构改动还没交代"。未同步时:
        // ① 面板顶部红字提示 ② **拦住"退出复盘模式"** —— 改完树必须让器灵有机会看到。
        var s10 = React.useState(0);
        var pendingChanges = s10[0];
        var setPendingChanges = s10[1];
        // M1(2026-09-27):与 pendingChanges **同一份应答**里的水位(watermark = 哪一笔之后算
        // "还没交代")—— 「最近改动」据此把"没列出来的未交代笔数"算准。**不加任何新请求**:
        // 它随 `/branch-log/pending` 一起回来(api.js:697 原样透出 memory.js 的 branchLogPending)。
        // null = 没问到 ⇒ branchLogMore 退回页面口径(宁可加"以上",也不冒充确切数)。
        var s13 = React.useState(null);
        var logPending = s13[0];
        var setLogPending = s13[1];
        // R7 主脉提炼(2026-09-23):候选队列。设计稿 §5 —— 提炼结果**先进审核队列**,
        // 采纳后才写入主脉自己的记忆(conv_overview source='vein'),且带派生来源。
        var s11 = React.useState([]);
        var veinSugs = s11[0];
        var setVeinSugs = s11[1];
        // 审计 E10(1.5.1 红蓝对抗):「这条主脉**已经**有主脉记忆了」是**采纳前**就该知道的事。
        // 后端对同主脉的第二次采纳做的是"先把旧版归档、再覆盖"(用户 2026-09-25 裁决),可界面
        // 此前对"将要覆盖"零提示 ⇒ 唯一的发现途径是事后去翻「最近改动」。
        // 判据不靠后端加字段:`conv_overview.source='vein'` 的 `conv_id` **就是主脉 id**
        //(memory.js:1821 写入时 `conv_id: veinId`),所以查一次 `?source=vein` 就知道
        // 哪些主脉已经有主脉记忆了。失败时置空 = 不显示预警(**不假装安全,也不拦人**:
        // 真正的知情渠道是采纳回执里后端那句「覆盖了上一版…」,那条不依赖本请求)。
        var s12 = React.useState({});
        var veinMem = s12[0];      // { <主脉id>: true } —— 已经有主脉记忆的那些主脉
        var setVeinMem = s12[1];
        React.useEffect(function () {
          var alive = true;
          Promise.all([
            api('/tree').catch(function () { return null; }),
            api('/conflicts').catch(function () { return null; }),
            api('/branch-log?limit=' + LOG_FETCH_LIMIT).catch(function () { return null; }),
            api('/tree/snapshots?limit=30').catch(function () { return null; }),
            // 1.5.3(主会话校正:本批未发布,不叫 1.5.4):该端点进了服务端 `POST_ONLY`(它会一次性补种水位 = 真写),GET 现在回 405。
            api('/branch-log/pending', { method: 'POST', body: {} }).catch(function () { return null; }),
            api('/vein/suggestions?status=new&limit=100').catch(function () { return null; }),
            // E10:主脉记忆清单(只读,limit 上限就是 500,见 memory.js:1951)
            api('/memories?source=vein&limit=500').catch(function () { return null; }),
          ]).then(function (rs) {
            if (!alive) return;
            setSnapshots((rs[3] && rs[3].ok) ? (rs[3].snapshots || []) : []);
            setPendingChanges((rs[4] && rs[4].ok) ? Number(rs[4].pending || 0) : 0);
            // M1:水位与 pending **同一份应答、同一拍**(不多一个请求);问不到就置 null 退回页面口径
            setLogPending((rs[4] && rs[4].ok)
              ? { pending: Number(rs[4].pending || 0), watermark: Number(rs[4].watermark || 0) }
              : null);
            setVeinSugs((rs[5] && rs[5].ok) ? (rs[5].suggestions || []) : []);
            var vm = {};
            if (rs[6] && rs[6].ok) {
              (rs[6].items || []).forEach(function (it) {
                if (it && it.conv_id != null && String(it.conv_id)) vm[String(it.conv_id)] = true;
              });
            }
            setVeinMem(vm);
            setData({
              tree: (rs[0] && rs[0].ok) ? rs[0] : null,
              conflicts: (rs[1] && rs[1].ok) ? (rs[1].conflicts || []) : [],
              log: (rs[2] && rs[2].ok) ? (rs[2].log || []) : [],
            });
          });
          return function () { alive = false; };
        }, [nonce]);
        // 复盘守门(2026-09-23 修):pending 是**服务端事实**,但"主人发言"不会触发本面板重载
        // (只有侧栏自己的操作才会 push nonce) ⇒ 显示值会滞后于真相:器灵已经开口看到改动了,
        // 侧栏还写着"有 N 笔没说"。加轻量轮询让它跟上(8s 一次小请求,值不变时 React 不重渲染)。
        React.useEffect(function () {
          var t = setInterval(function () {
            api('/branch-log/pending', { method: 'POST', body: {} }).then(function (r) {
              if (!r || !r.ok) return;
              var p = Number(r.pending || 0);
              var w = Number(r.watermark || 0);
              setPendingChanges(p);
              // M1:水位跟着刷新(仍是同一发请求,不新增轮询)。**值不变时返回同一个对象** ——
              // 否则每 8s 造一个新对象 ⇒ React 每次都重渲染整个侧栏(原文"值不变不重渲染"就废了)。
              setLogPending(function (prev) {
                return (prev && prev.pending === p && prev.watermark === w) ? prev : { pending: p, watermark: w };
              });
            }).catch(function () { /* 轮询失败不影响复盘 */ });
          }, 8000);
          return function () { clearInterval(t); };
        }, []);
        // Shift+C:一键折叠所有已展开的枝(2026-09-25 用户定,暂定键位)。
        // ⚠️ 位置纪律:必须落在**本函数所有 early return 之前**(下方有 `if (!data) return …`)。
        // React 要求每次渲染的 hook 数量与顺序恒定;把 useEffect 放在 early return 之后会出现
        // "首次渲染 data 为空 → 提前 return(少一个 hook) → 数据到达后重渲染多一个 hook"
        // ⇒ React error #310(Rendered more hooks than during the previous render),整块面板崩掉。
        // 这个坑 2026-09-25 深夜实际踩过一次(侧栏「器灵·复盘」全黑),别再挪下去。
        // 只收折叠、不碰选中、**不清 memberMap** —— 再展开时直接用缓存,不必重新拉一遍。
        // 输入框里按 Shift+C 是打大写 C,必须放行(否则主人打不出"CAD"这类词)。
        React.useEffect(function () {
          var onKey = function (e) {
            if (!e || !e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
            if (String(e.key || '').toLowerCase() !== 'c') return;
            var t = e.target;
            var tag = (t && t.tagName) ? String(t.tagName).toLowerCase() : '';
            if (tag === 'input' || tag === 'textarea' || tag === 'select' || (t && t.isContentEditable)) return;
            setOpenIds({});
          };
          window.addEventListener('keydown', onKey, true);
          return function () { window.removeEventListener('keydown', onKey, true); };
        }, []);
        // ⚠️ E1(1.5.1 红蓝对抗):「↶ 撤回」的记账**必须放在 ref 里**。
        //   此前是 `var undoStack = []`(声明在函数体深处)—— 而**函数组件每次渲染都会
        //   重新执行整个函数体**,于是 sideReload() 触发的那次重渲染把记账清零,
        //   「↶ 撤回」永远报「没有可撤回的操作」。红队用**能通过的负对照**钉死了归因:
        //     不触发重渲染、用同一帧的按钮立刻点 → 撤回成功,POST 回原 parentId ✓
        //     让 sideReload() 走完、再点当前帧的按钮   → toast「没有可撤回的操作」,0 次请求
        //   ⇒ **记账逻辑本身是对的,错在存放位置**。
        //   位置纪律同上面的 Shift+C:必须落在本函数所有 early return **之前**(见 B24 说明)。
        var undoRef = React.useRef([]);
        // 让本面板自己成为滚动容器(2026-09-22):
        // 之前滚动发生在平台的祖先容器上 → 每次重渲染(点选一个节点)都会把视口弹回顶部;
        // 把 overflow 收到自己身上后,React 复用同一个 DOM 节点,滚动位置天然保留。
        var box = {
          padding: '8px 10px', fontSize: '12px', lineHeight: '1.75',
          height: '100%', maxHeight: '100%', boxSizing: 'border-box',
          overflowY: 'auto', overflowX: 'hidden',
        };
        if (!data) return h('div', { style: box }, '正在读取记忆树…');
        var flat = reviewFlat(data.tree);
        var pend = data.conflicts.filter(function (c) { return c.status === 'pending'; });
        // ---- R2 会话级展开:懒加载某枝的成员(会话/历史条目) ----
        // 审计 C#10:loadMembers(id, force) —— force=true 时忽略"已失败"标记重试。
        function loadMembers(id, force, offset) {
          if (!offset && !force && memberMap[id]) return;      // 已缓存的成功结果,直接用
          if (!force && memberFail[id] !== undefined) return;  // 已失败过,等主人点「重试」,不反复打网关
          if (memberLoads.current.has(id)) return;
          memberLoads.current.add(id);
          api('/branch/members?id=' + encodeURIComponent(id) + '&limit=300&offset=' + (offset || 0)).then(function (r) {
            if (r && r.ok) {
              setMemberFail(function (m) { var o = Object.assign({}, m); delete o[id]; return o; });
              setMemberMap(function (m) {
                if (offset && (!m[id] || m[id].nextOffset !== offset)) return m;
                var o = Object.assign({}, m);
                o[id] = {
                  members: offset ? m[id].members.concat(r.members || []) : (r.members || []),
                  total: r.total,
                  nextOffset: r.hasMore === true && Number.isSafeInteger(r.nextOffset) && r.nextOffset > (offset || 0) ? r.nextOffset : null,
                };
                return o;
              });
            } else if (offset) {
              toast('加载更多失败：' + ((r && r.reason) || '读取失败'));
            } else {
              // 200 但 ok=false(枝不存在等):同样要标记,否则也是永远「读取中…」
              setMemberFail(function (m) {
                var o = Object.assign({}, m); o[id] = (r && r.reason) || '读取失败'; return o;
              });
            }
          }).catch(function (e) {
            console.warn('[dsh-ling] 读取枝成员失败', id, e);
            if (offset) return toast('加载更多失败：' + ((e && e.message) || '网关不可达'));
            setMemberFail(function (m) {
              var o = Object.assign({}, m); o[id] = (e && e.message) || '网关不可达'; return o;
            });
          }).finally(function () { memberLoads.current.delete(id); });
        }
        function toggleOpen(id) {
          var wasOpen = !!openIds[id];
          setOpenIds(function (m) {
            var o = Object.assign({}, m);
            if (wasOpen) delete o[id]; else o[id] = 1;
            return o;
          });
          if (!wasOpen) loadMembers(id, false);
        }
        // (Shift+C 的 keydown effect 已上移到本函数顶部 —— 必须在 early return 之前,
        //  否则 React error #310。详见上方"位置纪律"注释。)
        // ---- R3 拖动:move = 改归属;Alt+拖 = 连边(归属不变) ----
        // id 形态两种:枝 = `br:xxx` / `trunk`;会话条目 = `conv|<source>|<convId>`(用 | 分隔,
        // 因为 import 源的 convId 自带 `import:` 前缀、含冒号)。
        /** 审计 C#5:会话条目所属的枝(由渲染它的那一行传入,就是所在枝 id)。 */
        function convOwner(id) {
          var p = String(id).split('|');
          return p[2] || '';
        }
        /** 审计 C#16 同批:同步抛错也当成一次"失败结果",而不是让整批地图在这里断掉。 */
        function safeApi(fn) {
          try { return fn(); }
          catch (e) { return Promise.reject(e); }
        }
        function sideDrop(ids, targetId, isLink, fromId) {
          // 审计 C#4:会话条目记原位置**必须**知道它原来属于哪条枝(fromId)。原先只有
          // 「另一条会话行」的 onDrop 传了 fromId,而**拖到枝行**那个最常用的落点没传 ⇒
          // prev 里根本没有这一项 ⇒ Ctrl+Z 报「已撤回:恢复了 0 项的位置」。
          // 现在拖拽源在 onDragStart 就存进 ref,所有落点统一传过来。
          if (!targetId) { toast('落点不明(这条枝没有 id)—— 请换一个目标'); return; }
          var prev = [];
          var skipped = [];
          var moves = ids.filter(function (z) {
            if (z.indexOf('conv|') === 0) {
              var owner = fromId || convOwner(z);
              // 已经在这条枝下 = 自赋值:后端照样返回 ok,但归属其实没变,
              // 不该报"已移动",也不该记进撤回栈(撤回了也什么都没发生)。
              if (!isLink && owner && owner === targetId) { skipped.push(z); return false; }
              if (!owner) { skipped.push(z); return false; }
              prev.push({ conv: z, branchId: owner });
              return true;
            }
            if (!isLink && z === targetId) { skipped.push(z); return false; }
            var hit = 'trunk';
            flat.forEach(function (x) { if (x.n.id === z) hit = x.n.parentId || 'trunk'; });
            prev.push({ id: z, parentId: hit });
            return true;
          });
          if (!moves.length) {
            toast(isLink ? '这几项都已经连过了' : '它们已经在这条枝下了 —— 没动');
            return;
          }
          undoRef.current = [{ prev: prev, link: !!isLink }]; // 撤回信息必须在落库前记
          var tasks = moves.map(function (z) {
            if (z.indexOf('conv|') === 0) {
              var p = z.split('|');
              return safeApi(function () {
                return api('/branch/assign', { method: 'POST', body: { source: p[1], convId: p[2], branchId: targetId } });
              });
            }
            if (isLink) {
              return safeApi(function () {
                return api('/veins/link', { method: 'POST', body: { from: z, to: targetId, kind: 'related', note: '拖动连边' } });
              });
            }
            return safeApi(function () {
              return api('/branches/reparent', { method: 'POST', body: { id: z, parentId: targetId } });
            });
          });
          Promise.all(tasks).then(function (rs) {
            // 审计 C#11:`Promise.all` 只统计"几个成功"就报成功 —— 部分失败时主人不知道
            // 到底哪几条没落库。现在:按结果把**成功的那几条**记进撤回栈(失败的不记,
            // 否则撤回会去"恢复"一个从没移动过的项),并把失败条数如实报出来。
            var okRs = rs.filter(function (r) { return r && r.ok; });
            var bad = rs.filter(function (r) { return !r || !r.ok; });
            undoRef.current = [{ prev: prev.filter(function (p, i) { return !!(rs[i] && rs[i].ok); }), link: !!isLink }];
            if (!undoRef.current[0].prev.length) undoRef.current = [];
            var extra = skipped.length ? (' · ' + skipped.length + ' 项已在该枝下,没动') : '';
            if (bad.length) {
              toast((isLink ? '⚠ 连边 ' : '⚠ 移动 ') + okRs.length + '/' + moves.length
                + ' 项成功,' + bad.length + ' 项失败:' + ((bad[0] && bad[0].reason) || (bad[0] && bad[0].error) || '未知') + extra);
            } else {
              toast((isLink ? '已连边 ' : '已移动 ') + okRs.length + ' 项(Ctrl+Z 可撤回一步)' + extra);
            }
            setDragIds([]); setOpenIds({}); setMemberMap({});
            // 审计 C#11:无论成败都刷新 —— 否则"部分失败"时界面还停在拖动前的样子,
            // 主人以为都没落库,实际有几条已经改了归属。
            sideReload();
          }).catch(function (e) {
            console.warn('[dsh-ling] 拖动落库失败', e);
            toast('✗ 拖动失败:' + ((e && e.message) || '未知'));
            sideReload();
          });
        }
        // E1 修正:记账已上移到 undoRef —— 这里**不再声明**局部数组(声明一次就会被渲染清空一次)。
        function sideUndo() {
          if (!undoRef.current.length) { toast('没有可撤回的操作'); return; }
          var u = undoRef.current.pop();
          undoRef.current = [];
          if (u.link) { toast('连边已生效 —— 要断边请到「横向连边」列表点断边'); return; }
          var tasks = u.prev.map(function (p) {
            if (p.conv) {
              var q = p.conv.split('|');
              return safeApi(function () {
                return api('/branch/assign', { method: 'POST', body: { source: q[1], convId: q[2], branchId: p.branchId } });
              });
            }
            return safeApi(function () {
              return api('/branches/reparent', { method: 'POST', body: { id: p.id, parentId: p.parentId } });
            });
          });
          Promise.all(tasks).then(function (rs) {
            var ok = rs.filter(function (r) { return r && r.ok; }).length;
            toast(ok === u.prev.length
              ? ('已撤回:恢复了 ' + ok + ' 项的位置')
              : ('⚠ 撤回只成功 ' + ok + '/' + u.prev.length + ' 项 —— 剩下的请手动改回'));
            setDragIds([]); sideReload();
          }).catch(function (e) {
            console.warn('[dsh-ling] 撤回失败', e);
            toast('✗ 撤回失败:' + ((e && e.message) || '未知'));
          });
        }
        // ---- R1 树的保存 / 恢复 ----
        function restoreSnapshot(s) {
          // 不弹确认:恢复前服务端会**自动把当前状态存成一份快照**,所以恢复本身也是可撤的
          api('/tree/restore', { method: 'POST', body: { id: s.id } }).then(function (r) {
            toast(r && r.ok
              ? ('已按快照 #' + s.id + ' 覆盖归属，快照之后新增的归属已保留。' + (r.backupId ? ' —— 当前状态已自动备份为 #' + r.backupId + ',可再撤回来' : ''))
              : ('✗ ' + ((r && r.reason) || '恢复失败')));
            setOpenIds({}); setMemberMap({});
            sideReload();
          }).catch(function (e) { toast('✗ 恢复失败:' + ((e && e.message) || '')); });
        }
        // 快照删除失败的 reason → 中文。后端 deleteTreeSnapshot 会返回内部标识
        // (bad-id / not-found / last-auto / db),直接拼进 toast 会把 'last-auto' 这种
        // 英文内部码露给主人 —— 尤其「最后一份自动备份不能删」是**保护性拒绝**,
        // 必须让人看懂"为什么不让删",否则看起来像坏了。后端若已带 message 就优先用它。
        var SNAP_DEL_REASON = {
          'bad-id': '快照 id 不对',
          'not-found': '快照不存在(可能已经被删掉了)',
          'last-auto': '这是最后一份自动备份,不能删 —— 它是「恢复上一次树结构」的撤回路径',
          'db': '记忆库写入错误',
        };
        function snapDelReason(r) {
          if (r && r.message) return String(r.message);
          var code = r && r.reason;
          if (!code) return '未知(网关没给原因)';
          return SNAP_DEL_REASON[code] || String(code);
        }
        function delSnapshot(id) {
          api('/tree/snapshot/delete', { method: 'POST', body: { id: id } })
            .then(function (r) {
              // 审计 C#6:旧实现完全不读 r.ok ⇒ 删除失败(不存在 / db 错)也报「已删除」。
              if (!r || !r.ok) { toast('✗ 删除快照 #' + id + ' 失败:' + snapDelReason(r)); return; }
              toast('已删除快照 #' + id); sideReload();
            })
            .catch(function (e) {
              console.warn('[dsh-ling] 删除快照失败', id, e);
              toast('✗ 删除快照 #' + id + ' 失败:' + ((e && e.message) || '网关不可达'));
            });
        }
        var sIn = { padding: '3px 6px', fontSize: '12px', background: '#12161f', color: '#e6e9ef', border: '1px solid var(--lg-border)', borderRadius: '6px' };
        var kids = [];
        kids.push(h('div', { key: 'hd', style: { fontWeight: 700, marginBottom: '2px' } }, '器灵 · 复盘模式'));
        kids.push(h('div', { key: 'hint', style: { opacity: 0.7, marginBottom: '8px' } },
          '左边会话讨论复盘,这里是操作台:点节点选中后可改名 / 并脉 / 连边 / 调权重(需先解锁)。'));
        kids.push(h('div', { key: 'th', style: { fontWeight: 700, margin: '6px 0 2px' } },
          '记忆树 · ' + flat.length + ' 个节点'));
        // 连边可视化:linkFrom/linkTo 原本定义在记忆中心面板函数内(本组件作用域取不到),
        // 这里是同值副本;allLinks 来自 /tree 的 links。
        var linkA = function (l) { return String(l.fromBranch || l.from_branch || l.from || ''); };
        var linkB = function (l) { return String(l.toBranch || l.to_branch || l.to || ''); };
        var allLinks = (data.tree && data.tree.links) || [];
        var nameOf = function (id) {
          for (var q = 0; q < flat.length; q++) { if (flat[q].n.id === id) return flat[q].n.name || id; }
          return id;
        };
        // 审计 C#14(口径不一):树最多渲染多少行、以及"还有 N 个节点"怎么算,必须用**同一个数**。
        // 旧写法渲染 `flat.slice(0, 400)` 却提示 `flat.length - 40` —— 41~400 个节点时提示
        // "还有 1~360 个节点"而它们其实**已经画在下面了**,等于骗主人去翻不存在的节点。
        var SIDE_TREE_MAX = 400;
        flat.slice(0, SIDE_TREE_MAX).forEach(function (x, i) {
          var on = dragIds.indexOf(x.n.id) >= 0;
          var isOpen = !!openIds[x.n.id];
          var dragOn = on;
          var page = memberMap[x.n.id];
          var mem = page && page.members;
          var hasKids = (Number(x.n.sessions) > 0) || (Number(x.n.memories) > 0);
          kids.push(h('div', {
            key: 'n' + i,
            draggable: true,
            title: 'Ctrl+点 = 多选;拖动 = 换归属;Alt+拖动 = 只连边;Ctrl+Z 撤回一步',
            onClick: function (ev) {
              if (ev.ctrlKey || ev.metaKey) {
                setDragIds(function (ids) {
                  var k = ids.indexOf(x.n.id);
                  return k >= 0 ? ids.filter(function (z) { return z !== x.n.id; }) : ids.concat([x.n.id]);
                });
                return;
              }
              // 无 Ctrl:清空重选(点已选中的那一个 = 取消);Ctrl:加选/减选
              setDragIds(on ? [] : [x.n.id]);
            },
            onDragStart: function (ev) {
              var ids = (dragOn && dragIds.length) ? dragIds.slice() : [x.n.id];
              setDragIds(ids);
              // 审计 C#4:拖动枝本身时来源枝 = 它现在的父节点(撤回用)
              refDragFrom.current = x.n.parentId || 'trunk';
              try { ev.dataTransfer.setData('text/plain', ids.join(',')); ev.dataTransfer.effectAllowed = 'move'; } catch (e) { /* noop */ }
            },
            onDragEnd: function () { refDragFrom.current = ''; },
            onDragOver: function (ev) {
              if (dragIds.indexOf(x.n.id) >= 0) return;
              ev.preventDefault();
              if (dropTarget !== x.n.id) setDropTarget(x.n.id);
              try { ev.dataTransfer.dropEffect = ev.altKey ? 'link' : 'move'; } catch (e) { /* noop */ }
            },
            onDragLeave: function () { if (dropTarget === x.n.id) setDropTarget(''); },
            onDrop: function (ev) {
              ev.preventDefault();
              setDropTarget('');
              var ids = dragIds.filter(function (z) { return z !== x.n.id; });
              if (!ids.length) return;
              if (!unlocked) { toast('🔒 先点「🔒 进入复盘模式」再拖动'); return; }
              // 审计 C#4:把来源枝一并传下去 —— 会话条目全靠它才能记进撤回栈。
              // 拖枝自己的时候来源是 refDragFrom,也从这里统一传,语义一致。
              sideDrop(ids, x.n.id, ev.altKey, refDragFrom.current || '');
            },
            style: {
              paddingLeft: (x.d * 12) + 'px',
              whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
              cursor: 'grab', borderRadius: '5px',
              // 抑制原生文本选择:Alt+拖动在无此声明时会被浏览器当成"选择文字",把我们的选中/拖拽高亮盖掉
              userSelect: 'none', WebkitUserSelect: 'none',
              // 选中色只有一种(琥珀) —— 单选与 Ctrl 多选视觉一致,避免"一蓝一橙"
              background: on ? 'rgba(197,139,47,.22)' : 'transparent',
              // 拖动悬停目标:青色虚线框,松手前就知道会落到哪(2026-09-22 用户)
              outline: (dropTarget === x.n.id) ? '2px dashed #3fb9a6'
                : (on ? '1px solid rgba(197,139,47,.5)' : 'none'),
              outlineOffset: '-2px',
            },
          },
          h('span', {
            key: 'tg',
            onClick: function (ev) {
              ev.stopPropagation();
              if (!hasKids) return;
              toggleOpen(x.n.id);
            },
            style: { display: 'inline-block', width: '12px', opacity: hasKids ? 0.75 : 0.25 },
          }, hasKids ? (isOpen ? '▾' : '▸') : '·'),
          // A(2026-09-25 用户):主脉与枝此前在列表里长得一模一样,只能靠"点开会显示 [主脉]"
          // 分辨 —— 而「零散记录」(枝) 与「零散会话」(主脉) 这类名字只差一个字,必然选错。
          // 现在行首给标记:🌱 主干 / ◆ 主脉 / · 枝。
          (x.n.kind === 'trunk' ? '🌱 ' : (x.n.kind === 'vein' ? '◆ ' : '· ')) + (x.n.name || x.n.id)
            + '  ' + (page && Number.isSafeInteger(page.total)
              ? x.n.sessions + ' 个会话 / ' + page.total + ' 条成员' : x.n.memories + '/' + x.n.sessions),
          (function () {
            var k = 0;
            allLinks.forEach(function (l) { if (linkA(l) === x.n.id || linkB(l) === x.n.id) k++; });
            return k ? h('span', { key: 'lv', style: { color: '#c58b2f', fontSize: '11px' } }, '  ↔' + k) : null;
          })()));
          // 连边清单已移到"已选"编辑区(2026-09-22):
          // 留在树上会在点选不同节点时不断累加,把行高撑乱 —— 见编辑区的 selLinks。
          if (isOpen) {
            var memErr = memberFail[x.n.id];
            if (memErr !== undefined) {
              // 审计 C#10:失败要看得见 —— 显示真实原因,并给一个「重试」入口(点击只重拉这一枝)
              kids.push(h('div', {
                key: 'nf' + i,
                style: { paddingLeft: ((x.d + 1) * 12 + 12) + 'px', opacity: 0.7, color: '#e05555' },
              }, '⚠ 会话列表读取失败(' + String(memErr) + ')',
              h('span', {
                key: 'rt',
                style: { marginLeft: '6px', color: '#c58b2f', cursor: 'pointer', textDecoration: 'underline' },
                onClick: function (ev) { ev.stopPropagation(); loadMembers(x.n.id, true); },
              }, '重试')));
            } else if (!mem) {
              kids.push(h('div', { key: 'nl' + i, style: { paddingLeft: ((x.d + 1) * 12 + 12) + 'px', opacity: 0.55 } }, '读取中…'));
            } else if (!mem.length) {
              kids.push(h('div', { key: 'ne' + i, style: { paddingLeft: ((x.d + 1) * 12 + 12) + 'px', opacity: 0.55 } }, '（这条枝下还没有会话）'));
            } else {
              mem.forEach(function (m, k) {
                kids.push(h('div', {
                  key: 'm' + i + '_' + k,
                  draggable: true,
                  title: '拖动可把这条' + (m.kind === 'session' ? '会话' : '历史条目') + '挪到别的枝(Alt+拖 = 只连边)',
                  onDragStart: function (ev) {
                    setDragIds(['conv|' + m.source + '|' + m.convId]);
                    // 审计 C#4:记下来源枝 —— 会话条目 id 里没有"我属于哪条枝"这一段
                    refDragFrom.current = x.n.id;
                    try { ev.dataTransfer.setData('text/plain', m.convId); ev.dataTransfer.effectAllowed = 'move'; } catch (e) { /* noop */ }
                  },
                  onDragEnd: function () { refDragFrom.current = ''; },
                  onDragOver: function (ev) {
                    ev.preventDefault();
                    var cid = 'conv|' + m.source + '|' + m.convId;
                    if (dropTarget !== cid) setDropTarget(cid);
                    try { ev.dataTransfer.dropEffect = ev.altKey ? 'link' : 'move'; } catch (e) { /* noop */ }
                  },
                  onDragLeave: function () { setDropTarget(''); },
                  onDrop: function (ev) {
                    ev.preventDefault();
                    setDropTarget('');
                    if (!unlocked) { toast('🔒 先点「🔒 进入复盘模式」再拖动'); return; }
                    // 审计 C#5:会话行当落点时,**目标解析为它所属的那条枝** —— 会话自己不是
                    // 可挂载的容器。直接把 conv|<source>|<convId> 当 targetId 传下去,后端要么
                    // 报错、要么落成"自己移到自己",而 toast 照样报成功(主人以为移动了)。
                    var dropped = dragIds.filter(function (z) { return z !== 'conv|' + m.source + '|' + m.convId; });
                    if (!dropped.length) { toast('这是同一条会话 —— 要挪位置请拖到别的枝上'); return; }
                    sideDrop(dropped, x.n.id, ev.altKey, refDragFrom.current || x.n.id);
                  },
                  // id 形态必须与拖动一致(conv|<source>|<convId>) —— 少了 source 段就选不中
                  onClick: function () { setDragIds(['conv|' + m.source + '|' + m.convId]); },
                  style: (function () {
                    var cid = 'conv|' + m.source + '|' + m.convId;
                    var con = dragIds.indexOf(cid) >= 0;
                    return {
                      paddingLeft: ((x.d + 1) * 12 + 12) + 'px', fontSize: '11px', opacity: 0.85,
                      cursor: 'grab', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                      userSelect: 'none', WebkitUserSelect: 'none', borderRadius: '5px',
                      // 会话级也要有选中可视化(2026-09-22 用户:会话能拖但看不出选没选中)
                      background: con ? 'rgba(197,139,47,.22)' : 'transparent',
                      outline: (dropTarget === cid) ? '2px dashed #3fb9a6'
                        : (con ? '1px solid rgba(197,139,47,.5)' : 'none'),
                      outlineOffset: '-2px',
                    };
                  })(),
                }, '· ' + (m.title ? String(m.title).slice(0, 34) : ('#' + String(m.convId).slice(-8)))));
              });
              if (page.nextOffset !== null) {
                kids.push(h('button', { key: 'mm' + i, type: 'button', style: { marginLeft: ((x.d + 1) * 12 + 12) + 'px' },
                  onClick: function () { loadMembers(x.n.id, false, page.nextOffset); },
                }, '加载更多（还有 ' + Math.max(0, page.total - page.nextOffset) + ' 条）'));
              }
            }
          }
        });
        // ---- 选中节点的编辑区(原名/并脉/权重/连边,原记忆中心「记忆树·复盘」的操作区) ----
        var selX = null;
        for (var qi = 0; qi < flat.length; qi++) { if (flat[qi].n.id === selId) { selX = flat[qi].n; break; } }
        // TREE_KIND 原本是记忆中心面板函数内的局部变量(:1982),本组件作用域取不到,
        // 直接引用会 ReferenceError;这里是同值副本(2026-09-22)。
        var TREE_KIND = { trunk: '主干', branch: '枝', vein: '主脉' };
        // 快照时间:后端 at 存的是 UTC(utcIso),显示给主人必须转本地,
        // 否则会与名字里的本地时间(手动快照 - MM-DD HH:mm)差 8 小时。
        var fmtStamp = function (iso) {
          if (!iso) return '';
          var d = new Date(iso);
          if (isNaN(d.getTime())) return String(iso).slice(5, 16).replace('T', ' ');
          var p = function (n) { return (n < 10 ? '0' : '') + n; };
          return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
        };
        var inCss = {
          width: '100%', boxSizing: 'border-box', background: '#12161f', color: '#e6e9ef',
          border: '1px solid var(--lg-border,#333)', borderRadius: '6px',
          padding: '3px 6px', fontSize: '12px', marginBottom: '4px',
        };
        kids.push(h('div', { key: 'oh', style: { fontWeight: 700, margin: '10px 0 2px' } },
          selX ? ('已选 [' + (TREE_KIND[selX.kind] || selX.kind) + '] ' + (selX.name || selX.id)) : '编辑 · 点上面一条枝 / 主脉'));
        // 连边清单:移到编辑区显示(原在树里,点选不同节点时会不断累加、撑乱行高)
        if (selX) {
          var selLinks = [];
          allLinks.forEach(function (l) {
            var la = linkA(l), lb = linkB(l);
            if (la === selX.id) selLinks.push({ out: true, other: lb, kind: l.kind });
            else if (lb === selX.id) selLinks.push({ out: false, other: la, kind: l.kind });
          });
          if (selLinks.length) {
            kids.push(h('div', { key: 'sl', style: { margin: '2px 0 6px' } },
              [h('div', { key: 'st', style: { opacity: 0.7, fontSize: '11px' } }, '连边 ' + selLinks.length + ' 条')]
                .concat(selLinks.slice(0, 12).map(function (z, zi) {
                  return h('div', {
                    key: 'sl' + zi,
                    style: { color: '#c58b2f', fontSize: '11px', opacity: 0.92, paddingLeft: '8px' },
                  }, (z.out ? '→ ' : '← ') + nameOf(z.other) + '  (' + String(z.kind || 'related') + ')');
                }))));
          }
        }
        if (!selX) {
          kids.push(h('div', { key: 'o0', style: { opacity: 0.65 } }, '选中后在这里改名 / 并脉 / 连边 / 调权重。'));
        } else if (!unlocked) {
          kids.push(h('div', { key: 'o1', style: { opacity: 0.65 } }, '🔒 先点下面「🔒 进入复盘模式」才能修改。'));
        } else {
          var targetOpts = flat.filter(function (y) { return y.n.id !== selX.id; });
          kids.push(h('div', { key: 'rn' }, [
            h('div', { key: 'l', style: { opacity: 0.7 } }, '名字'),
            h('input', { key: 'i' + selX.id, ref: refName, defaultValue: selX.name || '', style: inCss }),
            h('button', {
              key: 'b', type: 'button',
              onClick: function () {
                var v = String((refName.current && refName.current.value) || '').trim();
                if (!v) { toast('名字不能为空'); return; }
                api('/branches/rename', { method: 'POST', body: { id: selX.id, name: v, lock: true } })
                  .then(function (r) { toast(r && r.ok ? '已改名并上锁' : ('✗ ' + ((r && r.reason) || '改名失败'))); sideReload(); })
                  .catch(function (e) { toast('✗ 改名失败:' + ((e && e.message) || '')); });
              },
            }, '改名'),
          ]));
          kids.push(h('div', { key: 'rp' }, [
            h('div', { key: 'l', style: { opacity: 0.7 } }, '并脉(挂到哪条枝 / 主脉下)'),
            // E8 同根因的另两处(见审核卡那段长注释):这两个 `<select>` 原来 key 是**常量** `'s'`,
            // 而 `defaultValue` 随选中的节点变 ⇒ 换一个节点时 React 复用同一个 DOM 节点、
            // **不重挂载** ⇒ 框里留着的可能是**上一个节点的值**,而「并到」读的正是这个 DOM 值
            // ⇒ 会把当前节点并到没打算去的枝下(静默的结构改动)。key 里带上身份(和它的父枝)后,
            // "选中变了 / 它的父枝变了"都等价于重挂载,DOM 值恒等于 props。
            h('select', { key: 's' + selX.id + ':' + (selX.parentId || 'trunk'), ref: refRep, defaultValue: selX.parentId || 'trunk', style: inCss },
              flat.map(function (y) {
                return h('option', { key: y.n.id, value: y.n.id }, '[' + (TREE_KIND[y.n.kind] || y.n.kind) + '] ' + (y.n.name || y.n.id));
              })),
            h('input', { key: 'n', ref: refRepNew, placeholder: '或新建主脉名(可留空)', style: inCss }),
            h('button', {
              key: 'b', type: 'button',
              onClick: function () {
                var t = String((refRep.current && refRep.current.value) || 'trunk');
                var nn = String((refRepNew.current && refRepNew.current.value) || '').trim();
                api('/branches/reparent', { method: 'POST', body: { id: selX.id, parentId: t, name: nn || undefined } })
                  .then(function (r) { toast(r && r.ok ? (nn ? ('已建主脉「' + nn + '」并挂上去') : '已并脉(内容零变化)') : ('✗ ' + ((r && r.reason) || '并脉失败'))); sideReload(); })
                  .catch(function (e) { toast('✗ 并脉失败:' + ((e && e.message) || '')); });
              },
            }, '并到'),
          ]));
          kids.push(h('div', { key: 'wt' }, [
            h('div', { key: 'l', style: { opacity: 0.7 } }, '枝系数 0~2(复盘期调整,已留痕)'),
            h('input', { key: 'i' + selX.id, ref: refW, defaultValue: String(selX.weightScale == null ? 1 : selX.weightScale), style: inCss }),
            h('button', {
              key: 'b', type: 'button',
              onClick: function () {
                var v = Number((refW.current && refW.current.value) || 1);
                if (!isFinite(v)) { toast('系数必须是数字'); return; }
                api('/branches/weight', { method: 'POST', body: { id: selX.id, weightScale: v } })
                  .then(function (r) { toast(r && r.ok ? ('已设为 ×' + r.weightScale) : ('✗ ' + ((r && r.reason) || '调权重失败'))); sideReload(); })
                  .catch(function (e) { toast('✗ 调权重失败:' + ((e && e.message) || '')); });
              },
            }, '调权重'),
          ]));
          kids.push(h('div', { key: 'lk' }, [
            h('div', { key: 'l', style: { opacity: 0.7 } }, '连边(横向关联,不改归属)'),
            h('select', { key: 'sl' + selX.id, ref: refLk, defaultValue: '', style: inCss },
              [h('option', { key: '_', value: '' }, '（选择要连的枝）')].concat(targetOpts.map(function (y) {
                return h('option', { key: y.n.id, value: y.n.id }, '[' + (TREE_KIND[y.n.kind] || y.n.kind) + '] ' + (y.n.name || y.n.id));
              }))),
            h('input', { key: 'n', ref: refLkNote, placeholder: '为什么连(可留空)', style: inCss }),
            h('button', {
              key: 'b', type: 'button',
              onClick: function () {
                var to = String((refLk.current && refLk.current.value) || '');
                if (!to) { toast('先选一条要连的枝'); return; }
                api('/veins/link', { method: 'POST', body: { from: selX.id, to: to, kind: 'related', note: String((refLkNote.current && refLkNote.current.value) || '') } })
                  .then(function (r) { toast(r && r.ok ? '已连边' : ('✗ ' + ((r && r.reason) || '连边失败'))); sideReload(); })
                  .catch(function (e) { toast('✗ 连边失败:' + ((e && e.message) || '')); });
              },
            }, '连边'),
          ]));
        }
        // ---- R7 主脉提炼(2026-09-23):提炼只提议、不自动写记忆 ----
        // 设计稿 §5:主脉的记忆来自「其子枝的概述」,由复盘时提炼 + 主人审核后才生效。
        var doDistill = function (veinId) {
          // 1.5.2 定案:这里**只读**忙标志、**不再**补置位(`lingBusySet`)—— 前序把它记成"服务端
          // 锁的另一半",但 `lingBusy` 是 scan / judge / gather 三操作**共用**的一把锁,而服务端
          // BATCH_RUN 按 kind 分锁 ⇒ 前端置位会把三个操作互相挡死,且它没有任何可见状态。
          // 正确性由服务端锁闭合(reason 见 lib/host/api.js 的 BATCH_RUN 长注释)。
          if (lingBusyNow()) { toast('有操作正在跑,等它结束再提炼'); return; }
          toast('正在提炼…(素材:该主脉及其子枝的概述)');
          api('/vein/distill', { method: 'POST', body: { veinId: veinId } })
            .then(function (r) {
              if (!r || !r.ok) {
                var HINTS = {
                  'no-material': '这条主脉下还没有带摘要的记忆 —— 先把枝并进来,或多聊几句让概述器生成摘要',
                  'not-a-vein': '只有主脉能提炼(普通枝请先并到主脉下)',
                  'vein-not-found': '这条主脉不存在',
                  'assistant-unavailable': '模型不可用 —— 到「接入历史」检查小助手配置',
                  'llm-failed': '模型调用失败',
                  // C-06 的另一端(1.5.1 红蓝对抗,2026-09-26 补):这一轮 `/vein/distill` 刚上
                  // **单实例锁**(host/api.js:973-979 回 `reason:'busy'`)与**整批 deadline**
                  // (host/api.js:1026/1043 超时回 `reason:'timeout'`)⇒ 表里多出这两个 reason。
                  // 漏了它们不是"少一句提示":表尾兜底 `|| '提炼失败'` 会把**还在跑、等它就好**
                  // 误报成**提炼坏了**,主人据此要么放弃、要么以为是缺陷。
                  'busy': '上一条提炼还在跑 —— 等它出结果再点(重复点不会更快)',
                  'timeout': '提炼超时(模型太慢),本次已中止;可直接重试,不会产生重复候选',
                };
                // 1.5.2 收尾(纯健壮性,不改任何既有分支行为):表改用**自有属性**取,不再走
                // 原型链 —— 旧写法 `{…}[r.reason]` 在 reason 为 `toString` / `constructor` /
                // `__proto__` 这类原型键时会命中 Object.prototype 上的成员,把**函数源码**当
                // 中文提示 toast 给主人(概率极低,但形态很难看且无从解释)。
                var reason = (r && r.reason) || '';
                var hint = ownGet(HINTS, reason) || ''; // 自有属性取值(见 ownGet):别退回 `HINTS[reason]`
                // 「还在跑」不是错误(与 timeout 那种"已中止"不同)⇒ busy 不加 ✗;其余失败仍带 ✗。
                toast((reason === 'busy' ? '' : '✗ ') + (hint || '提炼失败'));
                return;
              }
              toast('已产出候选 —— 到下面「主脉提炼」审核(采纳后才成为主脉记忆)');
              sideReload();
            })
            .catch(function (e) { toast('✗ 提炼失败:' + ((e && e.message) || '未知')); });
        };
        var resolveSug = function (id, action, text) {
          // 用户 2026-09-25 裁决(乙):**提炼不锁、采纳要解锁**。
          //   「提炼」只往候选表写一行草稿,不碰记忆 ⇒ 不锁(锁它会抬启动成本);
          //   「采纳」会写 conv_overview(source='vein') + assignConv 改树归属 ⇒ 与改名/并脉同级,故要走同一道门。
          //   「驳回」不写任何东西 ⇒ 不锁。
          if (action === 'accept' && !unlocked) {
            toast('🔒 采纳会写入主脉记忆并改树归属 —— 先点「🔒 进入复盘模式」再采纳');
            return;
          }
          api('/vein/suggestion/resolve', { method: 'POST', body: { id: id, action: action, text: text } })
            .then(function (r) {
              // 审计 E9 的前端半 + E10(1.5.1 红蓝对抗):换用统一判读器 `apiOk`。
              // E9 的后端半已把 empty-text / bad-id / archive-failed 这类内部码译进中文 `message`,
              // 而旧写法只读 `reason` ⇒ 主人看到的是英文码。"`message` 优先"正是 apiOk 的既定口径。
              var v = apiOk(r);
              if (!v.ok) { toast('✗ ' + v.err); return; }
              if (action !== 'accept') { toast('已驳回'); sideReload(); return; }
              // 审计 E10(1.5.1 红蓝对抗):采纳的**成功**回执此前是一句泛泛的「已采纳」,而后端
              // 其实已经把该说的都写进 `message` 了 ——「覆盖了上一版主脉记忆(旧版已归档 <目录>),
              // 不是新增一条」与「名字是你手改过的,按约定保持不动」。**逐字显示它**,不要用自己的
              // 套话盖掉:覆盖是"数据真被换掉了",这是主人唯一的即时知情渠道(其次才是「最近改动」)。
              var msg = (r && r.message) ? String(r.message) : '已采纳 —— 成为主脉自己的记忆(带派生来源)';
              // 审计 T-1 的第二半(2026-09-26):后端 A-06 的后半会**自己复核**"归属真的落库了吗",
              // 只有它没落库时才回 `assigned:false`(host/api.js:1148-1153)—— 那时记忆写进去了、
              // 却没挂到主脉下,实际按主干显示。这是"主人必须立刻处理的偏差",不能和一句普通的
              // 「已采纳…」长得一模一样 ⇒ 警示前缀 + 与覆盖类同长的 9s 窗口。
              // 只在**显式** `false` 时警示:老后端不回该字段 = undefined,维持原样式,不误报。
              var unassigned = !!(r && r.assigned === false);
              toast((unassigned ? '⚠ ' : '') + msg,
                (unassigned || (r && r.replaced)) ? 9000 : 4000);   // 覆盖/未归属类的回执更长,给足看清的时间
              sideReload();
            })
            .catch(function (e) { toast('✗ 操作失败:' + ((e && e.message) || '网关不可达')); });
        };
        if (selX && selX.kind === 'vein') {
          kids.push(h('div', { key: 'ds', style: { marginTop: '8px' } }, [
            h('div', { key: 'l', style: { opacity: 0.7 } },
              '✦ 主脉提炼 —— 从这条主脉及其子枝的概述里提炼共性;只提议,不自动写记忆。'),
            h('button', { key: 'b', type: 'button', onClick: function () { doDistill(selX.id); } }, '✦ 提炼主脉'),
          ]));
        } else if (selX && selX.kind === 'branch') {
          // B(2026-09-25 用户):枝上也要有提炼入口 —— 但提炼的素材是"主脉及其子枝",
          // 对枝本身提炼没有意义。所以这里先沿 parentId 往上找它所属的主脉,
          // 按钮直接对**那条主脉**做提炼,并在文案里说清对象,省掉"自己去列表里找主脉"这一跳。
          var vAnc = null;
          for (var vNode = selX, vHop = 0; vNode && vHop < 20; vHop += 1) {
            if (vNode.kind === 'vein') { vAnc = vNode; break; }
            if (!vNode.parentId || vNode.parentId === 'trunk') break;
            var vNext = null;
            for (var vi2 = 0; vi2 < flat.length; vi2 += 1) {
              if (flat[vi2].n.id === vNode.parentId) { vNext = flat[vi2].n; break; }
            }
            vNode = vNext;
          }
          kids.push(h('div', { key: 'dsb', style: { marginTop: '8px' } }, vAnc
            ? [
              h('div', { key: 'l', style: { opacity: 0.7 } },
                '✦ 提炼 —— 这条是枝;提炼对包含它的主脉「' + (vAnc.name || vAnc.id) + '」做。'),
              h('button', {
                key: 'b', type: 'button',
                onClick: function () { doDistill(vAnc.id); },
              }, '提炼'),
            ]
            : [h('div', { key: 'l', style: { opacity: 0.7 } },
              '✦ 提炼 —— 这条枝还没挂在主脉下;先并脉(挂到某条主脉),再对它提炼。')]));
        }
        // ---- R7 主脉提炼审核队列(2026-09-23) ----
        // 2026-09-25 用户:「提炼结果放在『主脉提炼』那一条底下」—— 审核队列紧跟提炼入口,
        // 点完提炼往下看就是候选,不必滚到页面别处去找。
        // 设计稿 §5:提炼结果先入队、带派生来源;采纳后才写进主脉记忆,且可"改后采纳"(文本框里改完再点采纳)。
        if (veinSugs.length) {
          kids.push(h('div', { key: 'vsh', style: { fontWeight: 700, margin: '10px 0 2px' } },
            '✦ 主脉提炼 · 待审核 ' + veinSugs.length + ' 条'));
          kids.push(h('div', { key: 'vsn', style: { opacity: 0.7, fontSize: '11px', marginBottom: '4px' } },
            '器灵从子枝的概述里提炼出的共性;采纳后才成为那条主脉自己的记忆'
            + '(可在框里改后采纳;提炼不锁,采纳需先「🔒 进入复盘模式」)。'));
          var taRefs = {};
          // 审计 E3(1.5.1 红蓝对抗):**这里原来是 `veinSugs.slice(0, 6)`** —— 标题如实写
          // 「待审核 20 条」,却只画 6 张卡,没有分页、没有"还有 N 条"的提示 ⇒ 第 7 条之后的
          // 候选**永不可达**(既看不到、也无从采纳/驳回,只能等下一次提炼把队列撑得更大)。
          // 根因确认为**前端硬截断**:同一次渲染里标题就用 `veinSugs.length`(20),
          // 说明 20 条**已经在手里**;后端 `/vein/suggestions` 的 `limit` 是照传的
          //(host/api.js:948 `Number(qArg(req.url,'limit') || 50)`),不截 6。
          // 修法:候选是**待人工处理的可操作项**,隐藏它们等于丢工作 —— 故**全量渲染**,
          // 不设上限(队列规模由提炼频率决定,量级不大;每张卡只是 textarea + 两个按钮)。
          // 同时把请求的 limit 从 20 提到 100,免得"手里只有 20 条"时标题的 20 也是假的。
          // 审计 E8(1.5.1 红蓝对抗):**键必须是条目的身份,不能是下标**。
          //   `key:'vs'+i` 配上不受控的 `defaultValue`,咬人的方式是:列表一缩短(采纳/驳回掉一条、
          //   或重拉后顺序变了),React 按**下标**复用同一张卡片的 DOM ⇒ 第 i 个 textarea 里
          //   **留着上一条候选的正文**,而卡片元信息(→ 主脉名)与按钮闭包已换成第 i 条
          //   ⇒ 点「采纳」= 把 A 的正文写进 B 的主脉,**静默写错内容、界面没有任何迹象**。
          //   改用 `sg.id`(vein_suggestions 主键;后端 `Number(r.id)`,memory.js:1756)后,
          //   "身份变了"必然换卡片 ⇒ 正文与身份永远同源。
          //   为什么不改成受控输入:hooks 不能在 forEach 里调用 ⇒ 得在组件顶部养一张 id→draft 的
          //   state 表,那会让**每次按键**都重渲染整个面板(含最多 400 行节点树),还要额外处理
          //   "采纳/驳回后清草稿";而收益(正文与身份同源)与下面这行 key 完全重合。
          veinSugs.forEach(function (sg) {
            kids.push(h('div', {
              key: 'vs' + sg.id,
              style: { border: '1px solid var(--lg-border)', borderRadius: '7px', padding: '6px 8px', marginBottom: '6px' },
            }, [
              h('div', { key: 'm', style: { opacity: 0.7, fontSize: '11px', marginBottom: '2px' } },
                '→ ' + nameOf(sg.veinId) + '  ·  来源 ' + ((sg.sources && sg.sources.length) || 0) + ' 条'
                + (sg.model ? ('  ·  ' + String(sg.model).slice(0, 24)) : '')),
              // 审计 E10:这条主脉**已经有主脉记忆**时,「采纳」= 覆盖它(后端先归档旧版再覆盖)。
              // 这是"动手前的知情",与采纳回执里那句「覆盖了上一版…」一前一后互补 —— 后者证明
              // 真的覆盖了,前者让主人有机会**不点**。判据来自 `?source=vein` 的真实数据(见 s12)。
              veinMem[String(sg.veinId)] ? h('div', {
                key: 'wm',
                style: {
                  marginBottom: '4px', padding: '3px 6px', borderRadius: '6px', fontSize: '11px',
                  border: '1px solid rgba(197,139,47,.45)', color: '#e8c07a', background: 'rgba(197,139,47,.10)',
                },
              }, '⚠ 这条主脉已经有主脉记忆了 —— 采纳会覆盖它(旧版会先归档,目录写在回执与「最近改动」里)') : null,
              h('textarea', {
                // 同上:不受控输入的 `defaultValue` **只在挂载时**生效,同一 id 的草稿若在服务端变了
                //(重新提炼覆盖同一行),只改 props 不会刷新 DOM ⇒ 把正文本身放进 key,让"内容变了"
                // 等价于"重挂载",DOM 值恒等于 props(key 只是 React 的内部标识,不进 DOM、不进提示词)。
                key: 'ta' + sg.id + ':' + (sg.text || ''), rows: 3, defaultValue: sg.text || '',
                ref: function (el) { if (el) taRefs[sg.id] = el; },
                style: {
                  width: '100%', boxSizing: 'border-box', background: '#12161f', color: '#e6e9ef',
                  border: '1px solid var(--lg-border,#333)', borderRadius: '6px',
                  padding: '4px 6px', fontSize: '12px', resize: 'vertical', marginBottom: '4px',
                },
              }),
              h('div', { key: 'b', style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, [
                h('button', {
                  key: 'a', type: 'button',
                  title: unlocked ? '写入主脉自己的记忆(带派生来源)' : '需先「🔒 进入复盘模式」解锁',
                  style: unlocked ? {} : { opacity: 0.5 },
                  onClick: function () {
                    var el = taRefs[sg.id];
                    resolveSug(sg.id, 'accept', el ? String(el.value || '') : (sg.text || ''));
                  },
                }, unlocked ? '✓ 采纳' : '🔒 采纳'),
                h('button', {
                  key: 'r', type: 'button',
                  onClick: function () { resolveSug(sg.id, 'reject', ''); },
                }, '✗ 驳回'),
              ]),
            ]));
          });
        }
        kids.push(h('div', { key: 'vn', style: { marginTop: '8px' } }, [
          h('div', { key: 'l', style: { opacity: 0.7 } }, '＋ 建主脉(把几条枝归到一起的抽象节点)'),
          h('input', { key: 'i', ref: refVein, placeholder: '主脉名,例如:力学 / 网络架构', style: inCss }),
          h('button', {
            key: 'b', type: 'button',
            onClick: function () {
              var v = String((refVein.current && refVein.current.value) || '').trim();
              if (!v) { toast('请填主脉名'); return; }
              api('/branches/create', { method: 'POST', body: { kind: 'vein', name: v } })
                .then(function (r) { toast(r && r.ok ? ('已建主脉「' + v + '」') : ('✗ ' + ((r && r.reason) || '建主脉失败'))); sideReload(); })
                .catch(function (e) { toast('✗ 建主脉失败:' + ((e && e.message) || '')); });
            },
          }, '＋ 建主脉'),
        ]));
        // 审计 C#14:被截掉的是 `flat.length - SIDE_TREE_MAX` 个(不是 `flat.length - 40`)。
        if (flat.length > SIDE_TREE_MAX) {
          kids.push(h('div', { key: 'more', style: { opacity: 0.6 } },
            '…共 ' + flat.length + ' 个节点,这里只画了前 ' + SIDE_TREE_MAX + ' 个(还有 '
            + (flat.length - SIDE_TREE_MAX) + ' 个未显示)'));
        }
        kids.push(h('div', { key: 'ch', style: { fontWeight: 700, margin: '9px 0 2px' } },
          '待复盘矛盾 · ' + pend.length));
        if (!pend.length) kids.push(h('div', { key: 'cn', style: { opacity: 0.6 } }, '（暂无,去记忆中心扫一次）'));
        // 交叉复核补丁(2026-09-26,复核第 3 项):E3 修掉的是 `veinSugs.slice(0, 6)`,可**同一个根因**
        // 在这份矛盾列表上原地留着 —— 标题照实写 `pend.length`、下面只画 6 条、**没有**"还有 N 条"的
        // 提示 ⇒ 第 7 对之后在界面上不可见。修法与同文件 `SIDE_TREE_MAX`(C#14)那处完全同款:
        // 截断可以,但**口径必须写出来**,不能让人以为"就这么多"。
        var PEND_SHOWN = 6;
        if (pend.length > PEND_SHOWN) kids.push(h('div', { key: 'cm', style: { opacity: 0.6 } },
          '…共 ' + pend.length + ' 对,这里只画前 ' + PEND_SHOWN + ' 对(还有 ' + (pend.length - PEND_SHOWN) + ' 对未显示)'));
        pend.slice(0, PEND_SHOWN).forEach(function (c, i) {
          kids.push(h('div', { key: 'c' + i, style: { opacity: 0.85 } },
            '· [' + c.kind + '] ' + String(c.aTitle || '?').slice(0, 16) + ' ⟷ ' + String(c.bTitle || '?').slice(0, 16)));
        });
        // (审核队列已上移到「✦ 提炼」入口正下方 —— 见前面 `veinSugs.length` 那段)
        kids.push(h('div', { key: 'oph', style: { fontWeight: 700, margin: '10px 0 2px' } }, '复盘操作'));
        kids.push(h('div', { key: 'ops', style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
          h('button', {
            key: 's',
            type: 'button',
            title: '启发式扫描:只找"措辞高度重复"的记忆对(2-gram Jaccard ≥ 阈值),零模型调用。它不理解语义,只产候选 —— 性质由「✦ 模型判定」定。',
            onClick: function () {
              if (lingBusyNow()) { toast('正在跑,稍等…'); return; }
              lingBusySet();
              // 审计 C#9:原来只在 .then 里复位 —— 既不 resolve 也不 reject 时永久 busy。
              // 这里用 .then(…).catch(…)**两路**复位(lingOps 内部已各自 toast,故 catch 只复位)。
              lingOps.scan().then(function () { lingBusy = false; sideReload(); },
                function (e) { lingBusy = false; console.warn('[dsh-ling] 扫描异常', e); sideReload(); });
            },
          }, '🕵 扫疑似重复'),
          h('button', {
            key: 'j',
            type: 'button',
            title: '让模型读两侧摘要全文,判断「重复」「矛盾」还是「无关」:判为无关的自动驳回,判不准的一律不动,留给人工裁定。需要小助手可用。',
            onClick: function () {
              if (lingBusyNow()) { toast('正在跑,稍等…'); return; }
              lingBusySet(LING_BUSY_JUDGE_MS); // E14:判定是多轮长跑,用更宽的单轮窗口 + 每轮续期
              lingOps.judge().then(function () { lingBusy = false; sideReload(); },
                function (e) { lingBusy = false; console.warn('[dsh-ling] 模型判定异常', e); sideReload(); });
            },
          }, '✦ 模型判定'),
          h('button', {
            key: 'g',
            type: 'button',
            title: '把名字含「零散」的枝统一收进主脉「零散会话」下(幂等,可重复跑)。',
            onClick: function () {
              if (lingBusyNow()) { toast('正在跑,稍等…'); return; }
              lingBusySet();
              lingOps.gather().then(function () { lingBusy = false; sideReload(); },
                function (e) { lingBusy = false; console.warn('[dsh-ling] 归并异常', e); sideReload(); });
            },
          }, '🧹 归并零散枝')));
        // ---- R1 树的保存 / 恢复:大改之前存一份,随时能回来 ----
        //    快照只存**结构**(枝/归属/连边),不存记忆内容;恢复前服务端会**自动再备份一次**,
        //    所以"恢复"这个动作本身也是可撤的 —— 故这里不弹二次确认,保持门槛低。
        kids.push(h('div', { key: 'sh', style: { fontWeight: 700, margin: '10px 0 2px' } }, '树的保存 / 恢复'));
        kids.push(h('div', { key: 'sv', style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, [
          h('input', {
            key: 'i', ref: refSnap, placeholder: '快照名,例如:大改之前',
            style: Object.assign({}, sIn, { flex: '1', minWidth: '110px' }),
          }),
          h('button', {
            key: 'b', type: 'button',
            title: '把当前树结构存成一份快照(只存结构,不存记忆内容)',
            onClick: function () {
              var nm = String((refSnap.current && refSnap.current.value) || '').trim();
              api('/tree/snapshot', { method: 'POST', body: { name: nm } }).then(function (r) {
                if (r && r.ok) {
                  if (refSnap.current) refSnap.current.value = '';
                  toast('已保存快照 #' + r.id);
                } else { toast('✗ ' + ((r && r.reason) || '保存失败')); }
                sideReload();
              }).catch(function (e) { toast('✗ 保存失败:' + ((e && e.message) || '')); });
            },
          }, '💾 保存快照'),
        ]));
        if (!snapshots.length) {
          kids.push(h('div', { key: 'sn0', style: { opacity: 0.6 } }, '（还没有快照 —— 大改之前先存一份,随时能回来）'));
        } else {
          snapshots.slice(0, 8).forEach(function (s, i) {
            kids.push(h('div', { key: 'sn' + i, style: { display: 'flex', gap: '6px', alignItems: 'center', marginTop: '3px' } }, [
              h('span', {
                key: 't',
                style: { flex: '1', opacity: 0.8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
              }, '#' + s.id + ' ' + (s.name || fmtStamp(s.at))),
              h('button', {
                key: 'r', type: 'button',
                title: '按快照覆盖其中记录的归属，保留快照之后新增的归属。恢复前会自动备份当前状态。',
                onClick: function () { restoreSnapshot(s); },
              }, '恢复'),
              h('button', {
                key: 'd', type: 'button', title: '删除这份快照',
                onClick: function () { delSnapshot(s.id); },
              }, '删'),
            ]));
          });
        }
        // ---- 最近改动 ----
        // 2026-09-25 用户:「『最近改动』块挪到『树的保存/恢复』底下」—— 它记的是"谁在什么时候
        // 动了树",与上面那排快照是同一件事的两面(一份是存档,一份是流水),放一起才顺。
        if (data.log.length) {
          kids.push(h('div', { key: 'lh', style: { fontWeight: 700, margin: '9px 0 2px' } }, '最近改动'));
          data.log.slice(0, 6).forEach(function (l, i) {
            kids.push(h('div', { key: 'l' + i, style: { opacity: 0.7 } },
              '· ' + String(l.at || '').slice(5, 16).replace('T', ' ') + '  '
              + (l.branchName || l.branchId) + '  ' + l.action));
          });
          // M1(2026-09-27 修):上面只列 6 行,**溢出必须自报**(改前静默丢行)。措辞与注入面那句
          // 「…另有 N 笔改动」(host/memory.js:1190-1195)对齐 —— 同一句主语、同一个"没交代的改动"
          // 集合;零笔则整行不渲染。括号里**不写**「点开复盘模式看全部」:本面板**就是**复盘模式,
          // 且全仓只有这一处渲染 branch_log(客户端 4 个 /branch-log 消费点全在本面板内)⇒ 那句话
          // 会指向不存在的地方;这里改用注入面同款的"披露"式(对照 memory.js:1192 的括号写法)。
          var logMore = branchLogMore(data.log, logPending, LOG_SHOWN, LOG_FETCH_LIMIT);
          if (logMore.n > 0) {
            kids.push(h('div', { key: 'lm', style: { opacity: 0.7 } },
              '…另有 ' + logMore.n + (logMore.atLeast ? ' 笔以上改动' : ' 笔改动')
              + '(此处只列最近 ' + LOG_SHOWN + ' 笔)'));
          }
        }
        if (pendingChanges > 0) {
          kids.push(h('div', {
            key: 'pd',
            style: {
              marginTop: '8px', padding: '6px 8px', borderRadius: '8px',
              border: '1px solid rgba(197,139,47,.45)', color: '#e8c07a',
              background: 'rgba(197,139,47,.10)',
            },
          }, '⚠ 有 ' + pendingChanges + ' 笔改动还没跟器灵说过 —— 在左边说一句话,它就能看到(这也就是复盘的开始与结束)。'));
        }
        kids.push(h('div', { key: 'bt', style: { marginTop: '10px', display: 'flex', gap: '6px', flexWrap: 'wrap' } },
          h('button', {
            key: 'u',
            type: 'button',
            title: unlocked
              ? '退出复盘模式:树恢复只读'
              : '进入复盘模式:解锁编辑 + 复制复盘开场白(与总控板「一键进入复盘」一致)',
            style: unlocked ? { borderColor: '#c58b2f', color: '#c58b2f' } : {},
            onClick: function () {
              var next = !unlocked;
              // 复盘守门(2026-09-22 用户:「互相复盘不应该被我绕过」):退出前必须先把
              // 未同步的改动交代给器灵 —— 不能"改完几十处直接走人",那等于假复盘。
              // 2026-09-23 修:显示值可能滞后(器灵开口才推进水位,而"发言"不触发本面板重载),
              // 所以退出前**实时查一次**服务端 —— 避免"明明已经同步了却拦着不让退"。
              if (!next) {
                api('/branch-log/pending', { method: 'POST', body: {} }).then(function (r) {
                  var p = (r && r.ok) ? Number(r.pending || 0) : pendingChanges;
                  setPendingChanges(p);
                  if (p > 0) {
                    toast('还有 ' + p + ' 笔改动没说给器灵 —— 在左边说一句话让它看到,再退出复盘模式。');
                    return;
                  }
                  setUnlocked(false);
                  setLingUnlocked(false, true);
                }).catch(function () {
                  if (pendingChanges > 0) {
                    toast('还有 ' + pendingChanges + ' 笔改动没说给器灵 —— 在左边说一句话让它看到,再退出复盘模式。');
                    return;
                  }
                  setUnlocked(false);
                  setLingUnlocked(false, true);
                });
                return;
              }
              setUnlocked(next);
              setLingUnlocked(next, true);
              // 进入复盘模式 = 解锁 + 备好开场白(2026-09-22 用户:行为与总控板「一键进入复盘」对齐)
              // 审计 C#17:原来这里把 reviewCopy 当同步函数 —— 它返回 Promise,所以 try/catch
              // 根本抓不到复制失败,而且**不等结果**就先报「已复制」。改成等结果再说文案。
              if (next) {
                var copyText = '';
                try { copyText = reviewPromptOf(data.tree, data.conflicts); }
                catch (e) { console.warn('[dsh-ling] 生成复盘开场白失败', e); }
                if (!copyText) { toast('已进入复盘模式(暂无开场材料)'); return; }
                reviewCopy(copyText, true).then(function (okCopy) {
                  toast(okCopy
                    ? '已进入复盘模式 —— 复盘开场白已复制,开新会话粘进去即可'
                    : '已进入复盘模式,但浏览器拒绝了自动复制 —— 请到「复盘材料」里手动复制');
                }).catch(function (e) {
                  console.warn('[dsh-ling] 复制复盘开场白失败', e);
                  toast('已进入复盘模式 —— 复制失败(' + ((e && e.message) || '未知') + '),请手动复制');
                });
              }
            },
          }, unlocked ? '🔓 退出复盘模式' : '🔒 进入复盘模式'),
          h('button', {
            key: 'r',
            type: 'button',
            onClick: function () { sideReload(); },
          }, '刷新'),
          h('button', {
            key: 'z',
            type: 'button',
            title: '撤回上一次拖动(Ctrl+Z 同效)',
            onClick: function () { sideUndo(); },
          }, '↶ 撤回')));
        // Ctrl+Z / Cmd+Z 撤回一步:监听挂在本面板容器上(随面板销毁自动回收,不挂 document)
        return h('div', {
          style: box,
          ref: boxRef,
          onScroll: function (ev) { sScroll.current = ev.currentTarget.scrollTop; },
          tabIndex: 0,
          onKeyDown: function (ev) {
            if ((ev.ctrlKey || ev.metaKey) && String(ev.key || '').toLowerCase() === 'z') {
              ev.preventDefault();
              sideUndo();
            }
          },
        }, kids);
      }

      /** 打开右侧栏的复盘面板(记忆中心按钮调用)。 */
      function openReviewSidebar() {
        try {
          // 用 ctx.get() 取服务,不要属性访问 —— cordis 的 ctx.sidebarRight 在未 inject 时
          // 会抛 'cannot get property "sidebarRight" without inject';ctx.get() 只返回 undefined。
          var svc = null;
          try { svc = (lingCtx && typeof lingCtx.get === 'function') ? lingCtx.get('sidebarRight') : null; } catch (e) { svc = null; }
          if (!svc || typeof svc.openTab !== 'function') {
            toast('右侧栏不可用 —— 请手动打开右栏(刚改过代码的话需重启 dsh web)');
            return false;
          }
          var active = null;
          try { active = svc.active(); } catch (e) { active = null; }
          svc.openTab(LING_REVIEW_KIND, active ? { replaceTab: active.id } : {});
          return true;
        } catch (e) {
          toast('打开侧栏失败:' + ((e && e.message) || '未知'));
          return false;
        }
      }

      /**
       * 复盘操作总线(2026-09-22):记忆中心已改为**只读视图**,复盘操作(扫重复/模型判定/归并零散枝)
       * 集中在右侧复盘栏。两个面板作用域不同(记忆中心是 DOM 闭包、侧栏是 React 组件),
       * 故把操作放模块级共用;每个操作返回 Promise,调用方自己决定何时刷新。
       */
      var lingBusy = false; // 复盘操作防重入(扫重复/模型判定可能跑几十秒)
      /**
       * 审计 C#9:给 lingBusy 加**时间兜底**。旧实现只在 `.then` 里复位,
       * 一旦操作既不 resolve 也不 reject(网关挂住 / fetch 永不返回),这三个按钮就**永久卡死**
       * 在「正在跑,稍等…」。用 deadline 兜底:超过上限后允许再次点,并顺手复位。
       * 记 deadline 而不是"启动定时器":面板可能已被销毁,setTimeout 反而会泄漏。
       *
       * 审计 E14(1.5.1 红蓝对抗,2026-09-25):**这个兜底的口径原来是错的** ——
       * 它被写成了"单次操作的总时长上限 3 分钟",可 `judge()` 的最坏形态是
       * **40 轮 × 每轮一个 HTTP 请求**(`MAX_ROUNDS=40`),而后端一个请求的整批上限
       * 就是 `BATCH_MS.judge = 120s`(host/api.js:92),再加在飞那一条的收尾 ⇒ 
       * 40 轮的理论总时长**远超 3 分钟**。于是一到 3 分钟锁就自动解除,主人再点一次
       * 「✦ 模型判定」就能**并发跑第二个判定循环**(后端有单实例锁,第二个循环会拿到
       * `{ok:false, reason:'busy'}` 提前收场 —— 不会双倍烧模型,但界面会莫名其妙地
       * 报错/半途而废,看起来像坏了)。
       * 修法:**把语义从"总时长上限"改成"无进展容忍上限"** —— 每次有实质进展(判定循环
       * 每轮回来一次)就 `lingBusyKick()` 续期。这样"既不 resolve 也不 reject 的挂死"
       * (C#9 要防的那件事)照样 3 分钟解除,而"活着、只是在跑很久"不再被误判成挂死。
       */
      var LING_BUSY_MS = 180000; // 3 分钟:**无进展**容忍上限(不是总时长上限 —— 见上)
      /** 判定循环(multi-round)另给一个更宽的**单轮**窗口(审计 E14 的算术):
       *  后端一个 `/conflicts/judge` 请求的整批上限是 `BATCH_MS.judge = 120s`
       *  (host/api.js:92),到点后**在飞的那一条仍会收尾**(单条模型调用最坏 ~90s)
       *  ⇒ 单轮最坏 ≈ 210s > 180s。窗口若小于单轮最坏时长,"还在正常跑的一轮"就会被
       *  误判成挂死。故 judge 取 240s(留余量),并且每轮回来都续期(lingBusyKick)——
       *  于是 40 轮的总时长不再受这个窗口限制,受限制的只是"单轮有没有进展"。 */
      var LING_BUSY_JUDGE_MS = 240000;
      var lingBusyUntil = 0;
      var lingBusyWindow = LING_BUSY_MS; // 当前这把锁用的窗口(kick 续期时按它续)
      /** 上锁(顺手记窗口)。三个按钮共用,免得"上锁"这件事被抄成三份、改一处漏两处。 */
      function lingBusySet(ms) {
        lingBusy = true;
        lingBusyWindow = ms || LING_BUSY_MS;
        lingBusyUntil = Date.now() + lingBusyWindow;
      }
      /** 有实质进展就续期(审计 E14)。只有"忙锁真的持着"时才续,免得把一个已解除的锁又续回来。 */
      function lingBusyKick() {
        if (lingBusy) lingBusyUntil = Date.now() + lingBusyWindow;
      }
      function lingBusyNow() {
        if (lingBusy && Date.now() < lingBusyUntil) return true;
        if (lingBusy) { // 超时兜底:放行 + 复位,并留一条 warn 便于定位
          lingBusy = false;
          console.warn('[dsh-ling] 复盘操作超时未返回,已自动解除忙碌锁');
        }
        return false;
      }
      var lingOps = {
        scan: function () {
          return api('/conflicts/scan', { method: 'POST', body: { limit: 80, threshold: 0.55 } })
            .then(function (r) {
              if (!r || !r.ok) { toast('✗ ' + ((r && r.reason) || '扫描失败')); return null; }
              // 审计 C#1:端点返回 `{scanned, threshold, found, pairs}` —— `found` 是**计数**、
              // `pairs` 是**数组**、`recorded` 字段根本不存在 ⇒ 旧写法非空时算成 NaN、恰好 0 条时蒙对。
              toast('扫到 ' + Number(r.found || 0) + ' 对候选 —— 再用「✦ 模型判定」定性质');
              return r;
            })
            .catch(function (e) {
              // 审计 C#16:catch 必须报真实原因,不能统一吞成「(网关)」—— 用户看不出是断网、
              // 超时、还是后端 500,也无法据此决定要不要重试。
              console.warn('[dsh-ling] 扫描失败', e);
              toast('✗ 扫描失败:' + ((e && e.message) || '未知'));
              return null;
            });
        },
        judge: function (onProgress) {
          var total = 0;
          var rounds = 0;
          var lastLeft = Infinity;
          var MAX_ROUNDS = 40;   // 5 条/轮 × 40 = 200 条,足够;审计 C#2:此前 step() 无上限递归
          var step = function () {
            rounds += 1;
            return api('/conflicts/judge', { method: 'POST', body: { limit: 5 } }).then(function (r) {
              // 审计 E14:一轮回来了 = 一次实质进展 ⇒ 给忙锁续期(不然 40 轮的长跑会被
              // 3 分钟的无进展兜底误判成"挂死",自动解锁后就能并发起第二个判定循环)。
              lingBusyKick();
              // 1.5.2 复核补注:这次续期**故意**留在 `!r.ok` 判定之前 —— 失败轮也会续一次。
              // 判定依据(不是"顺手":被要求判断后才保留的):下面**每一条**失败路径都立即
              // `return null`(循环不再继续),而调用方在 `.then` / `.catch` **两路**都复位
              // `lingBusy` ⇒ 这次续期活不过一个 tick,不可能留下一把僵尸锁;反过来若把续期
              // 挪到 ok 判定之后,收益为 0(失败即终止,没有"下一轮"需要这把锁),
              // 却要多一层缩进 —— 故保持现状,只在此记录理由。
              if (!r || !r.ok) {
                // 后端对批处理有单实例锁:另一个判定循环在跑时回 `reason:'busy'`
                //(host/api.js:87-105 batchEnter)→ 别把英文内部码丢给主人。
                toast('✗ ' + ((r && r.reason) === 'busy' ? '已有一个判定循环在跑,等它结束再点'
                  : ((r && r.reason) || '模型判定失败')));
                return null;
              }
              var judged = Number(r.judged || 0);
              var left = Number(r.left || 0);
              total += judged;
              if (typeof onProgress === 'function') onProgress(total, left);
              if (!left) return r;
              // 两条刹车(审计 C#2):后端可能每轮返回同样的 left 而 judged=0(全是 unknown),
              // 旧写法 `if (r.left) return step()` 会**无限递归** —— 每轮都真烧一次模型调用。
              if (!judged || left >= lastLeft) { toast('模型判定停在 ' + left + ' 条未决(判不准的留给人工)'); return r; }
              lastLeft = left;
              if (rounds >= MAX_ROUNDS) { toast('模型判定到轮数上限(' + MAX_ROUNDS + ' 轮),剩 ' + left + ' 条留人工'); return r; }
              return step();
            });
          };
          return step().then(function (r) {
            if (!r) return null;
            toast('模型判定完成:判了 ' + total + ' 条(判为「无关」的已自动驳回)');
            return r;
          }).catch(function (e) {
            // 审计 C#16:同上 —— 如实显示中断原因(区分网关断开 / 判定超时 / 后端报错)
            console.warn('[dsh-ling] 模型判定中断', e);
            toast('✗ 模型判定中断:' + ((e && e.message) || '未知'));
            return null;
          });
        },
        gather: function () {
          return api('/branches/gather', { method: 'POST', body: { pattern: '零散', veinName: '零散会话' } })
            .then(function (r) {
              if (!r || !r.ok) { toast('✗ ' + ((r && r.reason) || '归并失败')); return null; }
              toast(r.note || ('已归并 ' + r.moved + ' 条'));
              return r;
            })
            .catch(function (e) {
              // 审计 C#16:如实显示原因
              console.warn('[dsh-ling] 归并零散枝失败', e);
              toast('✗ 归并失败:' + ((e && e.message) || '未知'));
              return null;
            });
        },
      };

      /**
       * 一键进入复盘(总控板 + 记忆中心共用,2026-09-22):
       * 复制复盘开场白 + 解锁树编辑 + 打开右侧复盘栏 —— 一步把"左会话 + 右侧栏"那个状态摆好。
       * 注:客户端拿不到 sessions 服务,无法编程式开新会话,故"开新会话"仍是主人一步。
       */
      function startReviewFromMenu() {
        toast('正在准备复盘材料…');
        Promise.all([
          api('/tree').catch(function () { return null; }),
          api('/conflicts').catch(function () { return null; }),
        ]).then(function (rs) {
          var td = (rs[0] && rs[0].ok) ? rs[0] : { roots: [], links: [], total: 0 };
          var conf = (rs[1] && rs[1].ok) ? (rs[1].conflicts || []) : [];
          // ① 同步给记忆中心(经钩子 —— st 是本面板外的局部变量,直接写会 ReferenceError)
          try { if (lingCenterSync) lingCenterSync(td, conf); } catch (e) {
            // 审计 C#17:钩子体内一个拼错的变量名(ReferenceError)原来会被静默吞掉,
            // 用户只看到"记忆中心的树没跟着刷新"。打到 console 才能定位。
            console.warn('[dsh-ling] 同步记忆中心失败', e);
          }
          // ② 先生成材料(纯计算,失败不影响其他两步)
          var text = '';
          try { text = reviewPromptOf(td, conf); } catch (e) { text = ''; }
          // ③ 打开右侧复盘栏(自带 catch,失败只提示不抛)
          var opened = false;
          try { opened = openReviewSidebar(); } catch (e) { opened = false; }
          // ④ 解锁树编辑
          try { setLingUnlocked(true, true); } catch (e) { console.warn('[dsh-ling] 解锁树编辑失败', e); }
          // ⑤ 复制放最后(clipboard 是异步的,不吃用户手势同步性)
          //    审计 C#13:必须**等复制结果**再报文案 —— 旧实现两个分支都以「已复制」开头,
          //    而浏览器完全可能拒绝 clipboard(非用户手势 / 无权限),等于对用户撒谎。
          if (text) {
            reviewCopy(text, true).then(function (okCopy) {
              toast(okCopy
                ? (opened
                  ? '已复制复盘开场白 —— 开一个新会话粘进去,右边就是复盘栏'
                  : '已复制复盘开场白 —— 右侧栏未开,可手动打开后点「器灵 · 复盘」')
                : '复盘开场白已生成,但浏览器拒绝了自动复制 —— 到右侧栏点「🌱 复制复盘材料」再试');
            }).catch(function (e) {
              // 审计 C#17:reviewCopy 理论上自己会回退,但万一 Promise 本身被拒(如 clipboard 抛异常),
              // 不加这层会变成 unhandled rejection,用户那边则是"点了没反应"。
              console.warn('[dsh-ling] 复制复盘开场白失败', e);
              toast('复盘开场白已生成,但复制失败(' + ((e && e.message) || '未知') + ')—— 请在右侧栏手动复制');
            });
          } else {
            toast(opened ? '已进入复盘模式(暂无开场材料)' : '右侧栏未开 —— 可手动打开后点「器灵 · 复盘」');
          }
        }).catch(function (e) {
          toast('准备复盘材料失败:' + ((e && e.message) || '未知'));
        });
      }

      // ---------------- apply ----------------
      exports.name = 'dsh-ling';
      exports.inject = ['slots', 'locale', 'connection'];
      exports.apply = function apply(ctx) {
        try {
          lingCtx = ctx; // 供"打开复盘侧栏"按钮使用
          var storeS = createStore({ kind: 'session', mode: null, running: false, sessionId: null });
          var storeG = createStore({ kind: 'global', mode: null, running: false, sessionId: null });
          if (typeof ctx.effect === 'function') {
            ctx.effect(function () {
              ensureStyle();
              var disposed = false;
              function seat(store, slotName, slotId, order) {
                if (disposed) return;
                var Component = mount(store);
                if (!Component) return;
                try {
                  ctx.slots.inject(slotName, function* () {
                    if (disposed) return;
                    yield ctx.slots.register({
                      name: slotName,
                      id: slotId, // list 槽位必须带唯一 id(契约实证)
                      order: order,
                      locale: NS,
                      inject: function () { return {}; },
                    }, Component);
                  });
                } catch (e) {
                  console.warn('[dsh-ling] seat failed', slotName, e);
                }
              }
              try {
                if (ctx.slots && typeof ctx.slots.inject === 'function') {
                  seat(storeS, 'conversation.session.header.utilities', 'dsh-ling-btn', 80);
                  seat(storeG, 'sidebar.footer.action', 'dsh-ling-default-btn', 60);
                } else {
                  console.warn('[dsh-ling] slots/react unavailable; buttons not mounted');
                }
              } catch (e) {
                console.warn('[dsh-ling] slot mount failed', e);
              }
              return function () {
                disposed = true;
                closeOverlays();
              };
            }, 'dsh-ling: controller');
          }
          // 右侧栏面板:器灵 · 复盘模式 —— 两阶段注册(类型 + 正文槽)。
          // 用 ctx.inject 等服务就绪后再注册:官方 seat 先 declare 槽、后 provide 服务,
          // 拿槽回调触发注册会永久失败(此类坑由 dsh-better-sidebar 的源码注释实证)。
          // 该服务在官方 sidebar-right 包中提供;缺失时静默跳过,不影响插件其余功能。
          try {
            if (typeof ctx.inject === 'function') {
              // ⚠️ 只等 sidebarRightTabs —— 不要把 sidebarRight 也写进来:
              //   它是 per-session 绑定的控制器,在该注入作用域里可能永不满足,
              //   回调就永远不执行 ⇒ 面板类型注册不上 ⇒ openTab 抛
              //   'sidebarRight: no tab type is registered as "ling-review"'(用户实测)。
              //   打开面板时用 lingCtx.get('sidebarRight') 动态取即可(那时必然已挂载)。
              // 🔴 根因(2026-09-21 定位):服务必须从**回调参数**上取(scoped),
              //    不能用闭包里的 ctx —— cordis 的属性访问在未 inject 时抛
              //    'cannot get property "sidebarRightTabs" without inject',
              //    被下面的 catch 吞掉 ⇒ 注册静默失败 ⇒ openTab 报
              //    'sidebarRight: no tab type is registered as "ling-review"'。
              //    写法参照 dsh-context:ctx.inject(['sidebarRightTabs'], (raw) => … raw.sidebarRightTabs)。
              ctx.inject(['sidebarRightTabs'], function (scoped) {
                try {
                  var reg = scoped && scoped.sidebarRightTabs;
                  if (!reg || typeof reg.register !== 'function') return;
                  var disposeTab = reg.register({
                    id: LING_REVIEW_ID,
                    kind: LING_REVIEW_KIND,
                    priority: 'extension',
                    title: function () { return '器灵 · 复盘模式'; },
                    guide: [{
                      order: 55,
                      title: function () { return '器灵 · 复盘模式'; },
                      description: function () { return '记忆树复盘视图:树结构 / 待复盘矛盾 / 最近改动'; },
                    }],
                  });
                  if (typeof ctx.effect === 'function' && typeof disposeTab === 'function') {
                    ctx.effect(function () { return disposeTab; }, 'dsh-ling: sidebar tab type');
                  }
                  var sctx = scoped || ctx;
                  if (sctx.slots && typeof sctx.slots.inject === 'function') {
                    sctx.slots.inject('sidebar.right.pane.tab', function* () {
                      yield sctx.slots.register({
                        name: 'sidebar.right.pane.tab',
                        key: LING_REVIEW_ID, // keyed 槽:必须 === definition.id(不是 kind)
                        locale: NS,
                        inject: function () { return {}; },
                      }, LingReviewBody);
                    });
                  }
                } catch (e) {
                  console.warn('[dsh-ling] sidebar tab register failed', e);
                }
              });
            }
          } catch (e) {
            console.warn('[dsh-ling] sidebar mount failed', e);
          }
        } catch (e) {
          console.warn('[dsh-ling] client apply failed', e);
        }
      };
      // ---- 测试钩子(仅供 tests/client-batch.test.mjs、tests/library-client.test.mjs 直调真实实现)----
      // 只挂纯函数、常量与"面板入口",无任何副作用;生产路径不读这里。
      // `openMemoryCenter` 是给「图书馆」标签的**执行级**用例用的:测试侧用假 DOM 打开面板 → 点标签 →
      // 点按钮,走的是与真人点击**同一条**代码路径(不是源码正则护栏)。
      exports.__test__ = {
        takeChunk: takeChunk,
        utf8Len: utf8Len,
        fmtBytes: fmtBytes,
        importPayloadOf: importPayloadOf,
        BATCH_MAX_BYTES: BATCH_MAX_BYTES,
        BATCH_MAX_ITEMS: BATCH_MAX_ITEMS,
        openMemoryCenter: openMemoryCenter,
        // 推理档位四档映射(M22-2):值表 / 标签表 / 展示序 + 两个纯换算函数。
        // M22-8 的假 DOM 用例从这里**读真表**断言(index 2 ⇒ `high` ⇒ 「深入」,`aria-valuetext`
        // 与 tick 文案同源),而不是在测试里再抄一份顺序;MUT-C6(表被换成 mode.js:16 那种强→弱顺序)
        // 会在这些断言上红。生产路径不读这里。
        EFFORT_VALUES: EFFORT_VALUES,
        EFFORT_LABELS: EFFORT_LABELS,
        EFFORT_TICKS: EFFORT_TICKS,
        effortIndexOf: effortIndexOf,
        effortLabelOf: effortLabelOf,
      };
      return module.exports;
    },
  });
})();
