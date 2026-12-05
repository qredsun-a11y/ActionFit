/**
 * game.js 计分链路单元测试（沙箱，无浏览器）
 * 用法：node tools/qa/verify-game-scoring.cjs
 *
 * 覆盖 2026-12-05 真机通关验证发现的三个缺陷的修复：
 *   P1  stop() 不再把结算态 RESULT 覆盖成 IDLE
 *   P2  _finish() 的 hitCount 按段去重 → 完成率 ≤ 100%
 *   P3  同段最多计一次分（去重改为按段号，不再被 'none' 打断）
 * 以及计分公式、错动作处理、换段重置、星星算法等既有契约。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}  → ${detail}`);
}

// ---- 沙箱：加载 actions.js → game.js，并提供最小依赖桩 ----
const sandbox = {
  console,
  performance: { now: () => Date.now() },
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => {},
  setTimeout, clearTimeout, setInterval, clearInterval,
  Math, JSON, Date, Set, Map, Object, Array, Number, String, Boolean, Error,
};
sandbox.globalThis = sandbox;
sandbox.window = sandbox;
vm.createContext(sandbox);

vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/actions.js'), 'utf8'), sandbox, { filename: 'actions.js' });

// 依赖桩
sandbox.MF.Voice = { hit() {}, levelComplete() {}, countdown() {}, nextAction() {}, ready() {}, say() {} };
sandbox.MF.Avatar3D = { isEnabled: () => false, flashHit() {} };
sandbox.MF.Scenes = { drawScene() {} };
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/game.js'), 'utf8'), sandbox, { filename: 'game.js' });

const { Game, STATE } = sandbox.MF.Game;
const ACTION = sandbox.MF.Actions.ACTION;

// 构造一个 3 段关卡（动作各不相同，便于验证换段）
const LEVEL = {
  id: 'test', name: '测试关', fullName: '测试关·测试', emoji: '🧪',
  difficulty: 'easy', season: 'summer', seasonLabel: '测试', bgColor: '#123456',
  geoCoord: [0, 0], unlockPrev: null, geoBlurb: '',
  sequence: [
    { action: ACTION.ARMSTRETCH, duration: 10 },
    { action: ACTION.WALK, duration: 10 },
    { action: ACTION.SQUAT, duration: 10 },
  ],
};

function newGame() {
  const g = new Game();
  g.loadLevel(LEVEL, { getContext: () => ({}) });
  g.state = STATE.PLAYING;   // 直接进入 playing，绕开倒计时
  g.segmentIndex = 0;
  return g;
}

// ========== P3：同段最多计一次分 ==========
{
  const g = newGame();
  g.feedAction(ACTION.ARMSTRETCH, 1, 500);
  const scoreAfterFirst = g.score;
  const comboAfterFirst = g.combo;
  // 同段内反复做同一动作（含 'none' 打断，模拟识别抖动）
  for (let i = 0; i < 50; i++) {
    g.feedAction('none', 1, 500);
    g.feedAction(ACTION.ARMSTRETCH, 1, 500);
  }
  check('P3 同段反复命中只计一次分', g.score === scoreAfterFirst && g.combo === comboAfterFirst,
    `首次后 score=${scoreAfterFirst}/combo=${comboAfterFirst}，抖动 50 轮后 score=${g.score}/combo=${g.combo}`);
  check('P3 同段命中事件只记 1 条 ok=true', g.hits.filter(h => h.ok).length === 1,
    `ok=true 条数=${g.hits.filter(h => h.ok).length}`);
}

// ========== P3b：换段后可再次计分 ==========
{
  const g = newGame();
  g.feedAction(ACTION.ARMSTRETCH, 1, 500);
  g.segmentIndex = 1;                      // 切到第 2 段
  g.feedAction(ACTION.WALK, 1, 500);
  g.segmentIndex = 2;                      // 切到第 3 段
  g.feedAction(ACTION.SQUAT, 1, 500);
  check('P3b 换段后可再次计分', g.hits.filter(h => h.ok).length === 3,
    `ok=true 条数=${g.hits.filter(h => h.ok).length}（期望 3）`);
  check('P3b hits 记录了段号', g.hits.filter(h => h.ok).map(h => h.seg).join(',') === '0,1,2',
    `seg 序列=${g.hits.filter(h => h.ok).map(h => h.seg).join(',')}`);
}

// ========== 计分公式 ==========
{
  const g = newGame();
  const expect = [];
  for (let seg = 0; seg < 3; seg++) {
    g.segmentIndex = seg;
    const before = g.combo;
    g.feedAction(LEVEL.sequence[seg].action, 1, 500);
    expect.push(10 + Math.min(g.combo - 1, 5) * 2);
  }
  const expectedTotal = expect.reduce((a, b) => a + b, 0);
  check('计分公式 10+min(combo-1,5)*2', g.score === expectedTotal,
    `实际 ${g.score}，期望 ${expectedTotal}（逐段 ${expect.join('+')}）`);
  check('combo 随段递增', g.combo === 3, `combo=${g.combo}`);
}

// ========== combo 封顶 ==========
{
  // 用 9 段关卡（combo 封顶在第 6 段），每段喂**该段自己的目标动作**
  const LEVEL9 = Object.assign({}, LEVEL, {
    id: 'test9',
    sequence: [
      { action: ACTION.ARMSTRETCH, duration: 5 }, { action: ACTION.LEFTRASE, duration: 5 },
      { action: ACTION.RIGHTRISE, duration: 5 }, { action: ACTION.BOTHRAISE, duration: 5 },
      { action: ACTION.WALK, duration: 5 }, { action: ACTION.RUN, duration: 5 },
      { action: ACTION.JUMP, duration: 5 }, { action: ACTION.SQUAT, duration: 5 },
      { action: ACTION.ARMSTRETCH, duration: 5 },
    ],
  });
  const g = new Game();
  g.loadLevel(LEVEL9, { getContext: () => ({}) });
  g.state = STATE.PLAYING;
  const seq = [];
  for (let i = 0; i < 9; i++) {
    g.segmentIndex = i;
    const before = g.score;
    g.feedAction(LEVEL9.sequence[i].action, 1, 500);
    seq.push(g.score - before);
  }
  const expectSeq = seq.map((_, i) => 10 + Math.min(i, 5) * 2);
  check('combo 奖励封顶在 5（+10 分封顶）', JSON.stringify(seq) === JSON.stringify(expectSeq),
    `实际增量 ${seq.join(',')}，期望 ${expectSeq.join(',')}`);
}

// ========== 错动作不加分，但记录 ok=false ==========
{
  const g = newGame();
  g.feedAction(ACTION.WALK, 1, 500);       // 第 0 段目标是 armstretch
  check('错动作不加分', g.score === 0, `score=${g.score}（期望 0）`);
  check('错动作记录 ok=false', g.hits.length === 1 && g.hits[0].ok === false,
    `hits=${JSON.stringify(g.hits)}`);
  check('错动作记录了段号', g.hits[0].seg === 0, `seg=${g.hits[0].seg}`);
}

// ========== 非 PLAYING 状态不计分 ==========
{
  const g = newGame();
  g.state = STATE.IDLE;
  g.feedAction(ACTION.ARMSTRETCH, 1, 500);
  check('非 playing 状态不计分', g.score === 0 && g.hits.length === 0, `score=${g.score} hits=${g.hits.length}`);
}

// ========== P1：stop() 不改业务状态 ==========
{
  const g = newGame();
  g.state = STATE.RESULT;
  g.stop();
  check('P1 stop() 不再把 RESULT 覆盖成 IDLE', g.getState() === STATE.RESULT,
    `stop() 后 state=${g.getState()}（期望 result）`);
  const g2 = newGame();
  g2.state = STATE.PLAYING;
  g2.stop();
  check('P1 stop() 不改 PLAYING 状态', g2.getState() === STATE.PLAYING, `state=${g2.getState()}`);
}

// ========== P2：_finish() 的 hitCount 按段去重、rate ≤ 100% ==========
{
  const g = newGame();
  let result = null;
  g.onResult = r => { result = r; };
  // 模拟历史缺陷：同段重复计分（用旧逻辑直接塞 hits）
  g.hits.push({ action: ACTION.ARMSTRETCH, ts: 1, ok: true, seg: 0 });
  g.hits.push({ action: ACTION.ARMSTRETCH, ts: 2, ok: true, seg: 0 });
  g.hits.push({ action: ACTION.ARMSTRETCH, ts: 3, ok: true, seg: 0 });
  g.hits.push({ action: ACTION.WALK, ts: 4, ok: true, seg: 1 });
  g.hits.push({ action: ACTION.WALK, ts: 5, ok: false, seg: 1 });
  g.score = 100;
  g._finish();
  check('P2 hitCount 按段去重', result.hitCount === 2, `hitCount=${result.hitCount}（期望 2 段）`);
  check('P2 完成率 ≤ 100%', result.rate <= 1, `rate=${result.rate}`);
  check('P2 保留事件计数供诊断', result.hitEventCount === 4, `hitEventCount=${result.hitEventCount}`);
  check('P2 星级按去重后命中率', result.stars === 1,
    `rate=${result.rate.toFixed(3)} → stars=${result.stars}（0.667 ≥0.5 → 1 星）`);
}

// ========== 星级算法边界 ==========
{
  function starsFor(hitSegs, total) {
    const g = new Game();
    // 按 total 段数现造关卡 —— 否则 totalSegs 恒为 LEVEL 的 3 段，阈值测不准
    const lv = Object.assign({}, LEVEL, {
      id: 'stars_' + total,
      sequence: Array.from({ length: total }, () => ({ action: ACTION.ARMSTRETCH, duration: 5 })),
    });
    g.loadLevel(lv, { getContext: () => ({}) });
    let result = null;
    g.onResult = r => { result = r; };
    for (const s of hitSegs) g.hits.push({ action: 'x', ts: 1, ok: true, seg: s });
    g._finish();
    return result.stars;
  }
  check('星级：0 段命中 → 0 星', starsFor([], 3) === 0, `stars=${starsFor([], 3)}`);
  check('星级：1/3 命中(33%) → 0 星', starsFor([0], 3) === 0, `stars=${starsFor([0], 3)}`);
  check('星级：2/3 命中(67%) → 1 星', starsFor([0, 1], 3) === 1, `stars=${starsFor([0, 1], 3)}`);
  check('星级：3/3 命中(100%) → 3 星', starsFor([0, 1, 2], 3) === 3, `stars=${starsFor([0, 1, 2], 3)}`);
  // 阈值边界：≥0.5 → 1 星、≥0.7 → 2 星、≥0.9 → 3 星（totalSegs=10）
  check('星级：5/10(50%) → 1 星', starsFor([0, 1, 2, 3, 4], 10) === 1, `stars=${starsFor([0, 1, 2, 3, 4], 10)}`);
  check('星级：7/10(70%) → 2 星', starsFor([0, 1, 2, 3, 4, 5, 6], 10) === 2, `stars=${starsFor([0, 1, 2, 3, 4, 5, 6], 10)}`);
  check('星级：9/10(90%) → 3 星', starsFor([0, 1, 2, 3, 4, 5, 6, 7, 8], 10) === 3, `stars=${starsFor([0, 1, 2, 3, 4, 5, 6, 7, 8], 10)}`);
}

// ========== maxScore 与理想满分一致 ==========
{
  const g = newGame();
  let result = null;
  g.onResult = r => { result = r; };
  // 每段各命中一次 → 分数应等于 maxScore
  for (let seg = 0; seg < 3; seg++) {
    g.segmentIndex = seg;
    g.feedAction(LEVEL.sequence[seg].action, 1, 500);
  }
  g._finish();
  check('满命中时 score == maxScore', g.score === result.maxScore,
    `score=${g.score} maxScore=${result.maxScore}`);
}

// ========== loadLevel 重置计分状态 ==========
{
  const g = newGame();
  g.segmentIndex = 0;
  g.feedAction(ACTION.ARMSTRETCH, 1, 500);
  g.loadLevel(LEVEL, { getContext: () => ({}) });
  check('loadLevel 清空已计分段', g._scoredSegs.size === 0, `_scoredSegs.size=${g._scoredSegs.size}`);
  check('loadLevel 重置分数/连击/状态', g.score === 0 && g.combo === 0 && g.state === STATE.IDLE,
    `score=${g.score} combo=${g.combo} state=${g.state}`);
}

// ========== 汇总 ==========
const fail = results.filter(r => !r.ok);
console.log(`\nSUMMARY pass=${results.length - fail.length} fail=${fail.length}`);
if (fail.length) { fail.forEach(f => console.log('  FAIL: ' + f.name + ' → ' + f.detail)); process.exit(1); }
process.exit(0);
