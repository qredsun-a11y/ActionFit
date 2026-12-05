/**
 * replay-detector.cjs —— 离线重放动作判定（纯 Node，零浏览器、毫秒级）
 * =============================================================================
 * 用法：
 *   node tools/qa/replay-detector.cjs [fixture路径|目录 ...] [--frames=40] [--fps=30] [--expect=none]
 *
 * 做什么：
 *   把 capture-landmarks.cjs 采集的**真实 MediaPipe 骨架**喂进 ActionDetector，
 *   离线复现判定链路（基线校准 → 动作识别 → 防抖 → onAction），
 *   输出判定轨迹并断言结果。
 *
 *   fixture 里若含 `frames`（多帧序列）则逐帧重放；
 *   否则把单帧 landmark 重复喂 --frames 次（模拟静止站立）。
 *
 * 为什么重要：
 *   判定逻辑（THRESH 表、防抖、基线校准）改一次就要重跑真机 = 占用真人。
 *   本脚本让「静止不误触发」这类回归**零真人**完成。
 *
 * 期望：站立类 fixture 的判定必须是 none（不误触发）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const FIXDIR = path.join(__dirname, 'fixtures');

// ---- 加载运行时模块（顺序敏感：actions → platform → pose）----
require(path.join(ROOT, 'js', 'actions.js'));
require(path.join(ROOT, 'js', 'platform.js'));
require(path.join(ROOT, 'js', 'pose.js'));

const MF = globalThis.MF;
const { ActionDetector } = MF.Pose;
const A = MF.Actions.ACTION;

const argv = process.argv.slice(2);
const flags = argv.filter(a => a.startsWith('--'));
const targets = argv.filter(a => !a.startsWith('--'));
const FRAMES = parseInt((flags.find(f => f.startsWith('--frames=')) || '--frames=40').split('=')[1], 10);
const FPS = parseInt((flags.find(f => f.startsWith('--fps=')) || '--fps=30').split('=')[1], 10);
const EXPECT = (flags.find(f => f.startsWith('--expect=')) || '').split('=')[1];

// ---- 收集 fixture ----
function collectFixtures(targets) {
  const out = [];
  const push = (p) => {
    try {
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (j && Array.isArray(j.landmarks)) out.push({ path: p, data: j });
    } catch (e) { console.error('[SKIP] ' + p + ' → ' + e.message); }
  };
  if (!targets.length) {
    if (!fs.existsSync(FIXDIR)) return out;
    for (const f of fs.readdirSync(FIXDIR)) if (f.endsWith('.json')) push(path.join(FIXDIR, f));
  } else {
    for (const t of targets) {
      const p = path.isAbsolute(t) ? t : path.join(ROOT, t);
      if (!fs.existsSync(p)) { console.error('[SKIP] 不存在：' + t); continue; }
      if (fs.statSync(p).isDirectory()) {
        for (const f of fs.readdirSync(p)) if (f.endsWith('.json')) push(path.join(p, f));
      } else push(p);
    }
  }
  return out;
}

const fixtures = collectFixtures(targets);

const R = { pass: 0, fail: 0 };
const chk = (name, ok, detail) => {
  ok ? R.pass++ : R.fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
};

console.log('=== 离线动作判定重放（真实骨架 fixture，零真人） ===');
console.log(`frames=${FRAMES} fps=${FPS}  fixture=${fixtures.length}  expect=${EXPECT || '(不断言)'}\n`);

if (!fixtures.length) {
  console.error('[FATAL] 没有可用的 fixture。先跑 capture-landmarks.cjs 采集。');
  process.exit(2);
}

for (const fx of fixtures) {
  const d = fx.data;
  const seq = Array.isArray(d.frames) && d.frames.length
    ? d.frames
    : new Array(FRAMES).fill(d.landmarks);

  const det = new ActionDetector();
  let calibAt = null;
  det.onBaselineReady = () => { if (calibAt === null) calibAt = frameIdx; };
  det.onAction = (action, conf, dur) => { events.push({ action, conf, dur, t: frameIdx }); };

  const events = [];
  let frameIdx = 0;
  const dt = 1000 / FPS;
  for (let i = 0; i < seq.length; i++) {
    frameIdx = i;
    const lm = seq[i];
    if (!lm || !lm.length) continue;
    det.feed(lm.map(p => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility })), i * dt);
  }

  // 动作序列（合并连续同类）
  const chain = [];
  for (const e of events) {
    const last = chain[chain.length - 1];
    if (last && last.action === e.action) last.n++;
    else chain.push({ action: e.action, n: 1, conf: e.conf, dur: e.dur });
  }
  const counts = {};
  for (const e of events) counts[e.action] = (counts[e.action] || 0) + 1;

  console.log(`--- ${d.name || path.basename(fx.path)} ---`);
  console.log(`  来源 ${d.src || '?'}  ${d.w || '?'}x${d.h || '?'}  变体 ${JSON.stringify(d.variant || {})}`);
  console.log(`  帧数 ${seq.length} @${FPS}fps (${(seq.length / FPS).toFixed(2)}s)  基线 ${calibAt === null ? '❌ 未校准' : '✅ 第 ' + (calibAt + 1) + ' 帧'}`);
  console.log(`  判定链 ${chain.length ? chain.map(c => `${c.action}×${c.n}`).join(' → ') : '(无动作回调)'}`);
  console.log(`  计数 ${JSON.stringify(counts)}`);

  chk(`${d.name}: 基线成功校准`, calibAt !== null);
  if (EXPECT) {
    const hit = (counts[EXPECT] || 0) > 0;
    const others = Object.keys(counts).filter(k => k !== EXPECT && k !== A.NONE && counts[k] > 0);
    chk(`${d.name}: 判定为 ${EXPECT}`, hit, `实际 ${JSON.stringify(counts)}`);
    chk(`${d.name}: 无 ${EXPECT} 以外的误触发`, others.length === 0, others.join(',') || 'none');
  }
  console.log('');
}

console.log(`SUMMARY pass=${R.pass} fail=${R.fail}`);
process.exit(R.fail ? 1 : 0);
