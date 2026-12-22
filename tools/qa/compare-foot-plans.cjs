/**
 * compare-foot-plans.cjs —— 脚点方案最终对比（修正口径后）
 * ============================================================================
 * 结论先行：脚点重合不是"dx 太小"这么简单，底下压着三层互相矛盾的结构：
 *   ① 分发层：真机跑的是浏览器缓存里的旧版 reward-points.js（磁盘改动从未生效）
 *   ② 几何层：模型投影系里模型双踝只相距 ~24px，而判定椭圆半径 ~52px
 *              → 两个椭圆在数学上必然重叠，"拉开 dx" 必然变成"够不到"
 *   ③ 判定层：GROUPS.foot 要求【双脚同时成立且间隔 ≤0.25s】，
 *              而走路左右脚交替、命中时刻差实测 0.56~1.03s
 *              → 双点一旦真分开，就永远不得分（重合反而是当前唯一能得分的形态）
 *
 * 本脚本把四条候选路线放在同一口径下评估。
 *
 * 用法：node tools/qa/compare-foot-plans.cjs
 */
'use strict';
const core = require('./foot-eval-core.cjs');

const LIVE = core.LIVE_SCALE;
const walk = core.loadFixture('walk'), run = core.loadFixture('run');
const sWalk = core.scaleOf(walk), sRun = core.scaleOf(run);
const kWalk = LIVE / sWalk, kRun = LIVE / sRun;     // 真人系几何缩放比

const P = (id, joint, dx, dy, rx, ry) => ({ id, joint, anchor: 'torso', dx, dy, rx, ry });

function evalScheme(fx, scheme, scaleOverride, geomScale) {
  const cls = core.classify(fx);
  const lay = core.lockLayout(cls, fx, scheme.system);
  if (scaleOverride != null) lay.scale = scaleOverride;
  return core.simulate(fx, {
    system: scheme.system,
    points: scheme.points,
    required: scheme.points.map(p => p.id),
    cooldown: scheme.cooldown != null ? scheme.cooldown : 0.90,
    window: scheme.window != null ? scheme.window : core.FOOT_WINDOW,
    independent: !!scheme.independent,
    lockOverride: lay,
    geomScale: geomScale != null ? geomScale : 1,
  });
}

function judge(w, r, wl, rl, dual) {
  return {
    sep: w.overlapPx <= 0 && r.overlapPx <= 0,
    score: w.hitsAction >= 8 && r.hitsAction >= 8,
    noStand: w.hitsStand === 0 && r.hitsStand === 0,
    liveScore: wl.hitsAction >= 8 && rl.hitsAction >= 8,
    liveStand: wl.hitsStand === 0 && rl.hitsStand === 0,
    // 双点方案额外要求左右不串台；公共脚区无左右概念 → 不适用
    lr: dual ? (w.crossFootRate <= 0.25 && r.crossFootRate <= 0.25) : true,
  };
}
const passed = (j) => Object.values(j).every(Boolean);

const PLANS = [
  { tag: 'P0', name: '线上现行版（模型系 dx=±0.021）', dual: true, scheme: {
      system: 'model', points: [P('leftFoot', 'LA', 0.021, 0.170, 0.065, 0.055), P('rightFoot', 'RA', -0.021, 0.170, 0.065, 0.055)] } },
  { tag: 'P1', name: '磁盘现行版（模型系 dx=±0.100）', dual: true, scheme: {
      system: 'model', points: [P('leftFoot', 'LA', 0.100, 0.170, 0.065, 0.055), P('rightFoot', 'RA', -0.100, 0.170, 0.065, 0.055)] } },
  { tag: 'P2', name: '模型系·分离+收紧半径', dual: true, scheme: {
      system: 'model', points: [P('leftFoot', 'LA', 0.021, 0.105, 0.029, 0.055), P('rightFoot', 'RA', -0.037, 0.105, 0.029, 0.055)] } },
  { tag: 'P3', name: '真人系·分离+收紧半径', dual: true, scheme: {
      system: 'real', points: [P('leftFoot', 'LA', -0.050, 0.192, 0.030, 0.055), P('rightFoot', 'RA', 0.021, 0.192, 0.030, 0.055)] } },
  { tag: 'P4', name: 'P3 + 双点独立计分（不做AND）', dual: true, scheme: {
      system: 'real', independent: true, points: [P('leftFoot', 'LA', -0.050, 0.192, 0.030, 0.055), P('rightFoot', 'RA', 0.021, 0.192, 0.030, 0.055)] } },
  { tag: 'P5', name: 'P3 + 放宽 AND 窗口到 1.2s + 右点回补 +0.009（现行）', dual: true, scheme: {
      system: 'real', window: 1.2, points: [P('leftFoot', 'LA', -0.050, 0.192, 0.030, 0.055), P('rightFoot', 'RA', 0.016, 0.192, 0.030, 0.055)] } },
  { tag: 'P6', name: '公共脚区（单点·双踝中点·真人系）', dual: false, scheme: {
      system: 'real', points: [P('footZone', 'ankleMid', 0, 0.170, 0.075, 0.060)] } },
  { tag: 'P7', name: '公共脚区（单点·双踝中点·模型系）', dual: false, scheme: {
      system: 'model', points: [P('footZone', 'ankleMid', 0, 0.170, 0.075, 0.060)] } },
];

console.log('═══ 脚点方案最终对比（修正时间窗口 + 站立口径后）═══\n');
console.log('方案                                  | walk 得分/站立/串台 | run 得分/站立/串台 | 真机(2.03) walk/run | 重叠px 间距px | 6项');
for (const p of PLANS) {
  const w = evalScheme(walk, p.scheme), r = evalScheme(run, p.scheme);
  const wl = evalScheme(walk, p.scheme, LIVE, p.scheme.system === 'real' ? kWalk : 1);
  const rl = evalScheme(run, p.scheme, LIVE, p.scheme.system === 'real' ? kRun : 1);
  const j = judge(w, r, wl, rl, p.dual);
  const bad = Object.entries(j).filter(([, v]) => !v).map(([k]) => k).join(',');
  console.log(
    `${p.tag} ${p.name.padEnd(32)} | ${String(w.hitsAction).padStart(4)}/${String(w.hitsStand).padStart(3)}/${(w.crossFootRate * 100).toFixed(0).padStart(3)}%` +
    ` | ${String(r.hitsAction).padStart(4)}/${String(r.hitsStand).padStart(3)}/${(r.crossFootRate * 100).toFixed(0).padStart(3)}%` +
    ` | ${String(wl.hitsAction).padStart(4)}/${String(wl.hitsStand).padStart(2)} ${String(rl.hitsAction).padStart(4)}/${String(rl.hitsStand).padStart(2)}` +
    ` | ${w.overlapPx.toFixed(1).padStart(6)} ${w.gapPx.toFixed(1).padStart(5)} | ${passed(j) ? '★全过' : '✗ ' + bad}`
  );
}

// ── 公共脚区参数细搜 ────────────────────────────────────────────────────────
console.log('\n═══ 公共脚区参数细搜（真人骨架系）═══\n');
console.log('dx     dy     rx     ry     | walk 得分/站立 | run 得分/站立 | 真机 walk/run | 重叠px');
const ZONE = [];
for (const dx of [-0.030, -0.015, 0, 0.015, 0.030])
  for (const dy of [0.130, 0.150, 0.170, 0.190, 0.210])
    for (const rx of [0.050, 0.065, 0.075, 0.090])
      for (const ry of [0.045, 0.060, 0.075, 0.090]) {
        const s = { system: 'real', points: [P('footZone', 'ankleMid', dx, dy, rx, ry)] };
        const w = evalScheme(walk, s), r = evalScheme(run, s);
        const wl = evalScheme(walk, s, LIVE, kWalk), rl = evalScheme(run, s, LIVE, kRun);
        if (!w || !r || !wl || !rl) continue;
        if (w.overlapPx > 0 || r.overlapPx > 0) continue;
        if (w.hitsAction < 8 || r.hitsAction < 8) continue;
        if (w.hitsStand !== 0 || r.hitsStand !== 0) continue;
        if (wl.hitsAction < 8 || rl.hitsAction < 8) continue;
        if (wl.hitsStand !== 0 || rl.hitsStand !== 0) continue;
        ZONE.push({ dx, dy, rx, ry, w, r, wl, rl,
          score: w.hitsAction + r.hitsAction + wl.hitsAction + rl.hitsAction });
      }
ZONE.sort((a, b) => b.score - a.score);
console.log(`通过全部约束：${ZONE.length} 组`);
ZONE.slice(0, 14).forEach((z) => {
  console.log(
    `${String(z.dx).padStart(6)} ${String(z.dy).padStart(6)} ${String(z.rx).padStart(6)} ${String(z.ry).padStart(6)} |` +
    ` ${String(z.w.hitsAction).padStart(4)}/${String(z.w.hitsStand).padStart(3)} | ${String(z.r.hitsAction).padStart(4)}/${String(z.r.hitsStand).padStart(3)} |` +
    ` ${String(z.wl.hitsAction).padStart(4)}/${String(z.wl.hitsStand).padStart(2)} ${String(z.rl.hitsAction).padStart(4)}/${String(z.rl.hitsStand).padStart(2)} |` +
    ` ${z.w.overlapPx.toFixed(1).padStart(6)}`
  );
});
console.log('');
