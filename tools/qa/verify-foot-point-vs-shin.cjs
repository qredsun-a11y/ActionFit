/**
 * verify-foot-point-vs-shin.cjs —— 踏步奖励点是否在模型小腿正前方
 * ---------------------------------------------------------------------------
 * L3 headless（零真人）：用真机站立 fixture 驱动产品代码 + GLB，量出
 * leftFoot/rightFoot 椭圆中心相对【模型小腿（膝→踝）投影】的水平/垂直偏移。
 * 屏幕 y 向下增大；「小腿正前方」= 点中心 x 对齐小腿、y 落在膝→踝区间。
 *
 * 用法：node tools/qa/verify-foot-point-vs-shin.cjs
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const fs = require('fs');
const path = require('path');

const PAGE_URL = process.env.PAGE_URL || boot.DEFAULT_PAGE;
const sleep = boot.sleep;
const FIXDIR = path.join(__dirname, 'fixtures');
const FILES = fs.readdirSync(FIXDIR).filter(f => /^points-.*\.json$/.test(f)).sort();
const VW = 540, VH = 1080;

let pass = 0, fail = 0;
const chk = (name, ok, detail) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
};

(async () => {
  console.log('=== 踏步奖励点 vs 模型小腿（L3 headless + 真机站立 fixture） ===');
  const base = await boot.ensure({ base: boot.DEFAULT_BASE, pageUrl: PAGE_URL });
  const { send, ev, errors } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: VW, height: VH, deviceScaleFactor: 1, mobile: true });
  await send('Page.navigate', { url: PAGE_URL });
  await sleep(3500);
  await ev("(function(){ MF.App.showGame(MF.Levels.all[0].id); MF.App._initAvatar3D(); })()");
  let ready = false;
  for (let i = 0; i < 25; i++) {
    ready = await ev("(function(){var g=MF.GLBAvatar;return !!(g&&g.isReady&&g.isReady()&&g._visible)})()") === true;
    if (ready) break;
    await sleep(400);
  }
  chk('3D 模型 ready', ready);
  if (!ready) { boot.cleanup(); process.exit(2); }

  // 从产品源码解析脚点参数
  const src = fs.readFileSync(path.join(__dirname, '../../js/reward-points.js'), 'utf8');
  const pts = [];
  const re = /\{\s*id:\s*'(leftFoot|rightFoot)'[^}]*dx:\s*([+-]?[\d.]+)\s*,\s*dy:\s*([+-]?[\d.]+)\s*,\s*rx:\s*([\d.]+)\s*,\s*ry:\s*([\d.]+)/g;
  let m;
  while ((m = re.exec(src))) {
    pts.push({ id: m[1], dx: +m[2], dy: +m[3], rx: +m[4], ry: +m[5],
      anchor: 'torso', joint: m[1] === 'leftFoot' ? 27 : 28 });
  }
  if (pts.length !== 2) { chk('解析产品脚点参数', false, 'n=' + pts.length); boot.cleanup(); process.exit(2); }

  let worstX = 0, worstAboveKnee = 0;
  for (const file of FILES) {
    const j = JSON.parse(fs.readFileSync(path.join(FIXDIR, file), 'utf8'));
    const still = (j.frames || []).filter(f => f.still)
      .map(f => f.p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] })));
    if (still.length < 5) continue;
    const raw = await ev(`(function(){
      var g = MF.GLBAvatar, rp = MF.RewardPoints, D = ${JSON.stringify(still)}, PTS = ${JSON.stringify(pts)};
      g.reset(); rp.reset();
      for (var r = 0; r < 3; r++) D.forEach(function(lm){ g.updateFromPose(lm); });
      rp.lockLayout(D[D.length-1]);
      rp.setBodyScale(${JSON.stringify(j.gold && j.gold.baseline && j.gold.baseline.torsoHeight || 0.133)});
      var lm = D[D.length-1]; g.updateFromPose(lm);
      var out = { scale: rp._scale, rows: [] };
      PTS.forEach(function(p){
        var pos = rp._pointPos(p, lm);
        // 真人左踝(27)驱动模型右腿 → 屏幕左小腿：landmarkScreen(25/27)；右踝(28)→26/28
        var kneeKey = p.id === 'leftFoot' ? 25 : 26, ankleKey = p.joint;
        var k = g.landmarkScreen(kneeKey), a = g.landmarkScreen(ankleKey);
        out.rows.push({ id: p.id, pos: pos && { x: pos.x, y: pos.y, s: pos.s||1 }, rx: p.rx, ry: p.ry,
          knee: k, ankle: a });
      });
      return JSON.stringify(out);
    })()`);
    const r = JSON.parse(raw);
    const details = [];
    let ok = true;
    for (const row of r.rows) {
      // 小腿中心 = 膝/踝中点
      const sx = (row.knee.x + row.ankle.x) / 2;
      const sy = (row.knee.y + row.ankle.y) / 2;
      const dxPx = (row.pos.x - sx) * VW;
      const dyAboveKneePx = (row.knee.y - row.pos.y) * VH;  // >0 = 点在膝盖上方
      const withinShinY = row.pos.y >= row.knee.y - 0.01 && row.pos.y <= row.ankle.y + 0.01;
      const alignedX = Math.abs(dxPx) <= row.rx * row.pos.s * VW;
      worstX = Math.max(worstX, Math.abs(dxPx));
      worstAboveKnee = Math.max(worstAboveKnee, dyAboveKneePx);
      if (!withinShinY || !alignedX) ok = false;
      details.push(`${row.id} 水平${dxPx >= 0 ? '+' : ''}${dxPx.toFixed(0)}px ` +
        `膝上${dyAboveKneePx.toFixed(0)}px 小腿中点上方${((sy - row.pos.y) * VH).toFixed(0)}px`);
    }
    chk(file.replace('points-', '').replace('-2026-12-21.json', ''), ok,
      `scale=${r.scale.toFixed(2)} ${details.join(' | ')}`);
  }

  console.log(`\n--- 最坏值 ---  水平偏移=${worstX.toFixed(1)}px  高于膝盖=${worstAboveKnee.toFixed(1)}px`);
  const realErrors = errors.filter(e => !/favicon|Failed to load resource/i.test(e));
  chk('页面无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));
  console.log(`\n=== 结果：${pass} PASS / ${fail} FAIL ===`);
  boot.cleanup();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); boot.cleanup(); process.exit(2); });
