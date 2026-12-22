/**
 * analyze-arm-center-shift.cjs —— 离线量化「上举奖励点相对模型手腕偏外多少」
 * ---------------------------------------------------------------------------
 * 数据源：tools/qa/fixtures/points-*-2026-12-21.json（昨天真机同步采集的真人33点 + 模型投影 + 锚点）
 * ★ 采集时 BONE_OF 尚未交叉：旧 proj.LW(15) 在屏幕右、旧 proj.RW(16) 在屏幕左。
 *   当前 avatar-glb.js 已交叉 BONE_OF ⇒ 新 landmarkScreen(15)=旧 proj.RW，
 *   新 landmarkScreen(16)=旧 proj.LW（已由 verify-arm-point-mirror.cjs 证实）。
 *
 * 用户反馈（2026-12-22 真机）：左臂/右臂/双臂上举都触不到奖励区域，
 *   需要把上举点「向模型中心方向移动」。本脚本量化该位移量。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const FIXDIR = path.join(__dirname, 'fixtures');

// 直接从产品源码解析点位定义（避免副本漂移）
const src = fs.readFileSync(path.join(__dirname, '../../js/reward-points.js'), 'utf8');
const POINTS = [];
const re = /\{\s*id:\s*'(\w+)'\s*,\s*group:\s*'(\w+)'\s*,\s*anchor:\s*'(\w+)'\s*,\s*joint:\s*(?:J\.)?(\w+)\s*,\s*dx:\s*([+-]?[\d.]+)\s*,\s*dy:\s*([+-]?[\d.]+)\s*,\s*rx:\s*([\d.]+)\s*,\s*ry:\s*([\d.]+)/g;
let m;
while ((m = re.exec(src))) {
  POINTS.push({ id: m[1], group: m[2], anchor: m[3], joint: m[4],
    dx: +m[5], dy: +m[6], rx: +m[7], ry: +m[8] });
}
const ARM_IDS = ['leftUpper', 'rightUpper', 'bothLeftUp', 'bothRightUp'];

function torsoReal(f) {
  const p = f.p;
  const sh = { x: (p[11][0] + p[12][0]) / 2, y: (p[11][1] + p[12][1]) / 2 };
  const hp = { x: (p[23][0] + p[24][0]) / 2, y: (p[23][1] + p[24][1]) / 2 };
  return { x: (sh.x + hp.x) / 2, y: (sh.y + hp.y) / 2 };
}
function groundReal(f) {
  const p = f.p;
  return { x: (p[27][0] + p[28][0]) / 2, y: (p[27][1] + p[28][1]) / 2 };
}
function inside(p, pos, j, s) {
  const rx = p.rx * s, ry = p.ry * s;
  const dx = (j.x - pos.x) / rx, dy = (j.y - pos.y) / ry;
  return dx * dx + dy * dy;
}
function stat(arr) {
  if (!arr.length) return { n: 0, med: NaN, p10: NaN, p90: NaN, min: NaN, max: NaN };
  const a = arr.slice().sort((x, y) => x - y);
  const q = f => a[Math.min(a.length - 1, Math.max(0, Math.round((a.length - 1) * f)))];
  return { n: a.length, med: q(0.5), p10: q(0.1), p90: q(0.9), min: a[0], max: a[a.length - 1] };
}
const f3 = v => (isFinite(v) ? v.toFixed(3) : '  n/a');

const ACTIONS = ['leftraise', 'rightraise', 'bothraise', 'armstretch'];
for (const act of ACTIONS) {
  const j = JSON.parse(fs.readFileSync(path.join(FIXDIR, `points-${act}-2026-12-21.json`), 'utf8'));
  const t0 = j.frames[0].t; // 铁律：gold.actionFromMs/ToMs 相对 cap.t0
  const aFrom = t0 + j.gold.actionFromMs, aTo = t0 + j.gold.actionToMs;
  const actionFrames = j.frames.filter(f => f.t >= aFrom && f.t <= aTo);
  const standFrames = j.frames.filter(f => f.still);
  // 站立基线 scale（产品用 _layout.scale）
  const stand0 = standFrames[0] || j.frames[0];
  const torsoH0 = j.gold.baseline.torsoHeight;
  const scale = Math.max(0.7, Math.min(2.8, torsoH0 / 0.133));

  console.log(`\n=== ${act}  scale=${scale.toFixed(3)} torsoH=${torsoH0.toFixed(4)} actionFrames=${actionFrames.length} stillFrames=${standFrames.length} ===`);

  // 锚点：产品固定布局 = 站立帧 torsoBase(真人系) + scale
  const standTorso = torsoReal(stand0);
  const standGround = groundReal(stand0);
  const mCenter = stand0.anchor.torsoBase; // 模型躯干中心（定尺，不随体型缩放）

  for (const id of ARM_IDS) {
    const p = POINTS.find(q => q.id === id);
    if (!p) continue;
    const base = p.anchor === 'ground' ? standGround : standTorso;
    // _pointScale 的边界收窄
    let sp = scale;
    if (p.dx > 0) sp = Math.min(sp, (0.98 - base.x) / p.dx);
    else if (p.dx < 0) sp = Math.min(sp, (0.02 - base.x) / p.dx);
    if (p.dy > 0) sp = Math.min(sp, (0.98 - base.y) / p.dy);
    else if (p.dy < 0) sp = Math.min(sp, (0.02 - base.y) / p.dy);
    sp = Math.max(0.4, sp);
    const pos = { x: base.x + p.dx * sp, y: base.y + p.dy * sp };
    const jReal = p.joint === 'LW' ? 15 : 16;
    // 新 landmarkScreen(jReal)：交叉后的 BONE_OF ⇒ 旧 proj 的对侧
    const jModelKey = jReal === 15 ? 'RW' : 'LW';

    const dReal = actionFrames.map(f => { const q = f.p[jReal]; return inside(p, pos, { x: q[0], y: q[1] }, sp); });
    const dModel = actionFrames.map(f => { const q = f.proj && f.proj[jModelKey]; return q ? inside(p, pos, q, sp) : NaN; }).filter(isFinite);
    const dStandReal = standFrames.map(f => { const q = f.p[jReal]; return inside(p, pos, { x: q[0], y: q[1] }, sp); });
    const dStandModel = standFrames.map(f => { const q = f.proj && f.proj[jModelKey]; return q ? inside(p, pos, q, sp) : NaN; }).filter(isFinite);

    // 动作帧中模型手腕相对模型躯干中心的横向/纵向偏移
    const mOffX = actionFrames.map(f => { const q = f.proj && f.proj[jModelKey]; return q ? q.x - mCenter.x : NaN; }).filter(isFinite);
    const mOffY = actionFrames.map(f => { const q = f.proj && f.proj[jModelKey]; return q ? q.y - mCenter.y : NaN; }).filter(isFinite);
    const ptOffX = pos.x - mCenter.x, ptOffY = pos.y - mCenter.y;
    const sx = stat(mOffX), sy = stat(mOffY);

    console.log(`  ${id.padEnd(12)} pos=(${pos.x.toFixed(3)},${pos.y.toFixed(3)}) s=${sp.toFixed(3)}  相对模型中心 dx=${ptOffX.toFixed(3)} dy=${ptOffY.toFixed(3)}`);
    console.log(`      模型手腕动作帧偏移  dx med=${f3(sx.med)} [${f3(sx.p10)},${f3(sx.p90)}]  dy med=${f3(sy.med)} [${f3(sy.p10)},${f3(sy.p90)}]  ⇒ 点比手腕偏外 ${(ptOffX - sx.med).toFixed(3)} / 纵向差 ${(ptOffY - sy.med).toFixed(3)}`);
    console.log(`      minDist 真人系 act=${f3(Math.sqrt(Math.min(...dReal)))} stand=${f3(Math.sqrt(Math.min(...dStandReal)))} | 模型系 act=${f3(Math.sqrt(Math.min(...dModel)))} stand=${f3(Math.sqrt(Math.min(...dStandModel)))}`);
  }
}
