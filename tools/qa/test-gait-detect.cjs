/**
 * 走/跑判定单元测试（headless，合成信号 + 两轮真机实测标定）
 * 用法：node tools/qa/test-gait-detect.cjs
 *
 * 真机实测（两轮，共 8 段 × 12s）：
 *   轮次A（死区 0.02 绝对值）：walk flipHz 1.08 / 1.91   run flipHz 2.49 / 2.22
 *                              walk liftNorm 0.079 / 0.102   run liftNorm 0.208 / 0.275
 *   轮次B（死区 torsoH*0.06）：walk flipHz 0.05 / 1.09   run flipHz 2.91 / 2.94
 *                              walk liftNorm 0.031 / 0.091   run liftNorm 0.346 / 0.499
 *   → flipHz 跨轮次稳定（walk ≤1.91 / run ≥2.22）→ 主判据，阈值 2.05
 *   → liftNorm 跨轮次波动 3~5 倍 → 只作辅助
 *
 * 合成模型：
 *   lLift = amp*max(0, sin(2π·g·t))    rLift = amp*max(0, -sin(2π·g·t))
 *   → lLift-rLift 每个步幅变号一次，flipHz = 2g（g=步态周期频率）
 *   → avg(lLift) = amp/π
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');
const sandbox = { globalThis: null, console, setTimeout, clearTimeout, Math, Date };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
// 加载顺序须与 index.html 一致：actions.js → pose.js（pose.js 依赖 MF.Actions）
for (const f of ['actions.js', 'pose.js']) {
  const s = fs.readFileSync(path.join(ROOT, 'js', f), 'utf8');
  vm.runInContext(s, sandbox, { filename: f });
}

const MF = sandbox.MF;
const D = MF.Pose.ActionDetector;

function makeBody(torsoH) {
  const hipY = 0.55;
  const shY = hipY - torsoH;
  const ankY = hipY + torsoH * 2.63;
  return { torsoH, hipY, shY, ankY };
}
function baseLandmarks(B) {
  const lm = [];
  for (let i = 0; i < 33; i++) lm[i] = { x: 0.5, y: 0.5, z: 0, visibility: 0.99 };
  const put = (i, x, y) => { lm[i] = { x, y, z: 0, visibility: 0.99 }; };
  put(0, 0.5, B.shY - B.torsoH * 0.73);
  put(11, 0.44, B.shY); put(12, 0.56, B.shY);
  put(13, 0.42, B.shY + B.torsoH * 0.63); put(14, 0.58, B.shY + B.torsoH * 0.63);
  put(15, 0.41, B.shY + B.torsoH * 1.26); put(16, 0.59, B.shY + B.torsoH * 1.26);
  put(23, 0.46, B.hipY); put(24, 0.54, B.hipY);
  put(25, 0.46, B.hipY + B.torsoH * 0.79); put(26, 0.54, B.hipY + B.torsoH * 0.79);
  put(27, 0.46, B.ankY); put(28, 0.54, B.ankY);
  return lm;
}
function gaitFrame(t, B, gaitHz, amp, hipBob) {
  const lm = baseLandmarks(B);
  const s = Math.sin(2 * Math.PI * gaitHz * t);
  lm[27].y = B.ankY - amp * (s > 0 ? s : 0);
  lm[28].y = B.ankY - amp * (s < 0 ? -s : 0);
  if (hipBob) {
    const bob = hipBob * Math.sin(2 * Math.PI * gaitHz * t);
    lm[23].y = B.hipY + bob; lm[24].y = B.hipY + bob;
    lm[25].y = B.hipY + B.torsoH * 0.79 + bob; lm[26].y = lm[25].y;
  }
  return lm;
}

function runSegment(o) {
  const {
    target, torsoH = 0.2011, avgLiftNorm, flipHz,
    fps = 13, seconds = 12, noise = 0,
  } = o;
  const B = makeBody(torsoH);
  const amp = Math.PI * avgLiftNorm * torsoH;
  const gaitHz = flipHz / 2;
  const hipBob = avgLiftNorm * torsoH * 0.5;

  const d = new D();
  const dt = 1000 / fps;
  let t = 0;
  for (let i = 0; i < 20; i++) d.feed(baseLandmarks(B), i * dt);
  const baseTH = d.baseline ? d.baseline.torsoHeight : null;
  d.setTargetAction(target);
  const hits = [];
  d.onAction = (a) => { if (a !== 'none') hits.push({ a, t }); };
  const n = Math.round(seconds * fps);
  for (let i = 0; i < n; i++) {
    t += dt;
    const lm = gaitFrame(t / 1000, B, gaitHz, amp, hipBob);
    if (noise) {
      lm[27].y += (Math.random() - 0.5) * noise;
      lm[28].y += (Math.random() - 0.5) * noise;
    }
    d.feed(lm, 1000 + t);
  }
  const G = d._lastGait || {};
  return {
    target, baseTH: +baseTH.toFixed(4),
    hits: hits.length,
    firstHitAt: hits.length ? +(hits[0].t / 1000).toFixed(2) : null,
    lastHit: hits.length ? hits[hits.length - 1].a : null,
    flipHz: G.flipHz != null ? +G.flipHz.toFixed(2) : null,
    flips: G.flips,
    avgLiftNorm: G.avgLiftNorm != null ? +G.avgLiftNorm.toFixed(3) : null,
    frameHz: G.frameHz != null ? +G.frameHz.toFixed(1) : null,
  };
}

// 两轮真机实测值（归一化到躯干高）
const W = [
  { lift: 0.079, hz: 1.08, tag: 'A1' },
  { lift: 0.102, hz: 1.91, tag: 'A2' },
  { lift: 0.031, hz: 0.05, tag: 'B1(未动)' },
  { lift: 0.091, hz: 1.09, tag: 'B2' },
  { lift: 0.172, hz: 1.60, tag: 'C1(中等抬腿)' },
  { lift: 0.073, hz: 1.41, tag: 'C2' },
];
const R = [
  { lift: 0.208, hz: 2.49, tag: 'A1' },
  { lift: 0.275, hz: 2.22, tag: 'A2' },
  { lift: 0.346, hz: 2.91, tag: 'B1' },
  { lift: 0.499, hz: 2.94, tag: 'B2' },
  { lift: 0.384, hz: 2.67, tag: 'C1' },
  { lift: 0.403, hz: 2.72, tag: 'C2' },
];

const CASES = [];
W.forEach(w => CASES.push({
  name: `walk-真机${w.tag}`, target: 'walk', avgLiftNorm: w.lift, flipHz: w.hz,
  expect: (w.hz < 0.35 || w.lift <= 0.025) ? 'none' : 'walk',
}));
R.forEach(r => CASES.push({
  name: `run-真机${r.tag}`, target: 'run', avgLiftNorm: r.lift, flipHz: r.hz, expect: 'run',
}));
// 距离鲁棒性
CASES.push({ name: 'walk-远(TH0.13)', target: 'walk', torsoH: 0.13, avgLiftNorm: 0.091, flipHz: 1.09, expect: 'walk' });
CASES.push({ name: 'walk-近(TH0.22)', target: 'walk', torsoH: 0.22, avgLiftNorm: 0.091, flipHz: 1.09, expect: 'walk' });
CASES.push({ name: 'run-远(TH0.13)', target: 'run', torsoH: 0.13, avgLiftNorm: 0.346, flipHz: 2.91, expect: 'run' });
CASES.push({ name: 'run-近(TH0.22)', target: 'run', torsoH: 0.22, avgLiftNorm: 0.346, flipHz: 2.91, expect: 'run' });
// 帧率鲁棒性（真机实测 13Hz）
CASES.push({ name: 'walk-10fps', target: 'walk', fps: 10, avgLiftNorm: 0.091, flipHz: 1.09, expect: 'walk' });
CASES.push({ name: 'walk-20fps', target: 'walk', fps: 20, avgLiftNorm: 0.091, flipHz: 1.09, expect: 'walk' });
CASES.push({ name: 'run-10fps', target: 'run', fps: 10, avgLiftNorm: 0.346, flipHz: 2.91, expect: 'run' });
CASES.push({ name: 'run-20fps', target: 'run', fps: 20, avgLiftNorm: 0.346, flipHz: 2.91, expect: 'run' });
// 边界
CASES.push({ name: 'run-低抬腿快踏', target: 'run', avgLiftNorm: 0.13, flipHz: 2.6, expect: 'run' });
CASES.push({ name: 'run-高抬腿慢踏', target: 'run', avgLiftNorm: 0.85, flipHz: 1.2, expect: 'run' });
CASES.push({ name: 'walk-极轻抬腿', target: 'walk', avgLiftNorm: 0.05, flipHz: 1.5, expect: 'walk' });
CASES.push({ name: 'walk-极慢踏步', target: 'walk', avgLiftNorm: 0.09, flipHz: 0.30, expect: 'walk' });
CASES.push({ name: 'run目标-慢踏(不应run)', target: 'run', avgLiftNorm: 0.11, flipHz: 1.2, expect: 'none' });
CASES.push({ name: 'run-高抬腿慢踏(兜底)', target: 'run', avgLiftNorm: 0.32, flipHz: 1.2, expect: 'run' });
CASES.push({ name: 'walk-偏快走(应walk)', target: 'walk', avgLiftNorm: 0.10, flipHz: 2.10, expect: 'walk' });
CASES.push({ name: 'walk-高抬腿慢踏(不应walk)', target: 'walk', avgLiftNorm: 0.32, flipHz: 1.2, expect: 'none' });
CASES.push({ name: '静止(应none)', target: 'walk', avgLiftNorm: 0, flipHz: 0, expect: 'none' });
CASES.push({ name: 'run信号打walk目标', target: 'walk', avgLiftNorm: 0.346, flipHz: 2.91, expect: 'none' });
CASES.push({ name: 'walk+噪声', target: 'walk', avgLiftNorm: 0.091, flipHz: 1.09, noise: 0.01, expect: 'walk' });
CASES.push({ name: 'run+噪声', target: 'run', avgLiftNorm: 0.346, flipHz: 2.91, noise: 0.01, expect: 'run' });

console.log('=== 走/跑判定测试（两轮真机实测标定） ===');
console.log('name'.padEnd(26), 'hits'.padStart(5), '1stHit'.padStart(7),
  'flipHz'.padStart(7), 'liftNorm'.padStart(9), 'fHz'.padStart(5), ' verdict');
let fails = 0;
for (const c of CASES) {
  const r = runSegment(c);
  const got = r.hits > 0 ? r.lastHit : 'none';
  const ok = got === c.expect;
  if (!ok) fails++;
  console.log(
    c.name.padEnd(26),
    String(r.hits).padStart(5),
    String(r.firstHitAt).padStart(7),
    String(r.flipHz).padStart(7),
    String(r.avgLiftNorm).padStart(9),
    String(r.frameHz).padStart(5),
    ` ${got} (期望 ${c.expect}) ${ok ? 'OK' : '<<< FAIL'}`,
  );
}
console.log(`\n失败 ${fails} / ${CASES.length}`);
process.exit(fails ? 1 : 0);
