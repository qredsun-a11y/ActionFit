/**
 * verify-legs-still.cjs —— 真人静止时，3D 模型双腿是否站立原地不动
 * ---------------------------------------------------------------------------
 * L3 headless（零真人）：加载真实页面 + GLB，用 12-21 真机采集的 still=true
 * 站立段（每文件约 44 帧，踝帧间位移 ~0.0009）逐帧喂 MF.GLBAvatar.updateFromPose()，
 * 量化双腿的根 y、双踝/双膝屏幕投影、腿部骨骼世界朝向的漂移与帧间抖动。
 *
 * 用法：node tools/qa/verify-legs-still.cjs
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const fs = require('fs');
const path = require('path');

const PAGE_URL = process.env.PAGE_URL || boot.DEFAULT_PAGE;
const sleep = boot.sleep;
const FIXDIR = path.join(__dirname, 'fixtures');
const FILES = fs.readdirSync(FIXDIR).filter(f => /^points-.*\.json$/.test(f)).sort();
const VW = 540, VH = 1080;   // 与真机同视口，用于把归一化漂移换算成 px
const LEG_BONES = ['mixamorigLeftUpLeg', 'mixamorigRightUpLeg',
  'mixamorigLeftLeg', 'mixamorigRightLeg',
  'mixamorigLeftFoot', 'mixamorigRightFoot'];

let pass = 0, fail = 0;
const chk = (name, ok, detail) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
};

(async () => {
  console.log('=== 真人静止 · 模型双腿原地站立验证（L3 headless + 真机站立 fixture） ===');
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

  const bonesJson = JSON.stringify(LEG_BONES);
  let worst = { rootRange: 0, ankleDriftPx: 0, ankleStepPx: 0, kneeDriftPx: 0, legDeg: 0 };

  for (const file of FILES) {
    const j = JSON.parse(fs.readFileSync(path.join(FIXDIR, file), 'utf8'));
    const still = (j.frames || []).filter(f => f.still)
      .map(f => f.p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] })));
    if (still.length < 10) continue;
    const payload = { still, bones: LEG_BONES };
    const raw = await ev(`(function(){
      var g = MF.GLBAvatar, D = ${JSON.stringify(payload)};
      var bones = D.bones;
      g.reset();
      function snap(){
        g._model.updateMatrixWorld(true);
        var o = { root: { x: g._model.position.x, y: g._model.position.y }, scr: {}, q: {} };
        [23,24,25,26,27,28].forEach(function(k){
          var s = g.landmarkScreen(k);
          if (s) o.scr[k] = [s.x, s.y];
        });
        bones.forEach(function(n){
          var b = g._bones[n];
          if (!b) return;
          var wq = b.getWorldQuaternion(new THREE.Quaternion());
          o.q[n] = [wq.x, wq.y, wq.z, wq.w];
        });
        return o;
      }
      // 先喂 3 遍站立段，让 EMA / rootSmooth / 方向死区收敛到真机校准后的稳定态
      for (var r = 0; r < 3; r++) D.still.forEach(function(lm){ g.updateFromPose(lm); });
      var seq = [];
      D.still.forEach(function(lm){ g.updateFromPose(lm); seq.push(snap()); });
      return JSON.stringify(seq);
    })()`);
    const seq = JSON.parse(raw);
    const range = (vals) => Math.max(...vals) - Math.min(...vals);
    const rootYRange = range(seq.map(s => s.root.y));
    const rootXRange = range(seq.map(s => s.root.x));
    const driftPx = (key) => {
      const a = seq[0].scr[key], b = seq[seq.length - 1].scr[key];
      return a && b ? Math.hypot((b[0] - a[0]) * VW, (b[1] - a[1]) * VH) : NaN;
    };
    const stepPx = (key) => {
      let m = 0;
      for (let i = 1; i < seq.length; i++) {
        const a = seq[i - 1].scr[key], b = seq[i].scr[key];
        if (a && b) m = Math.max(m, Math.hypot((b[0] - a[0]) * VW, (b[1] - a[1]) * VH));
      }
      return m;
    };
    const angDeg = (a, b) => {
      const dot = Math.abs(a[0]*b[0] + a[1]*b[1] + a[2]*b[2] + a[3]*b[3]);
      return Math.acos(Math.min(1, Math.max(-1, dot))) * 180 / Math.PI * 2;
    };
    let maxLegDeg = 0, endLegDeg = 0;
    for (const n of LEG_BONES) {
      if (!seq[0].q[n]) continue;
      endLegDeg = Math.max(endLegDeg, angDeg(seq[0].q[n], seq[seq.length - 1].q[n]));
      for (let i = 1; i < seq.length; i++) {
        if (seq[i].q[n]) maxLegDeg = Math.max(maxLegDeg, angDeg(seq[i-1].q[n], seq[i].q[n]));
      }
    }
    const ankleDrift = Math.max(driftPx('27'), driftPx('28'));
    const ankleStep = Math.max(stepPx('27'), stepPx('28'));
    const kneeDrift = Math.max(driftPx('25'), driftPx('26'));
    worst.rootRange = Math.max(worst.rootRange, rootYRange, rootXRange);
    worst.ankleDriftPx = Math.max(worst.ankleDriftPx, ankleDrift);
    worst.ankleStepPx = Math.max(worst.ankleStepPx, ankleStep);
    worst.kneeDriftPx = Math.max(worst.kneeDriftPx, kneeDrift);
    worst.legDeg = Math.max(worst.legDeg, maxLegDeg, endLegDeg);
    // 「站立原地不动」= 视觉静止：脚底不漂浮、踝/膝投影不产生位移感，
    // 允许检测噪声造成的 <6px / <4° 微抖；真人重心真实横移允许根 x 小幅跟随。
    const ok = rootYRange < 0.005 && rootXRange < 0.02 &&
      ankleDrift < 6 && ankleStep < 6 && kneeDrift < 5 && maxLegDeg < 4.0 && endLegDeg < 2.0;
    chk(file.replace('points-', '').replace('-2026-12-21.json', ''), ok,
      `n=${still.length} rootY=${rootYRange.toFixed(5)} rootX=${rootXRange.toFixed(5)} ` +
      `踝漂移=${ankleDrift.toFixed(2)}px 踝帧跳=${ankleStep.toFixed(2)}px ` +
      `膝漂移=${kneeDrift.toFixed(2)}px 腿角帧跳=${maxLegDeg.toFixed(2)}° 腿角首末=${endLegDeg.toFixed(2)}°`);
  }

  console.log('\n--- 最坏值汇总 ---');
  console.log(`root范围=${worst.rootRange.toFixed(5)}  踝漂移=${worst.ankleDriftPx.toFixed(2)}px  ` +
    `踝帧跳=${worst.ankleStepPx.toFixed(2)}px  膝漂移=${worst.kneeDriftPx.toFixed(2)}px  ` +
    `腿骨角帧跳=${worst.legDeg.toFixed(2)}°`);
  const realErrors = errors.filter(e => !/favicon|Failed to load resource/i.test(e));
  chk('页面无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));
  console.log(`\n=== 结果：${pass} PASS / ${fail} FAIL ===`);
  boot.cleanup();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); boot.cleanup(); process.exit(2); });
