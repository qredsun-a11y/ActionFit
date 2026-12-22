/**
 * verify-jump-point-above-head.cjs —— 跳跃奖励区最低点是否在模型头部上方
 * ---------------------------------------------------------------------------
 * L3 headless（零真人）：加载真实页面 + GLB，用 12-21 真机站立 fixture 喂产品代码，
 * 量出 highCenter 椭圆最低点 (pos.y + ry*s) 与 3D 模型【可见网格】头顶投影 y 的差。
 * 屏幕 y 向下增大 ⇒ 在头顶上方 = bottomY < headTopY。
 *
 * 用法：node tools/qa/verify-jump-point-above-head.cjs
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const fs = require('fs');
const path = require('path');

const PAGE_URL = process.env.PAGE_URL || boot.DEFAULT_PAGE;
const sleep = boot.sleep;
const FIXDIR = path.join(__dirname, 'fixtures');
const FILES = fs.readdirSync(FIXDIR).filter(f => /^points-.*\.json$/.test(f)).sort();
const VH = 1080;

let pass = 0, fail = 0;
const chk = (name, ok, detail) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
};

(async () => {
  console.log('=== 跳跃奖励区最低点 vs 模型可见头顶（L3 headless + 真机站立 fixture） ===');
  const base = await boot.ensure({ base: boot.DEFAULT_BASE, pageUrl: PAGE_URL });
  const { send, ev, errors } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 540, height: VH, deviceScaleFactor: 1, mobile: true });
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

  // 从产品源码解析 highCenter 参数（避免 QA 副本漂移）
  const src = fs.readFileSync(path.join(__dirname, '../../js/reward-points.js'), 'utf8');
  const m = src.match(/\{\s*id:\s*'highCenter'[^}]*dy:\s*([+-]?[\d.]+)[^}]*rx:\s*([\d.]+)\s*,\s*ry:\s*([\d.]+)/);
  if (!m) { chk('解析产品 highCenter 参数', false); boot.cleanup(); process.exit(2); }
  const pt = { id: 'highCenter', group: 'high', anchor: 'ground', joint: 0,
    dx: 0, dy: +m[1], rx: +m[2], ry: +m[3] };
  console.log(`产品 highCenter: dy=${pt.dy} ry=${pt.ry}`);
  let minGapPx = Infinity, maxGapPx = -Infinity;

  for (const file of FILES) {
    const j = JSON.parse(fs.readFileSync(path.join(FIXDIR, file), 'utf8'));
    const still = (j.frames || []).filter(f => f.still)
      .map(f => f.p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] })));
    if (still.length < 5) continue;
    const raw = await ev(`(function(){
      var g = MF.GLBAvatar, rp = MF.RewardPoints, D = ${JSON.stringify(still)};
      var pt = ${JSON.stringify(pt)};
      g.reset(); rp.reset();
      for (var r = 0; r < 3; r++) D.forEach(function(lm){ g.updateFromPose(lm); });
      var lay = rp.lockLayout(D[D.length-1]);
      rp.setBodyScale(${JSON.stringify(j.gold && j.gold.baseline && j.gold.baseline.torsoHeight || 0.133)});
      function visibleHeadTopY(){
        g._model.updateMatrixWorld(true);
        var top = 1, v = new THREE.Vector3();
        g._model.traverse(function(o){
          if (!o.isMesh || !o.visible || !o.geometry || !o.geometry.attributes) return;
          var pos = o.geometry.attributes.position;
          if (!pos) return;
          for (var i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld).project(g._camera);
            var sy = (1 - v.y) / 2;
            if (sy < top) top = sy;
          }
        });
        return top;
      }
      var rows = D.map(function(lm){
        g.updateFromPose(lm);
        var pos = rp._pointPos(pt, lm);
        var s = pos && (pos.s || 1);
        return {
          centerY: pos && pos.y,
          bottomY: pos ? pos.y + pt.ry * s : null,
          headTopY: visibleHeadTopY(),
          humanNoseY: (lm[0] && lm[0].y),
          groundBaseY: rp._groundBase(lm) && rp._groundBase(lm).y,
          modelFootY: g.rootScreenBase() && g.rootScreenBase().y,
          scale: rp._scale, locked: lay
        };
      });
      return JSON.stringify({ rows: rows, scale: rp._scale });
    })()`);
    const r = JSON.parse(raw);
    if (r.error) { chk('导出 highCenter', false, r.error); break; }
    const last = r.rows[r.rows.length - 1];
    const gapPx = (last.headTopY - last.bottomY) * VH;   // >0 = 奖励区最低点在模型头顶上方
    minGapPx = Math.min(minGapPx, gapPx);
    maxGapPx = Math.max(maxGapPx, gapPx);
    const ok = last.bottomY < last.headTopY;
    chk(file.replace('points-', '').replace('-2026-12-21.json', ''), ok,
      `底点y=${last.bottomY.toFixed(3)} 可见头顶y=${last.headTopY.toFixed(3)} ` +
      `间距=${gapPx.toFixed(1)}px 地面锚=${last.groundBaseY.toFixed(3)} 模型脚底=${last.modelFootY.toFixed(3)} ` +
      `scale=${r.scale.toFixed(2)}`);
  }

  console.log(`\n--- 间距汇总（正=奖励区最低点在模型可见头顶上方）---`);
  console.log(`min=${minGapPx.toFixed(1)}px  max=${maxGapPx.toFixed(1)}px`);
  const realErrors = errors.filter(e => !/favicon|Failed to load resource/i.test(e));
  chk('页面无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));
  console.log(`\n=== 结果：${pass} PASS / ${fail} FAIL ===`);
  boot.cleanup();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); boot.cleanup(); process.exit(2); });
