/**
 * eval-arm-model-points.cjs —— 用昨天真机同步 fixture 评估「模型投影系」上举点位
 * ---------------------------------------------------------------------------
 * 采集时 BONE_OF 未交叉，故交叉后新 landmarkScreen(15)=旧 proj.RW、
 * 新 landmarkScreen(16)=旧 proj.LW；模型躯干中心 = anchor.torsoBase（定尺）。
 * 评估：动作帧 minDist<1 命中率、站立帧误触、对侧串台。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const FIXDIR = path.join(__dirname, 'fixtures');

const CAND = {
  // 2026-12-24 单臂上举改 raisedHandScreen(side) 自适应锚，此处为参考取景等效坐标
  leftUpper:   { dx: -0.135, dy: -0.142, rx: 0.085, ry: 0.060 },
  rightUpper:  { dx:  0.132, dy: -0.142, rx: 0.085, ry: 0.060 },
  bothLeftUp:  { dx: -0.125, dy: -0.225, rx: 0.075, ry: 0.050 },
  bothRightUp: { dx:  0.100, dy: -0.210, rx: 0.075, ry: 0.050 },
};
const OWNER = { leftUpper: 'LW', rightUpper: 'RW', bothLeftUp: 'LW', bothRightUp: 'RW' };
const ACTS = ['leftraise', 'rightraise', 'bothraise', 'armstretch'];

function modelJoint(f, key) {
  const p = f.proj;
  if (!p) return null;
  if (key === 'LW') return p.RW;   // BONE_OF 交叉后
  if (key === 'RW') return p.LW;
  return null;
}
function dist(cfg, base, j) {
  const dx = (j.x - (base.x + cfg.dx)) / cfg.rx;
  const dy = (j.y - (base.y + cfg.dy)) / cfg.ry;
  return Math.hypot(dx, dy);
}

const data = {};
for (const act of ACTS) {
  const j = JSON.parse(fs.readFileSync(path.join(FIXDIR, `points-${act}-2026-12-21.json`), 'utf8'));
  const t0 = j.frames[0].t;
  const aFrom = t0 + j.gold.actionFromMs, aTo = t0 + j.gold.actionToMs;
  const base = j.frames[0].anchor.torsoBase; // 固定布局：模型躯干中心
  data[act] = {
    action: j.frames.filter(f => f.t >= aFrom && f.t <= aTo && f.proj),
    // 排除「真人已站定、模型投影尚未收敛」的坏帧（如 bothraise t=18118 模型手仍在肩高）
    stand: j.frames.filter(f => f.still && f.proj && f.proj.shoulderMid &&
      Math.abs(f.p[15][1] - f.p[11][1]) > 0.02 && Math.abs(f.p[16][1] - f.p[12][1]) > 0.02 &&
      f.proj.LW.y > f.proj.shoulderMid.y + 0.02 && f.proj.RW.y > f.proj.shoulderMid.y + 0.02),
    base,
  };
}

const pairs = [
  ['leftraise', 'leftUpper', 'LW', 'rightUpper'],
  ['rightraise', 'rightUpper', 'RW', 'leftUpper'],
  ['bothraise', 'bothLeftUp', 'LW', 'bothRightUp'],
  ['bothraise', 'bothRightUp', 'RW', 'bothLeftUp'],
];

let allOk = true;
for (const [act, id, key, peerId] of pairs) {
  const cfg = CAND[id], peer = CAND[peerId];
  const d = data[act];
  const actOwn = d.action.map(f => dist(cfg, d.base, modelJoint(f, key)));
  const actPeer = d.action.map(f => dist(peer, d.base, modelJoint(f, key)));
  const standAll = ACTS.reduce((acc, a) => acc.concat(
    data[a].stand.map(f => Math.min(
      dist(cfg, data[a].base, modelJoint(f, 'LW')),
      dist(cfg, data[a].base, modelJoint(f, 'RW'))))), []);
  const hit = actOwn.filter(v => v < 1).length;
  const standHit = standAll.filter(v => v < 1).length;
  const peerHit = actPeer.filter(v => v < 1).length;
  const ok = hit > 0 && standHit === 0 && peerHit === 0;
  allOk = allOk && ok;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${act}/${id}  ownMin=${Math.min(...actOwn).toFixed(3)} hit=${hit}/${actOwn.length}  standMin=${Math.min(...standAll).toFixed(3)} standHit=${standHit}  peerMin=${Math.min(...actPeer).toFixed(3)} peerHit=${peerHit}`);
}
console.log('\n=== ' + (allOk ? 'ALL PASS' : 'HAS FAIL') + ' ===');
process.exit(allOk ? 0 : 1);
