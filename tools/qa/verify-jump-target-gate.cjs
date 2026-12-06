/**
 * verify-jump-target-gate.cjs —— 跳跃段「混 squat/walk」是否为真缺陷的离线裁定
 * =============================================================================
 * 背景：
 *   真机采集 gait-jump fixture 时，自由判定（target=null）的判定链里
 *   混进 squat×14 / walk×4，一度被当成「跳跃命中率会被 squat/walk 抢走」的隐患。
 *
 * 结论（本脚本固化）：
 *   那是**自由判定假象**。判定顺序里 squat 分支在 jump 分支之前，
 *   自由判定时 squat/walk 分支放行，把跳跃过程中的屈膝/抬腿帧判成 squat/walk；
 *   而真实关卡 jump 段会 setTargetAction('jump')，want() 门控掉 squat/walk/run，
 *   这些帧全部还原为 jump。
 *
 * 做什么：
 *   同一份真机跳跃 fixture，只切换 targetAction 做 A/B 对照：
 *     A) target=null  —— 复现 squat/walk 混串（对照组，证明信号确实存在）
 *     B) target=jump  —— 断言 squat/walk/run 完全为 0，且 jump 稳定段够长
 *   纯 Node，零浏览器、零真人。判定逻辑改动后可随时回归。
 *
 * 用法：node tools/qa/verify-jump-target-gate.cjs
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const FIXTURE = path.join(__dirname, 'fixtures', 'gait-jump-2026-12-06.json');

// 加载顺序敏感：actions → platform → pose
require(path.join(ROOT, 'js', 'actions.js'));
require(path.join(ROOT, 'js', 'platform.js'));
require(path.join(ROOT, 'js', 'pose.js'));

const MF = globalThis.MF;
const { ActionDetector } = MF.Pose;

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log('OK   ' + name + (detail ? '  → ' + detail : '')); }
  else { fail++; console.log('FAIL ' + name + (detail ? '  → ' + detail : '')); }
}

/** 逐帧重放，返回 {counts, seq}，seq 为 [{t, a}] * /
 *  @param {string|null} target targetAction
 */
function replayTarget(f, target) {
  const d = new ActionDetector();
  const b = f.gold.baseline;
  d.baseline = {
    shoulderY: b.shoulderY, hipY: b.hipY, ankleY: b.ankleY,
    torsoHeight: b.torsoHeight, bodyHeight: b.bodyHeight,
  };
  d.setTargetAction(target || null);
  const seq = [];
  const t0 = f.frames[0].t;
  for (const fr of f.frames) {
    const lm = fr.p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] }));
    d.feed(lm, fr.t - t0);
    seq.push({ t: fr.t - t0, a: d.currentAction });
  }
  const counts = {};
  for (const s of seq) counts[s.a] = (counts[s.a] || 0) + 1;
  return { counts, seq };
}

/** 最长连续某动作的持续时间（秒） */
function longestRunMs(seq, action) {
  let best = 0, start = null;
  for (let i = 0; i < seq.length; i++) {
    if (seq[i].a === action) {
      if (start === null) start = seq[i].t;
    } else if (start !== null) {
      best = Math.max(best, seq[i - 1].t - start);
      start = null;
    }
  }
  if (start !== null) best = Math.max(best, seq[seq.length - 1].t - start);
  return best;
}

const f = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
console.log('=== 跳跃 target 门控离线裁定（真机 fixture，零真人） ===');
console.log('fixture   ' + path.basename(FIXTURE));
console.log('帧数 ' + f.frames.length + '  真机金标准 ' + JSON.stringify(f.gold.actCounts));
console.log('');

// A) 自由判定：对照组，复现混串
const free = replayTarget(f, null);
console.log('--- A) target=none（自由判定，采集时口径） ---');
console.log('  判定计数 ' + JSON.stringify(free.counts));
ok((free.counts.squat || 0) > 0, 'A1 自由判定确实出现 squat（对照组信号存在）',
   'squat=' + (free.counts.squat || 0));
ok((free.counts.walk || 0) > 0, 'A2 自由判定确实出现 walk（对照组信号存在）',
   'walk=' + (free.counts.walk || 0));

// B) 真实关卡：target=jump
const gate = replayTarget(f, 'jump');
console.log('--- B) target=jump（真实关卡口径） ---');
console.log('  判定计数 ' + JSON.stringify(gate.counts));
ok(!gate.counts.squat, 'B1 target=jump 下 squat 被完全门控', 'squat=' + (gate.counts.squat || 0));
ok(!gate.counts.walk, 'B2 target=jump 下 walk 被完全门控', 'walk=' + (gate.counts.walk || 0));
ok(!gate.counts.run, 'B3 target=jump 下 run 被完全门控', 'run=' + (gate.counts.run || 0));
ok((gate.counts.jump || 0) > 0, 'B4 target=jump 下 jump 正常命中',
   'jump帧=' + (gate.counts.jump || 0));

const runMs = longestRunMs(gate.seq, 'jump');
ok(runMs >= 300, 'B5 jump 最长连续段 ≥ 防抖门槛 300ms',
   Math.round(runMs) + 'ms');

console.log('');
console.log('SUMMARY pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
