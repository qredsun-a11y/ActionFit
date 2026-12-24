/**
 * eval-affine-mapping.cjs —— 离线评估「真人骨架 → 3D 模型投影」仿射映射（零浏览器零真人）
 * 数据源：8 组真机 fixture 的 p（真人镜像 33 点）与 proj（模型关节投影）。
 * 用站立帧拟合 T=(ax,ay,tx,ty)，在全部帧上量化 T(真人关节) 与模型投影的误差。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const DIR = path.join(__dirname, 'fixtures');
const ACTS = ['leftraise', 'rightraise', 'bothraise', 'armstretch', 'walk', 'run', 'jump', 'squat'];
// ★ BONE_OF 交叉：真人左腕(15)→模型右腕(RW)、真人右腕(16)→模型左腕(LW)；
//   真人左踝(27)→模型右脚(RA)、真人右踝(28)→模型左脚(LA)。
const J = { NOSE: 0, LS: 11, RS: 12, LW: 15, RW: 16, LA: 27, RA: 28 };
const PROJ_OF = { NOSE: 'NOSE', LW: 'RW', RW: 'LW', LA: 'RA', RA: 'LA' };
const mid = (p, i, k) => ({ x: (p[i][0] + p[k][0]) / 2, y: (p[i][1] + p[k][1]) / 2 });
const humanOf = (p, key) => {
  if (key === 'shoulderMid') return mid(p, 11, 12);
  if (key === 'hipMid') return mid(p, 23, 24);
  if (key === 'ankleMid') return mid(p, 27, 28);
  return { x: p[J[key]][0], y: p[J[key]][1] };
};
const modelOf = (pr, key) => {
  if (key === 'ankleMid') return { x: (pr.LA.x + pr.RA.x) / 2, y: (pr.LA.y + pr.RA.y) / 2 };
  return pr[PROJ_OF[key] || key];
};
const KEYS = ['NOSE', 'LW', 'RW', 'LA', 'RA', 'hipMid', 'shoulderMid'];

const data = ACTS.map(a => JSON.parse(fs.readFileSync(path.join(DIR, `points-${a}-2026-12-21.json`), 'utf8')));

/** 站立帧拟合三种映射 */
function fit(f, mode) {
  const p = f.p, pr = f.proj;
  const hT = { x: (humanOf(p, 'shoulderMid').x + humanOf(p, 'hipMid').x) / 2,
               y: (humanOf(p, 'shoulderMid').y + humanOf(p, 'hipMid').y) / 2 };
  const mT = { x: (modelOf(pr, 'shoulderMid').x + modelOf(pr, 'hipMid').x) / 2,
               y: (modelOf(pr, 'shoulderMid').y + modelOf(pr, 'hipMid').y) / 2 };
  const hG = humanOf(p, 'ankleMid'), mG = modelOf(pr, 'ankleMid');
  if (mode === 'affine2') {
    // 双锚：地面锚定 + 躯干中心锚定；ax 取双腕宽度比，ay 取躯干-地面高度比
    const hW = Math.abs(humanOf(p, 'LW').x - humanOf(p, 'RW').x);
    const mW = Math.abs(pr.RW.x - pr.LW.x);
    const ax2 = hW > 1e-4 ? mW / hW : 1;
    const ay = Math.abs(hT.y - hG.y) > 1e-4 ? (mT.y - mG.y) / (hT.y - hG.y) : 1;
    return { ax: ax2, ay, tx: mG.x - ax2 * hG.x, ty: mG.y - ay * hG.y, mode };
  }
  if (mode === 'similar') {
    // 等比：取躯干高比（模型/真人），地面锚定
    const hTorsoH = Math.abs(humanOf(p, 'hipMid').y - humanOf(p, 'shoulderMid').y);
    const mTorsoH = Math.abs(pr.hipMid.y - pr.shoulderMid.y);
    const a = hTorsoH > 1e-4 ? mTorsoH / hTorsoH : 1;
    return { ax: a, ay: a, tx: mG.x - a * hG.x, ty: mG.y - a * hG.y, mode };
  }
  if (mode === 'affineLS') {
    // 最小二乘：用 7 个关节点拟合 ax,ay,tx,ty（仅站立帧）
    let sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0, sxp = 0, syp = 0, n = 0;
    KEYS.forEach(k => {
      const h = humanOf(p, k), m = modelOf(pr, k);
      sx += h.x; sy += h.y; sxx += h.x * h.x; sxy += h.x * h.y; syy += h.y * h.y;
      sxp += m.x; syp += m.y; n++;
    });
    const mx = sx / n, my = sy / n;
    const dxx = sxx - n * mx * mx, dyy = syy - n * my * my, dxy = sxy - n * mx * my;
    const ax = (sxp - n * mx * (sxp / n)) / dxx; // 简化：各轴独立回归
    const dxp = KEYS.reduce((s, k) => s + (humanOf(p, k).x - mx) * (modelOf(pr, k).x - sxp / n), 0);
    const dyp = KEYS.reduce((s, k) => s + (humanOf(p, k).y - my) * (modelOf(pr, k).y - syp / n), 0);
    const ax2 = dxp / dxx, ay = dyp / dyy;
    return { ax: ax2, ay, tx: sxp / n - ax2 * mx, ty: syp / n - ay * my, mode };
  }
  throw new Error('unknown mode ' + mode);
}

const apply = (T, q) => ({ x: T.ax * q.x + T.tx, y: T.ay * q.y + T.ty });

for (const mode of ['similar', 'affine2', 'affineLS']) {
  let allRaw = [], allMap = [], allFit = [];
  for (let di = 0; di < data.length; di++) {
    const j = data[di];
    const stand = j.frames.find(f => f.still && f.proj && f.p);
    const T = fit(stand, mode);
    let raw = [], mapped = [], fitErr = [];
    j.frames.filter(f => f.proj && f.p).forEach(f => {
      KEYS.forEach(k => {
        const h = humanOf(f.p, k), m = modelOf(f.proj, k);
        const e0 = Math.hypot(h.x - m.x, h.y - m.y);
        const hm = apply(T, h);
        const e1 = Math.hypot(hm.x - m.x, hm.y - m.y);
        raw.push(e0); mapped.push(e1);
        if (f.still) fitErr.push(e1);
      });
    });
    const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
    console.log(ACTS[di].padEnd(11), mode.padEnd(9),
      `T ax=${T.ax.toFixed(3)} ay=${T.ay.toFixed(3)} tx=${T.tx.toFixed(3)} ty=${T.ty.toFixed(3)}`,
      `| rawErr ${(mean(raw) * 1000).toFixed(1)}px → mapErr ${(mean(mapped) * 1000).toFixed(1)}px`,
      `| stillErr ${(mean(fitErr) * 1000).toFixed(1)}px`);
    allRaw.push(...raw); allMap.push(...mapped); allFit.push(...fitErr);
  }
  const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
  const p90 = a => { const b = a.slice().sort((x, y) => x - y); return b[Math.floor(b.length * 0.9)]; };
  console.log(`>>> ${mode} 汇总: raw ${(mean(allRaw) * 1000).toFixed(1)}px (p90 ${(p90(allRaw) * 1000).toFixed(1)}) → mapped ${(mean(allMap) * 1000).toFixed(1)}px (p90 ${(p90(allMap) * 1000).toFixed(1)}) | 站立 ${(mean(allFit) * 1000).toFixed(1)}px\n`);
}
