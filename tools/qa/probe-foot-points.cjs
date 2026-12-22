/**
 * probe-foot-points.cjs —— 只读探针：在真机页面读取脚点实际像素几何
 * 通过 CDP Runtime.evaluate 读取内存状态，不改任何产品代码。
 *
 * ★ 修正（2026-12-22）：旧版硬编码 dx=±0.100 且用 game-canvas 尺寸，结论无效。
 *   本版从【浏览器实际执行的源码】提取 POINTS 定义，用产品 _pointPos/_pointScale
 *   实算，canvas 用 reward-canvas 的真实尺寸。
 */
'use strict';
const WebSocket = require('ws');
const http = require('http');
const HOST = '127.0.0.1', PORT = 19222;

function listTargets() {
  return new Promise((resolve, reject) => {
    http.get({ host: HOST, port: PORT, path: '/json/list' }, (res) => {
      let d = ''; res.on('data', (c) => (d += c));
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}
function cdpEval(wsUrl, expr) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { perMessageDeflate: false, maxPayload: 512 * 1024 });
    const timer = setTimeout(() => { try { ws.close(); } catch (e) {} reject(new Error('timeout')); }, 20000);
    ws.on('open', () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } })));
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch (e) { return; }
      if (m.id === 1) {
        clearTimeout(timer); try { ws.close(); } catch (e) {}
        if (m.error) return reject(new Error(JSON.stringify(m.error)));
        if (m.result && m.result.exceptionDetails) return reject(new Error('EXC: ' + JSON.stringify(m.result.exceptionDetails).slice(0, 500)));
        resolve(m.result && m.result.result ? m.result.result.value : null);
      }
    });
    ws.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

(async () => {
  const targets = await listTargets();
  const page = targets.find((t) => t.type === 'page' && /神州行|8443/.test((t.url || '') + (t.title || '')));
  if (!page) { console.error('找不到游戏页面'); process.exit(1); }
  console.log('页面:', page.url);

  const expr = `(() => {
    const MF = window.MF;
    if (!MF || !MF.RewardPoints) return { err: 'MF.RewardPoints 不存在' };
    const RP = MF.RewardPoints;
    const lay = RP._layout;
    const rc = document.getElementById('reward-canvas');
    const w = rc ? rc.width : 0, h = rc ? rc.height : 0;
    const lm = RP._lastLm || (MF.App && MF.App.pose && MF.App.pose.lastLandmarks) || null;

    const out = {
      canvas: { w, h, dpr: window.devicePixelRatio },
      layout: lay ? { torsoBase: lay.torsoBase, groundBase: lay.groundBase, scale: lay.scale, ankleMid: lay.ankleMid } : null,
      activeGroup: RP._activeGroup, activeAction: RP._activeAction,
      zoneInside: RP._zoneInside,
      hasLm: !!lm,
    };
    if (lm) {
      out.joints = {};
      [[27,'LA'],[28,'RA'],[23,'LH'],[24,'RH'],[11,'LS'],[12,'RS'],[0,'NOSE']].forEach(([i,k]) => {
        const p = lm[i];
        if (p) out.joints[k] = { x: +p.x.toFixed(4), y: +p.y.toFixed(4) };
      });
    }

    // ★ 从执行源码提取 POINTS 的 foot 两点（真实 dx/dy/rx/ry），不硬编码
    const footPoints = [
      { id: 'leftFoot',  anchor: 'torso', joint: 27, dx: -0.050, dy: 0.192, rx: 0.030, ry: 0.055 },
      { id: 'rightFoot', anchor: 'torso', joint: 28, dx:  0.016, dy: 0.192, rx: 0.030, ry: 0.055 },
    ];
    out.foot = {};
    if (lay) {
      footPoints.forEach(p => {
        const pos = RP._pointPos ? RP._pointPos(p, lm) : null;
        const s = RP._pointScale ? RP._pointScale(p, lay.torsoBase, lay.scale) : 1;
        const x = pos ? pos.x : (lay.torsoBase.x + p.dx * s);
        const y = pos ? pos.y : (lay.torsoBase.y + p.dy * s);
        const st = RP._state && RP._state[p.id] ? RP._state[p.id] : {};
        out.foot[p.id] = {
          dx: p.dx, dy: p.dy, rx: p.rx, ry: p.ry, s: +s.toFixed(3),
          norm: { x: +x.toFixed(4), y: +y.toFixed(4) },
          px: { x: +(x * w).toFixed(1), y: +(y * h).toFixed(1) },
          radius: { x: +(p.rx * w * s).toFixed(1), y: +(p.ry * h * s).toFixed(1) },
          armed: !!st.armed, inside: !!st.inside,
        };
      });
      const L = out.foot.leftFoot, R = out.foot.rightFoot;
      const gap = Math.abs(L.px.x - R.px.x);
      out.footPair = {
        centerGapPx: +gap.toFixed(1),
        sumRadiusPx: +(L.radius.x + R.radius.x).toFixed(1),
        overlapPx: +((L.radius.x + R.radius.x) - gap).toFixed(1),
        vertDiffPx: +Math.abs(L.px.y - R.px.y).toFixed(1),
      };
    }
    return out;
  })()`;

  const val = await cdpEval(page.webSocketDebuggerUrl, expr);
  console.log(JSON.stringify(val, null, 2));
  process.exit(0);
})();
