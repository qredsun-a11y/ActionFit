/**
 * live-monitor.js —— 真人摄像头联调实时观测台
 * -----------------------------------------------------------
 * 用 Chrome DevTools Protocol 连接到跑游戏的页面，
 * 每秒采样一次「摄像头 → 骨架 → 动作 → 3D兔子 → 命中」全链路状态，
 * 让真人在摄像头前做动作时，能直观看到每一环是否真的通了。
 *
 * 用法：
 *   1) 手机真机：手机 Chrome 开远程调试，adb forward tcp:19222 localabstract:chrome_devtools_remote
 *      node tools/live-monitor.js 19222
 *   2) 本机浏览器：Chrome 带 --remote-debugging-port=9333 启动
 *      node tools/live-monitor.js 9333
 *   3) 默认端口 9333；可用 --seconds=N 控制采样时长（默认 30 秒）
 *
 * 读数说明：
 *   cam    摄像头流 readyState（4=有画面）
 *   lm     骨架关键点数量 + 平均可见度（33/0.9+ 为佳）
 *   action ActionDetector 当前识别动作
 *   3D     Three.js 兔子层 enabled/visible
 *   game   游戏状态 + 当前段目标动作
 *   score  得分 / 连击
 *
 * 命中口径（2026-12-05 起改为 onAction）：
 *   旧口径用「得分或连击变化」判定命中 → 吃宝石也加 5 分（game.js:251）、
 *   跑酷机制也会改 combo，导致把非动作事件误报成「动作命中」。
 *   新口径直接读 ActionDetector 的 onAction 回调（动作稳定 ≥300ms 才触发），
 *   语义 = 「识别层判定这个动作成立了」，与计分无关。
 *   提示会区分 ✓命中（与目标动作一致）/ ✗不匹配（做了别的事）。
 */
const HOST = process.env.CDP_HOST || 'http://127.0.0.1';
const args = process.argv.slice(2);
const PORT = args.find(a => /^\d+$/.test(a)) || '9333';
const secArg = args.find(a => a.startsWith('--seconds='));
const SECONDS = secArg ? parseInt(secArg.split('=')[1], 10) : 30;
const INTERVAL = 500;

const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws, id = 0;
const pend = new Map();

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const n = ++id;
    pend.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params }));
    setTimeout(() => {
      if (pend.has(n)) { pend.delete(n); reject(new Error('timeout ' + method)); }
    }, 10000);
  });
}

/** 取 URL 里的 ?v= 时间戳（毫秒），没有则返回 0 */
function urlTs(url) {
  const m = /[?&]v=(\d+)/.exec(url || '');
  return m ? parseInt(m[1], 10) : 0;
}

async function findTargets() {
  const tabs = await (await fetch(`${HOST}:${PORT}/json`)).json();
  const pages = tabs.filter(t => t.type === 'page' &&
    (t.url.includes('8443') || t.url.includes('8765') || t.title.includes('神州行')));
  if (!pages.length) throw new Error('未找到游戏页标签，当前标签: ' + tabs.map(t => t.title + '|' + t.url).join(', '));
  // 🔧 真机上会残留多个游戏页标签（reload 每次新建一个），
  //   /json 的数组顺序 ≠ 时间顺序，直接取最后一个会选到僵尸页（Runtime.enable 超时）。
  //   按 URL 里的 ?v= 时间戳从新到旧排序，逐个尝试连接。
  pages.sort((a, b) => urlTs(b.url) - urlTs(a.url));
  return pages;
}

const SAMPLE_EXPR = `(() => {
  const out = {};
  try {
    const MF = window.MF || {};
    const app = MF.App || {};
    const p = app.pose || {};
    const g = app.game || {};
    let v = p.video;
    // 兜底：pose.video 引用可能在换屏后被替换，从 DOM 找真实 video 元素
    if (!v || v.readyState < 2) {
      const domV = document.getElementById('video') || document.querySelector('video');
      if (domV && domV.readyState >= (v ? v.readyState : 0)) v = domV;
    }

    // 设备层
    out.cam = v ? v.readyState : -1;
    out.camWH = v ? (v.videoWidth + 'x' + v.videoHeight) : '-';

    // 骨架层
    const lm = p.lastLandmarks;
    if (lm && lm.length) {
      const vis = lm.reduce((s, q) => s + (q.visibility || 0), 0) / lm.length;
      out.lm = lm.length;
      out.vis = +vis.toFixed(2);
      const idx = { nose:0, lsh:11, rsh:12, lw:15, rw:16, lhip:23, rhip:24, lk:25, rk:26, la:27, ra:28 };
      out.key = {};
      for (const k in idx) {
        const q = lm[idx[k]];
        out.key[k] = q ? [+q.x.toFixed(2), +q.y.toFixed(2)] : null;
      }
    } else { out.lm = 0; out.vis = 0; out.key = {}; }

    // 动作层
    const d = p.detector || {};
    out.action = d.currentAction || 'none';
    out.baseline = !!d.baseline;

    // 3D 层
    const a3 = MF.Avatar3D || {};
    out.a3 = (typeof a3.isEnabled === 'function' ? a3.isEnabled() : false) && !!a3._visible;

    // 游戏层
    out.state = g.state || '-';
    out.score = g.score != null ? g.score : '-';
    out.combo = g.combo != null ? g.combo : '-';
    const seg = (typeof g._currentSegment === 'function') ? g._currentSegment() : null;
    out.target = seg ? seg.action : '-';
    out.segIndex = g.segmentIndex != null ? g.segmentIndex : '-';
    out.screen = app.currentScreen || '-';

    // 🔧 命中判定口径：改用 onAction（动作识别层的真实回调），而非得分/连击变化。
    //   原因：得分不只来自动作命中 —— 吃宝石也加 5 分（game.js:251），
    //   跑酷机制本身也会改 combo。原口径会把「吃到宝石」误报成「动作命中」。
    //   onAction 是 ActionDetector 的防抖后回调（动作稳定 ≥300ms 才触发），
    //   与游戏计分口径一致，但不含宝石等非动作来源。
    //   注意：onAction 是回调（边沿触发），采样式读取会漏事件，
    //   所以必须在页面侧挂监听器累积，本处只读取累积结果。
    const hits = window.__liveMonitorHits || [];
    out.hitCount = hits.length;
    out.lastHit = hits.length ? hits[hits.length - 1].action : '-';
    out.lastHitTs = hits.length ? hits[hits.length - 1].ts : 0;
    out.lastHitMatch = hits.length ? hits[hits.length - 1].match : null;
  } catch (e) { out.error = String(e); }
  return out;
})()`;

/**
 * 注入 onAction 监听器（在页面上下文中执行一次）。
 * 挂在 ActionDetector.onAction 上，但**不替换**原回调 —— 原回调是游戏计分主线，
 * 换掉会让分数不涨。改为包装：先调原回调，再记录事件。
 */
const INJECT_ONACTION = `(() => {
  if (window.__liveMonitorInstalled) return 'ALREADY';
  window.__liveMonitorInstalled = true;
  window.__liveMonitorHits = [];
  const d = window.MF && window.MF.App && window.MF.App.pose && window.MF.App.pose.detector;
  if (!d) return 'NO_DETECTOR';
  const orig = d.onAction;
  d.onAction = function (action, conf, dur) {
    try {
      const g = (window.MF.App && window.MF.App.game) || {};
      const seg = (typeof g._currentSegment === 'function') ? g._currentSegment() : null;
      window.__liveMonitorHits.push({
        action: action,
        dur: Math.round(dur || 0),
        conf: conf,
        ts: Date.now(),
        // 目标动作是否匹配（识别正确 vs 做了别的事）
        match: seg ? (seg.action === action) : null,
        target: seg ? seg.action : null
      });
    } catch (e) {}
    if (orig) return orig.apply(this, arguments);
  };
  return 'OK';
})()`;


const pad = (s, n) => String(s).padEnd(n).slice(0, n);

/**
 * 连到一个标签页并启用 Runtime。
 * 真机上会残留多个游戏页标签（reload 每次新建一个），
 * /json 的数组顺序 ≠ 时间顺序，早期的标签可能已成僵尸页（Runtime.enable 超时）。
 * 按 URL 的 ?v= 时间戳从新到旧逐个尝试，连上第一个能用的为止。
 */
async function connectAny(targets) {
  const errs = [];
  for (const t of targets) {
    const w = new WebSocket(t.webSocketDebuggerUrl);
    try {
      await new Promise((r, j) => { w.onopen = r; w.onerror = j; });
    } catch (e) { errs.push(t.url + ' 连接失败'); continue; }
    w.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id && pend.has(m.id)) {
        const { resolve, reject } = pend.get(m.id);
        pend.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      }
    };
    try {
      await sendWith(w, 'Runtime.enable', {}, 6000);
      console.error('[target] ' + t.title + ' @ ' + t.url);
      return w;
    } catch (e) {
      errs.push(t.url + ' → ' + e.message);
      try { w.close(); } catch (_) {}
    }
  }
  throw new Error('所有游戏页标签均不可用：\n  ' + errs.join('\n  '));
}

/** 用指定 ws 发送 */
function sendWith(w, method, params = {}, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const n = ++id;
    pend.set(n, { resolve, reject });
    w.send(JSON.stringify({ id: n, method, params }));
    setTimeout(() => {
      if (pend.has(n)) { pend.delete(n); reject(new Error('timeout ' + method)); }
    }, timeoutMs);
  });
}

async function main() {
  const targets = await findTargets();
  ws = await connectAny(targets);
  await send('Page.enable'); try { await send('Page.bringToFront'); } catch (e) {}

  // 注入 onAction 监听器（命中口径的数据源）
  const inj = await send('Runtime.evaluate', { expression: INJECT_ONACTION, returnByValue: true });
  const injVal = inj && inj.result ? inj.result.value : 'ERR';
  if (injVal === 'NO_DETECTOR') {
    console.error('[warn] 未找到 ActionDetector，命中口径不可用（请先进入游戏页并启动摄像头）');
  }

  console.log('');
  console.log('真人联调观测台  |  端口 ' + PORT + '  |  采样 ' + SECONDS + ' 秒');
  console.log('动作映射: run=原地跑 walk=原地走 jump=跳跃 squat=蹲 armstretch=手臂伸展 leftraise=左臂上举 rightraise=右手上举 bothraise=双臂上举');
  console.log('命中口径: onAction（动作稳定 ≥300ms 的识别回调，不含吃宝石等非动作得分）');
  console.log('─'.repeat(96));
  console.log(pad('时间', 8) + pad('画面', 6) + pad('骨架', 16) + pad('识别动作', 14) +
              pad('3D兔', 7) + pad('游戏/目标', 20) + pad('得分', 8) + '连击');
  console.log('─'.repeat(96));

  const start = Date.now();
  let lastHitCount = 0;
  while (Date.now() - start < SECONDS * 1000) {
    let s;
    try {
      const r = await send('Runtime.evaluate', { expression: SAMPLE_EXPR, returnByValue: true });
      s = r.result.value;
    } catch (e) {
      console.log(pad('ERR', 8) + e.message);
      await sleep(INTERVAL);
      continue;
    }
    if (s.error) { console.log(pad('ERR', 8) + s.error); await sleep(INTERVAL); continue; }

    const t = ((Date.now() - start) / 1000).toFixed(1) + 's';
    const cam = s.cam >= 2 ? 'OK(' + s.camWH + ')' : '未就绪(' + s.cam + ')';
    const lm = s.lm ? (s.lm + '点/可见' + s.vis) : '无骨架';
    const a3 = s.a3 ? '显示' : '隐藏';

    // 命中提示：onAction 口径（累计计数增加 = 识别到一次新动作）
    let hit = '';
    if (s.hitCount > lastHitCount) {
      const n = s.hitCount - lastHitCount;
      const tag = s.lastHitMatch === true ? '✓命中' : (s.lastHitMatch === false ? '✗不匹配' : '动作');
      hit = '  ← ' + tag + '(' + s.lastHit + ' ×' + n + ')';
    }
    lastHitCount = s.hitCount || 0;

    const gameInfo = s.state + '/' + s.target;
    console.log(pad(t, 8) + pad(cam, 14) + pad(lm, 16) + pad(s.action, 14) +
                pad(a3, 7) + pad(gameInfo, 20) + pad(s.score, 8) + s.combo + hit);
    await sleep(INTERVAL);
  }
  console.log('─'.repeat(96));
  console.log('观测结束。判读：骨架持续 33点/可见0.9+ 且识别动作随你动作变化 = 链路正常。');
  ws.close();
  process.exit(0);
}

main().catch(e => { console.error('ERR:', e.message); process.exit(1); });
