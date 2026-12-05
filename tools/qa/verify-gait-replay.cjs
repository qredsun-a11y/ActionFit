/**
 * verify-gait-replay.cjs —— 多帧重放链的**时间轴自洽性**验证（纯 Node，零真人）
 * =============================================================================
 * 用法：node tools/qa/verify-gait-replay.cjs
 *
 * 它证明什么：
 *   1) 多帧 fixture 带**真实时间戳**喂进 ActionDetector 时，步态状态机算出的
 *      flipHz ≈ 理论值 2/周期 → 说明时间戳被正确使用、翻转间隔统计正确。
 *   2) 同一段序列若把时间戳**压缩 10 倍**，重放结果显著不同 →
 *      反证「flipHz 确实是靠时间戳算出来的，不是碰巧」。
 *   3) 合成 walk 序列能被判为 walk（且不被判为 run）→ 说明判定链能吃多帧。
 *
 * 它**不**证明什么：
 *   合成数据的特征量级与真人分布未必一致（THRESH 表是真人标定的）。
 *   所以「合成判对了」不等于「真人也对」。真人结论只能靠真机采集的金标准。
 *
 * 期望：SUMMARY pass=7 fail=0
 */
const fs = require('fs');
const path = require('path');
const { replay } = require('./replay-detector.cjs');
const { synthWalk } = require('./synth-gait.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const FIXDIR = path.join(__dirname, 'fixtures');

const R = { pass: 0, fail: 0 };
const chk = (name, ok, detail) => {
  ok ? R.pass++ : R.fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
};

// 取一份站立 fixture 作骨架基准
function loadStand() {
  const cands = ['stand-a.json', 'stand-flip.json'];
  for (const c of cands) {
    const p = path.join(FIXDIR, c);
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  }
  console.error('[FATAL] 缺少站立基准 fixture（stand-a.json），先跑 capture-landmarks.cjs');
  process.exit(2);
}

const stand = loadStand();
const PERIOD = 1.4;                       // 左右交替完整周期（秒）
const THEORY_HZ = 2 / PERIOD;            // 理论步频 1.43 Hz（真机 walk 实测 ≤1.91）

console.log('=== 多帧重放链 · 时间轴自洽性验证（合成序列，非真人数据） ===');
console.log(`基准骨架 ${stand.name}  周期 ${PERIOD}s  理论 flipHz ${THEORY_HZ.toFixed(3)}\n`);

// ---------- 1) 真实时间戳重放 ----------
const frames = synthWalk(stand.landmarks, { period: PERIOD, fps: 16, jitter: 12, seconds: 6 });
const resReal = replay({ frames }, { fps: 16 });

console.log('--- 合成 walk · 真实时间戳 ---');
console.log(`  帧数 ${resReal.seqLen}  时间跨度 ${resReal.spanS.toFixed(2)}s  实际帧率 ${resReal.frameHz.toFixed(1)}fps`);
console.log(`  判定链 ${resReal.chain.map(c => `${c.action}×${c.n}`).join(' → ') || '(无)'}`);
console.log(`  计数 ${JSON.stringify(resReal.counts)}`);
console.log(`  步态 flipHz=${resReal.gait.flipHz.toFixed(3)}  avgLiftNorm=${(resReal.gait.avgLiftNorm || 0).toFixed(4)}\n`);

chk('基线成功校准', resReal.calibAt !== null, '第 ' + (resReal.calibAt + 1) + ' 帧');
chk('重放 flipHz 与理论值一致(±0.25)',
  Math.abs(resReal.gait.flipHz - THEORY_HZ) <= 0.25,
  `重放 ${resReal.gait.flipHz.toFixed(3)} vs 理论 ${THEORY_HZ.toFixed(3)}`);
chk('判定链出现 walk', (resReal.counts.walk || 0) > 0, JSON.stringify(resReal.counts));
chk('未被误判为 run', (resReal.counts.run || 0) === 0,
  `run=${resReal.counts.run || 0}（flipHz ${resReal.gait.flipHz.toFixed(3)} < 阈值 2.05）`);
chk('窗口样本量满足判别条件',
  resReal.gait.frames >= 12 && resReal.gait.spanS >= 1.5,
  `frames=${resReal.gait.frames} spanS=${(resReal.gait.spanS || 0).toFixed(2)}`);

// ---------- 2) 对照组：时间戳压缩 10 倍 ----------
const squashed = frames.map((f, i) => ({ t: i * 10, lm: f.lm }));
const resSquash = replay({ frames: squashed }, { fps: 16 });

console.log('--- 对照组 · 时间戳压缩 10 倍（应与真实时间戳显著不同） ---');
console.log(`  步态 flipHz=${resSquash.gait.flipHz.toFixed(3)}  avgLiftNorm=${(resSquash.gait.avgLiftNorm || 0).toFixed(4)}\n`);

chk('对照组 flipHz 与真实时间戳显著不同（反证时间轴确实被使用）',
  Math.abs(resSquash.gait.flipHz - resReal.gait.flipHz) > 0.3,
  `对照组 ${resSquash.gait.flipHz.toFixed(3)} vs 真实 ${resReal.gait.flipHz.toFixed(3)}`);
chk('对照组未判为 walk（翻转间隔被合法性窗口过滤）',
  (resSquash.counts.walk || 0) === 0,
  JSON.stringify(resSquash.counts));

console.log(`\nSUMMARY pass=${R.pass} fail=${R.fail}`);
if (R.fail) process.exit(1);
console.log('提示：以上仅验证重放链的时间轴与多帧处理，不代表真人阈值结论。');
