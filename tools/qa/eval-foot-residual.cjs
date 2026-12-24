/**
 * eval-foot-residual.cjs —— 评估消除脚点残留偏移的补偿方案（零浏览器零真人）
 * 对比：
 *   base  = 方案 B 现状（脚点按 torsoBase + dx*sp 定位）
 *   fixed = 脚点水平补偿 footCenterDx = (真人双踝中点 - 真人躯干中心) - dxMid*sp，
 *           使脚点中心与 T(真人双踝中点) 重合（判定与视觉同源居中）
 * POINTS 常量零改动；补偿量由校准帧真人骨架自动导出。
 * 输出：各动作走/跑命中、站立误触、两椭圆净距、相对模型踝偏移。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const DIR = path.join(__dirname, 'fixtures');
const ACTS = ['leftraise', 'rightraise', 'bothraise', 'armstretch', 'walk', 'run', 'jump', 'squat'];
const REF_TORSO_H = 0.133;
const DX = { leftFoot: -0.050, rightFoot: 0.016 };
const RX = 0.030, RY = 0.055, DY = 0.192;
const mid = (p, i, k) => ({ x: (p[i][0] + p[k][0]) / 2, y: (p[i][1] + p[k][1]) / 2 });
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const T_apply = (T, q) => ({ x: T.ax * q.x + T.tx, y: T.ay * q.y + T.ty });

function fitFromStill(f) {
  const p = f.p, pr = f.proj;
  const hSh = mid(p, 11, 12), hHp = mid(p, 23, 24);
  const hTorso = { x: (hSh.x + hHp.x) / 2, y: (hSh.y + hHp.y) / 2 };
  const hGround = mid(p, 27, 28);
  const hW = Math.abs(p[15][0] - p[16][0]);
  const mW = Math.abs(pr.RW.x - pr.LW.x);
  const mTorso = { x: (pr.shoulderMid.x + pr.hipMid.x) / 2, y: (pr.shoulderMid.y + pr.hipMid.y) / 2 };
  const mG = { x: (pr.LA.x + pr.RA.x) / 2, y: (pr.LA.y + pr.RA.y) / 2 };
  const ax = clamp(mW / hW, 0.5, 1.5);
  const ay = clamp((mG.y - mTorso.y) / (hGround.y - hTorso.y), 0.5, 1.5);
  const T = { ax, ay, tx: mG.x - ax * hGround.x, ty: mG.y - ay * hGround.y };
  const torsoH = Math.abs(hHp.y - hSh.y);
  const sp = clamp(torsoH / REF_TORSO_H, 0.7, 2.8);
  const dxMid = (DX.leftFoot + DX.rightFoot) / 2;
  const comp = (hGround.x - hTorso.x) - dxMid * sp;
  return { T, sp, comp, hTorso, hGround, mG };
}

function evalSet(act, fixed) {
  const j = JSON.parse(fs.readFileSync(path.join(DIR, `points-${act}-2026-12-21.json`), 'utf8'));
  const stand = j.frames.find(f => f.still && f.proj && f.p);
  const { T, sp, comp, hTorso, hGround, mG } = fitFromStill(stand);
  const t0 = j.frames[0].t, win = [t0 + j.gold.actionFromMs, t0 + j.gold.actionToMs];
  const posOf = (id, p) => {
    const base = T_apply(T, { x: hTorso.x + (fixed ? comp : 0) + DX[id] * sp, y: hTorso.y + DY * sp });
    return base;
  };
  const inside = (id, p) => {
    const pos = posOf(id, p);
    const jt = T_apply(T, { x: p[id === 'leftFoot' ? 27 : 28][0], y: p[id === 'leftFoot' ? 27 : 28][1] });
    return Math.hypot((jt.x - pos.x) / (RX * sp * T.ax), (jt.y - pos.y) / (RY * sp * T.ay)) <= 1;
  };
  const actFrames = j.frames.filter(f => !f.still && f.t >= win[0] && f.t <= win[1] && f.p);
  const stillFrames = j.frames.filter(f => f.still && f.p);
  let hit = 0, bothHit = 0;
  for (const f of actFrames) {
    const l = inside('leftFoot', f.p), r = inside('rightFoot', f.p);
    if (l || r) hit++;
    if (l && r) bothHit++;
  }
  let stillHit = 0;
  for (const f of stillFrames) if (inside('leftFoot', f.p) || inside('rightFoot', f.p)) stillHit++;
  const left = posOf('leftFoot', stand.p), right = posOf('rightFoot', stand.p);
  const center = { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 };
  const gap = Math.abs(right.x - left.x) - 2 * RX * sp * T.ax;
  return {
    act: act, T: T, sp: +sp.toFixed(3), comp: +comp.toFixed(4),
    hit: hit, bothHit: bothHit, actN: actFrames.length,
    stillHit: stillHit, stillN: stillFrames.length,
    offModelPx: +((center.x - mG.x) * 393).toFixed(1),
    offHumanPx: +((center.x - T_apply(T, hGround).x) * 393).toFixed(1),
    gapPx: +(gap * 393).toFixed(1),
  };
}

console.log('=== 脚点残留偏移补偿评估（8 组真机 fixture，393px 舞台）===\n');
for (const act of ACTS) {
  const a = evalSet(act, false), b = evalSet(act, true);
  console.log(act.padEnd(11),
    `base: hit ${String(a.hit).padStart(3)}/${a.actN} still ${a.stillHit}/${a.stillN} offModel ${String(a.offModelPx).padStart(6)}px offHuman ${String(a.offHumanPx).padStart(6)}px gap ${a.gapPx}px`,
    '|',
    `fixed: hit ${String(b.hit).padStart(3)}/${b.actN} still ${b.stillHit}/${b.stillN} offModel ${String(b.offModelPx).padStart(6)}px offHuman ${String(b.offHumanPx).padStart(6)}px gap ${b.gapPx}px`);
}
