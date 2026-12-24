/**
 * eval-raise-point-grid.cjs —— 用真机 8 组 fixture 离线搜索单臂上举奖励区最优参数（L2 零浏览器零真人）
 * ---------------------------------------------------------------------------
 * 口径：与 reward-points.js 一致，anchor:'model'，点相对 _modelTorsoBase() 固定偏移，
 *       判定关节 = landmarkScreen(15/16)（fixture 中 BONE_OF 已交叉：LW→proj.RW，RW→proj.LW）。
 * 姿态分类（按真人骨架）：
 *   - pureRaise：目标腕高于肩，且深度不过分前探（dz >= -0.25）→ 「手臂上举」
 *   - forwardSweep：目标腕高于肩，且明显前探（dz < -0.25）→ 「上举后向前划」
 *   - stand：fixture 的 still 帧
 *   - peer：另一只手臂上举动作的目标腕（串台检查）
 * 约束：stand / peer 距离 >= 1.3，pureRaise 命中率尽量高，forwardSweep 兼容。
 *
 * 用法：node tools/qa/eval-raise-point-grid.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const FIXDIR = path.join(__dirname, 'fixtures');

const CUR = {
  leftUpper:  { dx: -0.150, dy: -0.140, rx: 0.075, ry: 0.055 },
  rightUpper: { dx:  0.140, dy: -0.175, rx: 0.075, ry: 0.050 },
};

function load(act) {
  const j = JSON.parse(fs.readFileSync(path.join(FIXDIR, `points-${act}-2026-12-21.json`), 'utf8'));
  const t0 = j.frames[0].t;
  const base = j.frames[0].anchor.torsoBase;
  return {
    base,
    act: j.frames.filter(f => f.t >= t0 + j.gold.actionFromMs && f.t <= t0 + j.gold.actionToMs && f.proj),
    stand: j.frames.filter(f => f.still && f.proj),
  };
}
function modelW(f, side) {
  // BONE_OF 交叉：真人左腕(15) → 模型右腕(proj.RW)；真人右腕(16) → proj.LW
  return f.proj[side === 'L' ? 'RW' : 'LW'];
}
function dist(cfg, base, w) {
  return Math.hypot((w.x - (base.x + cfg.dx)) / cfg.rx, (w.y - (base.y + cfg.dy)) / cfg.ry);
}

const D = {
  leftraise: load('leftraise'), rightraise: load('rightraise'),
  bothraise: load('bothraise'), armstretch: load('armstretch'),
  walk: load('walk'), run: load('run'), jump: load('jump'), squat: load('squat'),
};

function dataset(side) {
  const isL = side === 'L';
  const own = isL ? 15 : 16, sh = isL ? 11 : 12;
  const actName = isL ? 'leftraise' : 'rightraise';
  const peerName = isL ? 'rightraise' : 'leftraise';
  const d = D[actName];
  const wrap = (d0, frames) => frames.map(f => {
    const w = modelW(f, side);
    return w ? { base: d0.base, w } : null;
  }).filter(Boolean);
  const pure = [], sweep = [];
  d.act.forEach(f => {
    const w = f.p[own], s = f.p[sh];
    if (!w || !s || w[1] >= s[1] - 0.02) return;   // 腕需高于肩
    const dz = w[2] - s[2];
    const mw = modelW(f, side);
    if (!mw) return;
    (dz >= -0.25 ? pure : sweep).push({ base: d.base, w: mw });
  });
  const stand = Object.values(D).flatMap(x => wrap(x, x.stand));
  const peer = wrap(D[peerName], D[peerName].act);
  const other = ['bothraise', 'armstretch', 'walk', 'run', 'jump', 'squat']
    .flatMap(k => wrap(D[k], D[k].act));
  return { pure, sweep, stand, peer, other, base: d.base };
}

for (const side of ['L', 'R']) {
  const S = dataset(side);
  const id = side === 'L' ? 'leftUpper' : 'rightUpper';
  const cur = CUR[id];
  const stat = (cfg, arr) => {
    const ds = arr.map(o => dist(cfg, o.base, o.w));
    return { min: Math.min(...ds), hit: ds.filter(v => v <= 1).length / ds.length, n: ds.length };
  };
  console.log(`\n===== ${id} (${side}) base=(${S.base.x.toFixed(3)},${S.base.y.toFixed(3)}) =====`);
  console.log('当前点', cur);
  for (const k of ['pure', 'sweep', 'stand', 'peer', 'other']) {
    const st = stat(cur, S[k]);
    console.log(`  ${k.padEnd(7)} n=${String(st.n).padStart(3)} 命中率=${(st.hit * 100).toFixed(0)}%  min=${st.min.toFixed(2)}`);
  }
  const pureX = S.pure.map(o => o.w.x - o.base.x), pureY = S.pure.map(o => o.w.y - o.base.y);
  const sweepX = S.sweep.map(o => o.w.x - o.base.x), sweepY = S.sweep.map(o => o.w.y - o.base.y);
  console.log('  pure   dx', Math.min(...pureX).toFixed(3), '~', Math.max(...pureX).toFixed(3),
    ' dy', Math.min(...pureY).toFixed(3), '~', Math.max(...pureY).toFixed(3));
  console.log('  sweep  dx', Math.min(...sweepX).toFixed(3), '~', Math.max(...sweepX).toFixed(3),
    ' dy', Math.min(...sweepY).toFixed(3), '~', Math.max(...sweepY).toFixed(3));

  // 网格搜索：优先 pure 命中率，其次 sweep 兼容，严格 stand/peer 防误触
  let best = null;
  const dx0 = side === 'L' ? -0.140 : 0.120;
  for (let dx = dx0 - 0.045; dx <= dx0 + 0.045; dx += 0.005) {
    for (let dy = -0.205; dy <= -0.135; dy += 0.005) {
      for (let rx = 0.075; rx <= 0.120; rx += 0.005) {
        for (let ry = 0.050; ry <= 0.080; ry += 0.005) {
          const cfg = { dx: +dx.toFixed(3), dy: +dy.toFixed(3), rx: +rx.toFixed(3), ry: +ry.toFixed(3) };
          const p = stat(cfg, S.pure), sw = stat(cfg, S.sweep);
          const st = stat(cfg, S.stand), pe = stat(cfg, S.peer), ot = stat(cfg, S.other);
          if (st.min < 1.25 || pe.min < 1.30) continue;
          const score = p.hit * 100 + sw.hit * 20 + Math.min(st.min, 3) * 2 + Math.min(pe.min, 3) * 1.5
            - Math.abs(dx - dx0) * 20 - Math.abs(rx - 0.09) * 10;
          if (!best || score > best.score) best = { cfg, score, p, sw, st, pe, ot };
        }
      }
    }
  }
  if (best) {
    console.log('  推荐', best.cfg, `score=${best.score.toFixed(1)}`);
    for (const k of ['p', 'sw', 'st', 'pe', 'ot']) {
      console.log(`    ${k} 命中率=${(best[k].hit * 100).toFixed(0)}% min=${best[k].min.toFixed(2)}`);
    }
  } else console.log('  无满足约束的点位');
}
