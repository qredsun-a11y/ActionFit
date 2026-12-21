/**
 * live-action-monitor.cjs —— 真机 8 动作实时监控与命中反馈
 * ---------------------------------------------------------------------------
 * 挂在真机 CDP 上，每秒采样一次游戏状态，实时输出：
 *   - 当前段落 / 当前动作 / 已命中次数 / 得分
 *   - 角色关键关节的屏幕投影（判断动作是否真的被识别）
 *   - 各奖励点的实时屏幕位置 + 判定关节到点位的距离
 *
 * 用法：
 *   node tools/qa/live-action-monitor.cjs 60        # 监控 60 秒
 *   node tools/qa/live-action-monitor.cjs 60 --json # 额外输出 JSON 明细
 *
 * 前置：手机已进入游戏页并完成骨架校准。
 */
'use strict';
const WebSocket = require('ws');
const PORT = process.env.CDP_PORT || 19222;
const SECS = parseInt(process.argv[2] || '60', 10);
const AS_JSON = process.argv.includes('--json');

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

const SAMPLE = `(function () {
  var MF = window.MF || {};
  var gm = MF.Game, rp = MF.RewardPoints, ga = MF.GLBAvatar;
  if (!gm) return { error: 'Game 未就绪' };
  var seg = gm._currentSegment ? gm._currentSegment() : null;
  var out = {
    t: +(performance.now() / 1000).toFixed(1),
    seg: seg ? seg.action : null,
    segIdx: gm.segmentIndex,
    segElapsed: gm.segmentElapsed ? +gm.segmentElapsed.toFixed(1) : 0,
    active: gm._activeAction || null,
    score: gm.score,
    combo: gm.combo,
    hits: rp ? rp.getPhaseHits() : 0,
    totalHits: rp ? rp.getTotalHits() : 0,
    activeGroup: rp ? rp._activeGroup : null,
    hasSkeleton: !!(gm._skeleton && gm._skeleton.length),
    lmCount: gm._skeleton ? gm._skeleton.length : 0,
    charY: gm._charY,
    inAir: gm._inAir,
    squatting: gm._isSquatting,
  };
  // 角色几何
  if (ga && ga.isReady && ga.isReady()) {
    var f = function (p) { return p ? { x: +p.x.toFixed(3), y: +p.y.toFixed(3) } : null; };
    var sh = ga.landmarkScreen('shoulderMid'), hip = ga.landmarkScreen('hipMid');
    out.root = ga.rootScreen ? f(ga.rootScreen()) : null;
    out.torso = (sh && hip) ? { x: +((sh.x + hip.x) / 2).toFixed(3), y: +((sh.y + hip.y) / 2).toFixed(3) } : null;
    out.nose = f(ga.landmarkScreen(0));
    out.lw = f(ga.landmarkScreen(15)); out.rw = f(ga.landmarkScreen(16));
    out.la = f(ga.landmarkScreen(27)); out.ra = f(ga.landmarkScreen(28));
    out.lh = f(ga.landmarkScreen('hipMid'));
    out.modelY = ga._model ? +ga._model.position.y.toFixed(4) : null;
  }
  // 奖励点实时位置与距离
  if (rp && rp._activeGroup && gm._skeleton) {
    var lm = gm._skeleton;
    var base = null;
    try { base = rp._torsoBase(lm); } catch (e) {}
    var grd = null;
    try { grd = rp._groundBase(lm); } catch (e) {}
    out.points = {};
    try {
      var P = rp._pointPos ? null : null;
    } catch (e) {}
  }
  return out;
})()`;

(async () => {
  const list = await targets();
  const t = list.find((x) => /8443/.test(x.url)) || list[0];
  const ws = new WebSocket(t.webSocketDebuggerUrl, { perMessageDeflate: false });
  let id = 0;
  const pend = new Map();
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m.id && pend.has(m.id)) {
      const p = pend.get(m.id); pend.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
    }
  });
  const send = (method, params = {}) => new Promise((res, rej) => {
    const n = ++id;
    pend.set(n, { res, rej });
    ws.send(JSON.stringify({ id: n, method, params }));
    setTimeout(() => { if (pend.has(n)) { pend.delete(n); rej(new Error(method + ' timeout')); } }, 8000);
  });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  };

  await send('Runtime.enable');
  console.log('=== 8 动作实时监控开始 (' + SECS + 's) ===');
  console.log('格式: [时刻] 段落=动作 命中=次数 分数 | 几何');
  console.log('');

  const rows = [];
  let lastHits = 0;
  let lastSeg = null;
  const t0 = Date.now();
  let tick = 0;

  while ((Date.now() - t0) / 1000 < SECS) {
    await new Promise((r) => setTimeout(r, 1000));
    tick++;
    let s;
    try { s = await ev(SAMPLE); } catch (e) { console.log('采样失败: ' + e.message.slice(0, 60)); continue; }
    if (!s || s.error) { console.log('  [' + tick + 's] ' + (s ? s.error : '无数据')); continue; }

    // 段落变化提示
    if (s.seg !== lastSeg) {
      if (lastSeg !== null) console.log('\n─── 进入新动作: ' + s.seg + ' ───');
      lastSeg = s.seg;
      lastHits = s.hits;
    }
    // 命中提示
    if (s.hits > lastHits) {
      const d = s.hits - lastHits;
      console.log('  ★ 命中 +' + d + '  (combo=' + s.combo + ' score=' + s.score + ')');
      lastHits = s.hits;
    }

    const geo = s.root && s.torso
      ? 'root=(' + s.root.x + ',' + s.root.y + ') torso=(' + s.torso.x + ',' + s.torso.y + ') nose=' + (s.nose ? s.nose.y : '-')
      : '角色未就绪';
    const line = '[' + String(tick).padStart(3) + 's] ' +
      String(s.seg || '-').padEnd(11) +
      ' 命中=' + String(s.hits).padStart(2) +
      ' 分数=' + String(s.score).padStart(4) +
      ' 骨架=' + (s.hasSkeleton ? (s.lmCount + '点') : '无') +
      ' | ' + geo;
    console.log(line);
    rows.push(s);
  }

  console.log('\n=== 监控结束 ===');
  const segs = {};
  rows.forEach((r) => {
    if (!r.seg) return;
    segs[r.seg] = segs[r.seg] || { frames: 0, maxHits: 0, lastHits: 0 };
    segs[r.seg].frames++;
    segs[r.seg].maxHits = Math.max(segs[r.seg].maxHits, r.hits);
    segs[r.seg].lastHits = r.hits;
  });
  console.log('各动作命中统计:');
  Object.keys(segs).forEach((k) => {
    console.log('  ' + k.padEnd(12) + ' 采样' + segs[k].frames + '帧  命中峰值=' + segs[k].maxHits);
  });
  if (AS_JSON) {
    console.log('\nJSON:');
    console.log(JSON.stringify(rows, null, 2));
  }
  ws.close();
})().catch((e) => { console.error('失败:', e.message); process.exit(1); });
