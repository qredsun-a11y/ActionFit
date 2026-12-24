/**
 * verify-point-layout.cjs —— 离线校验奖励点布局（零浏览器零真人）
 * ---------------------------------------------------------------------------
 * 用真机采集的真实角色几何（见 tools/qa/probe-point-geometry.cjs 输出），
 * 校验奖励点设计是否成立，并支持按躯干高缩放后的多档体型。
 *
 * 校验项：
 *   1. 点位是否在画面内
 *   2. 站立不动时判定关节到点位的距离 > 1（站着不能命中，必须做动作）
 *   3. 做出目标动作后判定关节应进入点位（距离 <= 1）
 *   4. 点位与判定关节必须分离（分离 = 判定非恒真）
 *
 * 用法：
 *   node tools/qa/verify-point-layout.cjs                         # 默认参考档 torsoH=0.133
 *   node tools/qa/verify-point-layout.cjs --torsoH=0.133,0.221,0.35
 */
'use strict';

// ── 真机采集的真实几何（归一化屏幕坐标，y 向下，2026-12-21 采集） ──
// ★ 2026-12-22 手臂关节改为「真人镜像系」（对旧模型投影系做 x→1-x）：
//   landmarkScreen() 已与 BONE_MAP 同步交叉，真人左臂/左腕投影在屏幕左。
//   脚组权威口径见 foot-eval-core.cjs / verify-foot-plan.cjs（本文件脚点仅作参考）。
const GEO = {
  NOSE: { x: 0.522, y: 0.313 },
  LS:   { x: 0.430, y: 0.380 },   // 真人左肩（屏幕左）
  RS:   { x: 0.608, y: 0.396 },
  LE:   { x: 0.381, y: 0.437 },
  RE:   { x: 0.669, y: 0.430 },
  LW:   { x: 0.385, y: 0.413 },
  RW:   { x: 0.581, y: 0.391 },
  LH:   { x: 0.458, y: 0.521 },
  RH:   { x: 0.542, y: 0.521 },
  hipMid: { x: 0.500, y: 0.521 },   // 与 reward-points.js _joint('hipMid') 同源
  LK:   { x: 0.429, y: 0.624 },
  RK:   { x: 0.584, y: 0.633 },
  LA:   { x: 0.509, y: 0.715 },
  RA:   { x: 0.558, y: 0.721 },
};

// ── 点位定义（与 js/reward-points.js 保持同步） ──
// ★ 设计原则：点位 = 【动作做完时手脚该在的目标位】，不是「手现在在哪」。
//   站着时手脚不在目标位 → 站着不命中；做对动作才命中。这才有玩法。
// ★ 锚点分三种：
//   'torso'  躯干中心（肩中点+髋中点的中间）→ 抬手/展臂/抬脚用，按 torsoH 缩放。
//   'ground' 双踝中点 → 跳跃/下蹲用。
//             角色整体升降时脚不动，头/髋相对脚位移 → 距离缩短 → 命中。
//             若锚躯干则相对距离恒定 → 死锁（永远碰不到）。
//   'model'  3D 模型投影躯干中心（定尺，不随体型缩放）→ 上举四点位用，
//             与 landmarkScreen() 同源，保证画面点位置 == 模型手腕可达位置。
// ★ 镜像（2026-12-22）：统一真人镜像系「左负右正」，与 js/reward-points.js 同步。
const POINTS = [
  // 单臂上举两类（2026-12-24 改 raisedHandScreen(side) 自适应锚，dx/dy 为相对纯上举落点的偏移）
  { id: 'leftUpper',  anchor: 'model',  joint: 'LW',   dx: 0, dy: 0.006, rx: 0.085, ry: 0.060, side: 'L' },
  { id: 'rightUpper', anchor: 'model',  joint: 'RW',   dx: 0, dy: 0.006, rx: 0.085, ry: 0.060, side: 'R' },
  { id: 'bothLeftUp',  anchor: 'model',  joint: 'LW',   dx: -0.150, dy: -0.200, rx: 0.075, ry: 0.050 },
  { id: 'bothRightUp', anchor: 'model',  joint: 'RW',   dx:  0.100, dy: -0.210, rx: 0.075, ry: 0.050 },
  // 展臂平举：腕到体侧外。必须够外，否则站着（手贴身）就已命中。
  { id: 'leftSide',   anchor: 'torso',  joint: 'LW',   dx: -0.200, dy: -0.054, rx: 0.070, ry: 0.060 },
  { id: 'rightSide',  anchor: 'torso',  joint: 'RW',   dx:  0.185, dy: -0.054, rx: 0.070, ry: 0.060 },
  // 抬脚：踝上提 0.192 的位置（2026-12-23 右脚点再左移到 +0.016：左 -0.050 / 右 +0.016）
  { id: 'leftFoot',   anchor: 'torso',  joint: 'LA',   dx: -0.050, dy:  0.192, rx: 0.030, ry: 0.055 },
  { id: 'rightFoot',  anchor: 'torso',  joint: 'RA',   dx:  0.016, dy:  0.192, rx: 0.030, ry: 0.055 },
  // 下蹲：髋下降 0.14 后的位置（锚地面）
  { id: 'lowCenter',  anchor: 'ground', joint: 'hipMid', dx: 0,    dy: -0.145, rx: 0.075, ry: 0.075 },
  // 跳起：鼻尖上升 0.13 后的位置（锚地面）
  { id: 'highCenter', anchor: 'ground', joint: 'NOSE', dx:  0,     dy: -0.572, rx: 0.075, ry: 0.060 },
];

// ── 锚点基准 ──
const TORSO = {
  x: (GEO.LS.x + GEO.RS.x) / 2,
  y: (GEO.LS.y + GEO.RS.y) / 2,
};
const HIP = { x: (GEO.LH.x + GEO.RH.x) / 2, y: (GEO.LH.y + GEO.RH.y) / 2 };
const BASE = { x: (TORSO.x + HIP.x) / 2, y: (TORSO.y + HIP.y) / 2 };   // 躯干基准
// 地面基准 = 模型根节点（脚底）。
// ★ 根节点不随骨骼姿态变化（抬腿/下蹲不影响），
//   而躯干基准会随下蹲一起下沉 → 若低点锚躯干则相对距离恒定 → 死锁。
const GROUND = { x: 0.522, y: 0.755 };
// 模型投影系参考几何（2026-12-21 真机同步 fixture 站姿模型投影，定尺）。
// ★ BONE_OF 已交叉：LANDMARK_SCREEN(15/LW)=旧 proj.RW（屏幕左）、(16/RW)=旧 proj.LW（屏幕右）
const MODEL_BASE = { x: 0.499, y: 0.429 };
const MODEL_STAND = {
  LW: { x: MODEL_BASE.x - 0.192, y: MODEL_BASE.y + 0.037 },
  RW: { x: MODEL_BASE.x + 0.181, y: MODEL_BASE.y + 0.033 },
};
const MODEL_ACTION = {
  leftraise:  { LW: { x: MODEL_BASE.x - 0.164, y: MODEL_BASE.y - 0.115 } },
  rightraise: { RW: { x: MODEL_BASE.x + 0.135, y: MODEL_BASE.y - 0.177 } },
  bothraise:  {
    LW: { x: MODEL_BASE.x - 0.121, y: MODEL_BASE.y - 0.238 },
    RW: { x: MODEL_BASE.x + 0.091, y: MODEL_BASE.y - 0.215 },
  },
};

const REF_TORSO_H = +(HIP.y - TORSO.y).toFixed(4);   // ≈0.133
const SCALE_MIN = 0.7, SCALE_MAX = 2.8;

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function scaleOf(th) { return clamp(th / REF_TORSO_H, SCALE_MIN, SCALE_MAX); }
// ★ 2026-12-24 单臂上举自适应锚在 540×1080 参考取景下的等效躯干相对坐标
const RAISE_REF = { L: { dx: -0.135, dy: -0.142 }, R: { dx: 0.132, dy: -0.142 } };
function anchorOf(p) {
  if (p.anchor === 'model') return p.side
    ? { x: MODEL_BASE.x + RAISE_REF[p.side].dx, y: MODEL_BASE.y + RAISE_REF[p.side].dy }
    : MODEL_BASE;
  return p.anchor === 'ground' ? GROUND : BASE;
}

/** 与 reward-points.js 的 _pointScale 同源：ground/model 定尺，torso 收窄到画面内 */
function scaleFor(p, s, a) {
  if (p.anchor === 'ground' || p.anchor === 'model') return 1;
  let sp = s;
  if (p.dx > 0) sp = Math.min(sp, (0.98 - a.x) / p.dx);
  else if (p.dx < 0) sp = Math.min(sp, (0.02 - a.x) / p.dx);
  if (p.dy > 0) sp = Math.min(sp, (0.98 - a.y) / p.dy);
  else if (p.dy < 0) sp = Math.min(sp, (0.02 - a.y) / p.dy);
  return Math.max(0.4, sp);
}

/** 与 reward-points.js 的 _pointPos 同源 */
function pointPos(p, s) {
  const a = anchorOf(p);
  const sp = p.side ? 1 : scaleFor(p, s, a);
  return {
    x: a.x + p.dx * sp, y: a.y + p.dy * sp,
    rx: p.rx * sp, ry: p.ry * sp, s: sp,
  };
}

/** 体型放大 s 倍后，关节相对锚点的位移也放大 s 倍；动作位移同理 */
function jointAfter(p, s, action) {
  if (p.anchor === 'model') {
    return (action && MODEL_ACTION[action] && MODEL_ACTION[action][p.joint])
      || MODEL_STAND[p.joint];
  }
  const a = anchorOf(p);
  const sp = scaleFor(p, s, a);
  const j0 = GEO[p.joint];
  const j = { x: a.x + (j0.x - a.x) * sp, y: a.y + (j0.y - a.y) * sp };
  switch (action) {
    case 'leftraise':   return { x: j.x + 0.095 * sp, y: j.y - 0.125 * sp };
    case 'rightraise':  return { x: j.x - 0.095 * sp, y: j.y - 0.115 * sp };
    case 'bothraise': {
      // 双手举过头：坐标捕获反推的真机手腕实际位置（真人镜像系参考体型）
      //   左手 base-0.114 / dy=-0.085、右手 base+0.129 / dy=-0.080。
      // 点位在 ∓0.120 / dy=-0.090，与手腕留 ~0.006 差，避免恒等命中。
      if (p.id === 'bothLeftUp')  return { x: a.x - 0.114 * sp, y: a.y - 0.085 * sp };
      if (p.id === 'bothRightUp') return { x: a.x + 0.129 * sp, y: a.y - 0.080 * sp };
      return j;
    }
    case 'armstretch':  return p.id === 'leftSide'
      ? { x: j.x - 0.070 * sp, y: j.y - 0.010 * sp }
      : { x: j.x + 0.110 * sp, y: j.y - 0.010 * sp };
    case 'walk':
    case 'run':         return p.id === 'leftFoot'
      ? { x: j.x - 0.030 * sp, y: j.y - 0.075 * sp }
      : { x: j.x + 0.030 * sp, y: j.y - 0.075 * sp };
    case 'squat':       return { x: j.x, y: j.y + 0.14 * sp };
    case 'jump':        return { x: j.x, y: j.y - 0.13 * sp };
    default:            return j;
  }
}

function dist(joint, pt) {
  return Math.hypot((joint.x - pt.x) / pt.rx, (joint.y - pt.y) / pt.ry);
}

const ACT = {
  leftUpper: 'leftraise', rightUpper: 'rightraise',
  bothLeftUp: 'bothraise', bothRightUp: 'bothraise',
  leftSide: 'armstretch', rightSide: 'armstretch',
  leftFoot: 'walk', rightFoot: 'walk',
  lowCenter: 'squat', highCenter: 'jump',
};
const DESC = {
  leftUpper: '左肩上方', rightUpper: '右肩上方',
  bothLeftUp: '双举左上', bothRightUp: '双举右上',
  leftSide: '躯干左侧', rightSide: '躯干右侧',
  leftFoot: '脚踝外侧', rightFoot: '脚踝外侧',
  lowCenter: '髋部下方', highCenter: '头顶上方',
};

function parseTorsoHs() {
  const args = process.argv.slice(2);
  let raw = null;
  args.forEach((a) => { if (a.indexOf('--torsoH=') === 0) raw = a.slice('--torsoH='.length); });
  if (!raw) return [REF_TORSO_H];
  const list = raw.split(',').map(Number).filter((v) => Number.isFinite(v) && v > 0);
  return list.length ? list : [REF_TORSO_H];
}

let fail = 0;
const torsoHs = parseTorsoHs();

console.log('=== 奖励点布局多档校验（按躯干高缩放）===');
console.log(`参考躯干高=${REF_TORSO_H}  s=clamp(torsoH/REF, ${SCALE_MIN}, ${SCALE_MAX})`);
console.log(`躯干基准 (${BASE.x.toFixed(3)}, ${BASE.y.toFixed(3)})   地面基准 (${GROUND.x.toFixed(3)}, ${GROUND.y.toFixed(3)})`);

torsoHs.forEach((th) => {
  const s = scaleOf(th);
  console.log('');
  console.log(`========== torsoH=${th}  s=${s.toFixed(3)} ==========`);

  console.log('');
  console.log('1. 点位屏幕位置（需 0.02~0.98）');
  POINTS.forEach((p) => {
    const c = pointPos(p, s);
    const inScreen = c.x >= 0.02 && c.x <= 0.98 && c.y >= 0.02 && c.y <= 0.98;
    if (!inScreen) fail++;
    console.log(`${p.id.padEnd(12)} (${c.x.toFixed(3)}, ${c.y.toFixed(3)})  r=(${c.rx.toFixed(3)},${c.ry.toFixed(3)})  锚=${p.anchor.padEnd(7)} ${DESC[p.id].padEnd(8)} ${inScreen ? '✓在画面内' : '✗出画面'}`);
  });

  console.log('');
  console.log('2. 站立不动时判定关节到点位的距离（需 > 1）');
  POINTS.forEach((p) => {
    const pt = pointPos(p, s);
    const dNew = dist(jointAfter(p, s, null), pt);
    const dOld = dist(jointAfter(p, s, null), pointPos(p, 1));
    const ok = dNew > 1;
    if (!ok) fail++;
    const tag = s === 1 ? '' : `  [旧固定点位=${dOld.toFixed(2)}]`;
    console.log(`${p.id.padEnd(12)} 判定=${p.joint.padEnd(5)} 距离=${dNew.toFixed(2)}  ${ok ? '✓需动作才能命中' : '✗站着就命中'}${tag}`);
  });

  console.log('');
  // 脚组参考几何（GEO.LA/RA 为旧模型投影系残余，与现行真人镜像系不一致），
  // 其动作命中判定以真机 fixture 十一档为准：verify-foot-plan.cjs --only=P5。
  const FOOT_DEFER = new Set(['leftFoot', 'rightFoot']);
  console.log('3. 做出目标动作后应命中（需 <= 1；脚组以 verify-foot-plan.cjs 为准）');
  POINTS.forEach((p) => {
    if (FOOT_DEFER.has(p.id)) {
      console.log(`${p.id.padEnd(12)} walk        脚组权威口径 → verify-foot-plan.cjs --only=P5（十一档）`);
      return;
    }
    const action = ACT[p.id];
    const pt = pointPos(p, s);
    const dNew = dist(jointAfter(p, s, action), pt);
    const dOld = dist(jointAfter(p, s, action), pointPos(p, 1));
    const hit = dNew <= 1;
    if (!hit) fail++;
    const tag = s === 1 ? '' : `  [旧固定点位=${dOld.toFixed(2)}]`;
    console.log(`${p.id.padEnd(12)} ${action.padEnd(11)} 动作后距离=${dNew.toFixed(2)}  ${hit ? '✓可命中' : '✗够不到'}${tag}`);
  });

  console.log('');
  console.log('4. 点位与判定关节分离度（需 > 0.03×s，防恒真命中）');
  POINTS.forEach((p) => {
    const c = pointPos(p, s);
    const j = jointAfter(p, s, null);
    const d = Math.hypot(j.x - c.x, j.y - c.y);
    const st = 0.03 * scaleFor(p, s, anchorOf(p));
    const ok = d > st;
    if (!ok) fail++;
    console.log(`${p.id.padEnd(12)} 像素距=${d.toFixed(3)} 阈值=${st.toFixed(3)}  ${ok ? '✓已分离' : '✗重合(恒命中)'}`);
  });
});

console.log('');
console.log(fail === 0 ? '=== 全部通过 ===' : `=== ${fail} 项未通过 ===`);
process.exit(fail === 0 ? 0 : 1);
