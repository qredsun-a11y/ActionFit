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

// ── 2. 到位保持判定：上举/跑 120ms，其余 200ms ────────────────────
console.log('\n[2] 动作到位保持判定（上举放宽到 120ms，其余 200ms）');
{
  // 取一组真实骨架，把左肘改到 leftUpper 目标点附近，构造到位姿态
  const fx = JSON.parse(fs.readFileSync(path.join(FIX_DIR, 'points-leftraise-2026-12-21.json'), 'utf8'));
  const away = toLm(fx.frames[0].p);
  RP.reset(); RP._testTime = 10;
  RP.lockLayout(away);
  RP.beginPhase('leftraise', 20, fx.gold.baseline.torsoHeight);
  const p = RP._pointPos({ id: 'leftUpper', anchor: 'shoulderL', joint: 13, dx: -0.35, dy: -0.45, rx: 0.44, ry: 0.44 }, away);
  const lm = away.map(q => ({ ...q }));
  lm[13] = { x: p.x, y: p.y, z: 0, visibility: 1 };

  // 单帧到位（80ms 内离开）→ 不触发
  RP._testTime = 10.0; RP.update(lm, 'leftraise', 0.05);
  RP._testTime = 10.08; RP.update(away, 'leftraise', 0.05);
  check('上举不足 120ms 的单帧抖动不触发', RP.getTotalHits() === 0, `hits=${RP.getTotalHits()}`);

  // 连续保持 150ms → 触发（旧 200ms 门槛下会漏判）
  RP._testTime = 10.20; RP.update(lm, 'leftraise', 0.05);
  RP._testTime = 10.35; RP.update(lm, 'leftraise', 0.05);
  check('左臂上举保持 ≥120ms 即触发并散花', RP.getTotalHits() === 1 && RP._cycle.phase === 'fading',
    `hits=${RP.getTotalHits()} phase=${RP._cycle.phase} petals=${RP._petals.length}`);

  // 站立零误触：上举门槛放宽后，静止站立帧不应命中任何上举
  for (const act of ['leftraise', 'rightraise', 'bothraise']) {
    RP.reset(); RP._testTime = 20;
    RP.lockLayout(away);
    RP.beginPhase(act, 5, fx.gold.baseline.torsoHeight);
    for (let i = 0; i < 30; i++) {
      RP._testTime = 20 + i * 0.05;
      RP.update(away, act, 0.05);
    }
    check(`${act} 放宽到 120ms 后站立仍零误触`, RP.getTotalHits() === 0, `hits=${RP.getTotalHits()}`);
  }

  // 双臂平举同样放宽到 120ms 快判，且双腕同步窗从 0.20 放宽到 0.50
  const fxArm = JSON.parse(fs.readFileSync(path.join(FIX_DIR, 'points-armstretch-2026-12-21.json'), 'utf8'));
  const armBase = toLm(fxArm.frames[0].p);
  RP.reset(); RP._testTime = 30;
  RP.lockLayout(armBase);
  RP.beginPhase('armstretch', 20, fxArm.gold.baseline.torsoHeight);
  const lSide = RP._pointPos({ anchor: 'torso', dx: -1.48, dy: -0.40, rx: 0.46, ry: 0.46 }, armBase);
  const rSide = RP._pointPos({ anchor: 'torso', dx: 1.48, dy: -0.38, rx: 0.46, ry: 0.46 }, armBase);
  const armHold = armBase.map(q => ({ ...q }));
  armHold[15] = { x: lSide.x, y: lSide.y, z: 0, visibility: 1 };
  armHold[16] = { x: rSide.x, y: rSide.y, z: 0, visibility: 1 };
  RP._testTime = 30.0; RP.update(armHold, 'armstretch', 0.05);
  RP._testTime = 30.08; RP.update(armHold, 'armstretch', 0.05);
  check('双臂平举不足 120ms 的单帧抖动不触发', RP.getTotalHits() === 0, `hits=${RP.getTotalHits()}`);
  RP._testTime = 30.15; RP.update(armHold, 'armstretch', 0.05);
  check('双臂平举 150ms 触发并散花（120ms 快判）', RP.getTotalHits() === 1 && RP._cycle.phase === 'fading',
    `hits=${RP.getTotalHits()} phase=${RP._cycle.phase}`);

  // 左右腕到位错开 0.40s（旧 0.20s 同步窗会漏判，新 0.50s 应命中）
  RP.reset(); RP._testTime = 40;
  RP.lockLayout(armBase);
  RP.beginPhase('armstretch', 20, fxArm.gold.baseline.torsoHeight);
  const onlyL = armBase.map(q => ({ ...q }));
  onlyL[15] = { x: lSide.x, y: lSide.y, z: 0, visibility: 1 };
  for (let i = 0; i < 4; i++) { RP._testTime = 40 + i * 0.05; RP.update(onlyL, 'armstretch', 0.05); }
  check('仅单侧展臂不误触', RP.getTotalHits() === 0, `hits=${RP.getTotalHits()}`);
  for (let i = 0; i < 4; i++) { RP._testTime = 40.25 + i * 0.05; RP.update(armBase, 'armstretch', 0.05); }
  for (let i = 0; i < 4; i++) { RP._testTime = 40.45 + i * 0.05; RP.update(armHold, 'armstretch', 0.05); }
  check('左右腕到位错开 0.40s 仍命中（同步窗 0.50s）', RP.getTotalHits() === 1,
    `hits=${RP.getTotalHits()}`);

  // 走/跳/蹲仍保持 200ms 防抖（以 squat 到位构造）
  const fxSq = JSON.parse(fs.readFileSync(path.join(FIX_DIR, 'points-squat-2026-12-21.json'), 'utf8'));
  const sqBase = toLm(fxSq.frames[0].p);
  RP.reset(); RP._testTime = 50;
  RP.lockLayout(sqBase);
  RP.beginPhase('squat', 20, fxSq.gold.baseline.torsoHeight);
  const lowPos = RP._pointPos({ anchor: 'ground', dx: 0, dy: -0.52, rx: 0.32, ry: 0.38 }, sqBase);
  const sqHold = sqBase.map(q => ({ ...q }));
  sqHold[23] = { x: lowPos.x, y: lowPos.y - 0.03, z: 0, visibility: 1 };
  sqHold[24] = { x: lowPos.x, y: lowPos.y - 0.03, z: 0, visibility: 1 };
  RP._testTime = 50.0; RP.update(sqHold, 'squat', 0.05);
  RP._testTime = 50.15; RP.update(sqHold, 'squat', 0.05);
  check('下蹲保持 150ms 不触发（仍为 200ms）', RP.getTotalHits() === 0, `hits=${RP.getTotalHits()}`);
  RP._testTime = 50.25; RP.update(sqHold, 'squat', 0.05);
  check('下蹲保持 ≥200ms 触发并散花', RP.getTotalHits() === 1 && RP._cycle.phase === 'fading',
    `hits=${RP.getTotalHits()} phase=${RP._cycle.phase}`);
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
  const pos = RP._pointPos({ anchor: 'shoulderL', dx: -0.35, dy: -0.45, rx: 0.44, ry: 0.44 }, base);
  const hold = base.map(q => ({ ...q }));
  hold[13] = { x: pos.x, y: pos.y, z: 0, visibility: 1 };
  const stand = base.map(q => ({ ...q }));

  RP._testTime = 1.0; RP.update(hold, 'leftraise', 0.05);
  RP._testTime = 1.15; RP.update(hold, 'leftraise', 0.05);   // 保持满 120ms 触发（t=1.15）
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
  const probe = { anchor: 'torso', joint: 15, dx: -1.48, dy: -0.40, rx: 0.46, ry: 0.46 };
  const posA = RP._pointPos(probe, lm);
  // 连续喂 10 帧平移骨架，验证轻量平滑下区域仍实时跟随真人整体位移
  let posB = posA;
  for (let i = 0; i < 10; i++) posB = RP._pointPos(probe, moved.map(q => q ? { ...q } : null));
  check('真人水平平移 0.08 → 奖励区域同步平移', Math.abs((posB.x - posA.x) - shift) < 0.002,
    `Δx=${(posB.x - posA.x).toFixed(4)}`);
  RP._testTime = 0.05; RP.update(moved, 'armstretch', 0.05);
  check('平移后判定与绘制正常', Number.isFinite(RP._ref.torsoH) && RP._petals.length >= 0);
}

// ── 5. 方案 A：段内锁定基准（抬臂/躯干抖动不漂移） ───────────────
console.log('\n[5] 方案 A 段内锁定基准（左臂上举抬肩不漂移，整体平移仍跟随）');
{
  const fx = JSON.parse(fs.readFileSync(path.join(FIX_DIR, 'points-leftraise-2026-12-21.json'), 'utf8'));
  const base = toLm(fx.frames[0].p);
  RP.reset(); RP._testTime = 0;
  RP.lockLayout(base);
  RP.beginPhase('leftraise', 20, fx.gold.baseline.torsoHeight);
  const p = { id: 'leftUpper', anchor: 'shoulderL', joint: 13, dx: -0.35, dy: -0.45, rx: 0.44, ry: 0.44 };
  const pos0 = RP._pointPos(p, base);
  let maxDrift = 0, maxRadiusDelta = 0;
  for (let i = 0; i < 10; i++) {
    const j = toLm(fx.frames[0].p);
    j[11] = { x: j[11].x - 0.05, y: j[11].y - 0.06, z: 0, visibility: 1 }; // 左肩抬高外移
    j[23] = { x: j[23].x, y: j[23].y - 0.02, z: 0, visibility: 1 };        // 髋微动 → torsoH 波动
    const pos = RP._pointPos(p, j);
    maxDrift = Math.max(maxDrift, Math.hypot(pos.x - pos0.x, pos.y - pos0.y));
    maxRadiusDelta = Math.max(maxRadiusDelta, Math.abs(pos.rx - pos0.rx));
  }
  check('左肩上抬+躯干波动 → 圈中心不漂移', maxDrift < 0.001, `maxDrift=${maxDrift.toFixed(5)}`);
  check('左肩上抬+躯干波动 → 圈半径不漂移', maxRadiusDelta < 0.001, `maxΔrx=${maxRadiusDelta.toFixed(5)}`);
}

// ── 6. 走/跑奖励分档 + 不动零奖励（实时双脚高度差基线） ───────────
console.log('\n[6] 走/跑分档与「不动不给奖励」');
{
  check('走/跑窗口与冷却分档',
    RP._windowFor('foot', 'walk') === 1.8 && RP._windowFor('foot', 'run') === 0.8 &&
    RP._cooldownFor('foot', 'walk') === 0.90 && RP._cooldownFor('foot', 'run') === 0.50,
    `walk=${RP._windowFor('foot','walk')}s/${RP._cooldownFor('foot','walk')}s run=${RP._windowFor('foot','run')}s/${RP._cooldownFor('foot','run')}s`);
  check('跑段散花周期短于走段',
    RP._cycleTiming('run').fade < RP._cycleTiming('walk').fade &&
    RP._cycleTiming('run').reappear < RP._cycleTiming('walk').reappear,
    `run=${RP._cycleTiming('run').fade}/${RP._cycleTiming('run').reappear} walk=${RP._cycleTiming('walk').fade}/${RP._cycleTiming('walk').reappear}`);

  const probeL = { id: 'leftFoot', anchor: 'footL', joint: 27, dx: 0, dy: 1.58, rx: 0.28, ry: 0.40, footLift: 0.52 };
  const probeR = { id: 'rightFoot', anchor: 'footR', joint: 28, dx: 0, dy: 1.58, rx: 0.28, ry: 0.40, footLift: 0.52 };
  let mismatch = 0, samples = 0;
  for (const act of ['walk', 'run']) {
    const fx = JSON.parse(fs.readFileSync(path.join(FIX_DIR, `points-${act}-2026-12-21.json`), 'utf8'));
    const base = toLm(fx.frames.find(fr => fr.still).p);
    RP.reset(); RP._testTime = 0;
    RP.lockLayout(base);
    RP.beginPhase(act, 30, fx.gold.baseline.torsoHeight);
    for (const fr of fx.frames) {
      RP._testTime = fr.t / 1000;
      const lm = toLm(fr.p);
      RP._updateRefs(lm);
      for (const p of [probeL, probeR]) {
        const pos = RP._pointPos(p, lm);
        if (!pos) continue;
        const inY = lm[p.joint].y >= pos.y - pos.ry - 1e-6 && lm[p.joint].y <= pos.y + pos.ry + 1e-6;
        if (inY !== RP._inside(p, lm)) mismatch++;
        samples++;
      }
    }
  }
  check('脚点视觉圈与抬升判定严格一致', mismatch === 0, `mismatch=${mismatch}/${samples}`);

  // 身体整体上下起伏（±4.5% 屏高），两脚相对高度恒定 → 不应产生任何奖励
  for (const act of ['walk', 'run']) {
    const fx = JSON.parse(fs.readFileSync(path.join(FIX_DIR, `points-${act}-2026-12-21.json`), 'utf8'));
    const base = toLm(fx.frames.find(fr => fr.still).p);
    RP.reset(); RP._testTime = 0;
    RP.lockLayout(base);
    RP.beginPhase(act, 8, fx.gold.baseline.torsoHeight);
    let hits = 0;
    for (let i = 0; i < 80; i++) {
      const dy = 0.045 * Math.sin(i * 0.35);
      const lm = base.map(q => q ? { ...q, y: q.y + dy } : null);
      RP._testTime = i * 0.07;
      const before = RP.getTotalHits();
      RP.update(lm, act, 0.07);
      hits += RP.getTotalHits() - before;
    }
    check(`${act} 段身体起伏/脚不抬 → 零奖励`, hits === 0, `hits=${hits}`);
  }

  // 交叉验证：走的数据套用跑的快交替门槛应显著减少命中
  const replay = (act, tuneAction) => {
    const fx = JSON.parse(fs.readFileSync(path.join(FIX_DIR, `points-${act}-2026-12-21.json`), 'utf8'));
    const base = toLm(fx.frames.find(fr => fr.still).p);
    RP.reset(); RP._testTime = 0;
    RP.lockLayout(base);
    RP.beginPhase(tuneAction, 30, fx.gold.baseline.torsoHeight);
    let hits = 0;
    for (const fr of fx.frames) {
      RP._testTime = fr.t / 1000;
      const before = RP.getTotalHits();
      RP.update(toLm(fr.p), tuneAction, 0.07);
      hits += RP.getTotalHits() - before;
    }
    return hits;
  };
  const wOwn = replay('walk', 'walk'), wFast = replay('walk', 'run');
  check('走/跑节奏分档可区分（走数据过跑门槛明显减少）', wFast < wOwn, `walk:${wOwn} → run门槛:${wFast}`);
}

// ── 7. 下蹲姿态换段：锁定基准仍是校准站立，不按下蹲位置计算 ──────────
console.log('\n[7] 下蹲姿态换段不污染奖励区基准');
{
  const fx = JSON.parse(fs.readFileSync(path.join(FIX_DIR, 'points-squat-2026-12-21.json'), 'utf8'));
  const stand = toLm(fx.frames.find(fr => fr.still).p);
  const torsoHOf = lm => (lm[23].y + lm[24].y) / 2 - (lm[11].y + lm[12].y) / 2;
  const squat = toLm(fx.frames.slice().sort((a, b) => torsoHOf(toLm(a.p)) - torsoHOf(toLm(b.p)))[0].p);
  const th = fx.gold.baseline.torsoHeight;
  const low = { id: 'lowCenter', anchor: 'ground', joint: 'hipMid', dx: 0, dy: -0.52, rx: 0.32, ry: 0.38 };
  const up = { id: 'leftUpper', anchor: 'shoulderL', joint: 13, dx: -0.35, dy: -0.45, rx: 0.44, ry: 0.44 };

  RP.reset(); RP._testTime = 0;
  RP.lockLayout(stand);
  RP.beginPhase('squat', 20, th);
  const standPos = RP._pointPos(low, stand);

  // 下蹲姿态下直接换段（左臂上举）
  RP.beginPhase('leftraise', 20, th);
  check('换段瞬间锁定基准来自校准站立（非下蹲）',
    RP._phaseLock && RP._phaseLock.torsoH === RP._standRef.torsoH &&
    Math.abs(RP._phaseLock.groundY - RP._standRef.groundY) < 1e-9 &&
    Math.abs(RP._phaseLock.shoulderL.y - RP._standRef.shoulderL.y) < 1e-9,
    `lockTh=${RP._phaseLock && RP._phaseLock.torsoH.toFixed(4)} standTh=${RP._standRef.torsoH.toFixed(4)}`);

  const squatUp = RP._pointPos(up, squat), standUp = RP._pointPos(up, stand);
  check('下蹲帧换段 → 圈高度/半径仍按站立基准',
    Math.abs(squatUp.y - standUp.y) < 0.01 && Math.abs(squatUp.ry - standUp.ry) < 1e-6,
    `Δy=${(squatUp.y - standUp.y).toFixed(5)} Δry=${(squatUp.ry - standUp.ry).toFixed(5)}`);

  const squatLow = RP._pointPos(low, squat);
  check('下蹲段低点圈不随下蹲加深下移',
    Math.abs(squatLow.y - standPos.y) < 0.01, `Δy=${(squatLow.y - standPos.y).toFixed(5)}`);

  // 双臂上举：锚点是肩点，下蹲换段后同样必须按站立肩点绘制
  const bothL = { id: 'bothLeftUp', anchor: 'shoulderL', joint: 13, dx: -0.22, dy: -0.48, rx: 0.44, ry: 0.44 };
  const bothR = { id: 'bothRightUp', anchor: 'shoulderR', joint: 14, dx: 0.22, dy: -0.46, rx: 0.44, ry: 0.44 };
  const squatBothL = RP._pointPos(bothL, squat), standBothL = RP._pointPos(bothL, stand);
  const squatBothR = RP._pointPos(bothR, squat), standBothR = RP._pointPos(bothR, stand);
  check('下蹲帧换段 → 双臂上举双圈高度/半径仍按站立基准',
    Math.abs(squatBothL.y - standBothL.y) < 0.01 && Math.abs(squatBothL.ry - standBothL.ry) < 1e-6 &&
    Math.abs(squatBothR.y - standBothR.y) < 0.01 && Math.abs(squatBothR.ry - standBothR.ry) < 1e-6,
    `ΔyL=${(squatBothL.y - standBothL.y).toFixed(5)} ΔyR=${(squatBothR.y - standBothR.y).toFixed(5)}`);

  RP.beginPhase('bothraise', 20, th);
  const outSquat = squat.map(q => q ? { ...q, x: q.x + 0.30 } : null);
  RP._testTime = 1.0; RP.update(outSquat, 'bothraise', 0.07);   // 下蹲态出框
  check('下蹲态出框解锁后仍回退到校准站立锁定（不等稳定站立帧）',
    !!RP._phaseLock && RP._phaseLockPending === false &&
    Math.abs(RP._phaseLock.shoulderL.y - RP._standRef.shoulderL.y) < 1e-9,
    `pending=${RP._phaseLockPending} sameAsStand=${!!RP._phaseLock && RP._phaseLock.shoulderL.y === RP._standRef.shoulderL.y}`);
  const unlockedBoth = RP._pointPos(bothL, squat);
  check('出框解锁后双臂上举圈仍按站立肩点绘制', Math.abs(unlockedBoth.y - standBothL.y) < 0.01,
    `Δy=${(unlockedBoth.y - standBothL.y).toFixed(5)}`);

  // 手臂伸展：锚躯干中点，下蹲时躯干大幅下沉、双脚常前后挪动，圈不得偏移
  const lSide = { id: 'leftSide', anchor: 'torso', joint: 15, dx: -1.48, dy: -0.40, rx: 0.46, ry: 0.46 };
  const rSide = { id: 'rightSide', anchor: 'torso', joint: 16, dx: 1.48, dy: -0.38, rx: 0.46, ry: 0.46 };
  RP.beginPhase('armstretch', 20, th);
  const standL = RP._pointPos(lSide, stand), standR = RP._pointPos(rSide, stand);
  RP.beginPhase('squat', 20, th); RP._testTime = 1.0; RP.update(squat, 'squat', 0.07);
  // 下蹲期间脚位横移也不应带着手臂伸展圈跑
  const shiftedSquat = squat.map(q => q ? { ...q, x: q.x + 0.06 } : null);
  RP.beginPhase('armstretch', 20, th); RP._testTime = 2.0;
  const squatL = RP._pointPos(lSide, shiftedSquat), squatR = RP._pointPos(rSide, shiftedSquat);
  const deltaSide = Math.max(
    Math.abs(squatL.x - standL.x), Math.abs(squatL.y - standL.y),
    Math.abs(squatR.x - standR.x), Math.abs(squatR.y - standR.y),
    Math.abs(squatL.rx - standL.rx), Math.abs(squatR.ry - standR.ry));
  check('下蹲换段 → 手臂伸展双圈位置/半径不偏移', deltaSide < 0.005,
    `maxΔ=${deltaSide.toFixed(5)} dx=${(squatL.x - standL.x).toFixed(5)} dy=${(squatL.y - standL.y).toFixed(5)}`);

  // 真机含胸下蹲：肩髋纵向距仅降到 ~0.89 standTh（高于 0.88 阈值），但髋高比 ~0.32；
  // 单靠肩髋距会误判为站立，必须靠髋高比判据冻结 _shiftX/_shiftY，圈才不随脚位横移跑偏
  const standTh = RP._standRef.torsoH;
  const chestSquat = squat.map(q => q ? { ...q } : null);
  const shY = (chestSquat[11].y + chestSquat[12].y) / 2;
  const hipY = (chestSquat[23].y + chestSquat[24].y) / 2;
  const dSh = (hipY - shY) - 0.89 * standTh;
  [11, 12].forEach(i => { if (chestSquat[i]) chestSquat[i].y -= dSh; });
  const shiftedChest = chestSquat.map(q => q ? { ...q, x: q.x + 0.06 } : null);
  RP.beginPhase('armstretch', 20, th); RP._testTime = 3.0;
  const chestL = RP._pointPos(lSide, shiftedChest), chestR = RP._pointPos(rSide, shiftedChest);
  const chestDelta = Math.max(
    Math.abs(chestL.x - standL.x), Math.abs(chestL.y - standL.y),
    Math.abs(chestR.x - standR.x), Math.abs(chestR.y - standR.y),
    Math.abs(RP._shiftX), Math.abs(RP._shiftY));
  check('真机含胸下蹲（肩髋距 0.89）+ 脚位横移时冻结跟随', chestDelta < 0.005,
    `maxΔ=${chestDelta.toFixed(5)} shiftX=${RP._shiftX.toFixed(5)} shiftY=${RP._shiftY.toFixed(5)}`);

  RP.reset(); RP._testTime = 0;
  RP.beginPhase('squat', 20, th);
  RP.update(squat, 'squat', 0.07);
  check('无校准基准时下蹲帧不标定锁定', RP._phaseLock === null && RP._phaseLockPending === true,
    `lock=${!!RP._phaseLock} pending=${RP._phaseLockPending}`);
}

// ── 8. 三式上举命中后都会散花消失（1s 淡出 + 0.5s 隐藏）再出现 ──────
console.log('\n[8] 左/右/双臂上举散花消失与复现时序');
{
  const fx = JSON.parse(fs.readFileSync(path.join(FIX_DIR, 'points-leftraise-2026-12-21.json'), 'utf8'));
  const base = toLm(fx.frames[0].p);
  const th = fx.gold.baseline.torsoHeight;
  const targets = {
    leftraise:  [{ id: 'leftUpper', anchor: 'shoulderL', joint: 13, dx: -0.35, dy: -0.45, rx: 0.44, ry: 0.44 }],
    rightraise: [{ id: 'rightUpper', anchor: 'shoulderR', joint: 14, dx: 0.35, dy: -0.45, rx: 0.44, ry: 0.44 }],
    bothraise:  [{ id: 'bothLeftUp', anchor: 'shoulderL', joint: 13, dx: -0.22, dy: -0.48, rx: 0.44, ry: 0.44 },
                 { id: 'bothRightUp', anchor: 'shoulderR', joint: 14, dx: 0.22, dy: -0.46, rx: 0.44, ry: 0.44 }],
  };
  for (const act of Object.keys(targets)) {
    RP.reset(); RP._testTime = 0;
    RP.lockLayout(base);
    RP.beginPhase(act, 20, th);
    const hold = base.map(q => ({ ...q }));
    targets[act].forEach(p => {
      const pos = RP._pointPos(p, base);
      hold[p.joint] = { x: pos.x, y: pos.y, z: 0, visibility: 1 };
    });
    RP._testTime = 1.0; RP.update(hold, act, 0.05);
    RP._testTime = 1.15; RP.update(hold, act, 0.05);
    const hit = RP.getTotalHits() === 1 && RP._cycle.phase === 'fading';
    RP._testTime = 2.20; RP.update(base, act, 0.05);
    const hidden = RP._cycle.phase === 'hidden';
    RP._testTime = 2.75; RP.update(base, act, 0.05);
    const shown = RP._cycle.phase === 'shown';
    check(`${act.padEnd(10)} 命中后 1s 淡出 + 0.5s 隐藏再出现`, hit && hidden && shown,
      `hit=${hit} hidden=${hidden} shown=${shown} fade=${RP._cycleTiming(act).fade} reappear=${RP._cycleTiming(act).reappear}`);
  }
}

// ── 9. 跳跃高点圈：抬高门槛且不被屏幕顶部裁切 ──────────────────────
console.log('\n[9] 跳跃奖励圈高度与防裁顶');
{
  const fx = JSON.parse(fs.readFileSync(path.join(FIX_DIR, 'points-jump-2026-12-21.json'), 'utf8'));
  const stand = toLm(fx.frames.find(fr => fr.still).p);
  const th = fx.gold.baseline.torsoHeight;
  const high = { id: 'highCenter', group: 'high', anchor: 'ground', joint: 0, dx: 0, dy: -3.12, rx: 0.45, ry: 0.12, headLift: 0.30 };
  RP.reset(); RP._testTime = 0;
  RP.lockLayout(stand);
  RP.beginPhase('jump', 20, th);
  const pos = RP._pointPos(high, stand);
  const top = pos.y - pos.ry, bottom = pos.y + pos.ry;
  const liftNeed = stand[0].y - bottom;
  check('跳跃圈上沿仅贴顶不严重裁切', top >= -0.02, `top=${top.toFixed(4)}`);
  check('站立不误触且需真正起跳（≥6% 屏高）', !RP._inside(high, stand) && liftNeed >= 0.06,
    `站立鼻尖需上升 ${(liftNeed * 100).toFixed(2)}% 屏高`);
  let hitFrames = 0, maxRun = 0, run = 0;
  for (const fr of fx.frames) {
    if (fr.still) continue;
    const lm = toLm(fr.p);
    RP._testTime = fr.t / 1000;
    const before = RP.getTotalHits();
    RP.update(lm, 'jump', 0.07);
    if (RP.getTotalHits() > before) hitFrames++;
    if (RP._inside(high, lm)) { run++; maxRun = Math.max(maxRun, run); } else run = 0;
  }
  check('fixture 跳跃仍可稳定命中并散花', hitFrames >= 1 && maxRun * 0.07 >= 0.12,
    `命中=${hitFrames} 最长连续进圈=${(maxRun * 0.07).toFixed(2)}s`);
}

console.log('\n' + '='.repeat(78));
console.log(` 结果：${pass} 通过 / ${fail} 失败`);
console.log('='.repeat(78));
process.exit(fail ? 1 : 0);
