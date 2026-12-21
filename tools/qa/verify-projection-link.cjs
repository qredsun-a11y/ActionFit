/**
 * verify-projection-link.cjs —— 阶段 0 前置核验：8 动作模型关节投影位移
 * =============================================================================
 * 目的：证明 landmarkScreen() 投影会随真人动作真实变化（重定向有效）。
 *       不通过则先修 BONE_MAP，禁止进入方案 A 阶段 1。
 *
 * 原理：不占真人。用 stand-a 站立骨架 + 按动作位移量合成「动作到位」骨架，
 *       喂 GLBAvatar.updateFromPose()，读 landmarkScreen() 的模型骨骼投影。
 *       比较站立帧 vs 动作帧的投影位移，判断是否 > 阈值。
 *
 * 用法：node tools/qa/verify-projection-link.cjs
 * 前置：adb forward tcp:19222 localabstract:chrome_devtools_remote
 *       HTTPS 8443 在跑；手机页面可加载（无需真人在镜头内）
 */
'use strict';
const WebSocket = require('ws');
const path = require('path');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const ROOT = path.resolve(__dirname, '..', '..');
const stand = require(path.join(__dirname, 'fixtures', 'stand-a.json')).landmarks;
const THRESH = 0.02;   // 归一化屏幕坐标位移阈值

// 每个动作：改哪些关节、位移多少（沿用 verify-point-layout.cjs 的 jointAfter 口径）
const ACTIONS = {
  leftraise:  [[15, -0.095, -0.125]],
  rightraise: [[16,  0.095, -0.115]],
  bothraise:  [[15,  0.000, -0.125], [16, 0.000, -0.120]],
  armstretch: [[15,  0.070, -0.010], [16, -0.110, -0.010]],
  walk:       [[27,  0.030, -0.075], [28, -0.030, -0.075]],
  run:        [[27,  0.030, -0.095], [28, -0.030, -0.095]],
  jump:       [[0,   0.000, -0.130], [23, 0, -0.130], [24, 0, -0.130]],
  squat:      [[23,  0.000,  0.140], [24, 0, 0.140]],
};

function makeActionLm(edits) {
  const lm = stand.map(p => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility }));
  edits.forEach(([i, dx, dy]) => { lm[i].x += dx; lm[i].y += dy; });
  return lm;
}

(async () => {
  const base = 'http://127.0.0.1:19222';
  let tabs;
  try { tabs = (await (await fetch(base + '/json')).json()).filter(x => x.type === 'page' && x.url.includes('8443')); }
  catch (e) { console.error('NO_TAB: ' + e.message); process.exit(2); }
  if (!tabs.length) { console.error('NO_TAB: 真机没有 8443 页面'); process.exit(2); }

  const ws = new WebSocket(tabs[0].webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  let id = 0; const pend = new Map();
  ws.on('message', raw => { let m; try { m = JSON.parse(raw.toString()); } catch { return; } if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (method, params = {}) => new Promise(res => { const n = ++id; pend.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = expr => send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    .then(r => r.result && r.result.result ? r.result.result.value : (r.result && r.result.exceptionDetails ? 'ERR:' + (r.result.exceptionDetails.text || '?') : undefined));

  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: 'https://192.168.101.10:8443/?v=proj' + Date.now() });
  await sleep(3500);

  await ev('MF.App.showGame(MF.Levels.all[0].id)');
  await sleep(900);
  const init = await ev(`(function(){
    try { MF.App._initAvatar3D(); return 'OK'; } catch(e) { return 'ERR:' + e.message; }
  })()`);
  console.log('MODEL_INIT=' + init);

  let ready = false;
  for (let i = 0; i < 20; i++) {
    ready = await ev("(function(){var g=MF.GLBAvatar;return !!(g&&g.isReady&&g.isReady()&&g._visible)})()") === true;
    if (ready) break;
    await sleep(500);
  }
  console.log('MODEL_READY=' + ready);
  if (!ready) { console.error('ABORT: 模型未 ready'); ws.close(); process.exit(3); }

  const payload = {};
  Object.keys(ACTIONS).forEach(a => { payload[a] = makeActionLm(ACTIONS[a]); });

  const raw = await ev(`(function(){
    var g = MF.GLBAvatar;
    var payload = ${JSON.stringify(payload)};
    var STAND = ${JSON.stringify(stand)};
    var IDX = [0, 15, 16, 27, 28, 'hipMid', 'shoulderMid'];
    function feed(lm, n) { for (var i = 0; i < n; i++) g.updateFromPose(lm); }
    function read() {
      var o = {};
      IDX.forEach(function(k) {
        var s = g.landmarkScreen(k);
        o[k] = s ? { x: +s.x.toFixed(4), y: +s.y.toFixed(4) } : null;
      });
      return o;
    }
    var out = {};
    Object.keys(payload).forEach(function(a) {
      g.reset();
      feed(STAND, 20); var s0 = read();
      feed(payload[a], 20); var s1 = read();
      var disps = {}, max = 0;
      IDX.forEach(function(k) {
        if (s0[k] && s1[k]) {
          var d = Math.hypot(s1[k].x - s0[k].x, s1[k].y - s0[k].y);
          disps[k] = +d.toFixed(4); max = Math.max(max, d);
        }
      });
      out[a] = { max: +max.toFixed(4), disps: disps, stand: s0, action: s1 };
    });
    return JSON.stringify(out);
  })()`);

  let result;
  try { result = JSON.parse(raw); }
  catch (e) { console.error('PARSE_ERR: ' + raw); ws.close(); process.exit(4); }

  console.log('\n=== 8 动作模型关节投影位移（阈值 ' + THRESH + '）===');
  let pass = 0, fail = 0;
  Object.keys(ACTIONS).forEach(a => {
    const r = result[a] || { max: 0, disps: {} };
    const ok = r.max > THRESH;
    ok ? pass++ : fail++;
    const top = Object.keys(r.disps).sort((x, y) => r.disps[y] - r.disps[x]).slice(0, 3)
      .map(k => k + '=' + r.disps[k].toFixed(4)).join(' ');
    console.log((ok ? 'OK  ' : 'FAIL') + ' ' + a.padEnd(11) + ' max=' + r.max.toFixed(4) + '  ' + top);
  });
  console.log('\n=== ' + pass + '/' + Object.keys(ACTIONS).length + ' 通过 ===');
  ws.close();
  process.exit(fail === 0 ? 0 : 1);
})().catch(e => { console.error('FATAL', e && e.message || e); process.exit(1); });
