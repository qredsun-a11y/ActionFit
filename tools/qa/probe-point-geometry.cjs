/**
 * probe-point-geometry.cjs —— 真机采集 3D 角色关节的屏幕投影坐标
 * ---------------------------------------------------------------------------
 * 用途：设计奖励点位置时需要角色在归一化屏幕空间的真实几何
 *       （头/肩/肘/腕/髋/膝/踝 的投影 x,y）。
 *       凭想象设 dx/dy 必然错位 —— 必须先量。
 *
 * 用法：
 *   node tools/qa/probe-point-geometry.cjs           # 采样 6 秒，输出 JSON
 *   node tools/qa/probe-point-geometry.cjs 20        # 采样 20 秒
 *
 * 前置：
 *   - adb forward tcp:19222 localabstract:chrome_devtools_remote
 *   - 手机已打开游戏页（角色在画面里）
 */
'use strict';
const path = require('path');
const WebSocket = require('ws');

const PORT = process.env.CDP_PORT || 19222;
const SECS = parseInt(process.argv[2] || '6', 10);

// 与 reward-points.js 的 J 表保持一致
const JOINTS = {
  NOSE: 0, LS: 11, RS: 12, LE: 13, RE: 14, LW: 15, RW: 16,
  LH: 23, RH: 24, LK: 25, RK: 26, LA: 27, RA: 28,
};

function getTargets() {
  return new Promise((resolve, reject) => {
    const http = require('http');
    const req = http.get(`http://127.0.0.1:${PORT}/json`, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => {
        try {
          const list = JSON.parse(b);
          const pages = list.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
          if (!pages.length) return reject(new Error('没有可调试的页面'));
          resolve(pages);
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
  });
}

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static async connect(url) {
    const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
    await new Promise((res, rej) => {
      ws.once('open', res);
      ws.once('error', rej);
    });
    const c = new CDP(ws);
    ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m.id && c.pending.has(m.id)) {
        const { res, rej } = c.pending.get(m.id);
        c.pending.delete(m.id);
        m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
      }
    });
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); rej(new Error(method + ' 超时')); }
      }, 15000);
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', {
      expression: expr, returnByValue: true, awaitPromise: true,
    });
    if (r.exceptionDetails) {
      throw new Error('页面异常: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    }
    return r.result?.value;
  }
}

// 页面内采集脚本：一次性把当前所有关节投影 + 画布尺寸取回来
const PAGE_PROBE = `(function () {
  var A = window.MF && window.MF.GLBAvatar;
  if (!A || !A.isReady || !A.isReady()) return { error: '角色未就绪' };
  var J = ${JSON.stringify(JOINTS)};
  var out = { joints: {}, modelPos: null, canvas: null, visible: !!A._visible };
  try {
    var m = A._model;
    out.modelPos = m ? { x: +m.position.x.toFixed(4), y: +m.position.y.toFixed(4), z: +m.position.z.toFixed(4) } : null;
    var c = A._renderer && A._renderer.domElement;
    out.canvas = c ? { w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight } : null;
  } catch (e) { out.err = String(e); }
  Object.keys(J).forEach(function (k) {
    var p = A.landmarkScreen(J[k]);
    out.joints[k] = p ? { x: +p.x.toFixed(4), y: +p.y.toFixed(4) } : null;
  });
  // 额外：中心高度基准
  try {
    var nose = A.landmarkScreen(0);
    var la = A.landmarkScreen(27);
    var ra = A.landmarkScreen(28);
    out.derived = {
      headY: nose ? nose.y : null,
      footY: la ? la.y : (ra ? ra.y : null),
      bodyH: (nose && la) ? +(la.y - nose.y).toFixed(4) : null,
    };
  } catch (e) {}
  return out;
})()`;

(async () => {
  const targets = await getTargets();
  // 优先挑游戏页
  const t = targets.find((x) => /8443/.test(x.url)) || targets[0];
  console.log(`[probe] 目标: ${t.title}  ${t.url.slice(0, 70)}`);

  const cdp = await CDP.connect(t.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');

  const samples = [];
  const t0 = Date.now();
  while ((Date.now() - t0) / 1000 < SECS) {
    try {
      const s = await cdp.eval(PAGE_PROBE);
      if (s && !s.error) samples.push(s);
      else if (s && s.error) console.log('[probe] ' + s.error);
    } catch (e) {
      console.log('[probe] 采集出错: ' + e.message.slice(0, 100));
    }
    await new Promise((r) => setTimeout(r, 500));
  }

  if (!samples.length) {
    console.log('没有采到有效样本');
    process.exit(1);
  }

  // 统计每个关节的 min/max/avg
  const keys = Object.keys(JOINTS);
  const stat = {};
  keys.forEach((k) => {
    const xs = samples.map((s) => s.joints[k]).filter(Boolean).map((p) => p.x);
    const ys = samples.map((s) => s.joints[k]).filter(Boolean).map((p) => p.y);
    if (!xs.length) return;
    const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
    stat[k] = {
      x: { min: +Math.min(...xs).toFixed(3), max: +Math.max(...xs).toFixed(3), avg: +avg(xs).toFixed(3) },
      y: { min: +Math.min(...ys).toFixed(3), max: +Math.max(...ys).toFixed(3), avg: +avg(ys).toFixed(3) },
      n: xs.length,
    };
  });

  console.log('\n=== 角色关节屏幕投影（归一化 0~1，y 向下）===');
  console.log('样本数: ' + samples.length + '  画布: ' + JSON.stringify(samples[0].canvas));
  console.log('模型位置: ' + JSON.stringify(samples[0].modelPos));
  console.log('');
  console.log('关节     x范围            y范围            中心');
  keys.forEach((k) => {
    const s = stat[k];
    if (!s) { console.log(k.padEnd(8) + ' (无数据)'); return; }
    const xs = `${s.x.min.toFixed(3)}~${s.x.max.toFixed(3)}`;
    const ys = `${s.y.min.toFixed(3)}~${s.y.max.toFixed(3)}`;
    const cx = ((s.x.min + s.x.max) / 2).toFixed(3);
    const cy = ((s.y.min + s.y.max) / 2).toFixed(3);
    console.log(k.padEnd(8) + xs.padEnd(17) + ys.padEnd(17) + `(${cx}, ${cy})`);
  });

  if (samples[0].derived) {
    console.log('\n派生: ' + JSON.stringify(samples[0].derived));
  }
  console.log('\nJSON:');
  console.log(JSON.stringify({ stat, derived: samples[0].derived, canvas: samples[0].canvas }, null, 2));

  cdp.ws.close();
})().catch((e) => {
  console.error('[probe] 失败: ' + e.message);
  process.exit(1);
});
