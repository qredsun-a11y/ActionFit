/**
 * probe-device-status.cjs —— 只读：一次性判断真机停在哪个环节
 * 读取：当前可见 screen、video 状态、pose.running / lastLandmarks、game.state、
 *       执行中的 reward-points.js 源码版本（dx 值）。
 */
'use strict';
const WebSocket = require('ws');
const http = require('http');
const HOST = '127.0.0.1', PORT = 19222;

function listTargets() {
  return new Promise((resolve, reject) => {
    http.get({ host: HOST, port: PORT, path: '/json/list' }, (res) => {
      let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}
function cdp(wsUrl, expr) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { perMessageDeflate: false, maxPayload: 512 * 1024 });
    const timer = setTimeout(() => { try { ws.close(); } catch (e) {} reject(new Error('timeout')); }, 20000);
    ws.on('open', () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } })));
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch (e) { return; }
      if (m.id === 1) {
        clearTimeout(timer); try { ws.close(); } catch (e) {}
        if (m.error) return reject(new Error(JSON.stringify(m.error)));
        if (m.result && m.result.exceptionDetails) return reject(new Error('EXC: ' + JSON.stringify(m.result.exceptionDetails).slice(0, 400)));
        resolve(m.result && m.result.result ? m.result.result.value : null);
      }
    });
    ws.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

(async () => {
  const targets = await listTargets();
  const page = targets.find((t) => t.type === 'page' && /神州行|192\.168\.101\.10:8443/.test((t.url || '') + (t.title || '')));
  if (!page) { console.error('找不到游戏页面'); process.exit(1); }

  const expr = `(function(){
    var out = {};
    // 1. 当前可见 screen
    out.screens = Array.prototype.map.call(document.querySelectorAll('.screen'), function(s){
      return { id: s.id, active: s.classList.contains('active'), display: getComputedStyle(s).display };
    });
    // 2. video
    var v = document.querySelector('video');
    if (v) out.video = { w: v.videoWidth, h: v.videoHeight, cw: v.clientWidth, ch: v.clientHeight, readyState: v.readyState, paused: v.paused, src: !!v.srcObject };
    else out.video = null;
    // 3. pose（全局 MF.App.pose / MF.Pose）
    try {
      var pose = (window.MF && MF.App && MF.App.pose) || null;
      if (pose) out.pose = { running: pose.running, hasLm: !!pose.lastLandmarks, lmCount: pose.lastLandmarks ? pose.lastLandmarks.length : 0, readyToSend: pose._readyToSend };
    } catch(e){ out.pose = 'ERR ' + e.message; }
    // 4. game state
    try {
      var g = (window.MF && MF.App && MF.App.game) || null;
      if (g) out.game = { state: g.state, seg: g.segmentIndex, score: g.score, level: g.level && g.level.id };
    } catch(e){ out.game = 'ERR ' + e.message; }
    // 5. reward canvas 尺寸 + layout
    var rc = document.getElementById('reward-canvas');
    if (rc) out.reward = { w: rc.width, h: rc.height, cw: rc.clientWidth, ch: rc.clientHeight };
    try {
      var rp = (window.MF && MF.App && MF.App.rewardPoints) || (window.MF && MF.RewardPoints) || null;
      if (rp && rp._layout) out.layout = { torsoBase: rp._layout.torsoBase, scale: rp._layout.scale, activeGroup: rp._activeGroup };
    } catch(e){}
    // 6. 执行中的源码版本
    var sc = Array.prototype.filter.call(document.scripts, function(s){ return /reward-points\.js/.test(s.src||''); })[0];
    out.scriptSrc = sc ? sc.src : null;
    out.now = performance.now();
    return out;
  })()`;
  const st = await cdp(page.webSocketDebuggerUrl, expr);
  console.log(JSON.stringify(st, null, 2));
})();
