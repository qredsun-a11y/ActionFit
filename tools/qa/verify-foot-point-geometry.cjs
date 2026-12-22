/**
 * verify-foot-point-geometry.cjs —— 脚点真实几何关系（修正口径）
 * ============================================================================
 * ★ 修正此前 verify-foot-point-vs-shin.cjs 的口径 bug：
 *   那个脚本在 lockLayout() 之后才调 setBodyScale()，而 _pointPos() 读的是
 *   【锁定的 lay.scale】→ 量到的是 scale=1（点被画得偏高）。
 *   真实产品流程是：setBodyScale(检测器 baseline.torsoHeight) → lockLayout()，
 *   锁定的 scale ≈ 1.55~1.98（依体型）。本脚本严格复刻产品顺序。
 *
 * 输出：
 *   1) 脚点椭圆中心 vs 模型【膝/踝/脚底/小腿中点】的水平与垂直偏移（px）
 *   2) 脚点椭圆中心 vs 【真人站立踝】的偏移（判定为什么能成立）
 *   3) 左右两个椭圆的重叠/间距（左右可分）
 *
 * 用法：node tools/qa/verify-foot-point-geometry.cjs
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const fs = require('fs');
const path = require('path');

const PAGE_URL = process.env.PAGE_URL || boot.DEFAULT_PAGE;
const sleep = boot.sleep;
const FIXDIR = path.join(__dirname, 'fixtures');
const FILES = fs.readdirSync(FIXDIR).filter(f => /^points-.*\.json$/.test(f)).sort();
const VW = 393, VH = 631;      // 真机舞台尺寸（与 foot-eval-core 同口径）

let pass = 0, fail = 0;
const chk = (name, ok, detail) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
};

(async () => {
  console.log('=== 脚点真实几何（L3 headless，严格复刻产品 scale 顺序）===');
  const base = await boot.ensure({ base: boot.DEFAULT_BASE, pageUrl: PAGE_URL });
  const { send, ev, errors } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 393, height: 631, deviceScaleFactor: 1, mobile: true });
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

  const src = fs.readFileSync(path.join(__dirname, '../../js/reward-points.js'), 'utf8');
  const pts = [];
  const re = /\{\s*id:\s*'(leftFoot|rightFoot)'[^}]*dx:\s*([+-]?[\d.]+)\s*,\s*dy:\s*([+-]?[\d.]+)\s*,\s*rx:\s*([\d.]+)\s*,\s*ry:\s*([\d.]+)/g;
  let m;
  while ((m = re.exec(src))) {
    pts.push({ id: m[1], dx: +m[2], dy: +m[3], rx: +m[4], ry: +m[5],
      anchor: 'torso', joint: m[1] === 'leftFoot' ? 27 : 28 });
  }
  chk('解析产品脚点参数', pts.length === 2, 'n=' + pts.length);
  if (pts.length !== 2) { boot.cleanup(); process.exit(2); }

  const rows = [];
  for (const file of FILES) {
    const j = JSON.parse(fs.readFileSync(path.join(FIXDIR, file), 'utf8'));
    const still = (j.frames || []).filter(f => f.still)
      .map(f => f.p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] })));
    if (still.length < 5) continue;
    const torsoH = (j.gold && j.gold.baseline && j.gold.baseline.torsoHeight) || 0.133;

    const raw = await ev(`(function(){
      var g = MF.GLBAvatar, rp = MF.RewardPoints, D = ${JSON.stringify(still)}, PTS = ${JSON.stringify(pts)};
      g.reset(); rp.reset();
      // ★ 产品顺序：先注入检测器基线（lockLayout 内部会无参调 setBodyScale 读它），
      //   再 lockLayout。若先 lockLayout 再 setBodyScale，锁定的 lay.scale 会停在 1，
      //   量到的是「点被画高」的失真几何（此前 verify-foot-point-vs-shin 的口径 bug）。
      try {
        if (!MF.App.pose.detector) MF.App.pose.detector = {};
        MF.App.pose.detector.baseline = { torsoHeight: ${JSON.stringify(torsoH)} };
      } catch (e) {}
      rp.setBodyScale(${JSON.stringify(torsoH)});
      for (var r = 0; r < 3; r++) D.forEach(function(lm){ g.updateFromPose(lm); });
      rp.lockLayout(D[D.length - 1]);
      var lm = D[D.length - 1]; g.updateFromPose(lm);
      var out = { scale: rp._scale, lockedScale: rp._layout && rp._layout.scale, rows: [] };
      PTS.forEach(function(p){
        var pos = rp._pointPos(p, lm);
        var knee = g.landmarkScreen(p.joint === 27 ? 25 : 26);
        var ankle = g.landmarkScreen(p.joint);
        var hip   = g.landmarkScreen(p.joint === 27 ? 23 : 24);
        var base  = rp._layout && rp._layout.torsoBase;
        // 真人站立踝（同一帧）
        var realAnkle = { x: lm[p.joint].x, y: lm[p.joint].y };
        out.rows.push({ id: p.id, pos: pos && { x: pos.x, y: pos.y, s: pos.s||1 }, rx: p.rx, ry: p.ry,
          knee: knee, ankle: ankle, hip: hip, base: base, realAnkle: realAnkle });
      });
      return JSON.stringify(out);
    })()`);
    const r = JSON.parse(raw);
    const det = [];
    for (const row of r.rows) {
      const shinY = (row.knee.y + row.ankle.y) / 2;
      const shinX = (row.knee.x + row.ankle.x) / 2;
      // 模型脚落点 = 模型踝投影（画面上脚所在处）
      const dModel = Math.hypot((row.ankle.x - row.pos.x) * VW, (row.ankle.y - row.pos.y) * VH);
      const ndx = (row.ankle.x - row.pos.x) / (row.rx * row.pos.s);
      const ndy = (row.ankle.y - row.pos.y) / (row.ry * row.pos.s);
      det.push({
        id: row.id,
        dxShin: (row.pos.x - shinX) * VW,
        aboveKnee: (row.knee.y - row.pos.y) * VH,
        aboveShinMid: (shinY - row.pos.y) * VH,
        vsAnkle: (row.ankle.y - row.pos.y) * VH,
        vsRealAnkle: (row.realAnkle.y - row.pos.y) * VH,
        dRealAnkle: Math.hypot((row.realAnkle.x - row.pos.x) * VW, (row.realAnkle.y - row.pos.y) * VH),
        dModelFoot: dModel,
        nModelFoot: Math.hypot(ndx, ndy),   // ≤1 表示模型脚落点在判定椭圆内
        ndx, ndy,
      });
    }
    rows.push({ name: file.replace('points-', '').replace('-2026-12-21.json', ''), scale: r.scale,
      lockedScale: r.lockedScale, det });
  }

  console.log('\n── 各站位下的几何关系（VH=' + VH + 'px，y 向下为正）──');
  console.log('站位        scale  点位    水平vs小腿中点  高于膝  高于小腿中点  高于模型踝  高于真人踝  模型脚落点距  归一化(≤1=在圈内)');
  for (const r of rows) {
    for (const d of r.det) {
      console.log(
        r.name.padEnd(12) + r.scale.toFixed(2).padEnd(7) + d.id.padEnd(9) +
        (d.dxShin >= 0 ? '+' : '') + d.dxShin.toFixed(0).padStart(6) + 'px' +
        d.aboveKnee.toFixed(0).padStart(9) + 'px' +
        d.aboveShinMid.toFixed(0).padStart(12) + 'px' +
        d.vsAnkle.toFixed(0).padStart(11) + 'px' +
        d.vsRealAnkle.toFixed(0).padStart(12) + 'px' +
        d.dModelFoot.toFixed(0).padStart(13) + 'px' +
        d.nModelFoot.toFixed(2).padStart(14));
    }
  }

  // 汇总
  const all = rows.flatMap(r => r.det);
  const abs = (k) => all.map(d => d[k]);
  const stat = (k) => {
    const a = abs(k).slice().sort((x, y) => x - y);
    return { min: a[0], p50: a[Math.floor(a.length / 2)], max: a[a.length - 1] };
  };
  console.log('\n── 汇总 ──');
  console.log('水平 vs 小腿中点 : min ' + stat('dxShin').min.toFixed(0) + 'px ~ max ' + stat('dxShin').max.toFixed(0) + 'px');
  console.log('高于模型膝盖     : min ' + stat('aboveKnee').min.toFixed(0) + 'px ~ max ' + stat('aboveKnee').max.toFixed(0) + 'px');
  console.log('高于小腿中点     : min ' + stat('aboveShinMid').min.toFixed(0) + 'px ~ max ' + stat('aboveShinMid').max.toFixed(0) + 'px');
  console.log('高于模型踝       : min ' + stat('vsAnkle').min.toFixed(0) + 'px ~ max ' + stat('vsAnkle').max.toFixed(0) + 'px');
  console.log('高于真人踝       : min ' + stat('vsRealAnkle').min.toFixed(0) + 'px ~ max ' + stat('vsRealAnkle').max.toFixed(0) + 'px');
  console.log('真人踝到点距离   : min ' + stat('dRealAnkle').min.toFixed(0) + 'px ~ max ' + stat('dRealAnkle').max.toFixed(0) + 'px');
  console.log('模型脚落点到点距 : min ' + stat('dModelFoot').min.toFixed(0) + 'px ~ max ' + stat('dModelFoot').max.toFixed(0) + 'px');
  console.log('模型脚落点归一化 : min ' + stat('nModelFoot').min.toFixed(2) + ' ~ max ' + stat('nModelFoot').max.toFixed(2));

  // 判据 1：点在【膝→踝】区间内
  const inShin = all.filter(d => d.aboveKnee <= 20 && d.vsAnkle >= -20).length;
  chk('点位落在模型膝→踝区间', inShin === all.length, inShin + '/' + all.length);
  // 判据 2：模型脚落点落在判定椭圆内（视觉与判定自洽）
  const inEll = all.filter(d => d.nModelFoot <= 1).length;
  chk('模型脚落点落在判定椭圆内', inEll === all.length, inEll + '/' + all.length);

  const realErrors = errors.filter(e => !/favicon|Failed to load resource/i.test(e));
  chk('页面无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));
  console.log('\n=== 结果：' + pass + ' PASS / ' + fail + ' FAIL ===');
  boot.cleanup();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); boot.cleanup(); process.exit(2); });
