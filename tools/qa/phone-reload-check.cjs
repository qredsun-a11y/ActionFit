/**
 * phone-reload-check.cjs —— 刷新真机页面并检查控制台报错
 * ---------------------------------------------------------------------------
 * 用法：node tools/qa/phone-reload-check.cjs [秒数]
 * 1) 带时间戳破缓存重新加载页面（导航会重建 CDP 会话，故分两段连接）
 * 2) 重新连接，收集加载后的 console 报错 / 未捕获异常
 * 3) 回报 MF.RewardPoints / GLBAvatar / Game 的关键状态
 */
'use strict';
const WebSocket = require('ws');
const PORT = process.env.CDP_PORT || 19222;
const SECS = parseInt(process.argv[2] || '5', 10);

function targets() {
  return new Promise((resolve, reject) => {
    require('http').get(`http://127.0.0.1:${PORT}/json`, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => {
        try {
          const l = JSON.parse(b).filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
          l.length ? resolve(l) : reject(new Error('无页面'));
        } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

function connect(url) {
  const ws = new WebSocket(url, { perMessageDeflate: false });
  const state = { id: 0, pend: new Map(), logs: [], errors: [] };
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m.id && state.pend.has(m.id)) {
      const p = state.pend.get(m.id);
      state.pend.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
      return;
    }
    if (m.method === 'Runtime.consoleAPICalled') {
      const type = m.params.type;
      const txt = (m.params.args || []).map((a) => a.value !== undefined ? a.value : (a.description || a.type)).join(' ').slice(0, 160);
      state.logs.push(`[${type}] ${txt}`);
      if (type === 'error') state.errors.push(txt);
    }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      state.errors.push('EXCEPTION: ' + (d.exception?.description || d.text));
    }
  });
  state.ws = ws;
  state.send = (method, params = {}) => new Promise((res, rej) => {
    const n = ++state.id;
    state.pend.set(n, { res, rej });
    ws.send(JSON.stringify({ id: n, method, params }));
    setTimeout(() => { if (state.pend.has(n)) { state.pend.delete(n); rej(new Error(method + ' timeout')); } }, 20000);
  });
  state.ev = async (expr) => {
    const r = await state.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  };
  return new Promise((res, rej) => { ws.once('open', () => res(state)); ws.once('error', rej); });
}

(async () => {
  // ── 第一段：导航（导航会重建会话，不等它的响应） ──
  let list = await targets();
  let t = list.find((x) => /8443/.test(x.url)) || list[0];
  console.log('目标:', t.title, t.url.slice(0, 60));

  const c1 = await connect(t.webSocketDebuggerUrl);
  await c1.send('Runtime.enable');
  await c1.send('Page.enable');
  console.log('\n=== 刷新页面（破缓存）===');
  c1.ws.send(JSON.stringify({
    id: ++c1.id, method: 'Page.navigate',
    params: { url: `https://192.168.101.10:8443/?v=${Date.now()}` },
  }));
  await new Promise((r) => setTimeout(r, 1000));
  try { c1.ws.close(); } catch {}

  await new Promise((r) => setTimeout(r, 5000));

  // ── 第二段：重新连接，采集状态与错误 ──
  list = await targets();
  t = list.find((x) => /8443/.test(x.url)) || list[0];
  const c2 = await connect(t.webSocketDebuggerUrl);
  await c2.send('Runtime.enable');
  await c2.send('Log.enable');

  console.log('\n=== 关键模块状态 ===');
  const st = await c2.ev(`(function(){
    var MF = window.MF || {};
    var rp = MF.RewardPoints, ga = MF.GLBAvatar, gm = MF.Game;
    return {
      MF: !!window.MF,
      RewardPoints: !!rp,
      pointMode: gm ? gm._pointMode : null,
      glbReady: ga ? (ga.isReady ? ga.isReady() : null) : null,
      glbVisible: ga ? !!ga._visible : null,
      hasRootScreen: ga ? (typeof ga.rootScreen === 'function') : null,
      hasVOffset: ga ? (typeof ga.setVerticalOffset === 'function') : null,
      gameState: gm ? gm.state : null,
      activeScreen: window.MF && MF.App ? MF.App.currentScreen : null,
    };
  })()`);
  console.log(JSON.stringify(st, null, 2));

  console.log('\n=== 几何基准回读（验证新代码已生效）===');
  const pts = await c2.ev(`(function(){
    var ga = window.MF && window.MF.GLBAvatar;
    if (!ga || !ga.isReady || !ga.isReady()) return { error: '角色未就绪' };
    var root = ga.rootScreen ? ga.rootScreen() : null;
    var sh = ga.landmarkScreen('shoulderMid');
    var hip = ga.landmarkScreen('hipMid');
    var nose = ga.landmarkScreen(0);
    var la = ga.landmarkScreen(27), ra = ga.landmarkScreen(28);
    var f = function(p){ return p ? { x: +p.x.toFixed(3), y: +p.y.toFixed(3) } : null; };
    var torso = (sh && hip) ? { x: (sh.x+hip.x)/2, y: (sh.y+hip.y)/2 } : null;
    return {
      root: f(root), shoulderMid: f(sh), hipMid: f(hip),
      torsoBase: f(torso), nose: f(nose), la: f(la), ra: f(ra),
    };
  })()`);
  console.log(JSON.stringify(pts, null, 2));

  if (SECS > 0) {
    console.log(`\n=== 收集 ${SECS}s 控制台 ===`);
    await new Promise((r) => setTimeout(r, SECS * 1000));
  }

  console.log('\n=== 错误汇总 ===');
  if (c2.errors.length) {
    c2.errors.slice(0, 20).forEach((e) => console.log('  ✗ ' + e));
  } else {
    console.log('  ✓ 无错误');
  }
  const warns = c2.logs.filter((l) => l.startsWith('[warning]'));
  if (warns.length) {
    console.log('\n=== 警告 ===');
    warns.slice(0, 8).forEach((w) => console.log('  ! ' + w));
  }

  c2.ws.close();
})().catch((e) => { console.error('失败:', e.message); process.exit(1); });
