/**
 * verify-action-coverage.cjs —— 「通关必须覆盖本关全部动作 + 补做段」离线验收
 * ===========================================================================
 * 零浏览器、零真人、零摄像头：直接驱动 Game 时间线与命中回调，校验：
 *   1. 本关 sequence 出现的每种动作至少有效命中一次 → cleared=true、零补做
 *   2. 缺任一动作 → 原序列结束后追加补做段；补做命中 → cleared=true、提前放行
 *   3. 补做轮次上限（每动作 2 轮）耗尽 → cleared=false、stars=0、列出缺失动作
 *   4. 每日挑战 level 对象、旧玩法 feedAction 路径同样生效
 *   5. level 数据不被污染、totalSegs 含补做段、结果页存档受 cleared 门控、版本戳已升级
 *
 * 用法：node tools/qa/verify-action-coverage.cjs
 */
'use strict';

const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '../..');

// 无浏览器、无 3D 的纯逻辑环境
globalThis.document = { getElementById: () => null };
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};

require(path.join(ROOT, 'js/actions.js'));
require(path.join(ROOT, 'js/levels.js'));
require(path.join(ROOT, 'js/reward-points.js'));
require(path.join(ROOT, 'js/game.js'));

const MF = globalThis.MF;
const { Game } = MF.Game;
const RP = MF.RewardPoints;

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log('  ✓ ' + name + (detail ? '  ' + detail : '')); }
  else { fail++; console.log('  ✗ ' + name + (detail ? '  ' + detail : '')); }
}

function makeGame(lv, pointMode) {
  MF.usePointRewards = pointMode !== false;
  const g = new Game();
  g.loadLevel(lv, null);
  g.state = 'playing';
  g.startTime = 0;
  g._lastTick = 0;
  g.elapsed = 0;
  g.onResult = r => { g._lastResult = r; };
  return g;
}

function step(g, dtSec) {
  const now = g._lastTick + dtSec * 1000;
  g._lastTick = now;
  g._tick(now);
}

function runLevel(lv, opts) {
  const g = makeGame(lv, opts.pointMode);
  const hitActions = new Set(opts.hitActions || []);
  const hitMakeup = opts.hitMakeup !== false;
  let guard = 0, lastSegIndex = -1, makeupSegsSeen = 0, lastHitAt = -99;
  const emitHit = seg => {
    if (opts.pointMode === false) g.feedAction(seg.action, 0.9, 0);
    else RP._emit({ action: seg.action, point: 'sim', label: 'sim', x: 0.5, y: 0.5, count: 1 });
    lastHitAt = g.elapsed;
  };
  while (g.state === 'playing' && guard++ < 600) {
    const seg = g._currentSegment();
    if (!seg) { step(g, 0.5); continue; }
    const shouldHit = seg.makeup ? hitMakeup : hitActions.has(seg.action);
    if (g.segmentIndex !== lastSegIndex) {
      lastSegIndex = g.segmentIndex;
      if (seg.makeup) makeupSegsSeen++;
      if (shouldHit) emitHit(seg);
    } else if (shouldHit && opts.hitEverySec && g.elapsed - lastHitAt >= opts.hitEverySec) {
      // 模拟真实节奏：每次散花淡出 1s + 间隔 0.5s + 冷却后再次命中
      emitHit(seg);
    }
    step(g, 0.5);
  }
  return { g, result: g._lastResult, steps: guard, makeupSegsSeen };
}

console.log('='.repeat(78));
console.log(' 通关条件：本关动作全覆盖 + 补做段 —— 离线验收');
console.log('='.repeat(78));

// 海南：4 段 / 3 种动作（armstretch, walk, leftraise）/ 65s
const hainan = MF.Levels.get('hainan');
const req = MF.Actions.LIST.filter(a => hainan.sequence.some(s => s.action === a));
const A = MF.Actions.ACTION;

// ── 1. 全动作首轮命中 ─────────────────────────────────────────────
console.log('\n[1] 全动作首轮命中 → 通关、零补做');
{
  const { g, result } = runLevel(hainan, { hitActions: req, hitEverySec: 2.4 });
  check('关卡结算完成', !!result);
  check('cleared=true', result && result.cleared === true);
  check('requiredActions = 本关 sequence 动作集合',
    result && JSON.stringify(result.requiredActions) === JSON.stringify(req),
    JSON.stringify(result && result.requiredActions));
  check('missingActions 为空', result && result.missingActions.length === 0);
  check('makeupCount=0 且运行时段数等于原段数',
    result && result.makeupCount === 0 && g._segments.length === hainan.sequence.length);
  check('星级正常（非 0）', result && result.stars > 0, 'stars=' + (result && result.stars));
  check('level.sequence 未被污染', hainan.sequence.length === 4 && hainan.totalDuration === 65);
}

// ── 2. 缺 1 个动作 → 补做命中 ─────────────────────────────────────
console.log('\n[2] 缺 1 个动作 → 追加补做段并命中 → 通关');
{
  const hit = req.filter(a => a !== A.LEFTRASE);
  const { g, result, makeupSegsSeen } = runLevel(hainan, { hitActions: hit, hitMakeup: true });
  check('cleared=true', result && result.cleared === true);
  check('makeupCount=1', result && result.makeupCount === 1, 'makeupCount=' + (result && result.makeupCount));
  check('补做段动作=缺失动作且标记 makeup',
    g._segments.length === 5 && g._segments[4].action === A.LEFTRASE && g._segments[4].makeup === true);
  check('补做段命中即提前放行（实际补做时长 < 8s）',
    result && result.duration < hainan.totalDuration + 8,
    'duration=' + (result && result.duration.toFixed(1)));
  check('仅经历 1 段补做', makeupSegsSeen === 1);
  check('补做段计入 totalSegs（期望总数大于原序列）',
    result && result.hitCount <= result.totalSegs &&
    result.totalSegs > RP.getExpectedTotal(hainan),
    'hit=' + (result && result.hitCount) + '/' + (result && result.totalSegs));
  check('动作覆盖完整', result && result.completedActions.length === req.length);
}

// ── 3. 补做轮次上限耗尽 → 未通关 ──────────────────────────────────
console.log('\n[3] 补做 2 轮仍未完成 → 未通关、列为缺失、stars=0');
{
  const { g, result } = runLevel(hainan, { hitActions: [A.WALK], hitMakeup: false });
  check('cleared=false', result && result.cleared === false);
  check('missingActions = 未命中的 2 种动作',
    result && result.missingActions.length === 2 &&
    result.missingActions.indexOf(A.ARMSTRETCH) >= 0 &&
    result.missingActions.indexOf(A.LEFTRASE) >= 0,
    JSON.stringify(result && result.missingActions));
  check('stars=0', result && result.stars === 0);
  check('补做段数 = 缺失动作数 × 2 轮',
    result && result.makeupCount === 4 && g._segments.length === 8,
    'makeupCount=' + (result && result.makeupCount));
  check('重复补做不会无限追加', g.segmentIndex === 8);
}

// ── 4. 每日挑战 level 对象 ────────────────────────────────────────
console.log('\n[4] 每日挑战 level 对象路径');
{
  const daily = {
    id: 'daily-test', name: '每日测试', emoji: '🎲',
    difficulty: 'easy',
    sequence: [
      { action: A.WALK, duration: 5 },
      { action: A.ARMSTRETCH, duration: 5 },
      { action: A.JUMP, duration: 5 },
    ],
    totalDuration: 15, switchCount: 2,
  };
  const { result } = runLevel(daily, { hitActions: [A.WALK, A.JUMP], hitMakeup: true });
  check('requiredActions 取自 level 对象',
    result && result.requiredActions.length === 3);
  check('补做命中后 cleared=true', result && result.cleared === true);
  check('makeupCount=1', result && result.makeupCount === 1);
}

// ── 5. 旧玩法 feedAction 路径 ─────────────────────────────────────
console.log('\n[5] 旧玩法（feedAction）路径');
{
  const { result } = runLevel(hainan, {
    pointMode: false, hitActions: req.filter(a => a !== A.LEFTRASE), hitMakeup: true,
  });
  check('cleared=true', result && result.cleared === true);
  check('makeupCount=1', result && result.makeupCount === 1);
  check('totalSegs = 原段数 + 补做段数', result && result.totalSegs === 5);
}

// ── 6. 结果页存档门控 + 版本戳 + HUD 容器 ─────────────────────────
console.log('\n[6] 结果页存档门控与资源版本戳');
{
  const mainSrc = fs.readFileSync(path.join(ROOT, 'js/main.js'), 'utf8');
  const idx = mainSrc.indexOf('    _onGameResult(result) {');
  const block = mainSrc.slice(idx, idx + 2200);
  const savePos = block.indexOf('Storage.setLevelBest');
  const gatePos = block.indexOf('if (cleared)');
  check('setLevelBest 受 if (cleared) 门控', gatePos >= 0 && savePos > gatePos);
  check('addDailyLevel 仅在通关分支',
    block.indexOf('Storage.addDailyLevel') > gatePos &&
    block.indexOf('Storage.addDailyLevel') < block.indexOf('const lv = result.level'));
  check('结果页展示动作覆盖', block.indexOf('动作覆盖') >= 0);

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  check('index.html 含 #action-goals 容器', html.indexOf('id="action-goals"') >= 0);
  const stamps = ['js/game.js', 'js/main.js', 'css/style.css'].map(f => {
    const m = html.match(new RegExp(f.replace('.', '\\.') + '\\?v=([0-9a-z]+)'));
    return m ? m[1] : '';
  });
  check('game.js/main.js/style.css 版本戳已升级至 20261226a 及以后',
    stamps.every(s => s >= '20261226a'));
}

console.log('\n' + '='.repeat(78));
console.log(` 结果：${pass} 通过 / ${fail} 失败`);
console.log('='.repeat(78));
process.exit(fail ? 1 : 0);
