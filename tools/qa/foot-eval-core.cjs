/**
 * foot-eval-core.cjs —— 脚点方案离线评测内核（唯一权威口径）
 * ============================================================================
 * ★ 本内核修正了此前所有 search / eval 系列脚本的两个系统性错误：
 *
 * 【错误 1】动作窗口时间基准错位（致命）
 *   capture-point-fixture.cjs 里：
 *     const actFromMs = cap.actFrom - cap.t0;      // 相对时间
 *     frames.push({ t: Math.round(now), ... })      // 绝对时间 (performance.now())
 *   此前脚本拿【绝对 f.t】去比【相对 actionFromMs】→ 窗口整体前移，
 *   把「静止段」当成了动作帧，把真正的动作尾段排除在外。
 *   本内核统一换算：t0 = frames[0].t（采集起点），
 *     动作窗口(绝对) = [t0 + actionFromMs, t0 + actionToMs]。
 *
 * 【错误 2】still 帧分类错误
 *   still=true 是采集时专门录的【3 秒站立段】，无论落在窗口内外都代表"人站着不动"。
 *   此前按窗口分类，导致 still 帧被当成动作帧 → 动作得分虚增、站立误触被掩盖。
 *   本内核：still 帧恒归"站立"，不计入动作帧。
 *
 * 【坐标系】支持两套，可同口径对比：
 *   'model' —— GLBAvatar.landmarkScreen() 投影（产品 _joint 当前实际走的分支）
 *   'real'  —— 真人原始骨架 landmark（产品 _joint 注释声称的分支）
 *
 * 用法：
 *   const core = require('./foot-eval-core.cjs');
 *   const fx = core.loadFixture('walk');
 *   const r = core.simulate(fx, { system:'real', points:[...] });
 */
'use strict';
const fs = require('fs');
const path = require('path');

const FIX = path.join(__dirname, 'fixtures');

// ── 产品常量（与 js/reward-points.js 保持一致）──────────────────────────────
const REF_TORSO_H = 0.133;
const SCALE_MIN = 0.7, SCALE_MAX = 2.8;
const W = 393, H = 600;                       // 真机 reward-canvas 尺寸
const LIVE_SCALE = 2.0302;                    // 真机实测 scale（torsoH=0.270）
const GROUPS = {
  foot: { actions: ['walk', 'run'], required: ['leftFoot', 'rightFoot'], cooldown: 0.90 },
};
const FOOT_WINDOW = 0.25;                     // GROUPS.foot 未定义 window → 走默认 0.25

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const median = (arr) => {
  const s = arr.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  return s[Math.floor((s.length - 1) / 2)];
};
const quantile = (arr, p) => {
  const s = arr.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  return s[Math.floor((s.length - 1) * p)];
};

// ── 载入 ─────────────────────────────────────────────────────────────────────
function loadFixture(name) {
  const p = path.join(FIX, `points-${name}-2026-12-21.json`);
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

// ── 真人骨架系躯干基准（产品 _torsoBase 同源）────────────────────────────────
function realTorsoBase(p) {
  const sm = { x: (p[11][0] + p[12][0]) / 2, y: (p[11][1] + p[12][1]) / 2 };
  const hm = { x: (p[23][0] + p[24][0]) / 2, y: (p[23][1] + p[24][1]) / 2 };
  return { x: (sm.x + hm.x) / 2, y: (sm.y + hm.y) / 2 };
}
function realAnkleMid(p) {
  return { x: (p[27][0] + p[28][0]) / 2, y: (p[27][1] + p[28][1]) / 2 };
}

// ── 帧分类（修正后）──────────────────────────────────────────────────────────
/**
 * @returns { frames, t0, actFromAbs, actToAbs, still, action, other }
 *   still  = 站立帧（f.still === true）→ 恒不可得分
 *   action = 动作窗口内且非 still 的帧
 */
function classify(fx) {
  const frames = (fx.frames || []).filter((f) =>
    f.p && Array.isArray(f.p) && f.p.length >= 29 &&
    Array.isArray(f.p[27]) && Array.isArray(f.p[28]));
  if (!frames.length) return { frames: [], still: [], action: [], other: [] };

  const t0 = frames[0].t;                                  // 采集起点（c.on=true 时刻）
  const actFromAbs = t0 + (fx.gold.actionFromMs || 0);
  const actToAbs = t0 + (fx.gold.actionToMs || 0);

  const still = [], action = [], other = [];
  for (const f of frames) {
    const inWin = f.t >= actFromAbs && f.t <= actToAbs;
    if (f.still) still.push(f);
    else if (inWin) action.push(f);
    else other.push(f);
  }
  return { frames, t0, actFromAbs, actToAbs, still, action, other };
}

// ── 布局锁定（产品 lockLayout 同源）────────────────────────────────────────
/**
 * 校准发生在【静止段】（人站定的那 3 秒）→ 用静止帧的中位基准做锁定。
 * system='model' → 用 fixture 里 capture 时同步抓的 anchor/proj（模型投影系）
 * system='real'  → 用 p 计算的真人骨架系基准
 */
function lockLayout(cls, fx, system) {
  const still = cls.still.length ? cls.still : cls.frames;
  const torsoBase = [], groundBase = [], ankleMid = [], modelTorsoBase = [];
  for (const f of still) {
    // modelTorsoBase 始终取同步采集的模型投影锚点（供 anchor:'model' 点位用）
    if (f.anchor && f.anchor.torsoBase) modelTorsoBase.push(f.anchor.torsoBase);
    if (system === 'model') {
      if (!f.anchor) continue;
      if (f.anchor.torsoBase) torsoBase.push(f.anchor.torsoBase);
      if (f.anchor.groundBase) groundBase.push(f.anchor.groundBase);
      if (f.anchor.ankleMid) ankleMid.push(f.anchor.ankleMid);
    } else {
      const tb = realTorsoBase(f.p);
      torsoBase.push(tb);
      groundBase.push(realAnkleMid(f.p));
      ankleMid.push(realAnkleMid(f.p));
    }
  }
  const med = (arr, k) => {
    if (!arr.length) return null;
    return { x: median(arr.map(o => o.x)), y: median(arr.map(o => o.y)) };
  };
  const th = (fx.gold.baseline && fx.gold.baseline.torsoHeight) || 0;
  const scale = th > 0 ? clamp(th / REF_TORSO_H, SCALE_MIN, SCALE_MAX) : 1;
  return {
    torsoBase: med(torsoBase), groundBase: med(groundBase), ankleMid: med(ankleMid),
    modelTorsoBase: med(modelTorsoBase),
    scale, torsoH: th,
  };
}

// ── 取关节（产品 _joint 同源，支持两套坐标系）──────────────────────────────
function jointOf(f, key, system) {
  if (system === 'model' || system === 'modelMirrored') {
    const pr = f.proj;
    if (!pr) return null;
    if (key === 'hipMid') return pr.hipMid || null;
    if (key === 'shoulderMid') return pr.shoulderMid || null;
    if (key === 'ankleMid') {
      return (pr.LA && pr.RA) ? { x: (pr.LA.x + pr.RA.x) / 2, y: (pr.LA.y + pr.RA.y) / 2 } : (pr.LA || pr.RA || null);
    }
    // fixture 的 proj 是 BONE_OF 交叉前采集的；当前产品 BONE_OF 已交叉
    // ⇒ landmarkScreen(15/LW)=旧 proj.RW、landmarkScreen(16/RW)=旧 proj.LW
    if (system === 'modelMirrored') {
      const swap = { LW: 'RW', RW: 'LW', LA: 'RA', RA: 'LA' }[key];
      if (swap) return pr[swap] || null;
    }
    return pr[key] || null;                    // 'LA' / 'RA' / 'NOSE' / 'LW' / 'RW'
  }
  // real
  const p = f.p;
  if (key === 'hipMid') return { x: (p[23][0] + p[24][0]) / 2, y: (p[23][1] + p[24][1]) / 2 };
  if (key === 'shoulderMid') return { x: (p[11][0] + p[12][0]) / 2, y: (p[11][1] + p[12][1]) / 2 };
  if (key === 'ankleMid') return realAnkleMid(p);
  const idx = { LA: 27, RA: 28, NOSE: 0, LW: 15, RW: 16 }[key];
  return idx != null ? { x: p[idx][0], y: p[idx][1] } : null;
}

// ── 点位缩放（产品 _pointScale 同源）────────────────────────────────────────
function pointScale(p, base, forcedScale) {
  if (p.anchor === 'ground' || p.anchor === 'model') return 1;
  let s = forcedScale || 1;
  if (p.dx > 0) s = Math.min(s, (0.98 - base.x) / p.dx);
  else if (p.dx < 0) s = Math.min(s, (0.02 - base.x) / p.dx);
  if (p.dy > 0) s = Math.min(s, (0.98 - base.y) / p.dy);
  else if (p.dy < 0) s = Math.min(s, (0.02 - base.y) / p.dy);
  return Math.max(0.4, s);
}

// ── 点位位置（产品 _pointPos 同源，锁定布局）────────────────────────────────
// ★ 2026-12-24 单臂上举自适应锚在 540×1080 参考取景下的等效躯干相对坐标，
//   与 GLBAvatar.raisedHandScreen(side) + 产品 dy 偏移一致（离线 L2 复算用）。
const RAISE_REF = { L: { dx: -0.135, dy: -0.142 }, R: { dx: 0.132, dy: -0.142 } };

function pointPos(p, lay, f) {
  // model 锚点逐帧跟随当前帧模型躯干中心（与产品 _pointPos 一致，抗根 y 浮动）
  const base = p.anchor === 'model'
    ? ((f && f.anchor && f.anchor.torsoBase) || lay.modelTorsoBase || lay.torsoBase)
    : (p.anchor === 'ground' ? lay.groundBase : lay.torsoBase);
  if (!base) return null;
  if (p.anchor === 'model' && p.side) {
    const ref = RAISE_REF[p.side];
    return { x: base.x + ref.dx + (p.dx || 0), y: base.y + ref.dy + (p.dy || 0),
      s: 1, rx: p.rx, ry: p.ry };
  }
  const s = pointScale(p, base, lay.scale);
  return { x: base.x + p.dx * s, y: base.y + p.dy * s, s, rx: p.rx, ry: p.ry };
}

// ── 命中判定（产品 _inside 同源）────────────────────────────────────────────
function inside(p, pos, joint) {
  if (!pos || !joint) return false;
  const s = pos.s || 1;
  const dx = (joint.x - pos.x) / (p.rx * s);
  const dy = (joint.y - pos.y) / (p.ry * s);
  return dx * dx + dy * dy <= 1;
}

// ── cover 裁切变换（视频原始归一化坐标 → 舞台 canvas 归一化坐标）────────────
//   x_stage = a * x_raw + b ;  y_stage = ay * y_raw + by
//   （video object-fit:cover 进 .stage；landmark 是视频原始帧归一化坐标）
//   若对【点与关节同时】施加该仿射变换，椭圆判定结果不变（可验证），但绘制位置会从
//   「偏移最多 40px」修正为与画面中的真人对齐。
const COVER = { a: 1.20589, b: -0.10294, ay: 1, by: 0 };   // 真机实测：stage 392.73×631.45 / video 480×640

function applyCover(pt, c) {
  if (!pt || !c) return pt;
  return { x: c.a * pt.x + c.b, y: c.ay * pt.y + c.by };
}
function coverPoint(p, c) {
  if (!c) return p;
  return Object.assign({}, p, { dx: p.dx * c.a, dy: p.dy * c.ay, rx: p.rx * c.a, ry: p.ry * c.ay });
}

// ── 主仿真（产品 update() 判定链同源）──────────────────────────────────────
/**
 * @param {object} fx        fixture
 * @param {object} cfg
 *   cfg.system     'model' | 'real'
 *   cfg.points     [{ id, joint, anchor:'torso'|'ground', dx, dy, rx, ry }]
 *   cfg.required   [id,...]（单点即公共脚区）
 *   cfg.cooldown   秒
 *   cfg.window     秒
 *   cfg.scaleOverride  强制 scale（模拟不同站距）
 *   cfg.lockOverride   强制锁定布局
 */
function simulate(fx, cfg) {
  const cls = classify(fx);
  if (!cls.frames.length) return null;
  const system = cfg.system || 'model';
  const cov = cfg.cover || null;
  const lay = cfg.lockOverride || lockLayout(cls, fx, system);
  if (cfg.scaleOverride != null) lay = Object.assign({}, lay, { scale: cfg.scaleOverride });
  if (cov) {
    lay.torsoBase = applyCover(lay.torsoBase, cov);
    lay.groundBase = applyCover(lay.groundBase, cov);
    lay.ankleMid = applyCover(lay.ankleMid, cov);
  }
  const points = cfg.points.map(p => p.anchor === 'model' ? p : coverPoint(p, cov));
  const required = cfg.required || points.map(p => p.id);
  const cd = cfg.cooldown != null ? cfg.cooldown : 0.90;
  const win = cfg.window != null ? cfg.window : FOOT_WINDOW;

  // 预计算每个点每帧的命中情况
  const perFrame = [];
  const k = cfg.geomScale != null ? cfg.geomScale : 1;   // 几何随站距的缩放（真人系用，模型系恒为 1）
  for (const f of cls.frames) {
    const now = f.t / 1000;
    const cat = f.still ? 'still' : (f.t >= cls.actFromAbs && f.t <= cls.actToAbs ? 'action' : 'other');
    const hits = {};
    for (const p of points) {
      const pos = pointPos(p, lay, f);
      // anchor:'model' 的点位与 landmarkScreen 同源（模型定尺、已在舞台坐标系）
      const isModelAnchor = p.anchor === 'model';
      let j = jointOf(f, p.joint, isModelAnchor ? 'modelMirrored' : system);
      if (j && cov && !isModelAnchor) j = applyCover(j, cov);
      if (j && k !== 1 && !isModelAnchor && lay.torsoBase) {
        // 以锁定躯干基准为中心等比缩放关节位置（模拟「人走近/走远」）
        j = { x: lay.torsoBase.x + (j.x - lay.torsoBase.x) * k,
              y: lay.torsoBase.y + (j.y - lay.torsoBase.y) * k };
      }
      hits[p.id] = { inside: inside(p, pos, j), pos, joint: j };
    }
    perFrame.push({ f, now, cat, hits });
  }

  // update() 状态机
  const state = {};
  points.forEach(p => { state[p.id] = { inside: false, armed: true, cooldownUntil: 0, lastHitAt: 0 }; });

  let hitsAction = 0, hitsStand = 0;
  const actionFrames = perFrame.filter(x => x.cat === 'action');
  let crossAction = 0, crossStand = 0;

  for (const fr of perFrame) {
    const pending = [];
    for (const p of points) {
      const s = state[p.id];
      const isActive = required.indexOf(p.id) >= 0;
      const inNow = isActive ? fr.hits[p.id].inside : false;
      if (!inNow && fr.now >= s.cooldownUntil) s.armed = true;
      if (inNow && !s.inside && s.armed) { s.armed = false; s.lastHitAt = fr.now; pending.push(p.id); }
      s.inside = inNow;
    }
    if (pending.length) {
      if (cfg.independent) {
        // 「双点独立计分」：每个点各自触发一次（不做 AND 窗口合并）
        // 用于评估：保留左右两个视觉点，但放宽 GROUPS.foot 的双点同时成立要求。
        if (fr.cat === 'action') hitsAction++; else hitsStand++;
        pending.forEach(id => { state[id].cooldownUntil = fr.now + cd; });
      } else {
        const times = required.map(id => state[id].lastHitAt);
        const ok = required.length === 1
          ? true
          : (times.every(t => t > 0) && Math.max.apply(null, times) - Math.min.apply(null, times) <= win);
        if (ok) {
          if (fr.cat === 'action') hitsAction++;
          else hitsStand++;                 // still（采集静止段）+ other（3-2-1 倒数段）都是「人站着」
          required.forEach(id => { state[id].cooldownUntil = fr.now + cd; });
        }
      }
    }
    // 左右可分：非 active 点被误踩（cross-hit）
    const cross = points.some(p => required.indexOf(p.id) < 0 && fr.hits[p.id].inside);
    if (cross) { if (fr.cat === 'action') crossAction++; else crossStand++; }
  }

  // ── 真正的「左右可分」指标（针对 foot 组 required = 两个点）───────────────
  //   inL  = 左踝关节落在左脚点内
  //   inR  = 右踝关节落在右脚点内
  //   xLR  = 左踝关节落在【右】脚点内（串台）
  //   xRL  = 右踝关节落在【左】脚点内（串台）
  //   单侧帧（inL≠inR）说明左右动作被区分开了；串台帧说明分不清。
  let fInL = 0, fInR = 0, fSingle = 0, fBoth = 0, fCross = 0, fNone = 0;
  for (const fr of perFrame) {
    if (fr.cat !== 'action') continue;
    const L = points[0], R = points[1];
    if (!R) continue;
    const inL = fr.hits[L.id].inside, inR = fr.hits[R.id].inside;
    const xLR = fr.hits[R.id].joint && fr.hits[L.id].joint
      ? inside(R, fr.hits[R.id].pos, fr.hits[L.id].joint) : false;   // 左踝 落在 右点
    const xRL = fr.hits[L.id].joint && fr.hits[R.id].joint
      ? inside(L, fr.hits[L.id].pos, fr.hits[R.id].joint) : false;   // 右踝 落在 左点
    if (inL) fInL++;
    if (inR) fInR++;
    if (inL && inR) fBoth++; else if (inL || inR) fSingle++; else fNone++;
    if (xLR || xRL) fCross++;
  }

  // 视觉几何
  const posL = pointPos(points[0], lay), posR = points.length > 1 ? pointPos(points[1], lay) : null;
  let overlapPx = 0, gapPx = 0;
  if (posR) {
    gapPx = Math.abs((posL.x - posR.x) * W);
    overlapPx = (posL.rx * posL.s + posR.rx * posR.s) * W - gapPx;
  }

  const nAct = actionFrames.length;
  return {
    hitsAction, hitsStand,
    actionFrames: nAct,
    stillFrames: cls.still.length,
    standFrames: cls.still.length + cls.other.length,
    crossRate: nAct ? crossAction / nAct : 0,
    crossStand,
    // 左右可分
    inL: fInL, inR: fInR,
    singleRate: nAct ? fSingle / nAct : 0,
    bothRate: nAct ? fBoth / nAct : 0,
    noneRate: nAct ? fNone / nAct : 0,
    crossFootRate: nAct ? fCross / nAct : 0,
    overlapPx, gapPx,
    layout: lay,
    cls,
    perFrame,
  };
}

// ── 真实站距鲁棒性：用其它 fixture 的躯干高做 scale 覆盖 ────────────────────
function scaleOf(fx) {
  const th = (fx.gold.baseline && fx.gold.baseline.torsoHeight) || 0;
  return th > 0 ? clamp(th / REF_TORSO_H, SCALE_MIN, SCALE_MAX) : 1;
}

module.exports = {
  loadFixture, classify, lockLayout, jointOf, pointPos, inside, simulate, scaleOf,
  realTorsoBase, realAnkleMid, median, quantile, clamp,
  applyCover, coverPoint, COVER,
  REF_TORSO_H, SCALE_MIN, SCALE_MAX, W, H, LIVE_SCALE, FOOT_WINDOW, GROUPS,
};
