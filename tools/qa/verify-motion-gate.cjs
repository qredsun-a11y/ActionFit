/**
 * verify-motion-gate.cjs —— 运动门控自适应滤波离线验收（零浏览器、零真人）
 *
 * 1) 从 js/avatar-glb.js 源码解析门控与原平滑参数 + 核对 index.html 版本戳，
 *    防止「产品代码」与「离线仿真」漂移。
 * 2) 逐行复刻产品 ⓪.0 门控（连续 2 帧确认、快降不拖尾、dt 自适应 α）与 ⓪/②/③ 滤波链，
 *    重放 tools/qa/fixtures/points-*.json 8 组真机骨架：
 *      - 真静止段门控触发必须为 0（站立不产生随机动作）
 *      - 静止段手臂/根 Y 抖动不劣化
 *      - 动作段滞后下降、幅度达成率不劣化
 *
 * 用法：node tools/qa/verify-motion-gate.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'js', 'avatar-glb.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const FIX_DIR = path.join(__dirname, 'fixtures');

const num = (key, src = SRC) => {
  const m = src.match(new RegExp('\\b' + key + '\\s*:\\s*(-?[0-9.]+)'));
  if (!m) throw new Error('源码未找到参数 ' + key);
  return parseFloat(m[1]);
};
const bool = (key) => {
  const m = SRC.match(new RegExp('\\b' + key + '\\s*:\\s*(true|false)'));
  if (!m) throw new Error('源码未找到开关 ' + key);
  return m[1] === 'true';
};

// ① 参数一致性与版本戳
const P = {
  GATE: bool('MOTION_GATE'), CONFIRM: num('MOTION_CONFIRM'),
  LO: num('MOTION_LO'), HI: num('MOTION_HI'), UP: num('MOTION_GATE_UP'), DOWN: num('MOTION_GATE_DOWN'),
  ARM_LM_TAU: num('ARM_LM_TAU'), LM_TAU: num('LM_TAU'),
  ARM_BONE_TAU: num('ARM_BONE_TAU'), BONE_TAU: num('BONE_TAU'), ROOT_TAU: num('ROOT_TAU'),
  ARM_DIR_DEADZONE_FAST: num('ARM_DIR_DEADZONE_FAST'), DIR_DEADZONE_FAST: num('DIR_DEADZONE_FAST'),
  ROOT_DEADZONE_FAST: num('ROOT_DEADZONE_FAST'), ROOT_Y_DEADZONE_FAST: num('ROOT_Y_DEADZONE_FAST'),
  ARM_LM_SMOOTH: num('ARM_LM_SMOOTH'), LM_SMOOTH: num('LM_SMOOTH'),
  ARM_BONE_SMOOTH: num('ARM_BONE_SMOOTH'), BONE_SMOOTH: num('BONE_SMOOTH'), ROOT_SMOOTH: num('ROOT_SMOOTH'),
  ARM_DIR_DEADZONE_DEG: num('ARM_DIR_DEADZONE_DEG'), DIR_DEADZONE_DEG: num('DIR_DEADZONE_DEG'),
  ROOT_DEADZONE: num('ROOT_DEADZONE'), ROOT_Y_DEADZONE: num('ROOT_Y_DEADZONE'),
  ROOT_GAIN: num('ROOT_GAIN'), ROOT_Y_GAIN: num('ROOT_Y_GAIN'),
  ROOT_MAX: num('ROOT_MAX'), ROOT_Y_MAX: num('ROOT_Y_MAX'),
};
const VER = '20261224j';
const checks = [];
const check = (name, ok, detail = '') => { checks.push({ name, ok, detail }); };
check('MOTION_GATE 开启', P.GATE === true);
check('门控确认帧数=2', P.CONFIRM === 2, `实际 ${P.CONFIRM}`);
check('门控快降不拖尾', P.DOWN === 1, `实际 ${P.DOWN}`);
check('源码含 _dtAlpha 自适应系数', /_dtAlpha\(dt,\s*tau,\s*stillAlpha\)/.test(SRC));
check('索引版本戳升级', HTML.includes('js/avatar-glb.js?v=' + VER), '期望 ' + VER);
check('根增益/限幅未改（保脚点对位）',
  P.ROOT_GAIN === 0.10 && P.ROOT_MAX === 0.12 && P.ROOT_Y_GAIN === 0.85 && P.ROOT_Y_MAX === 0.35);

// ② 滤波链（与 avatar-glb.js 逐行同源）
const MAP = { SCALE: 3.0, ANCHOR_Y: 0.95, DEPTH: 0.35 };
const L = { LS: 11, RS: 12, LE: 13, RE: 14, LW: 15, RW: 16, LH: 23, RH: 24, LK: 25, RK: 26, LA: 27, RA: 28 };
const GATE_KEYS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const norm = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const angleDeg = (a, b) => Math.acos(clamp(dot(a, b), -1, 1)) * 180 / Math.PI;
const slerpVec = (a, b, t) => norm([
  a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t,
]);
const toPoints = lm => lm.map(q => q ? [(q.x - 0.5) * MAP.SCALE, (MAP.ANCHOR_Y - q.y) * MAP.SCALE, -(q.z || 0) * MAP.SCALE * MAP.DEPTH] : null);
const mid = (Pts, a, b) => [(Pts[a][0] + Pts[b][0]) / 2, (Pts[a][1] + Pts[b][1]) / 2, (Pts[a][2] + Pts[b][2]) / 2];
const dirOf = (Pts, a, b) => norm(sub(Array.isArray(a) ? a : Pts[a], Array.isArray(b) ? b : Pts[b]));
const dtAlpha = (gate, dt, tau, still) => gate ? still + (1 - Math.exp(-dt / tau) - still) * gate : still;

function replay(fix, gateOn) {
  const frames = fix.frames, t0 = frames[0].t;
  const lmOf = f => f.p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] }));
  const refP = toPoints(lmOf(frames[0])), refHip = mid(refP, L.LH, L.RH);
  const refDirs = {
    lArm: dirOf(refP, L.RS, L.RE), rArm: dirOf(refP, L.LS, L.LE),
    lFore: dirOf(refP, L.RE, L.RW), rFore: dirOf(refP, L.LE, L.LW),
    lThigh: dirOf(refP, L.RH, L.RK), rThigh: dirOf(refP, L.LH, L.LK),
  };
  const mkDir = isArm => {
    let prev = null, out = null;
    const dzS = isArm ? P.ARM_DIR_DEADZONE_DEG : P.DIR_DEADZONE_DEG;
    const dzF = isArm ? P.ARM_DIR_DEADZONE_FAST : P.DIR_DEADZONE_FAST;
    return (target, dt, gate) => {
      if (!prev) { prev = target; out = target; return out; }
      if (angleDeg(target, prev) >= dzS + (dzF - dzS) * gate) prev = target;
      out = slerpVec(out, prev, dtAlpha(gate, dt, isArm ? P.ARM_BONE_TAU : P.BONE_TAU,
                                       isArm ? P.ARM_BONE_SMOOTH : P.BONE_SMOOTH));
      return out;
    };
  };
  const tr = { lArm: mkDir(true), rArm: mkDir(true), lFore: mkDir(true), rFore: mkDir(true),
               lThigh: mkDir(false), rThigh: mkDir(false) };
  let rootX = 0, rootY = 0, smooth = null, lastRaw = null, hot = 0, gate = 0;
  const out = [];
  for (let i = 0; i < frames.length; i++) {
    const dt = i ? clamp((frames[i].t - frames[i - 1].t) / 1000, 0.01, 0.25) : 1 / 14;
    const raw = lmOf(frames[i]);
    // ⓪.0 门控（复刻产品：连续 2 帧确认 + 快降）
    let motion = 0;
    if (gateOn) {
      if (lastRaw) {
        let sum = 0;
        for (const k of GATE_KEYS) sum += Math.hypot(raw[k].x - lastRaw[k].x, raw[k].y - lastRaw[k].y);
        motion = sum / GATE_KEYS.length;
      }
      lastRaw = raw;
      const rawGate = clamp((motion - P.LO) / (P.HI - P.LO), 0, 1);
      hot = rawGate > 0.2 ? hot + 1 : 0;
      const target = hot >= P.CONFIRM ? rawGate : 0;
      gate += (target - gate) * (target > gate ? P.UP : P.DOWN);
    }
    // ⓪ 输入 EMA
    if (!smooth) smooth = raw.map(q => ({ ...q }));
    else for (let j = 0; j < raw.length; j++) {
      const a = dtAlpha(gate, dt, (j >= 11 && j <= 16) ? P.ARM_LM_TAU : P.LM_TAU,
                                 (j >= 11 && j <= 16) ? P.ARM_LM_SMOOTH : P.LM_SMOOTH);
      for (const k of ['x', 'y', 'z']) smooth[j][k] += (raw[j][k] - smooth[j][k]) * a;
    }
    const Praw = toPoints(raw), Psm = toPoints(smooth);
    const hipRaw = mid(Praw, L.LH, L.RH), hipSm = mid(Psm, L.LH, L.RH);
    // ② 根
    let dx = hipSm[0] - refHip[0], dy = hipSm[1] - refHip[1];
    if (Math.abs(dx) < P.ROOT_DEADZONE + (P.ROOT_DEADZONE_FAST - P.ROOT_DEADZONE) * gate) dx = 0;
    if (Math.abs(dy) < P.ROOT_Y_DEADZONE + (P.ROOT_Y_DEADZONE_FAST - P.ROOT_Y_DEADZONE) * gate) dy = 0;
    dx = clamp(dx * MAP.SCALE * P.ROOT_GAIN, -P.ROOT_MAX, P.ROOT_MAX);
    dy = clamp(dy * P.ROOT_Y_GAIN, -P.ROOT_Y_MAX, P.ROOT_Y_MAX);
    const ra = dtAlpha(gate, dt, P.ROOT_TAU, P.ROOT_SMOOTH);
    rootX += (dx - rootX) * ra; rootY += (dy - rootY) * ra;
    // ③ 骨骼方向
    const human = {
      arm: Math.max(angleDeg(dirOf(Praw, L.RS, L.RE), refDirs.lArm),
                    angleDeg(dirOf(Praw, L.LS, L.LE), refDirs.rArm),
                    angleDeg(dirOf(Praw, L.RE, L.RW), refDirs.lFore),
                    angleDeg(dirOf(Praw, L.LE, L.LW), refDirs.rFore)),
      leg: Math.max(angleDeg(dirOf(Praw, L.RH, L.RK), refDirs.lThigh),
                    angleDeg(dirOf(Praw, L.LH, L.LK), refDirs.rThigh)),
      rootY: hipRaw[1] - refHip[1],
    };
    const model = {
      arm: Math.max(angleDeg(tr.lArm(dirOf(Psm, L.RS, L.RE), dt, gate), refDirs.lArm),
                    angleDeg(tr.rArm(dirOf(Psm, L.LS, L.LE), dt, gate), refDirs.rArm),
                    angleDeg(tr.lFore(dirOf(Psm, L.RE, L.RW), dt, gate), refDirs.lFore),
                    angleDeg(tr.rFore(dirOf(Psm, L.LE, L.LW), dt, gate), refDirs.rFore)),
      leg: Math.max(angleDeg(tr.lThigh(dirOf(Psm, L.RH, L.RK), dt, gate), refDirs.lThigh),
                    angleDeg(tr.rThigh(dirOf(Psm, L.LH, L.LK), dt, gate), refDirs.rThigh)),
      rootY: rootY,
    };
    out.push({ t: frames[i].t - t0, dt, still: frames[i].still, motion, gate, human, model });
  }
  return out;
}
const med = a => { const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pp = a => Math.max(...a) - Math.min(...a);
function metrics(seq, key, from, to) {
  const w = seq.filter(r => r.t >= from && r.t <= to);
  const h = w.map(r => r.human[key]), m = w.map(r => r.model[key]);
  const peakH = Math.max(...h.map(Math.abs)), peakM = Math.max(...m.map(Math.abs));
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
  const hc = h.map(v => v - mean(h)), mc = m.map(v => v - mean(m));
  let lag = 0, best = -Infinity;
  for (let L2 = -2; L2 <= 40; L2++) {
    let s = 0, n = 0;
    for (let i = 0; i < hc.length; i++) {
      const j = i + L2; if (j < 0 || j >= mc.length) continue;
      s += hc[i] * mc[j]; n++;
    }
    if (n > 10 && s / n > best) { best = s / n; lag = L2; }
  }
  return { ratio: peakH > 1e-6 ? peakM / peakH : 1, lagMs: lag * (w.reduce((s, r) => s + r.dt, 0) / w.length) * 1000 };
}

const files = fs.readdirSync(FIX_DIR).filter(f => /^points-.*\.json$/.test(f)).sort();
const summary = [];
for (const f of files) {
  const fix = JSON.parse(fs.readFileSync(path.join(FIX_DIR, f), 'utf8'));
  const name = fix.action || fix.gold.action;
  const base = replay(fix, false), gated = replay(fix, true);
  const from = fix.gold.actionFromMs, to = fix.gold.actionToMs;
  const rec = { name };
  for (const k of ['arm', 'leg', 'rootY']) { rec[k] = { base: metrics(base, k, from, to), gated: metrics(gated, k, from, to) }; }
  // 静止口径：still=true 且在动作起点前；其中 motion < MOTION_LO 才是「噪声区真静止」，
  // motion ≥ MOTION_LO 的 still 帧是真人提前抬手/预备（门控放行属预期跟随）。
  const stillIdx = gated.map((r, i) => ({ r, i })).filter(x => x.r.still && x.r.t < from);
  const quiet = stillIdx.filter(x => x.r.motion < P.LO);
  rec.stillTrig = quiet.filter(x => x.r.gate > 0.2).length;
  rec.stillN = quiet.length;
  rec.preMoveN = stillIdx.length - quiet.length;
  // 开门合法性：任何 gate>0.2 的帧必须伴随真实运动（motion ≥ MOTION_LO）；
  // 快降产生的「运动段收尾单帧」不是误触，仅作信息统计。
  const hotFlags = gated.map(r => r.gate > 0.2);
  rec.badOpen = gated.filter(r => r.gate > 0.2 && r.motion < P.LO).length;
  rec.isolated = hotFlags.filter((v, i) => v && !hotFlags[i - 1] && !hotFlags[i + 1]).length;
  const quietSet = new Set(quiet.map(x => x.i));
  rec.stillArmPP = { base: pp(base.filter((r, i) => quietSet.has(i)).map(r => r.model.arm)),
                     gated: pp(gated.filter((r, i) => quietSet.has(i)).map(r => r.model.arm)) };
  rec.stillRootPP = { base: pp(base.filter((r, i) => quietSet.has(i)).map(r => r.model.rootY)),
                      gated: pp(gated.filter((r, i) => quietSet.has(i)).map(r => r.model.rootY)) };
  summary.push(rec);
}

console.log('=== 运动门控离线验收（8 组真机 fixture，零真人）===');
console.log('动作'.padEnd(13) + '手臂幅度/滞后(原→门控)        腿滞后(原→门控)   根Y幅度/滞后(原→门控)     噪声区误触发(预备帧)');
for (const r of summary) {
  const f2 = x => (x * 100).toFixed(0) + '%';
  const s2 = x => (x / 1000).toFixed(2) + 's';
  console.log(r.name.padEnd(13) +
    `${f2(r.arm.base.ratio)}→${f2(r.arm.gated.ratio)} ${s2(r.arm.base.lagMs)}→${s2(r.arm.gated.lagMs)}`.padEnd(32) +
    `${s2(r.leg.base.lagMs)}→${s2(r.leg.gated.lagMs)}`.padEnd(19) +
    `${f2(r.rootY.base.ratio)}→${f2(r.rootY.gated.ratio)} ${s2(r.rootY.base.lagMs)}→${s2(r.rootY.gated.lagMs)}`.padEnd(28) +
    `${r.stillTrig}/${r.stillN} (${r.preMoveN})`);
}

// ③ 断言
const totalTrig = summary.reduce((s, r) => s + r.stillTrig, 0);
const totalStill = summary.reduce((s, r) => s + r.stillN, 0);
check('噪声区真静止门控零误触发', totalTrig === 0, `${totalTrig}/${totalStill} 帧`);
const totalBad = summary.reduce((s, r) => s + r.badOpen, 0);
const totalIso = summary.reduce((s, r) => s + r.isolated, 0);
check('所有开门帧均伴随真实运动（非噪声误开）', totalBad === 0,
  `${totalBad} 帧；快降收尾单帧 ${totalIso} 帧（属运动段边界）`);
const worstArmPP = Math.max(...summary.map(r => r.stillArmPP.gated - r.stillArmPP.base));
check('噪声区静止手臂抖动与现状一致(≤+0.1°)', worstArmPP <= 0.1, '最大增量 ' + worstArmPP.toFixed(3) + '°');
const worstRootPP = Math.max(...summary.map(r => r.stillRootPP.gated));
check('静止根Y抖动 ≤0.005m', worstRootPP <= 0.005, '最大 ' + worstRootPP.toFixed(4) + 'm');
const medArmLagBase = med(summary.map(r => r.arm.base.lagMs)), medArmLagGated = med(summary.map(r => r.arm.gated.lagMs));
check('手臂滞后中位显著下降', medArmLagGated < medArmLagBase - 100,
  `${(medArmLagBase / 1000).toFixed(2)}s → ${(medArmLagGated / 1000).toFixed(2)}s`);
const medLegLagBase = med(summary.map(r => r.leg.base.lagMs)), medLegLagGated = med(summary.map(r => r.leg.gated.lagMs));
check('腿部滞后中位下降', medLegLagGated < medLegLagBase,
  `${(medLegLagBase / 1000).toFixed(2)}s → ${(medLegLagGated / 1000).toFixed(2)}s`);
const medRootLagBase = med(summary.map(r => r.rootY.base.lagMs)), medRootLagGated = med(summary.map(r => r.rootY.gated.lagMs));
check('根Y滞后中位下降', medRootLagGated < medRootLagBase,
  `${(medRootLagBase / 1000).toFixed(2)}s → ${(medRootLagGated / 1000).toFixed(2)}s`);
const medArmRatioBase = med(summary.map(r => r.arm.base.ratio)), medArmRatioGated = med(summary.map(r => r.arm.gated.ratio));
check('手臂动作幅度不劣化', medArmRatioGated >= medArmRatioBase - 0.02,
  `${(medArmRatioBase * 100).toFixed(0)}% → ${(medArmRatioGated * 100).toFixed(0)}%`);
const medRootRatioBase = med(summary.map(r => r.rootY.base.ratio)), medRootRatioGated = med(summary.map(r => r.rootY.gated.ratio));
check('根Y动作幅度提升', medRootRatioGated > medRootRatioBase,
  `${(medRootRatioBase * 100).toFixed(0)}% → ${(medRootRatioGated * 100).toFixed(0)}%`);

console.log('\n--- 断言 ---');
let fail = 0;
for (const c of checks) {
  console.log((c.ok ? '  ✓ ' : '  ✗ ') + c.name + (c.detail ? '  (' + c.detail + ')' : ''));
  if (!c.ok) fail++;
}
console.log(`\n结果：${checks.length - fail}/${checks.length} 通过`);
process.exit(fail ? 1 : 0);
