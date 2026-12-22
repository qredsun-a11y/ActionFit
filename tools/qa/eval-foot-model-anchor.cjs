/**
 * eval-foot-model-anchor.cjs —— 「脚点改 model 锚」可行性离线评估（零浏览器零真人）
 * ============================================================================
 * 目的：量化把 leftFoot/rightFoot 从 anchor:'torso'（真人系）改成 anchor:'model'
 *       （模型投影系）的收益与代价，给出「推 / 不推」的结论依据。
 *
 * 方法：
 *   1. 口径完全复用 foot-eval-core.cjs（唯一权威内核，与产品 _pointPos/_inside/update 同源）。
 *   2. 同一 fixture 同时跑「当前线上 P5（真人系）」与「候选 model 系」，同口径对比。
 *   3. model 系的点位锚 = 每帧模型躯干中心（fixture 的 f.anchor.torsoBase，
 *      与产品 _modelTorsoBase() 同源），判定关节 = 模型踝投影（modelMirrored 交叉）。
 *   4. 覆盖 8 组真机 fixture（8 种体型/站距）+ 十一档体型缩放（口径同 verify-foot-plan.cjs）。
 *   5. 额外评估「模型单位归一化」方案：dx/dy/rx/ry 按模型自身腿长 L 归一化，
 *      这是 model 系唯一可能跨设备成立的形态（点随模型缩放，而不是屏幕常量）。
 *
 * 输出：命中 / 站立误触 / 串台 / 左右可分 / 间距重叠 / 命中裕度 / 跨会话一致性。
 */
'use strict';
const core = require('./foot-eval-core.cjs');

const ACTS = ['walk', 'run', 'squat', 'jump', 'leftraise', 'rightraise', 'bothraise', 'armstretch'];
const SCALES = [0.8, 1.0, 1.2, 1.4, 1.6225, 1.7421, 1.9, 2.0302, 2.3, 2.6, 2.8];

// ── 当前线上配置（真人系 P5，与 js/reward-points.js 一致）────────────────────
const CUR = {
  id: 'P5-current(torso)',
  system: 'real',
  cover: core.COVER,
  window: 1.2,
  cooldown: 0.90,
  points: [
    { id: 'leftFoot',  anchor: 'torso', joint: 'LA', dx: -0.050, dy: 0.192, rx: 0.030, ry: 0.055 },
    { id: 'rightFoot', anchor: 'torso', joint: 'RA', dx:  0.030, dy: 0.192, rx: 0.030, ry: 0.055 },
  ],
};

const mean = (a, k) => (a.length ? a.reduce((s, o) => s + o[k], 0) / a.length : NaN);

// ── 模型几何统计（放点依据 + 会话间一致性）────────────────────────────────
function modelGeom(fixtures) {
  const out = {};
  for (const act of ACTS) {
    const fx = fixtures[act]; if (!fx) continue;
    const cls = core.classify(fx);
    const rel = (frames, key) => frames.map(f => {
      const j = core.jointOf(f, key, 'modelMirrored');
      const tb = f.anchor && f.anchor.torsoBase;
      return (j && tb) ? { dx: j.x - tb.x, dy: j.y - tb.y } : null;
    }).filter(Boolean);
    const stL = rel(cls.still, 'LA'), acL = rel(cls.action, 'LA');
    const stR = rel(cls.still, 'RA');
    const L = Math.abs(mean(stL, 'dy'));          // 模型踝到躯干中心的屏幕距离（=模型腿长投影）
    out[act] = {
      act,
      L: +L.toFixed(4),                            // 该会话的模型腿长（屏幕归一化）
      Z: +(L / 0.292).toFixed(3),                  // 相对基准会话的模型缩放
      LA_dx: +mean(stL, 'dx').toFixed(4),
      RA_dx: +mean(stR, 'dx').toFixed(4),
      LA_lift_max: +(mean(stL, 'dy') - Math.min(...acL.map(o => o.dy))).toFixed(4),
      LA_lift_p50: +(mean(stL, 'dy') - core.quantile(acL.map(o => o.dy), 0.5)).toFixed(4),
    };
  }
  return out;
}

// ── 跑一组配置 ────────────────────────────────────────────────────────────
function run(cfg, fixtures) {
  const rows = {}; let maxStand = 0, maxCross = 0, minWalk = 1e9, minRun = 1e9;
  let maxOverlap = -1e9, minGap = 1e9; const standByAct = {};
  for (const act of ACTS) {
    const fx = fixtures[act]; if (!fx) continue;
    const lay = core.lockLayout(core.classify(fx), fx, cfg.system);
    const r = core.simulate(fx, Object.assign({}, cfg, { lockOverride: lay }));
    if (!r) continue;
    rows[act] = r;
    standByAct[act] = r.hitsStand;
    maxStand = Math.max(maxStand, r.hitsStand);
    maxCross = Math.max(maxCross, r.crossFootRate);
    maxOverlap = Math.max(maxOverlap, r.overlapPx);
    minGap = Math.min(minGap, r.gapPx);
    if (act === 'walk') minWalk = Math.min(minWalk, r.hitsAction);
    if (act === 'run') minRun = Math.min(minRun, r.hitsAction);
  }
  return { rows, maxStand, maxCross, minWalk, minRun, maxOverlap, minGap, standByAct };
}

// ── 十一档体型（口径同 verify-foot-plan.cjs：scaleOverride + geomScale）──────
function runScales(cfg, fixtures) {
  const bad = [];
  const walk = fixtures.walk, runFx = fixtures.run;
  const sW = core.scaleOf(walk), sR = core.scaleOf(runFx);
  for (const sc of SCALES) {
    const kw = cfg.system === 'real' ? sc / sW : 1;
    const kr = cfg.system === 'real' ? sc / sR : 1;
    const layW = core.lockLayout(core.classify(walk), walk, cfg.system); layW.scale = sc;
    const layR = core.lockLayout(core.classify(runFx), runFx, cfg.system); layR.scale = sc;
    const w = core.simulate(walk, Object.assign({}, cfg, { lockOverride: layW, geomScale: kw }));
    const r = core.simulate(runFx, Object.assign({}, cfg, { lockOverride: layR, geomScale: kr }));
    const ok = w.overlapPx <= 0 && r.overlapPx <= 0 &&
      w.hitsAction >= 8 && r.hitsAction >= 8 &&
      w.hitsStand === 0 && r.hitsStand === 0 &&
      w.crossFootRate <= 0.25 && r.crossFootRate <= 0.25;
    if (!ok) bad.push(`${sc}(w${w.hitsAction}/r${r.hitsAction}/s${w.hitsStand + r.hitsStand}/c${Math.round(Math.max(w.crossFootRate, r.crossFootRate) * 100)}%/ov${Math.max(w.overlapPx, r.overlapPx).toFixed(0)})`);
  }
  return bad;
}

// ── 「模型单位归一化」方案：dx/dy/rx/ry 按模型腿长 L 归一化 ─────────────────
//   点位：距模型躯干中心 = (1 - lift) * L（lift = 目标抬脚高度占腿长的比例）
//   半径：rx = rxu * L, ry = ryu * L
//   逐会话把 L 换算成屏幕值 → 同一组「模型单位参数」跨会话是否仍成立。
function runModelUnit(params, fixtures, geom) {
  const out = [];
  for (const act of ACTS) {
    const fx = fixtures[act]; if (!fx) continue;
    const g = geom[act]; if (!g || !g.L) continue;
    const L = g.L;
    const dy = L * (1 - params.lift);
    const rx = params.rxu * L, ry = params.ryu * L;
    const cfg = {
      system: 'model', cover: null, window: 1.2, cooldown: 0.90,
      points: [
        { id: 'leftFoot',  anchor: 'model', joint: 'LA', dx: g.LA_dx, dy, rx, ry },
        { id: 'rightFoot', anchor: 'model', joint: 'RA', dx: g.RA_dx, dy, rx, ry },
      ],
    };
    const lay = core.lockLayout(core.classify(fx), fx, 'model');
    const r = core.simulate(fx, Object.assign({}, cfg, { lockOverride: lay }));
    if (!r) continue;
    out.push({
      act, hits: r.hitsAction, stand: r.hitsStand, cross: r.crossFootRate,
      overlap: r.overlapPx, gap: r.gapPx, L: g.L, Z: g.Z,
      dyScreen: +dy.toFixed(4), rxPx: +(rx * core.W).toFixed(1), ryPx: +(ry * 631).toFixed(1),
    });
  }
  return out;
}

// ── 主流程 ────────────────────────────────────────────────────────────────
const fixtures = {};
for (const a of ACTS) { try { fixtures[a] = core.loadFixture(a); } catch (e) { /* 缺 fixture 跳过 */ } }

console.log('='.repeat(100));
console.log('【1】模型在各真机会话里的屏幕几何（model 系放点的唯一依据）');
console.log('='.repeat(100));
const geom = modelGeom(fixtures);
console.log('动作          模型腿长L   缩放Z    LA踝dx   RA踝dx   模型踝最大抬升(中位)');
for (const act of ACTS) {
  const g = geom[act]; if (!g) continue;
  console.log(`${act.padEnd(13)}${String(g.L).padEnd(12)}${String(g.Z).padEnd(9)}${String(g.LA_dx).padEnd(10)}${String(g.RA_dx).padEnd(10)}${g.LA_lift_max}(${g.LA_lift_p50})`);
}
const Zs = Object.values(geom).map(g => g.Z);
console.log(`  ⇒ 模型屏幕缩放 Z 跨会话跨度 ${(Math.max(...Zs) / Math.min(...Zs)).toFixed(2)}×（${Math.min(...Zs)} ~ ${Math.max(...Zs)}）`);
console.log('  ⇒ model 系 dx/dy 是「屏幕归一化常量」，不随模型缩放 → 点相对模型的位置随会话漂移。');

console.log('\n' + '='.repeat(100));
console.log('【2】当前线上 P5（真人系）基线');
console.log('='.repeat(100));
const cur = run(CUR, fixtures);
console.log(`走命中=${cur.minWalk} 跑命中=${cur.minRun} 站立误触(8组合计)=${cur.maxStand} 串台=${(cur.maxCross * 100).toFixed(0)}% 重叠=${cur.maxOverlap.toFixed(1)}px 间距=${cur.minGap.toFixed(1)}px`);
const curBad = runScales(CUR, fixtures);
console.log(`十一档体型：${curBad.length ? 'FAIL ' + curBad.join(' ') : 'ALL_OK'}`);

console.log('\n' + '='.repeat(100));
console.log('【3】model 系候选网格搜索（屏幕常量 dx/dy）');
console.log('='.repeat(100));
const cands = [];
for (const dxL of [-0.055, -0.045, -0.035])
  for (const dxR of [0.025, 0.035, 0.045])
    for (const dy of [0.230, 0.240, 0.250, 0.260])
      for (const rx of [0.030, 0.040])
        for (const ry of [0.025, 0.030, 0.035])
          cands.push({
            id: `dxL=${dxL} dxR=${dxR} dy=${dy} rx=${rx} ry=${ry}`,
            system: 'model', cover: null, window: 1.2, cooldown: 0.90,
            points: [
              { id: 'leftFoot',  anchor: 'model', joint: 'LA', dx: dxL, dy, rx, ry },
              { id: 'rightFoot', anchor: 'model', joint: 'RA', dx: dxR, dy, rx, ry },
            ],
          });
const passed = [], loose = [];
let tally = {};
for (const c of cands) {
  const r = run(c, fixtures);
  if (r.minWalk >= 8 && r.minRun >= 8) {
    const blockers = [
      r.maxStand > 0 ? `站立误触${r.maxStand}` : null,
      r.maxCross > 0.25 ? `串台${(r.maxCross * 100).toFixed(0)}%` : null,
      r.maxOverlap > 0 ? `重叠${r.maxOverlap.toFixed(1)}px` : null,
    ].filter(Boolean);
    loose.push({ c, r, blockers });
    if (!blockers.length) passed.push({ c, r, bad: runScales(c, fixtures) });
  }
}
console.log(`候选 ${cands.length} 组；满足「走≥8 且跑≥8」的 ${loose.length} 组；同时满足全部判据的 ${passed.length} 组`);
if (passed.length) passed.slice(0, 10).forEach(p => console.log(`  ✓ ${p.c.id} → 走${p.r.minWalk} 跑${p.r.minRun} 十一档${p.bad.length ? 'FAIL' : 'ALL_OK'}`));
else {
  console.log('  ★ 没有任何「屏幕常量 dx/dy」的 model 系候选能同时满足命中 + 站立零误触 + 串台 + 不重叠');
  console.log('  卡点分布：');
  const tallyLocal = {};
  loose.forEach(l => l.blockers.forEach(b => { const k = b.replace(/[0-9.]+/g, '#'); tallyLocal[k] = (tallyLocal[k] || 0) + 1; }));
  tally = tallyLocal;
  Object.entries(tally).forEach(([k, v]) => console.log(`    ${k}：${v} 组`));
  loose.slice(0, 8).forEach(l => console.log(`    例：${l.c.id} → 走${l.r.minWalk} 跑${l.r.minRun} 卡点:${l.blockers.join('、')}`));
}

console.log('\n' + '='.repeat(100));
console.log('【4】「模型单位归一化」方案（dx/dy/rx/ry 按模型腿长 L 归一化）');
console.log('='.repeat(100));
console.log('  目标：抬脚高度 lift（占腿长比例）、半径 rxu/ryu（占腿长比例）');
const unitParams = [];
for (const lift of [0.05, 0.08, 0.10, 0.12, 0.15])
  for (const rxu of [0.10, 0.14])
    for (const ryu of [0.08, 0.12, 0.16])
      unitParams.push({ lift, rxu, ryu });
const unitResults = [];
for (const p of unitParams) {
  const rows = runModelUnit(p, fixtures, geom);
  const walk = rows.find(r => r.act === 'walk'), runR = rows.find(r => r.act === 'run');
  if (!walk || !runR) continue;
  const maxStand = Math.max(...rows.map(r => r.stand));
  const maxCross = Math.max(...rows.map(r => r.cross));
  const maxOv = Math.max(...rows.map(r => r.overlap));
  const ok = walk.hits >= 8 && runR.hits >= 8 && maxStand === 0 && maxCross <= 0.25 && maxOv <= 0;
  unitResults.push({ p, rows, walk, runR, maxStand, maxCross, maxOv, ok });
}
unitResults.sort((a, b) => (b.walk.hits + b.runR.hits) - (a.walk.hits + a.runR.hits));
console.log(`  候选 ${unitParams.length} 组；全部判据通过 ${unitResults.filter(r => r.ok).length} 组`);
unitResults.slice(0, 10).forEach(r => {
  console.log(`  ${r.ok ? '✓' : '·'} lift=${r.p.lift} rxu=${r.p.rxu} ryu=${r.p.ryu} → 走${r.walk.hits}(rx${r.walk.rxPx}px/ry${r.walk.ryPx}px) 跑${r.runR.hits} 站立误触max${r.maxStand} 串台${(r.maxCross * 100).toFixed(0)}% 重叠${r.maxOv.toFixed(1)}px`);
});
console.log('  逐会话表现（最佳候选）：');
const best = unitResults[0];
best.rows.forEach(r => console.log(`    ${r.act.padEnd(13)} L=${r.L}(Z=${r.Z}) 命中=${String(r.hits).padEnd(4)} 站立误触=${r.stand} 屏上dy=${r.dyScreen} 椭圆${r.rxPx}×${r.ryPx}px`));

console.log('\n' + '='.repeat(100));
console.log('【5】结论速览');
console.log('='.repeat(100));
console.log(`  真人系(线上 P5)：走${cur.minWalk}/跑${cur.minRun}，站立误触${cur.maxStand}，串台${(cur.maxCross * 100).toFixed(0)}%，十一档${curBad.length ? 'FAIL' : 'ALL_OK'}`);
console.log(`  model 系(屏幕常量)：${passed.length} 组全通过 / ${loose.length} 组仅命中，卡点：${Object.keys(tally).join('、')}`);
console.log(`  model 系(模型单位)：${unitResults.filter(r => r.ok).length} 组全通过 / ${unitResults.length} 组`);
