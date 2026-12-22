/**
 * verify-arm-mirror-fixture.cjs —— 手臂奖励点镜像离线验证（L2，零浏览器零真人）
 * ---------------------------------------------------------------------------
 * 数据源：2026-12-21 真机采集的 4 个手臂动作 landmark fixture（points-*-2026-12-21.json）
 * 判定链：复用 tools/qa/foot-eval-core.cjs（与产品 js/reward-points.js 同源）
 *
 * 关键建模：
 *   fixture 的 f.proj 是【修复前】BONE_OF（15→mixamorigLeftHand）录下的模型投影：
 *     proj.LW = 屏幕右侧（模型左臂）、proj.RW = 屏幕左侧（模型右臂）。
 *   若只做 BONE_OF 交叉（15→mixamorigRightHand、16→mixamorigLeftHand）⇒
 *     _joint(15) = proj.RW、_joint(16) = proj.LW（模式 mirrored）。
 *   ★ 2026-12-22 定案：模型投影系定尺与点位随体型缩放互斥，产品 _joint 已统一走
 *     真人骨架系（模式 real，与脚组 P5 同源）。本脚本三模式对比仅为留存证据。
 *
 * 用法：node tools/qa/verify-arm-mirror-fixture.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const core = require('./foot-eval-core.cjs');

const ROOT = path.resolve(__dirname, '../..');
const RP_SRC = fs.readFileSync(path.join(ROOT, 'js/reward-points.js'), 'utf8');

const ACT_MAP = {
  WALK: 'walk', RUN: 'run', JUMP: 'jump', SQUAT: 'squat',
  ARMSTRETCH: 'armstretch', LEFTRASE: 'leftraise', RIGHTRASE: 'rightraise', BOTHRAISE: 'bothraise',
};

// ── 直接从产品源码提取点位定义，杜绝 QA 副本漂移 ─────────────────────────────
function parsePoints(src) {
  const out = [];
  const re = /\{\s*id:\s*'([^']+)',\s*group:\s*'[^']+',\s*anchor:\s*'([^']+)',\s*joint:\s*(J\.\w+|'[^']+'),\s*dx:\s*([-\d.]+),\s*dy:\s*([-\d.]+),\s*rx:\s*([-\d.]+),\s*ry:\s*([-\d.]+)/g;
  let m;
  while ((m = re.exec(src))) {
    out.push({
      id: m[1], anchor: m[2],
      joint: m[3].startsWith('J.') ? m[3].slice(2) : m[3].replace(/'/g, ''),
      dx: +m[4], dy: +m[5], rx: +m[6], ry: +m[7],
    });
  }
  return out;
}
function parseGroups(src) {
  const out = {};
  const re = /^\s*(\w+):\s*\{\s*actions:\s*\[([^\]]+)\],\s*required:\s*\[([^\]]+)\]([^}]*)\}/gm;
  let m;
  while ((m = re.exec(src))) {
    const num = (s, k, d) => {
      const r = new RegExp(k + ':\\s*([\\d.]+)').exec(s);
      return r ? +r[1] : d;
    };
    out[m[1]] = {
      actions: m[2].split(',').map(s => ACT_MAP[s.trim().replace(/^A\./, '')]),
      required: m[3].split(',').map(s => s.trim().replace(/'/g, '')),
      cooldown: num(m[4], 'cooldown', 0.5),
      window: num(m[4], 'window', 0.25),
    };
  }
  return out;
}
const ALL_POINTS = parsePoints(RP_SRC);
const GROUPS = parseGroups(RP_SRC);
const JMAP = { NOSE: 'NOSE', LW: 'LW', RW: 'RW', LA: 'LA', RA: 'RA', 'hipMid': 'hipMid', 'shoulderMid': 'shoulderMid' };

if (ALL_POINTS.length !== 10) throw new Error('点位解析异常: ' + ALL_POINTS.length);
console.log('PRODUCT_POINTS=' + ALL_POINTS.length + ' GROUPS=' + JSON.stringify(GROUPS));

// ── 关节源 ───────────────────────────────────────────────────────────────────
const MIRROR_SWAP = { LW: 'RW', RW: 'LW', LA: 'RA', RA: 'LA' };
function joint(f, key, mode) {
  if (mode === 'real') return core.jointOf(f, key, 'real');
  const actual = (mode === 'mirrored' && MIRROR_SWAP[key]) ? MIRROR_SWAP[key] : key;
  return core.jointOf(f, actual, 'model');
}

// ── 状态机（产品 update() 同源）──────────────────────────────────────────────
function evalFixture(fx, action, mode) {
  const cls = core.classify(fx);
  const lay = core.lockLayout(cls, fx, 'real');   // 产品 _layout.torsoBase 用真人骨架
  const groupKey = Object.keys(GROUPS).find(k => GROUPS[k].actions.includes(action));
  const grp = GROUPS[groupKey];
  const pts = ALL_POINTS.filter(p => grp.required.includes(p.id));
  const allPts = ALL_POINTS;                       // 所有点都参与 cross 统计
  const required = grp.required;

  const st = {};
  allPts.forEach(p => { st[p.id] = { inside: false, armed: true, cooldownUntil: 0, lastHitAt: 0 }; });
  const frameInside = {};
  required.forEach(id => { frameInside[id] = { action: 0, stand: 0 }; });
  const cross = {};
  allPts.filter(p => !required.includes(p.id) && grp.required.length === 1)
    .forEach(p => { cross[p.id] = { action: 0, stand: 0 }; });

  let hitsAction = 0, hitsStand = 0;
  const hitTs = [];
  for (const f of cls.frames) {
    const now = f.t / 1000;
    const cat = f.still ? 'stand' : (f.t >= cls.actFromAbs && f.t <= cls.actToAbs ? 'action' : 'stand');
    const pending = [];
    for (const p of allPts) {
      const pos = core.pointPos(p, lay);
      const j = joint(f, JMAP[p.joint], mode);
      const isActive = required.includes(p.id);
      const inNow = isActive ? core.inside(p, pos, j) : false;
      if (inNow) frameInside[p.id][cat]++;
      const s = st[p.id];
      if (!inNow && now >= s.cooldownUntil) s.armed = true;
      if (inNow && !s.inside && s.armed) { s.armed = false; s.lastHitAt = now; pending.push(p.id); }
      s.inside = inNow;
    }
    // 串台指标：单侧动作时对侧点是否被误触（每帧算一次）
    if (required.length === 1) {
      const peer = allPts.find(q => q.group === grp.group && q.id !== required[0]);
      if (peer && cross[peer.id]) {
        const peerPos = core.pointPos(peer, lay);
        const peerJ = joint(f, JMAP[peer.joint], mode);
        if (peerJ && core.inside(peer, peerPos, peerJ)) cross[peer.id][cat]++;
      }
    }
    if (pending.length) {
      const times = required.map(id => st[id].lastHitAt);
      const ok = required.length === 1
        ? true
        : (times.every(t => t > 0) && Math.max(...times) - Math.min(...times) <= grp.window);
      if (ok) {
        if (cat === 'action') { hitsAction++; hitTs.push(+(now - cls.actFromAbs / 1000).toFixed(2)); }
        else hitsStand++;
        required.forEach(id => { st[id].cooldownUntil = now + grp.cooldown; });
      }
    }
  }
  return {
    action, mode, scale: +lay.scale.toFixed(3), torsoH: +(lay.torsoH || 0).toFixed(4),
    hitsAction, hitsStand, actionFrames: cls.action.length, standFrames: cls.still.length + cls.other.length,
    frameInside, cross, hitTs: hitTs.slice(0, 8),
  };
}

module.exports = { evalFixture, ALL_POINTS, GROUPS, joint };
if (require.main !== module) return;

const ACTIONS = ['leftraise', 'rightraise', 'bothraise', 'armstretch'];
const MODES = ['old', 'mirrored', 'real'];
const results = {};
for (const a of ACTIONS) {
  const fx = core.loadFixture(a);
  results[a] = {};
  for (const m of MODES) results[a][m] = evalFixture(fx, a, m);
}

// ── 报告 ─────────────────────────────────────────────────────────────────────
console.log('\n=== 昨天真机 fixture 离线复算（产品同源判定链）===\n');
for (const a of ACTIONS) {
  console.log('[' + a + ']  scale=' + results[a].mirrored.scale + ' torsoH=' + results[a].mirrored.torsoH
    + '  actionFrames=' + results[a].mirrored.actionFrames + ' standFrames=' + results[a].mirrored.standFrames);
  for (const m of MODES) {
    const r = results[a][m];
    const insideTxt = Object.keys(r.frameInside).map(id =>
      id + ':act=' + r.frameInside[id].action + '/stand=' + r.frameInside[id].stand).join(' ');
    const crossTxt = Object.keys(r.cross).map(id => id + ':act=' + r.cross[id].action).join(' ');
    console.log('  ' + m.padEnd(9) + ' hitsAction=' + String(r.hitsAction).padStart(3)
      + ' hitsStand=' + String(r.hitsStand).padStart(2)
      + '  ' + insideTxt + (crossTxt ? '  cross[' + crossTxt + ']' : ''));
  }
  console.log('');
}

// ── 判据 ─────────────────────────────────────────────────────────────────────
const checks = [];
const chk = (name, ok, info) => { checks.push({ name, ok, info }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? '  ' + info : '')); };
const R = results;
chk('leftraise 真人系命中左上点', R.leftraise.real.hitsAction > 0, 'hits=' + R.leftraise.real.hitsAction);
chk('leftraise 模型投影系不命中(切真人系必要性)', R.leftraise.mirrored.hitsAction === 0, 'modelHits=' + R.leftraise.mirrored.hitsAction);
chk('rightraise 真人系命中右上点', R.rightraise.real.hitsAction > 0, 'hits=' + R.rightraise.real.hitsAction);
chk('rightraise 模型投影系不命中(切真人系必要性)', R.rightraise.mirrored.hitsAction === 0, 'modelHits=' + R.rightraise.mirrored.hitsAction);
chk('单手举左右不串台', R.leftraise.real.cross.rightUpper.action === 0 && R.rightraise.real.cross.leftUpper.action === 0,
  'L->R=' + R.leftraise.real.cross.rightUpper.action + ' R->L=' + R.rightraise.real.cross.leftUpper.action);
chk('bothraise 真人系双点均命中', R.bothraise.real.hitsAction > 0
  && R.bothraise.real.frameInside.bothLeftUp.action > 0
  && R.bothraise.real.frameInside.bothRightUp.action > 0,
  'hits=' + R.bothraise.real.hitsAction + ' L=' + R.bothraise.real.frameInside.bothLeftUp.action + ' R=' + R.bothraise.real.frameInside.bothRightUp.action);
chk('armstretch 真人系双侧均命中', R.armstretch.real.hitsAction > 0
  && R.armstretch.real.frameInside.leftSide.action > 0
  && R.armstretch.real.frameInside.rightSide.action > 0,
  'hits=' + R.armstretch.real.hitsAction);
chk('四动作站立零误触', ACTIONS.every(a => R[a].real.hitsStand === 0),
  ACTIONS.map(a => a + '=' + R[a].real.hitsStand).join(' '));

const passed = checks.filter(c => c.ok).length;
console.log('\nSUMMARY=' + JSON.stringify({ pass: passed, total: checks.length, failed: checks.filter(c => !c.ok).map(c => c.name) }));
process.exit(passed === checks.length ? 0 : 1);
