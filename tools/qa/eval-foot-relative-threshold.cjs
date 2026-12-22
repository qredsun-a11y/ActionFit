/**
 * eval-foot-relative-threshold.cjs
 * ============================================================================
 * 评估「脚点替代路线」的可行性：把脚的奖励判定从【绝对位置椭圆】改为
 * 【相对自身站立基准的抬升量】（relative lift），并把视觉圈画在模型脚下。
 *
 * 背景（2026-12-22 结论）：
 *   - 脚点切 model 锚 → 已否决（模型屏幕几何跨设备漂移 1.98~2.35×，
 *     模型踝几乎不抬升，216 组网格 0 组全通过）。
 *   - 剩余问题：真人系椭圆画在【模型膝盖高度】上，比模型脚底高 3~84px，
 *     玩家看到的是「膝盖旁的圈」，语义不成立。
 *
 * 本脚本回答三个问题（全部 L2 离线，零浏览器零真人）：
 *   Q1 当前椭圆中心 vs 真人站立踝 / 模型小腿 / 模型脚底 的屏幕高度差是多少？
 *   Q2 若改为「相对抬升」判定（抬过阈值 + 横向在踝位带内），
 *      走/跑命中、站立误触、左右可分 能否同时达标？参数窗口有多大？
 *   Q3 若视觉圈画在【模型脚下】，与真人抬踝到位时的位置差多少 px？
 *
 * 用法：node tools/qa/eval-foot-relative-threshold.cjs
 */
'use strict';
const core = require('./foot-eval-core.cjs');

const ACTS = ['walk', 'run'];
const ALL_ACTS = ['walk', 'run', 'squat', 'jump', 'leftraise', 'rightraise', 'bothraise', 'armstretch'];
const COVER = core.COVER;
const W = core.W, H = core.H;

// ── 工具 ──────────────────────────────────────────────────────────────────
const med = core.median, q = core.quantile;
const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;

function stage(p) { return p ? core.applyCover(p, COVER) : p; }

/** 锁定站立基准（真人系，stage 坐标） */
function standingAnchors(cls) {
  const still = cls.still.length ? cls.still : cls.frames;
  const L = still.map(f => stage({ x: f.p[27][0], y: f.p[27][1] }));
  const R = still.map(f => stage({ x: f.p[28][0], y: f.p[28][1] }));
  const avg = (arr) => ({ x: arr.reduce((s, o) => s + o.x, 0) / arr.length,
                          y: arr.reduce((s, o) => s + o.y, 0) / arr.length });
  return { LA: avg(L), RA: avg(R) };
}

/**
 * 相对抬升量（stage 坐标）：
 *   lift  = anchor.y - joint.y   （>0 表示抬脚；y 向下为正）
 *   lateral = joint.x - anchor.x （横向偏移）
 */
function relFrame(f, anchors) {
  const l = stage({ x: f.p[27][0], y: f.p[27][1] });
  const r = stage({ x: f.p[28][0], y: f.p[28][1] });
  return {
    LA: { lift: anchors.LA.y - l.y, lateral: l.x - anchors.LA.x, x: l.x, y: l.y },
    RA: { lift: anchors.RA.y - r.y, lateral: r.x - anchors.RA.x, x: r.x, y: r.y },
  };
}

// ══════════════════════════════════════════════════════════════════════════
// Q1：当前椭圆 vs 真人踝 / 模型小腿 / 模型脚底 的高度关系
// ══════════════════════════════════════════════════════════════════════════
function q1() {
  console.log('\n══════ Q1 当前脚点椭圆 vs 模型各部位（screen y，越大越靠下）══════');
  console.log('动作        椭圆中心Y  真人站立踝Y  差(px)   模型踝中点Y  模型脚底Y  椭圆-模型踝(px)');
  const rows = [];
  for (const act of ALL_ACTS) {
    const fx = core.loadFixture(act), cls = core.classify(fx);
    const lay = core.lockLayout(cls, fx, 'real');
    const anchors = standingAnchors(cls);
    const pL = { id: 'leftFoot', anchor: 'torso', dx: -0.050, dy: 0.192, rx: 0.030, ry: 0.055 };
    const pR = { id: 'rightFoot', anchor: 'torso', dx: 0.016, dy: 0.192, rx: 0.030, ry: 0.055 };
    const posL = core.pointPos(pL, lay), posR = core.pointPos(pR, lay);
    const py = (posL.y + posR.y) / 2;
    // 模型投影（stage 坐标，fixture 采集时同步抓的）
    const mAnk = cls.still.map(f => {
      const la = f.proj && f.proj.RA, ra = f.proj && f.proj.LA;   // modelMirrored
      if (!la || !ra) return null;
      return { x: (la.x + ra.x) / 2, y: (la.y + ra.y) / 2 };
    }).filter(Boolean);
    const mAnkY = mAnk.length ? med(mAnk.map(o => o.y)) : NaN;
    const realAnkY = (anchors.LA.y + anchors.RA.y) / 2;
    rows.push({ act, py, realAnkY, mAnkY });
    console.log(
      act.padEnd(12) + r3(py).toFixed(3).padEnd(10) + r3(realAnkY).toFixed(3).padEnd(13) +
      r2((py - realAnkY) * H).toFixed(0).padEnd(9) +
      (isNaN(mAnkY) ? '   n/a  ' : r3(mAnkY).toFixed(3).padEnd(12)) +
      '      -      ' + r2((py - mAnkY) * H).toFixed(0)
    );
  }
  return rows;
}

// ══════════════════════════════════════════════════════════════════════════
// Q2：相对抬升判定的参数网格
// ══════════════════════════════════════════════════════════════════════════
/**
 * 相对抬升判定模型：
 *   左点命中 ⇔ (lateral_L/W)² + (lift_L/H)² ≤ 1   且 lift_L > 0
 *   右点同理。命中后进入窗口合并（GROUPS.foot window=1.2s，cooldown=0.9s）。
 */
function simRelative(fx, cfg) {
  const cls = core.classify(fx);
  if (!cls.frames.length) return null;
  const anchors = standingAnchors(cls);
  const Hh = cfg.lift, Ww = cfg.lat;
  const cd = cfg.cooldown != null ? cfg.cooldown : 0.90;
  const win = cfg.window != null ? cfg.window : 1.2;
  const state = {
    leftFoot: { inside: false, armed: true, cooldownUntil: 0, lastHitAt: 0 },
    rightFoot: { inside: false, armed: true, cooldownUntil: 0, lastHitAt: 0 },
  };
  let hitsAction = 0, hitsStand = 0, crossAction = 0, crossStand = 0;
  let inL = 0, inR = 0, single = 0, both = 0, none = 0, crossFoot = 0;
  let actionFrames = 0;

  for (const f of cls.frames) {
    const now = f.t / 1000;
    const cat = f.still ? 'still' : (f.t >= cls.actFromAbs && f.t <= cls.actToAbs ? 'action' : 'other');
    const rel = relFrame(f, anchors);
    const hit = (k) => {
      const d = rel[k];
      if (d.lift <= 0) return false;
      const a = d.lateral / Ww, b = d.lift / Hh;
      return a * a + b * b <= 1;
    };
    const inLeft = hit('LA'), inRight = hit('RA');
    const pending = [];
    for (const [id, insideNow] of [['leftFoot', inLeft], ['rightFoot', inRight]]) {
      const s = state[id];
      if (!insideNow && now >= s.cooldownUntil) s.armed = true;
      if (insideNow && !s.inside && s.armed) { s.armed = false; s.lastHitAt = now; pending.push(id); }
      s.inside = insideNow;
    }
    if (pending.length) {
      const times = ['leftFoot', 'rightFoot'].map(id => state[id].lastHitAt);
      const ok = times.every(t => t > 0) && (Math.max.apply(null, times) - Math.min.apply(null, times) <= win);
      if (ok) {
        if (cat === 'action') hitsAction++; else hitsStand++;
        ['leftFoot', 'rightFoot'].forEach(id => { state[id].cooldownUntil = now + cd; });
      }
    }
    if (cat === 'action') {
      actionFrames++;
      if (inLeft) inL++; if (inRight) inR++;
      if (inLeft && inRight) both++; else if (inLeft || inRight) single++; else none++;
      // 串台：左踝落进右点语义（左右相对锚点互换判定）
      const xLR = hit('RA') && rel.LA.lateral > 0;   // 左踝横向偏右 → 疑似踩右
      const xRL = hit('LA') && rel.RA.lateral < 0;
      if (xLR || xRL) crossFoot++;
    } else if (!inLeft && !inRight) { /* noop */ }
  }
  return { hitsAction, hitsStand, inL, inR, singleRate: actionFrames ? single / actionFrames : 0,
           bothRate: actionFrames ? both / actionFrames : 0, noneRate: actionFrames ? none / actionFrames : 0,
           crossFootRate: actionFrames ? crossFoot / actionFrames : 0, actionFrames };
}

function q2() {
  console.log('\n══════ Q2 相对抬升判定参数网格（walk/run 命中率 & 站立误触）══════');
  const fxW = core.loadFixture('walk'), fxR = core.loadFixture('run');
  const LIFTS = [0.05, 0.06, 0.07, 0.08, 0.09, 0.10, 0.12];
  const LATS = [0.03, 0.04, 0.05, 0.06, 0.08];
  console.log('lift\\lat  ' + LATS.map(l => l.toFixed(2).padStart(9)).join(''));
  const best = [];
  for (const lift of LIFTS) {
    let line = lift.toFixed(2).padEnd(10);
    for (const lat of LATS) {
      const a = simRelative(fxW, { lift, lat }), b = simRelative(fxR, { lift, lat });
      const ok = a.hitsAction >= 8 && b.hitsAction >= 8 && a.hitsStand === 0 && b.hitsStand === 0;
      line += (ok ? '★' : ' ') + `w${a.hitsAction}/r${b.hitsAction}`.padStart(8);
      if (ok) best.push({ lift, lat, w: a.hitsAction, r: b.hitsAction });
    }
    console.log(line);
  }
  // 扩大搜索：找出所有同时达标的组合（更宽网格）
  console.log('\n── 扩大网格下的达标组合 ──');
  const ok2 = [];
  for (let lift = 0.04; lift <= 0.14; lift += 0.005) {
    for (let lat = 0.02; lat <= 0.12; lat += 0.005) {
      const a = simRelative(fxW, { lift, lat }), b = simRelative(fxR, { lift, lat });
      if (a.hitsAction >= 8 && b.hitsAction >= 8 && a.hitsStand === 0 && b.hitsStand === 0) {
        ok2.push({ lift: +lift.toFixed(3), lat: +lat.toFixed(3), w: a.hitsAction, r: b.hitsAction,
                   sf: a.singleRate, cf: a.crossFootRate });
      }
    }
  }
  console.log('达标组合数 =', ok2.length);
  if (ok2.length) {
    const mid = ok2.filter(o => o.w >= 12 && o.r >= 12);
    console.log('其中 walk>=12 且 run>=12 的组合数 =', mid.length);
    const sample = (mid.length ? mid : ok2).slice(0, 14);
    sample.forEach(o => console.log(`  lift=${o.lift} lat=${o.lat} → 走${o.w} 跑${o.r} 单侧率${(o.sf*100).toFixed(0)}% 串台${(o.cf*100).toFixed(0)}%`));
  }
  return ok2;
}

// ══════════════════════════════════════════════════════════════════════════
// Q3：视觉圈画在模型脚下时，与真人抬踝到位的错位
// ══════════════════════════════════════════════════════════════════════════
function q3(lift) {
  console.log('\n══════ Q3 视觉圈（模型脚下）与真人抬踝到位的错位 ══════');
  const L = lift || 0.08;
  console.log('假设相对抬升阈值 lift =', L);
  console.log('动作        模型踝Y    真人踝抬起后Y  差(px)   真人踝横向余量(px)');
  for (const act of ACTS) {
    const fx = core.loadFixture(act), cls = core.classify(fx);
    const anchors = standingAnchors(cls);
    const mAnk = cls.still.map(f => {
      const la = f.proj && f.proj.RA, ra = f.proj && f.proj.LA;
      if (!la || !ra) return null;
      return { x: (la.x + ra.x) / 2, y: (la.y + ra.y) / 2 };
    }).filter(Boolean);
    if (!mAnk.length) { console.log(act.padEnd(12) + ' n/a'); continue; }
    const mAnkY = med(mAnk.map(o => o.y));
    // 动作帧里真人踝的最大抬升量（stage）
    let maxLift = 0;
    for (const f of cls.action) {
      const rel = relFrame(f, anchors);
      maxLift = Math.max(maxLift, rel.LA.lift, rel.RA.lift);
    }
    const realAnkLiftedY = (anchors.LA.y + anchors.RA.y) / 2 - L;
    console.log(act.padEnd(12) + r3(mAnkY).toFixed(3).padEnd(11) +
      r3(realAnkLiftedY).toFixed(3).padEnd(15) + r2((realAnkLiftedY - mAnkY) * H).toFixed(0).padEnd(8) +
      '  实际最大抬升=' + r3(maxLift).toFixed(3) + ' (' + r2(maxLift * H).toFixed(0) + 'px)');
  }
}

// ══════════════════════════════════════════════════════════════════════════
// Q4：当前方案 vs 相对抬升方案 的站立误触余量对比
// ══════════════════════════════════════════════════════════════════════════
function q4(okList) {
  console.log('\n══════ Q4 站立误触余量（所有 8 组 fixture 的站立段）══════');
  const cur = { hit: 0, total: 0 };
  for (const act of ALL_ACTS) {
    const fx = core.loadFixture(act), cls = core.classify(fx);
    const lay = core.lockLayout(cls, fx, 'real');
    const anchors = standingAnchors(cls);
    const pL = { id: 'leftFoot', anchor: 'torso', dx: -0.050, dy: 0.192, rx: 0.030, ry: 0.055 };
    const pR = { id: 'rightFoot', anchor: 'torso', dx: 0.016, dy: 0.192, rx: 0.030, ry: 0.055 };
    const posL = core.pointPos(pL, lay), posR = core.pointPos(pR, lay);
    let worst = 0;
    for (const f of cls.still) {
      const rel = relFrame(f, anchors);
      const L = stage({ x: f.p[27][0], y: f.p[27][1] });
      const R = stage({ x: f.p[28][0], y: f.p[28][1] });
      const dL = Math.hypot((L.x - posL.x) / (posL.rx * posL.s), (L.y - posL.y) / (posL.ry * posL.s));
      const dR = Math.hypot((R.x - posR.x) / (posR.rx * posR.s), (R.y - posR.y) / (posR.ry * posR.s));
      const d = Math.min(dL, dR);
      worst = Math.max(worst, d);
      cur.total++;
      if (d <= 1) cur.hit++;
    }
    console.log(act.padEnd(12) + '站立帧 ' + String(cls.still.length).padStart(3) +
      '  最接近命中 minDist=' + worst.toFixed(2) + (worst <= 1 ? '  ⚠误触' : ''));
  }
  console.log('当前方案（绝对椭圆）站立误触帧 =', cur.hit, '/', cur.total);

  if (okList && okList.length) {
    const pick = okList.find(o => o.w >= 12 && o.r >= 12) || okList[0];
    console.log(`\n相对抬升方案（lift=${pick.lift}, lat=${pick.lat}）站立误触：`);
    let tot = 0, bad = 0;
    for (const act of ALL_ACTS) {
      const fx = core.loadFixture(act), cls = core.classify(fx);
      const anchors = standingAnchors(cls);
      let worst = 0, hitN = 0;
      for (const f of cls.still) {
        const rel = relFrame(f, anchors);
        const hit = (k) => {
          const d = rel[k];
          if (d.lift <= 0) return false;
          const a = d.lateral / pick.lat, b = d.lift / pick.lift;
          return a * a + b * b <= 1;
        };
        const d = Math.min(
          Math.hypot(rel.LA.lateral / pick.lat, Math.max(0, rel.LA.lift) / pick.lift),
          Math.hypot(rel.RA.lateral / pick.lat, Math.max(0, rel.RA.lift) / pick.lift));
        worst = Math.max(worst, d);
        tot++;
        if (hit('LA') || hit('RA')) { hitN++; bad++; }
      }
      console.log(act.padEnd(12) + '站立帧 ' + String(cls.still.length).padStart(3) +
        '  最接近命中 minDist=' + worst.toFixed(2) + '  误触帧=' + hitN);
    }
    console.log('相对抬升方案站立误触帧 =', bad, '/', tot);
  }
}

// ── 主流程 ────────────────────────────────────────────────────────────────
q1();
const okList = q2();
q3(okList.length ? (okList.find(o => o.w >= 12 && o.r >= 12) || okList[0]).lift : 0.08);
q4(okList);
