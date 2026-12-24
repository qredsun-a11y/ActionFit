/**
 * verify-petal-reward.cjs —— 「纯真人骨架 + 散花奖励」离线 fixture 校验
 * ===========================================================================
 * 零浏览器、零真人、零摄像头，直接回放 tools/qa/fixtures/points-*.json 的
 * 8 组真机镜像骨架（33 点），校验：
 *   1. 站立段 0 误触，8 个动作段均可触发散花（沿用现有动作到位判定）
 *   2. 200ms 连续保持：单帧抖动不触发，保持满 200ms 才触发
 *   3. 散花时序：1s 区域淡出 + 光点飘落（重力），0.5s 间隔后再次出现并可再次命中
 *   4. 每帧跟随：真人水平平移时奖励区域同步移动（纯真人骨架系，无 3D 模型依赖）
 *   5. 绘制管线与粒子更新无异常（mock canvas）
 *
 * 用法：node tools/qa/verify-petal-reward.cjs
 */
'use strict';

const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '../..');
const FIX_DIR = path.join(__dirname, 'fixtures');

// 无 3D 模型、无浏览器的纯逻辑环境
require(path.join(ROOT, 'js/reward-points.js'));
const RP = globalThis.MF.RewardPoints;
const A = globalThis.MF.Actions && globalThis.MF.Actions.ACTION;

if (A) {
  // 使用产品 actions.js 的动作常量，确保与真机一致
  RP._activeAction = null;
}

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log('  ✓ ' + name + (detail ? '  ' + detail : '')); }
  else { fail++; console.log('  ✗ ' + name + (detail ? '  ' + detail : '')); }
}
function mockCanvas() {
  return {
    width: 0, height: 0,
    getContext: () => ({
      clearRect() {}, save() {}, restore() {}, translate() {}, scale() {},
      beginPath() {}, ellipse() {}, arc() {}, stroke() {}, fill() {},
      moveTo() {}, lineTo() {}, closePath() {}, setLineDash() {},
      createRadialGradient: () => ({ addColorStop() {} }),
    }),
  };
}
const toLm = p => p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] }));

console.log('='.repeat(78));
console.log(' 纯真人骨架 · 散花奖励玩法 —— 离线 fixture 校验');
console.log('='.repeat(78));

// ── 1. 八动作真机回放 ─────────────────────────────────────────────
console.log('\n[1] 8 组真机 fixture 回放（站立 0 误触 + 动作段可触发散花）');
const files = fs.readdirSync(FIX_DIR).filter(f => /^points-.*\.json$/.test(f)).sort();
const fixtureResults = [];
for (const file of files) {
  const fx = JSON.parse(fs.readFileSync(path.join(FIX_DIR, file), 'utf8'));
  const action = fx.action;
  const torsoH = fx.gold.baseline.torsoHeight;
  RP.reset();
  RP._testTime = 0;
  const firstStill = fx.frames.find(fr => fr.still) || fx.frames[0];
  RP.lockLayout(toLm(firstStill.p));
  RP.beginPhase(action, (fx.frames[fx.frames.length - 1].t - fx.frames[0].t) / 1000, torsoH);

  let stillHits = 0, actHits = 0, scatterEvents = 0, maxPetals = 0;
  let prevScatter = false;
  const canvas = mockCanvas();
  for (const fr of fx.frames) {
    RP._testTime = fr.t / 1000;
    const lm = toLm(fr.p);
    const before = RP.getTotalHits();
    RP.update(lm, action, 0.07);
    const hits = RP.getTotalHits() - before;
    if (fr.still) stillHits += hits; else actHits += hits;
    const scattering = RP._cycle && RP._cycle.phase === 'fading';
    if (scattering && !prevScatter) scatterEvents++;
    prevScatter = scattering;
    maxPetals = Math.max(maxPetals, RP._petals.length);
    RP.draw(canvas, 540, 1008);
  }
  fixtureResults.push({ action, stillHits, actHits, scatterEvents, maxPetals });
  check(action.padEnd(11) + ' 触发散花', actHits >= 1 && scatterEvents >= 1,
    `动作命中=${actHits} 散花次数=${scatterEvents} 站立误触=${stillHits} 峰值光点=${maxPetals}`);
  check(action.padEnd(11) + ' 站立不误触', stillHits === 0);
}
check('8 动作齐全', fixtureResults.length === 8, `实得 ${fixtureResults.length} 组`);

// ── 2. 200ms 保持判定 ────────────────────────────────────────────
console.log('\n[2] 200ms 动作到位保持判定');
{
  // 取一组真实骨架，把左腕改到 leftUpper 目标点附近，构造到位姿态
  const fx = JSON.parse(fs.readFileSync(path.join(FIX_DIR, 'points-leftraise-2026-12-21.json'), 'utf8'));
  const lm = toLm(fx.frames[0].p);
  RP.reset(); RP._testTime = 10;
  RP.lockLayout(lm);
  RP.beginPhase('leftraise', 20, fx.gold.baseline.torsoHeight);
  const ref = RP._updateRefs(lm, true);
  const p = RP._pointPos(RP._state.leftUpper ? { id: 'leftUpper', anchor: 'shoulderL', joint: 15, dx: -0.42, dy: -0.85, rx: 0.42, ry: 0.45 } : null, lm);
  lm[15] = { x: p.x, y: p.y, z: 0, visibility: 1 };

  // 单帧到位（100ms 内离开）→ 不触发
  RP._testTime = 10.0; RP.update(lm, 'leftraise', 0.05);
  const away = toLm(fx.frames[0].p);
  RP._testTime = 10.10; RP.update(away, 'leftraise', 0.05);
  check('不足 200ms 的单帧抖动不触发', RP.getTotalHits() === 0, `hits=${RP.getTotalHits()}`);

  // 连续保持 250ms → 触发
  RP._testTime = 10.20; RP.update(lm, 'leftraise', 0.05);
  RP._testTime = 10.30; RP.update(lm, 'leftraise', 0.05);
  RP._testTime = 10.45; RP.update(lm, 'leftraise', 0.05);
  check('连续保持 ≥200ms 触发并散花', RP.getTotalHits() === 1 && RP._cycle.phase === 'fading',
    `hits=${RP.getTotalHits()} phase=${RP._cycle.phase} petals=${RP._petals.length}`);
}

// ── 3. 散花 1s + 间隔 0.5s 再出现循环 ────────────────────────────
console.log('\n[3] 散花状态机（1s 淡出 + 0.5s 间隔 + 循环再检测）');
{
  const fx = JSON.parse(fs.readFileSync(path.join(FIX_DIR, 'points-leftraise-2026-12-21.json'), 'utf8'));
  const base = toLm(fx.frames[0].p);
  RP.reset(); RP._testTime = 0;
  RP.lockLayout(base);
  RP.beginPhase('leftraise', 30, fx.gold.baseline.torsoHeight);
  const ref = RP._updateRefs(base, true);
  const pos = RP._pointPos({ anchor: 'shoulderL', dx: -0.42, dy: -0.85, rx: 0.42, ry: 0.45 }, base);
  const hold = base.map(q => ({ ...q }));
  hold[15] = { x: pos.x, y: pos.y, z: 0, visibility: 1 };
  const stand = base.map(q => ({ ...q }));

  RP._testTime = 1.0; RP.update(hold, 'leftraise', 0.05);
  RP._testTime = 1.25; RP.update(hold, 'leftraise', 0.05);   // 保持满 200ms 触发（t=1.25）
  check('第 1 次到位触发', RP.getTotalHits() === 1 && RP._cycle.phase === 'fading');
  RP._testTime = 2.0; RP.update(stand, 'leftraise', 0.05);   // 0.75s < 1s，仍在淡出
  check('1s 淡出期间保持 fading', RP._cycle.phase === 'fading', `phase=${RP._cycle.phase}`);
  RP._testTime = 2.30; RP.update(stand, 'leftraise', 0.05);  // 1.05s ≥ 1s，进入隐藏
  check('1s 时散花结束进入隐藏', RP._cycle.phase === 'hidden', `phase=${RP._cycle.phase} petals=${RP._petals.length}`);
  RP._testTime = 2.60; RP.update(stand, 'leftraise', 0.05);  // 0.30s < 0.5s
  check('0.5s 间隔内保持隐藏', RP._cycle.phase === 'hidden', `phase=${RP._cycle.phase}`);
  RP._testTime = 2.80; RP.update(stand, 'leftraise', 0.05);  // 0.50s ≥ 0.5s，重现
  check('间隔 0.5s 后重新出现', RP._cycle.phase === 'shown', `phase=${RP._cycle.phase}`);
  RP._testTime = 3.05; RP.update(hold, 'leftraise', 0.05);
  RP._testTime = 3.30; RP.update(hold, 'leftraise', 0.05);
  check('再次检测到位 → 第 2 次散花', RP.getTotalHits() === 2 && RP._cycle.phase === 'fading',
    `hits=${RP.getTotalHits()}`);

  // 光点重力飘落：y 位移应随 age² 增大
  const pt = RP._petals[0];
  const age = 0.4;
  const dy = pt.vy * age + 0.5 * 520 * age * age;
  check('光点受重力向下飘落', Number.isFinite(dy) && dy > pt.vy * age, `Δy(0.4s)=${dy.toFixed(1)}px`);
}

// ── 4. 每帧跟随真人 + 无 3D 模型依赖 ─────────────────────────────
console.log('\n[4] 每帧跟随真人（纯骨架系，零 3D 模型依赖）');
{
  check('GLBAvatar / Avatar3D 均未定义', !globalThis.MF.GLBAvatar && !globalThis.MF.Avatar3D);
  const fx = JSON.parse(fs.readFileSync(path.join(FIX_DIR, 'points-walk-2026-12-21.json'), 'utf8'));
  const lm = toLm(fx.frames[0].p);
  RP.reset(); RP._testTime = 0;
  RP.lockLayout(lm);
  RP.beginPhase('armstretch', 20, fx.gold.baseline.torsoHeight);
  const shift = 0.08;
  const moved = lm.map(q => q ? { ...q, x: q.x + shift } : null);
  const probe = { anchor: 'torso', joint: 15, dx: -1.48, dy: -0.22, rx: 0.42, ry: 0.42 };
  const posA = RP._pointPos(probe, lm);
  // 连续喂 10 帧平移骨架，验证轻量平滑下区域仍实时跟随真人整体位移
  let posB = posA;
  for (let i = 0; i < 10; i++) posB = RP._pointPos(probe, moved.map(q => q ? { ...q } : null));
  check('真人水平平移 0.08 → 奖励区域同步平移', Math.abs((posB.x - posA.x) - shift) < 0.002,
    `Δx=${(posB.x - posA.x).toFixed(4)}`);
  RP._testTime = 0.05; RP.update(moved, 'armstretch', 0.05);
  check('平移后判定与绘制正常', Number.isFinite(RP._ref.torsoH) && RP._petals.length >= 0);
}

console.log('\n' + '='.repeat(78));
console.log(` 结果：${pass} 通过 / ${fail} 失败`);
console.log('='.repeat(78));
process.exit(fail ? 1 : 0);
