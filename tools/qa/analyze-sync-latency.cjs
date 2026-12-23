/**
 * analyze-sync-latency.cjs —— 离线量化「模型动作幅度小 + 同步延迟」的根因
 *
 * 零浏览器、零真人：直接重放 tools/qa/fixtures/points-*.json（真机 33 点骨架时间序列），
 * 逐层复制 js/avatar-glb.js 的真实参数与算法：
 *   ① 输入 EMA：_lmSmooth（ARM_LM_SMOOTH=0.20 / LM_SMOOTH=0.35）
 *   ② 根跟随：死区(0.04/0.08) → 增益(×3×0.10 / ×0.85) → 限幅(0.12/0.35) → EMA(ROOT_SMOOTH=0.08)
 *   ③ 骨骼方向：死区(ARM_DIR_DEADZONE_DEG=3.5 / DIR_DEADZONE_DEG=2.0) → slerp(0.22/0.35)
 * 对比「原料真人骨架」与「产品滤波后模型目标」，输出：
 *   - 峰值幅度达成率（模型动作幅度 / 真人动作幅度）
 *   - 互相关滞后 + 首次达到 50%/90% 峰值的时间差
 *   - 分层消融（关死区 / dt 自适应短时间常数 / 两者组合）的改善量
 *
 * 用法：node tools/qa/analyze-sync-latency.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');

const FIX_DIR = path.join(__dirname, 'fixtures');
const MAP = { SCALE: 3.0, ANCHOR_Y: 0.95, DEPTH: 0.35 };
const L = { LS: 11, RS: 12, LE: 13, RE: 14, LW: 15, RW: 16, LH: 23, RH: 24, LK: 25, RK: 26, LA: 27, RA: 28 };

// 产品当前参数（js/avatar-glb.js）
const CUR = {
  ARM_LM_SMOOTH: 0.20, LM_SMOOTH: 0.35,
  ARM_DIR_DEADZONE_DEG: 3.5, DIR_DEADZONE_DEG: 2.0,
  ARM_BONE_SMOOTH: 0.22, BONE_SMOOTH: 0.35,
  ROOT_DEADZONE: 0.04, ROOT_Y_DEADZONE: 0.08,
  ROOT_GAIN: 0.10, ROOT_Y_GAIN: 0.85,
  ROOT_MAX: 0.12, ROOT_Y_MAX: 0.35,
  ROOT_SMOOTH: 0.08,
};
// 候选优化：以「时间常数 τ（秒）」定义，α = 1 - exp(-dt/τ)，与帧率无关
const OPT = {
  adaptive: true,
  ARM_LM_TAU: 0.05, LM_TAU: 0.07,
  ARM_BONE_TAU: 0.05, BONE_TAU: 0.07,
  ROOT_TAU: 0.10,
  ARM_DIR_DEADZONE_DEG: 1.0, DIR_DEADZONE_DEG: 0.8,
  ROOT_DEADZONE: 0.02, ROOT_Y_DEADZONE: 0.04,
};

/** 运动门控：0=静止(沿用原强平滑/死区)，1=大动作(短τ/小死区) */
let gateLevel = 0;
const alphaOf = (p, tau, smooth, dt) => {
  if (p.adaptive && p.motionGate) {
    const aFast = 1 - Math.exp(-dt / tau);
    return smooth + (aFast - smooth) * gateLevel;
  }
  return p.adaptive ? 1 - Math.exp(-dt / tau) : smooth;
};
const deadzoneOf = (p, dzStill, dzFast) => {
  if (!p.motionGate) return dzStill;
  return dzStill + (dzFast - dzStill) * gateLevel;
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const norm = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const angleDeg = (a, b) => Math.acos(clamp(dot(a, b), -1, 1)) * 180 / Math.PI;
const slerpVec = (a, b, t) => norm([
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]);

/** 完全照抄 avatar-glb.js:_toPoints 的坐标映射 */
function toPoints(lm) {
  const P = {};
  for (let i = 0; i < lm.length; i++) {
    const q = lm[i];
    if (!q) continue;
    P[i] = [
      (q.x - 0.5) * MAP.SCALE,
      (MAP.ANCHOR_Y - q.y) * MAP.SCALE,
      -(q.z || 0) * MAP.SCALE * MAP.DEPTH,
    ];
  }
  return P;
}
const mid = (P, a, b) => [(P[a][0] + P[b][0]) / 2, (P[a][1] + P[b][1]) / 2, (P[a][2] + P[b][2]) / 2];
const dirOf = (P, a, b) => norm(sub(Array.isArray(a) ? a : P[a], Array.isArray(b) ? b : P[b]));

/** 追踪一根骨骼单位方向：死区 + slerp（对应 _boneDir + _boneSmoothQ） */
function makeDirTracker(p, isArm) {
  let prev = null, out = null;
  const dzStill = isArm ? p.ARM_DIR_DEADZONE_DEG : p.DIR_DEADZONE_DEG;
  const dzFast = isArm ? OPT.ARM_DIR_DEADZONE_DEG : OPT.DIR_DEADZONE_DEG;
  const tau = isArm ? p.ARM_BONE_TAU : p.BONE_TAU;
  const sm = isArm ? p.ARM_BONE_SMOOTH : p.BONE_SMOOTH;
  return (target, dt) => {
    if (!prev) { prev = target; out = target; return out; }
    if (angleDeg(target, prev) >= deadzoneOf(p, dzStill, dzFast)) prev = target;   // 小于死区：沿用上一帧目标方向
    out = slerpVec(out, prev, alphaOf(p, tau, sm, dt));
    return out;
  };
}

/** 追踪根节点 x/y（对应 _rootSmooth + 死区/增益/限幅） */
function makeRootTracker(p, refHip) {
  let cur = [0, 0];
  return (hip, dt) => {
    let dx = hip[0] - refHip[0], dy = hip[1] - refHip[1];
    if (Math.abs(dx) < deadzoneOf(p, p.ROOT_DEADZONE, OPT.ROOT_DEADZONE)) dx = 0;
    if (Math.abs(dy) < deadzoneOf(p, p.ROOT_Y_DEADZONE, OPT.ROOT_Y_DEADZONE)) dy = 0;
    dx = clamp(dx * MAP.SCALE * p.ROOT_GAIN, -p.ROOT_MAX, p.ROOT_MAX);
    dy = clamp(dy * p.ROOT_Y_GAIN, -p.ROOT_Y_MAX, p.ROOT_Y_MAX);
    const a = alphaOf(p, p.ROOT_TAU || 0.10, p.ROOT_SMOOTH, dt);
    cur[0] += (dx - cur[0]) * a;
    cur[1] += (dy - cur[1]) * a;
    return cur;
  };
}

/** 重放一条 fixture，返回逐帧的真人信号与模型信号 */
function replay(fix, p, opt) {
  const frames = fix.frames;
  const t0 = frames[0].t;
  const lmOf = f => f.p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] }));
  // 站立基准：前 8 帧稳定 hip（与 ROOT_CALM_STREAK=8 一致）
  const refP = toPoints(lmOf(frames[0]));
  const refHip = mid(refP, L.LH, L.RH);
  const refDirs = {
    lArm: dirOf(refP, L.RS, L.RE), rArm: dirOf(refP, L.LS, L.LE),
    lFore: dirOf(refP, L.RE, L.RW), rFore: dirOf(refP, L.LE, L.LW),
    spine: dirOf(refP, mid(refP, L.LH, L.RH), mid(refP, L.LS, L.RS)),
    lThigh: dirOf(refP, L.RH, L.RK), rThigh: dirOf(refP, L.LH, L.LK),
  };
  const tr = {
    lArm: makeDirTracker(p, true), rArm: makeDirTracker(p, true),
    lFore: makeDirTracker(p, true), rFore: makeDirTracker(p, true),
    spine: makeDirTracker(p, false),
    lThigh: makeDirTracker(p, false), rThigh: makeDirTracker(p, false),
  };
  const root = makeRootTracker(p, refHip);
  let lmSmooth = null;
  const out = [];
  for (let i = 0; i < frames.length; i++) {
    const dt = i ? Math.max(0.001, (frames[i].t - frames[i - 1].t) / 1000) : 1 / 14;
    const raw = lmOf(frames[i]);
    // 运动强度：12 个肢体关键点逐帧归一化位移均值（静止噪声 ≈0.001~0.003，动作 ≈0.01~0.05）
    let motion = 0;
    if (i) {
      const keys = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
      let s = 0;
      for (const k of keys) s += Math.hypot(raw[k].x - frames[i - 1].p[k][0], raw[k].y - frames[i - 1].p[k][1]);
      motion = s / keys.length;
    }
    gateLevel = p.motionGate ? clamp((motion - 0.003) / 0.010, 0, 1) : 0;
    // ① 入口 EMA（复制 updateFromPose ⓪）
    if (!lmSmooth) lmSmooth = raw.map(q => ({ ...q }));
    else for (let j = 0; j < raw.length; j++) {
      const a = alphaOf(p, (j >= 11 && j <= 16) ? p.ARM_LM_TAU : p.LM_TAU,
                        (j >= 11 && j <= 16) ? p.ARM_LM_SMOOTH : p.LM_SMOOTH, dt);
      for (const k of ['x', 'y', 'z']) lmSmooth[j][k] += (raw[j][k] - lmSmooth[j][k]) * a;
    }
    const Praw = toPoints(raw), Psm = toPoints(lmSmooth);
    const hipRaw = mid(Praw, L.LH, L.RH), hipSm = mid(Psm, L.LH, L.RH);
    const r = root(hipSm, dt);
    const human = {
      arm: Math.max(
        angleDeg(dirOf(Praw, L.RS, L.RE), refDirs.lArm),
        angleDeg(dirOf(Praw, L.LS, L.LE), refDirs.rArm),
        angleDeg(dirOf(Praw, L.RE, L.RW), refDirs.lFore),
        angleDeg(dirOf(Praw, L.LE, L.LW), refDirs.rFore),
      ),
      leg: Math.max(angleDeg(dirOf(Praw, L.RH, L.RK), refDirs.lThigh),
                    angleDeg(dirOf(Praw, L.LH, L.LK), refDirs.rThigh)),
      rootY: hipRaw[1] - refHip[1],
      rootX: hipRaw[0] - refHip[0],
    };
    const model = {
      arm: Math.max(
        angleDeg(tr.lArm(dirOf(Psm, L.RS, L.RE), dt), refDirs.lArm),
        angleDeg(tr.rArm(dirOf(Psm, L.LS, L.LE), dt), refDirs.rArm),
        angleDeg(tr.lFore(dirOf(Psm, L.RE, L.RW), dt), refDirs.lFore),
        angleDeg(tr.rFore(dirOf(Psm, L.LE, L.LW), dt), refDirs.rFore),
      ),
      leg: Math.max(angleDeg(tr.lThigh(dirOf(Psm, L.RH, L.RK), dt), refDirs.lThigh),
                    angleDeg(tr.rThigh(dirOf(Psm, L.LH, L.LK), dt), refDirs.rThigh)),
      rootY: r[1], rootX: r[0],
    };
    out.push({ t: frames[i].t - t0, dt, still: frames[i].still, human, model });
  }
  return out;
}

/** 取动作窗口内的「峰值幅度比 + 滞后」 */
function metrics(seq, key, fromMs, toMs) {
  const win = seq.filter(s => s.t >= fromMs && s.t <= toMs);
  if (!win.length) return null;
  const h = win.map(s => s.human[key]), m = win.map(s => s.model[key]);
  const peakH = Math.max(...h.map(Math.abs)), peakM = Math.max(...m.map(Math.abs));
  const ratio = peakH > 1e-6 ? peakM / peakH : 1;
  // 去均值后互相关求滞后（帧）
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
  const mh = mean(h), mm = mean(m);
  const hc = h.map(v => v - mh), mc = m.map(v => v - mm);
  let bestLag = 0, bestCorr = -Infinity;
  for (let lag = -2; lag <= 40; lag++) {
    let s = 0, n = 0;
    for (let i = 0; i < hc.length; i++) {
      const j = i + lag;
      if (j < 0 || j >= mc.length) continue;
      s += hc[i] * mc[j]; n++;
    }
    const corr = n > 10 ? s / n : -Infinity;
    if (corr > bestCorr) { bestCorr = corr; bestLag = lag; }
  }
  const avgDt = win.reduce((s, r) => s + r.dt, 0) / win.length;
  return { ratio, lagMs: bestLag * avgDt * 1000, peakH, peakM };
}

const SCENARIOS = {
  '门控前基线(固定α)': { ...CUR, adaptive: false },
  '仅关死区': { ...CUR, adaptive: false, ARM_DIR_DEADZONE_DEG: 0, DIR_DEADZONE_DEG: 0, ROOT_DEADZONE: 0, ROOT_Y_DEADZONE: 0 },
  '仅缩短滤波(自适应τ)': { ...CUR, ...OPT },
  '优化组合(τ+小死区)': { ...CUR, ...OPT, adaptive: true },
  '运动门控(方案1·已落地)': { ...CUR, ...OPT, adaptive: true, motionGate: true },
};

/** 静止段抖动：模型输出相对均值的峰峰值（衡量「静止不乱动」） */
function stillJitter(seq) {
  const s = seq.filter(r => r.still);
  if (s.length < 5) return null;
  const pp = a => Math.max(...a) - Math.min(...a);
  return {
    arm: pp(s.map(r => r.model.arm)),
    rootY: pp(s.map(r => r.model.rootY)),
    humanArm: pp(s.map(r => r.human.arm)),
  };
}

const files = fs.readdirSync(FIX_DIR).filter(f => /^points-.*\.json$/.test(f)).sort();
const rows = [];
for (const f of files) {
  const fix = JSON.parse(fs.readFileSync(path.join(FIX_DIR, f), 'utf8'));
  const action = fix.action || fix.gold.action;
  const from = fix.gold.actionFromMs, to = fix.gold.actionToMs;
  const rec = { action, hz: fix.gold.frameHz, by: {} };
  for (const [name, p] of Object.entries(SCENARIOS)) {
    const seq = replay(fix, p, p.adaptive);
    rec.by[name] = {
      arm: metrics(seq, 'arm', from, to),
      rootY: metrics(seq, 'rootY', from, to),
      rootX: metrics(seq, 'rootX', from, to),
      leg: metrics(seq, 'leg', from, to),
      still: stillJitter(seq),
    };
  }
  rows.push(rec);
}

console.log('=== 真机 8 动作骨架离线重放：滤波链对「幅度 / 延迟」的影响 ===');
console.log('采样率：' + rows.map(r => r.hz).join(' / ') + ' Hz（真机实测，每帧 ≈ ' +
            (1000 / (rows.reduce((s, r) => s + r.hz, 0) / rows.length)).toFixed(0) + ' ms）');
console.log('\n【1】门控前基线（固定 α）逐动作幅度达成率（模型峰值 / 真人峰值）与滞后');
console.log('动作'.padEnd(13) + '上臂/前臂幅度  滞后    根Y幅度  滞后    根X幅度  滞后    腿幅度  滞后');
for (const r of rows) {
  const c = r.by['门控前基线(固定α)'];
  const cell = (m, w = 8) => (m ? (m.ratio * 100).toFixed(0).padStart(w) + '% ' + (m.lagMs / 1000).toFixed(2).padStart(5) + 's' : '-');
  console.log(r.action.padEnd(13) + cell(c.arm) + '  ' + cell(c.rootY) + '  ' + cell(c.rootX) + '  ' + cell(c.leg));
}

console.log('\n【2】五方案汇总（8 动作中位数，延迟取互相关滞后中位数）');
const med = a => { const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
for (const name of Object.keys(SCENARIOS)) {
  const line = ['arm', 'rootY', 'rootX', 'leg'].map(k => {
    const ms = rows.map(r => r.by[name][k]).filter(Boolean);
    return `${k}: 幅度${(med(ms.map(x => x.ratio)) * 100).toFixed(0)}% / 滞后${(med(ms.map(x => x.lagMs)) / 1000).toFixed(2)}s`;
  }).join('  |  ');
  console.log(name.padEnd(22) + line);
}

console.log('\n【3】静止段抖动峰峰值（8 动作中位数；越小越稳，括号内为原料真人骨架抖动）');
for (const name of Object.keys(SCENARIOS)) {
  const js = rows.map(r => r.by[name].still).filter(Boolean);
  console.log('  ' + name.padEnd(22) +
    `手臂 ${med(js.map(x => x.arm)).toFixed(2)}°  根Y ${med(js.map(x => x.rootY)).toFixed(3)}m  （真人手臂 ${med(js.map(x => x.humanArm)).toFixed(2)}°）`);
}

console.log('\n【4】理论时间常数（真机 14.3Hz，一阶 EMA τ = -dt / ln(1-α)）');
const dt = 1 / 14.3;
for (const [label, a] of [['ARM_LM_SMOOTH=0.20', CUR.ARM_LM_SMOOTH], ['LM_SMOOTH=0.35', CUR.LM_SMOOTH],
                          ['ARM_BONE_SMOOTH=0.22', CUR.ARM_BONE_SMOOTH], ['BONE_SMOOTH=0.35', CUR.BONE_SMOOTH],
                          ['ROOT_SMOOTH=0.08', CUR.ROOT_SMOOTH]]) {
  console.log('  ' + label.padEnd(24) + `τ = ${(-dt / Math.log(1 - a)).toFixed(2)}s，到 63% 需 ${(-dt / Math.log(1 - a)).toFixed(2)}s，到 90% 需 ${(-dt / Math.log(1 - a) * 2.30).toFixed(2)}s`);
}
