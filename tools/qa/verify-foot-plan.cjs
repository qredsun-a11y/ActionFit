/**
 * verify-foot-plan.cjs —— 脚点方案【验收脚本】
 * ============================================================================
 * 用法：
 *   node tools/qa/verify-foot-plan.cjs            # 跑全部候选方案
 *   node tools/qa/verify-foot-plan.cjs --only=P5  # 只跑某个方案
 *
 * 验收口径（与 js/reward-points.js 的判定链同源，见 foot-eval-core.cjs）：
 *   ① 视觉分离   两个椭圆不重叠（overlapPx ≤ 0）
 *   ② 动作可得分 walk / run 的 AND 命中数 ≥ 8
 *   ③ 站立不误得 采集静止段 + 3-2-1 倒数段的命中数 == 0
 *   ④ 左右不串台 踝关节落进对侧点的帧占比 ≤ 25%
 *   ⑤ 跨站距稳定 scale 从 0.8 扫到 2.8（人体远近），上述四项全部成立
 *
 * ★ 坐标系说明：
 *   'real'  —— 真人原始骨架（视频原始帧归一化坐标），双踝天然分得开
 *   'model' —— GLBAvatar.landmarkScreen()（舞台坐标），模型双踝只相距 ~24px
 *   cover   —— 视频 object-fit:cover 裁切换算；施加于点与关节两侧时判定不变（仿射不变性）
 */
'use strict';
const core = require('./foot-eval-core.cjs');

const only = (process.argv.find((a) => a.indexOf('--only=') === 0) || '').split('=')[1];
const P = (id, joint, dx, dy, rx, ry) => ({ id, joint, anchor: 'torso', dx, dy, rx, ry });

const PLANS = [
  { id: 'P0', name: '线上现行版（模型系 dx=±0.021）', dual: true, system: 'model', cover: null,
    points: [P('leftFoot', 'LA', 0.021, 0.170, 0.065, 0.055), P('rightFoot', 'RA', -0.021, 0.170, 0.065, 0.055)] },
  { id: 'P1', name: '磁盘现行版（模型系 dx=±0.100）', dual: true, system: 'model', cover: null,
    points: [P('leftFoot', 'LA', 0.100, 0.170, 0.065, 0.055), P('rightFoot', 'RA', -0.100, 0.170, 0.065, 0.055)] },
  { id: 'P2', name: '模型系·分离+收紧半径', dual: true, system: 'model', cover: null,
    points: [P('leftFoot', 'LA', 0.021, 0.105, 0.029, 0.055), P('rightFoot', 'RA', -0.037, 0.105, 0.029, 0.055)] },
  { id: 'P3', name: '真人系·分离+收紧半径（AND 0.25s 不变）', dual: true, system: 'real', cover: core.COVER,
    points: [P('leftFoot', 'LA', -0.050, 0.192, 0.030, 0.055), P('rightFoot', 'RA', 0.021, 0.192, 0.030, 0.055)] },
  { id: 'P4', name: '【推荐·备选】真人系 + 双点独立计分', dual: true, system: 'real', cover: core.COVER, independent: true,
    points: [P('leftFoot', 'LA', -0.050, 0.192, 0.030, 0.055), P('rightFoot', 'RA', 0.021, 0.192, 0.030, 0.055)] },
  { id: 'P5', name: '【推荐·首选】真人系 + AND 窗口 1.2s + 脚点向左贴合小腿（右脚点 2026-12-23 再左移到 +0.016）', dual: true, system: 'real', cover: core.COVER, window: 1.2,
    points: [P('leftFoot', 'LA', -0.050, 0.192, 0.030, 0.055), P('rightFoot', 'RA', 0.016, 0.192, 0.030, 0.055)] },
  { id: 'P6', name: '公共脚区（单点·双踝中点·真人系）', dual: false, system: 'real', cover: core.COVER,
    points: [P('footZone', 'ankleMid', 0, 0.170, 0.075, 0.060)] },
  { id: 'P7', name: '公共脚区（单点·双踝中点·模型系）', dual: false, system: 'model', cover: null,
    points: [P('footZone', 'ankleMid', 0, 0.170, 0.075, 0.060)] },
];

const SCALES = [0.8, 1.0, 1.2, 1.4, 1.6225, 1.7421, 1.9, 2.0302, 2.3, 2.6, 2.8];

function run(fx, plan, scaleOverride, geomScale) {
  const cls = core.classify(fx);
  const lay = core.lockLayout(cls, fx, plan.system);
  if (scaleOverride != null) lay.scale = scaleOverride;
  return core.simulate(fx, {
    system: plan.system,
    points: plan.points,
    required: plan.points.map(p => p.id),
    cooldown: 0.90,
    window: plan.window != null ? plan.window : core.FOOT_WINDOW,
    independent: !!plan.independent,
    lockOverride: lay,
    cover: plan.cover || null,
    geomScale: geomScale != null ? geomScale : 1,
  });
}

const walk = core.loadFixture('walk'), runFx = core.loadFixture('run');

for (const plan of PLANS) {
  if (only && plan.id !== only) continue;
  const sW = core.scaleOf(walk), sR = core.scaleOf(runFx);

  // 基准档（fixture 自身站距）
  const w = run(walk, plan), r = run(runFx, plan);
  // 跨站距扫描：真人系几何随站距等比缩放；模型系几何定尺（模型不随人体大小变）
  const rows = SCALES.map((sc) => {
    const kw = plan.system === 'real' ? sc / sW : 1;
    const kr = plan.system === 'real' ? sc / sR : 1;
    const a = run(walk, plan, sc, kw), b = run(runFx, plan, sc, kr);
    if (!a || !b) return null;
    const sep = a.overlapPx <= 0 && b.overlapPx <= 0;
    const score = a.hitsAction >= 8 && b.hitsAction >= 8;
    const stand = a.hitsStand === 0 && b.hitsStand === 0;
    const lr = !plan.dual || (a.crossFootRate <= 0.25 && b.crossFootRate <= 0.25);
    return { sc, ok: sep && score && stand && lr, sep, score, stand, lr, a, b };
  }).filter(Boolean);

  const bad = rows.filter((x) => !x.ok);
  console.log('─'.repeat(100));
  console.log(`${plan.id}  ${plan.name}`);
  console.log(`    基准档：walk ${w.hitsAction} 分 / 站立误 ${w.hitsStand} / 串台 ${(w.crossFootRate * 100).toFixed(0)}%` +
    `   run ${r.hitsAction} 分 / 站立误 ${r.hitsStand} / 串台 ${(r.crossFootRate * 100).toFixed(0)}%` +
    `   重叠 ${w.overlapPx.toFixed(1)}px  间距 ${w.gapPx.toFixed(1)}px`);
  console.log(`    跨站距 ${SCALES.length} 档：${bad.length === 0 ? '全部通过 ✓' : bad.length + ' 档不通过 ✗ → ' + bad.map((x) => x.sc + ':' + [!x.sep && '分离', !x.score && '得分', !x.stand && '误得', !x.lr && '串台'].filter(Boolean).join('/')).join('  ')}`);
  console.log('    站距明细：' + rows.map((x) => `${x.sc}:${x.ok ? '✓' : '✗'}(w${x.a.hitsAction}/r${x.b.hitsAction})`).join(' '));
}
console.log('─'.repeat(100));
console.log('');
