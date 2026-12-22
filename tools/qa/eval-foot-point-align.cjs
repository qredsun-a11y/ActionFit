/**
 * eval-foot-point-align.cjs —— 脚点与【模型脚落点】的对齐评估（零浏览器零真人）
 * ============================================================================
 * 目的：把「模型脚落点是否落在奖励判定椭圆内」做成可搜索的量化指标，
 *   并在不破坏 P5 判定链（走/跑命中、站立不误触、左右不串台、不重叠）的前提下，
 *   给出 leftFoot / rightFoot 的最优 dx/dy。
 *
 * 数据口径（全部来自 2026-12-21 真机采集的 8 组 fixture）：
 *   - 真人基准：frames[].p = 真人镜像 33 点（视频归一化坐标）
 *   - 模型投影：frames[].proj = 采集当时的 GLBAvatar.landmarkScreen()（舞台归一化坐标）
 *     ★ BONE_OF 已于 2026-12-22 交叉：真人左踝(27) 现在驱动模型 RightFoot，
 *       所以「左脚点对应的模型脚」= 旧 proj.RA；「右脚点对应的模型脚」= 旧 proj.LA。
 *   - scale = clamp(torsoH / 0.133, 0.7, 2.8)（与产品 setBodyScale 同源）
 *
 * 判定椭圆（产品 _inside 同源）：
 *   ndx = (modelFoot.x - point.x) / (rx * scale)
 *   ndy = (modelFoot.y - point.y) / (ry * scale)
 *   n   = hypot(ndx, ndy)  ≤ 1  ⇒ 模型脚落点落在判定椭圆内（视觉与判定自洽）
 *
 * 用法：
 *   node tools/qa/eval-foot-point-align.cjs            # 搜索并输出最优参数
 *   node tools/qa/eval-foot-point-align.cjs --print    # 只打印当前参数下的逐站位明细
 */
'use strict';
const fs = require('fs');
const path = require('path');
const core = require('./foot-eval-core.cjs');

const NAMES = ['walk', 'run', 'jump', 'squat', 'leftraise', 'rightraise', 'bothraise', 'armstretch'];
const W = 393, H = 631;                       // 真机舞台尺寸（与 verify-foot-point-geometry 同口径）

// 线上现行参数（与 js/reward-points.js 一致，2026-12-23：右脚点 dx +0.030 → +0.016）
const CUR = {
  leftFoot:  { id: 'leftFoot',  joint: 'LA', dx: -0.050, dy: 0.192, rx: 0.030, ry: 0.055 },
  rightFoot: { id: 'rightFoot', joint: 'RA', dx:  0.016, dy: 0.192, rx: 0.030, ry: 0.055 },
};
// 上一版（2026-12-22 左移贴小腿那版）右脚点，用于前后对比
const PREV = { leftFoot: -0.050, rightFoot: 0.030 };

const median = (a) => {
  const s = a.filter(Number.isFinite).slice().sort((x, y) => x - y);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
};
const medPt = (arr) => arr.length ? { x: median(arr.map(o => o.x)), y: median(arr.map(o => o.y)) } : null;

/** 载入一个站位的会话数据（静止段中位数） */
function session(name) {
  const fx = core.loadFixture(name);
  const cls = core.classify(fx);
  const still = cls.still.length ? cls.still : cls.frames;
  const tb = [], mL = [], mR = [];
  for (const f of still) {
    tb.push(core.realTorsoBase(f.p));
    if (f.proj) { mL.push(f.proj.RA); mR.push(f.proj.LA); }   // 交叉后映射
  }
  return {
    name, fx, cls, scale: core.scaleOf(fx),
    torsoBase: medPt(tb), modelFootL: medPt(mL), modelFootR: medPt(mR),
  };
}

/** 给定 dx/dy，算某一站位下某只脚的 ndx/ndy/n */
function footGeom(s, side, dx, dy, rx, ry) {
  const base = s.torsoBase, mf = side === 'left' ? s.modelFootL : s.modelFootR;
  if (!base || !mf) return null;
  const sc = s.scale;
  const px = base.x + dx * sc, py = base.y + dy * sc;
  const ndx = (mf.x - px) / (rx * sc);
  const ndy = (mf.y - py) / (ry * sc);
  return {
    ndx, ndy, n: Math.hypot(ndx, ndy),
    dxPx: (mf.x - px) * W, dyPx: (mf.y - py) * H,
    point: { x: px, y: py }, modelFoot: mf,
  };
}

/** P5 判定链（产品同源）在一组参数下的表现 */
function p5Metrics(leftDx, rightDx, dy, rx, ry, windowSec) {
  const pts = [
    { id: 'leftFoot', joint: 'LA', anchor: 'torso', dx: leftDx, dy, rx, ry },
    { id: 'rightFoot', joint: 'RA', anchor: 'torso', dx: rightDx, dy, rx, ry },
  ];
  const walk = core.loadFixture('walk'), runFx = core.loadFixture('run');
  const SCALES = [0.8, 1.0, 1.2, 1.4, 1.6225, 1.7421, 1.9, 2.0302, 2.3, 2.6, 2.8];
  const run = (fx, sc) => {
    const cls = core.classify(fx);
    const lay = core.lockLayout(cls, fx, 'real');
    if (sc != null) lay.scale = sc;
    const k = lay.scale / core.scaleOf(fx);
    return core.simulate(fx, {
      system: 'real', points: pts, required: pts.map(p => p.id),
      cooldown: 0.90, window: windowSec != null ? windowSec : 1.2,
      lockOverride: lay, cover: core.COVER, geomScale: k,
    });
  };
  const w0 = run(walk, null), r0 = run(runFx, null);
  const rows = SCALES.map(sc => {
    const a = run(walk, sc), b = run(runFx, sc);
    const sep = a.overlapPx <= 0 && b.overlapPx <= 0;
    const score = a.hitsAction >= 8 && b.hitsAction >= 8;
    const stand = a.hitsStand === 0 && b.hitsStand === 0;
    const lr = a.crossFootRate <= 0.25 && b.crossFootRate <= 0.25;
    return { sc, ok: sep && score && stand && lr, sep, score, stand, lr, w: a.hitsAction, r: b.hitsAction };
  });
  return {
    base: { walk: w0.hitsAction, run: r0.hitsAction, walkStand: w0.hitsStand, runStand: r0.hitsStand,
      crossW: w0.crossFootRate, crossR: r0.crossFootRate, overlap: w0.overlapPx, gap: w0.gapPx },
    bad: rows.filter(r => !r.ok), rows,
  };
}

// ── 主流程 ───────────────────────────────────────────────────────────────────
const SESS = NAMES.map(session);
const printOnly = process.argv.includes('--print');

console.log('══ 脚点 vs 模型脚落点（真机 8 组会话，离线口径）══');
console.log(`站位        scale  脚别   ndx     ndy     n      水平差px  垂直差px`);
const rows = [];
for (const s of SESS) {
  for (const side of ['left', 'right']) {
    const p = CUR[side === 'left' ? 'leftFoot' : 'rightFoot'];
    const g = footGeom(s, side, p.dx, p.dy, p.rx, p.ry);
    if (!g) continue;
    rows.push({ s: s.name, side, ...g });
    console.log(
      s.name.padEnd(12) + s.scale.toFixed(2).padEnd(7) + side.padEnd(7) +
      g.ndx.toFixed(2).padStart(6) + '  ' + g.ndy.toFixed(2).padStart(6) + '  ' + g.n.toFixed(2).padStart(6) +
      '  ' + g.dxPx.toFixed(0).padStart(7) + '  ' + g.dyPx.toFixed(0).padStart(7));
  }
}
const stat = (side, k) => {
  const a = rows.filter(r => r.side === side).map(r => r[k]).sort((x, y) => x - y);
  return { min: a[0], p50: a[Math.floor((a.length - 1) / 2)], max: a[a.length - 1] };
};
for (const side of ['left', 'right']) {
  const n = stat(side, 'n');
  console.log(`\n${side} 脚：n 归一化距离 min ${n.min.toFixed(2)} / 中位 ${n.p50.toFixed(2)} / max ${n.max.toFixed(2)}` +
    `   （≤1 表示模型脚落点在判定椭圆内）`);
  const out = rows.filter(r => r.side === side && r.n > 1);
  if (out.length) console.log('   出椭圆站位：' + out.map(r => `${r.s}(n=${r.n.toFixed(2)})`).join('  '));
}

if (printOnly) process.exit(0);

// ── 搜索：左右脚 dx 独立，dy 固定 0.192（保持「抬脚到小腿高度」语义）──────
console.log('\n══ 搜索最优 dx（dy=0.192 不变，兼顾 P5 判定链）══');
function search(side) {
  const best = [];
  for (let dx = -0.12; dx <= 0.12001; dx += 0.002) {
    let maxN = 0, sumN = 0, n = 0, worst = null;
    for (const s of SESS) {
      const g = footGeom(s, side, dx, 0.192, CUR.leftFoot.rx, CUR.leftFoot.ry);
      if (!g) continue;
      maxN = Math.max(maxN, g.n); sumN += g.n; n++;
      if (!worst || g.n > worst.n) worst = { name: s.name, ...g };
    }
    best.push({ dx: +dx.toFixed(3), maxN, avgN: sumN / n, worst: worst.name });
  }
  best.sort((a, b) => (a.maxN - b.maxN) || (a.avgN - b.avgN));
  return best;
}
for (const side of ['left', 'right']) {
  const b = search(side);
  console.log(`\n【${side === 'left' ? '左脚点' : '右脚点'}】按 max n 排序前 8：`);
  for (const x of b.slice(0, 8)) {
    console.log(`   dx=${x.dx.toFixed(3)}  max n=${x.maxN.toFixed(3)} (最差 ${x.worst})  avg n=${x.avgN.toFixed(3)}`);
  }
}

// ── 受约束搜索：dxR - dxL ≥ 2*rx（P5「两椭圆不重叠」硬约束）───────────────
console.log('\n══ 受约束搜索（dxR - dxL ≥ 0.060，两椭圆不重叠）══');
const SEP_MIN = 0.060;
const grid = [];
for (let dxL = -0.100; dxL <= -0.01001; dxL += 0.002) {
  for (let dxR = 0.000; dxR <= 0.09001; dxR += 0.002) {
    if (dxR - dxL < SEP_MIN) continue;
    const gL = SESS.map(s => footGeom(s, 'left', dxL, 0.192, 0.030, 0.055)).filter(Boolean);
    const gR = SESS.map(s => footGeom(s, 'right', dxR, 0.192, 0.030, 0.055)).filter(Boolean);
    // 目标：让模型脚落点尽量落在判定椭圆内（|ndx| ≤ 1 且 |ndy| ≤ 1）
    //   水平：max|ndx|  垂直：max|ndy|（bothraise 站位模型因举手而缩放 → 垂直无解，单列）
    const maxAbsL = Math.max(...gL.map(g => Math.abs(g.ndx)));
    const maxAbsR = Math.max(...gR.map(g => Math.abs(g.ndx)));
    const maxNdyL = Math.max(...gL.filter((g, i) => SESS[i].name !== 'bothraise').map(g => Math.abs(g.ndy)));
    const maxNdyR = Math.max(...gR.filter((g, i) => SESS[i].name !== 'bothraise').map(g => Math.abs(g.ndy)));
    grid.push({ dxL: +dxL.toFixed(3), dxR: +dxR.toFixed(3), maxAbsL, maxAbsR, maxNdyL, maxNdyR,
      score: Math.max(maxAbsL, maxAbsR) });
  }
}
grid.sort((a, b) => a.score - b.score);
console.log('水平最优（max|ndx| 最小）候选：');
for (const c of grid.slice(0, 8)) {
  console.log(`   左 dx=${c.dxL.toFixed(3)} 右 dx=${c.dxR.toFixed(3)}  max|ndx|L=${c.maxAbsL.toFixed(2)} R=${c.maxAbsR.toFixed(2)}` +
    `  max|ndy|(除bothraise) L=${c.maxNdyL.toFixed(2)} R=${c.maxNdyR.toFixed(2)}`);
}

console.log('\n通过 P5 十一档校验的候选（按几何 max|ndx| 排序）：');
let shown = 0;
for (const c of grid) {
  if (c.score > 1) continue;                       // 要求所有站位水平都在椭圆内
  const m = p5Metrics(c.dxL, c.dxR, 0.192, 0.030, 0.055, 1.2);
  if (m.bad.length) continue;
  console.log(`   左 dx=${c.dxL.toFixed(3)} 右 dx=${c.dxR.toFixed(3)}  max|ndx|L=${c.maxAbsL.toFixed(2)} R=${c.maxAbsR.toFixed(2)}` +
    `  | 基准 walk ${m.base.walk} / run ${m.base.run}  站立误 ${m.base.walkStand}/${m.base.runStand}` +
    `  串台 ${(m.base.crossW * 100).toFixed(0)}%/${(m.base.crossR * 100).toFixed(0)}%  间距 ${m.base.gap.toFixed(1)}px`);
  if (++shown >= 10) break;
}
if (!shown) {
  console.log('   （无候选同时满足 max|ndx| ≤ 1 与 P5 全过）');
  console.log('   放宽到 max|ndx| ≤ 1.20 的 P5 合格候选：');
  shown = 0;
  for (const c of grid) {
    if (c.score > 1.20) continue;
    const m = p5Metrics(c.dxL, c.dxR, 0.192, 0.030, 0.055, 1.2);
    if (m.bad.length) continue;
    console.log(`   左 dx=${c.dxL.toFixed(3)} 右 dx=${c.dxR.toFixed(3)}  max|ndx|L=${c.maxAbsL.toFixed(2)} R=${c.maxAbsR.toFixed(2)}` +
      `  | 基准 walk ${m.base.walk} / run ${m.base.run}  站立误 ${m.base.walkStand}/${m.base.runStand}` +
      `  串台 ${(m.base.crossW * 100).toFixed(0)}%/${(m.base.crossR * 100).toFixed(0)}%  间距 ${m.base.gap.toFixed(1)}px`);
    if (++shown >= 10) break;
  }
}

// ── dxR 一维细扫（左脚点固定 -0.050）：命中数 vs 几何对齐 ─────────────────────
console.log('\n══ dxR 细扫（左脚点固定 -0.050）══');
console.log('dxR      max|ndx|L/R   walk/run 命中  站立误  串台   间距px  P5十一档');
for (let dxR = 0.030; dxR >= 0.00801; dxR -= 0.002) {
  const dxL = -0.050;
  const gL = SESS.map(s => footGeom(s, 'left', dxL, 0.192, 0.030, 0.055)).filter(Boolean);
  const gR = SESS.map(s => footGeom(s, 'right', dxR, 0.192, 0.030, 0.055)).filter(Boolean);
  const m = p5Metrics(dxL, dxR, 0.192, 0.030, 0.055, 1.2);
  const maxL = Math.max(...gL.map(g => Math.abs(g.ndx)));
  const maxR = Math.max(...gR.map(g => Math.abs(g.ndx)));
  console.log(`${dxR.toFixed(3)}   ${maxL.toFixed(2)}/${maxR.toFixed(2)}` +
    `      ${String(m.base.walk).padStart(2)}/${String(m.base.run).padStart(2)}` +
    `      ${m.base.walkStand}/${m.base.runStand}    ${(m.base.crossW * 100).toFixed(0)}%/${(m.base.crossR * 100).toFixed(0)}%` +
    `   ${m.base.gap.toFixed(1)}    ${m.bad.length === 0 ? '全过 ✓' : m.bad.length + ' 档 ✗'}`);
}

// ── 上一版 vs 现行：逐站位对比 ──────────────────────────────────────────────
console.log('\n══ 上一版(dx=+0.030) vs 现行(dx=+0.016)：右脚点逐站位 n（水平/垂直）══');
const CAND = { leftFoot: -0.050, rightFoot: 0.016 };
console.log('站位        上一版 ndx/ndy/n        现行 ndx/ndy/n');
for (const s of SESS) {
  const a = footGeom(s, 'right', PREV.rightFoot, 0.192, 0.030, 0.055);
  const b = footGeom(s, 'right', CAND.rightFoot, 0.192, 0.030, 0.055);
  if (!a || !b) continue;
  console.log(s.name.padEnd(12) +
    `${a.ndx.toFixed(2).padStart(6)}/${a.ndy.toFixed(2).padStart(6)}/${a.n.toFixed(2).padStart(5)}` +
    '        ' +
    `${b.ndx.toFixed(2).padStart(6)}/${b.ndy.toFixed(2).padStart(6)}/${b.n.toFixed(2).padStart(5)}`);
}
console.log('\n══ 上一版 vs 现行：左脚点逐站位 n ══');
for (const s of SESS) {
  const a = footGeom(s, 'left', PREV.leftFoot, 0.192, 0.030, 0.055);
  const b = footGeom(s, 'left', CAND.leftFoot, 0.192, 0.030, 0.055);
  if (!a || !b) continue;
  console.log(s.name.padEnd(12) +
    `${a.ndx.toFixed(2).padStart(6)}/${a.ndy.toFixed(2).padStart(6)}/${a.n.toFixed(2).padStart(5)}` +
    '        ' +
    `${b.ndx.toFixed(2).padStart(6)}/${b.ndy.toFixed(2).padStart(6)}/${b.n.toFixed(2).padStart(5)}`);
}
