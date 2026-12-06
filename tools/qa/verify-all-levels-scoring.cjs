/**
 * verify-all-levels-scoring.cjs —— 全部关卡计分链路离线通关（零真人、零浏览器）
 * =============================================================================
 * 为什么需要：
 *   `verify-level-scoring.cjs` 是真机完整通关验证，一关要占真人 65~90 秒。
 *   10 个关卡不可能每关都占用真人。计分链路是 game.js 的确定性逻辑，
 *   与真人骨架无关 —— 真机只负责「识别 → 喂动作」这一段（已由八动作 8/8
 *   与 jiangnan 真机通关覆盖）。本脚本用真实 levels.js + game.js，
 *   注入可控虚拟时钟手动驱动 _tick()，把每关完整跑完，验证：
 *     倒计时 → 逐段推进 → 每段命中 → 计分 → 结算 result
 *
 * 覆盖范围：
 *   - 默认跑全部 10 关；可用参数指定关卡 id（逗号分隔）。
 *   - 每段喂该段目标动作一次，模拟「完美通关」。
 *   - 固定 Math.random：不生成障碍（障碍清 combo 的分支由 verify-game-scoring.cjs
 *     覆盖），宝石仍生成并纳入对账。
 *
 * 验收口径（分数完全对账）：
 *   动作分 = Σ每次加分 [10 + min(comboAfter-1, 5)*2]
 *   宝石分 = 5 × 宝石事件数
 *   实际分 = 动作分 + 宝石分，差额必须为 0
 *
 * 用法：
 *   node tools/qa/verify-all-levels-scoring.cjs
 *   node tools/qa/verify-all-levels-scoring.cjs hainan,guilin
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');
const results = [];
function check(level, name, ok, detail) {
  results.push({ level, name, ok: !!ok, detail: String(detail) });
  console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${name}  → ${detail}`);
}

// ---- 沙箱：可控虚拟时钟 ----
const clock = { t: 0 };
let rafId = 0;
const sandbox = {
  console: { log() {}, error() {}, warn() {} },  // levels.js 的 _validate 输出静音
  performance: { now: () => clock.t },
  requestAnimationFrame: () => ++rafId,
  cancelAnimationFrame: () => {},
  setTimeout, clearTimeout, setInterval, clearInterval,
  Math, JSON, Date, Set, Map, Object, Array, Number, String, Boolean, Error,
};
sandbox.globalThis = sandbox;
sandbox.window = sandbox;
vm.createContext(sandbox);

vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/actions.js'), 'utf8'), sandbox, { filename: 'actions.js' });
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/platform.js'), 'utf8'), sandbox, { filename: 'platform.js' });
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/levels.js'), 'utf8'), sandbox, { filename: 'levels.js' });

// 依赖桩（game.js 需要）
sandbox.MF.Voice = { hit() {}, hitObstacle() {}, levelComplete() {}, countdown() {}, nextAction() {}, ready() {}, say() {} };
sandbox.MF.Avatar3D = { isEnabled: () => false, flashHit() {} };
sandbox.MF.Scenes = { drawScene() {}, drawPlayerShadow() {}, drawCharacter() {} };
sandbox.MF.Storage = { levelBest() { return null; }, setLevelBest() {} };
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/game.js'), 'utf8'), sandbox, { filename: 'game.js' });

const { Game, STATE } = sandbox.MF.Game;
const MF = sandbox.MF;
const ACTION = MF.Actions.ACTION;

// 固定随机：只为让宝石生成可复现。障碍生成由下面每帧重置 obstacleSpawnTimer
// 彻底关掉 —— 否则「完美通关」时 combo 会被障碍一路打断，动作分卡在 180
// 而达不到满分 330，无法真正验证 combo 累加链路（撞障碍清 combo 已由
// verify-game-scoring.cjs 单独覆盖）。
const origRandom = Math.random;
Math.random = () => 0.5;

/** 跑完一关，返回诊断数据 */
function runLevel(levelId) {
  clock.t = 0;
  const g = new Game();
  const canvas = { width: 800, height: 600, getContext: () => null }; // ctx=null → _render 直接 return
  g.loadLevel(levelId, canvas);

  // 布桩：分数变动日志（在 loadLevel 之后装，避开初始 score=0 赋值）
  const scoreLog = [];
  let _score = g.score;
  Object.defineProperty(g, 'score', {
    configurable: true,
    get() { return _score; },
    set(v) { scoreLog.push({ d: v - _score, combo: g.combo, seg: g.segmentIndex }); _score = v; },
  });

  const feedLog = [];
  const origFeed = g.feedAction.bind(g);
  g.feedAction = function (a, c, d) {
    const before = g.score, comboBefore = g.combo;
    origFeed(a, c, d);
    feedLog.push({ a, seg: g.segmentIndex, dScore: g.score - before, comboBefore, comboAfter: g.combo });
  };
  let result = null;
  g.onResult = r => { result = r; };

  g.start(); // state=COUNTDOWN, _lastTick=clock.t=0

  const seq = MF.Levels.get(levelId).sequence;
  const STEP = 50;                                   // 50ms 步长，足够细不漏段
  const MAX_MS = (MF.Levels.get(levelId).totalDuration + 30) * 1000;
  let fedSeg = -1;
  let countdownSeenPlaying = false;
  const stateTrace = [];

  while (g.state !== STATE.RESULT && clock.t < MAX_MS) {
    clock.t += STEP;
    g.obstacleSpawnTimer = 1e9;   // 关掉障碍生成，保证 combo 能一路累加到封顶
    g._tick(clock.t);
    if (stateTrace.length === 0 || stateTrace[stateTrace.length - 1] !== g.state) stateTrace.push(g.state);
    if (g.state === STATE.PLAYING) {
      countdownSeenPlaying = true;
      const seg = seq[g.segmentIndex];
      if (seg && g.segmentIndex !== fedSeg) {
        g.feedAction(seg.action, 1, 500);           // 每段喂一次正确动作
        fedSeg = g.segmentIndex;
      }
    }
  }

  const actionGains = feedLog.filter(f => f.dScore > 0);
  const gemGains = scoreLog.filter(e => e.d === 5);
  const actionScore = actionGains.reduce((s, f) => s + f.dScore, 0);
  const gemScore = gemGains.length * 5;
  const formulaBad = actionGains.filter(f => f.dScore !== 10 + Math.min(f.comboAfter - 1, 5) * 2);

  // 理想满分（与 game.js:_finish 同公式，独立重算）
  const maxScore = seq.reduce((s, _seg, i) => {
    const combo = Math.min(i + 1, 6);
    return s + 10 + Math.min(combo - 1, 5) * 2;
  }, 0);

  const hitSegs = new Set(g.hits.filter(h => h.ok).map(h => h.seg));
  return {
    levelId, state: g.state, stateTrace, result,
    seqLen: seq.length, totalDuration: MF.Levels.get(levelId).totalDuration,
    finalScore: g.score, actionScore, gemScore, gemCount: gemGains.length,
    actionGains, feedLog, formulaBad, maxScore,
    hitSegCount: hitSegs.size, hits: g.hits,
    combo: g.combo, countdownSeenPlaying, elapsedS: +(g.elapsed || 0).toFixed(1),
  };
}

// ---- 主流程 ----
const argv = process.argv.slice(2).filter(a => !a.startsWith('--'));
const allIds = MF.Levels.all.map(l => l.id);
const ids = argv.length ? argv[0].split(',').filter(x => allIds.includes(x)) : allIds;

console.log('=== 全关卡计分链路离线通关（真实 game.js + levels.js，零真人） ===');
console.log('关卡 ' + ids.length + ' 个: ' + ids.join(', ') + '\n');

for (const id of ids) {
  const d = runLevel(id);
  console.log(`--- ${id} (${d.seqLen}段 / ${d.totalDuration}s) ---`);
  check(id, '倒计时后进入 playing', d.countdownSeenPlaying && d.stateTrace.includes(STATE.PLAYING),
    '状态轨迹 ' + d.stateTrace.join('→'));
  check(id, '每段都命中（ok 段数 == 段数）', d.hitSegCount === d.seqLen,
    `命中段 ${d.hitSegCount}/${d.seqLen}`);
  check(id, '同段最多计一次分', d.actionGains.length === d.seqLen,
    `加分 ${d.actionGains.length} 次 / 段 ${d.seqLen}`);
  check(id, '每次加分符合 10+min(combo-1,5)*2', d.formulaBad.length === 0,
    d.formulaBad.length ? `不符 ${JSON.stringify(d.formulaBad)}` : `${d.actionGains.length} 次全部符合`);
  check(id, '分数完全对账（动作分+宝石分==实际分）',
    d.finalScore === d.actionScore + d.gemScore,
    `动作 ${d.actionScore} + 宝石 ${d.gemScore}(${d.gemCount}颗) = ${d.actionScore + d.gemScore} vs 实际 ${d.finalScore}`);
  check(id, '完美通关动作分==满分（combo 累加未被打断）',
    d.actionScore === d.maxScore,
    `动作分 ${d.actionScore} vs 满分 ${d.maxScore}（combo 封顶 ${Math.min(d.seqLen, 6)}×2）`);
  check(id, '关卡通关进入 result', d.state === STATE.RESULT, `state=${d.state}`);
  check(id, '结算 result 回调已触发', !!d.result, d.result ? '已触发' : '未触发');
  if (d.result) {
    check(id, '结算 score == 实际分', Number(d.result.score) === Number(d.finalScore),
      `result=${d.result.score} vs 实际=${d.finalScore}`);
    check(id, '结算 maxScore 计算正确', Number(d.result.maxScore) === Number(d.maxScore),
      `result=${d.result.maxScore} vs 重算=${d.maxScore}`);
    check(id, '完美通关完成率 100% / 3 星', d.result.rate === 1 && d.result.stars === 3,
      `rate=${d.result.rate} stars=${d.result.stars} hitCount=${d.result.hitCount}`);
  }
  check(id, '时间线跑完（elapsed ≥ 总时长）', d.elapsedS >= d.totalDuration - 0.5,
    `elapsed=${d.elapsedS}s / 配置 ${d.totalDuration}s`);
}

Math.random = origRandom;

const bad = results.filter(r => !r.ok);
console.log('\n================= 汇总 =================');
console.log(`关卡 ${ids.length} 个，断言 ${results.length} 项，PASS ${results.length - bad.length} / FAIL ${bad.length}`);
if (bad.length) {
  console.log('\n失败项:');
  for (const r of bad) console.log(`  ${r.level} · ${r.name} → ${r.detail}`);
}
const outFile = path.join(__dirname, 'verify-all-levels-scoring.json');
fs.writeFileSync(outFile, JSON.stringify({
  ts: new Date().toISOString(), ids,
  results, summary: { levels: ids.length, pass: results.length - bad.length, fail: bad.length },
}, null, 2));
console.log('RESULT_FILE=' + outFile);
process.exit(bad.length ? 1 : 0);
