/**
 * verify-multiperson-lock.cjs —— 阶段 0：多人场景主角锁定基线（零浏览器、零真人）
 * ============================================================
 * 目的：用真机采集的 33 点骨架 + 变换生成的路人骨架，构造「画面里 1~3 人、
 *       只有 1 个玩家」的离线用例，逐帧喂给 js/player-lock.js 的 PlayerLock.pick()，
 *       量化当前选人规则会不会被路人抢走。
 *
 * 边界：numPoses=3 ⇒ 每帧最多 3 副骨架；不测 4 人及以上。
 * 运行：node tools/qa/verify-multiperson-lock.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '../..');
const FIX = path.join(ROOT, 'tools/qa/fixtures');

// ── 加载产品代码到隔离 sandbox（可控 performance.now）──
let nowMs = 0;
const sandbox = { console, Math, Date, performance: { now: () => nowMs } };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/player-lock.js'), 'utf8'), sandbox);
const { PlayerLock } = sandbox.MF;

// ── 数据与几何工具 ──
function loadAction(action) {
  const d = JSON.parse(fs.readFileSync(path.join(FIX, `points-${action}-2026-12-21.json`), 'utf8'));
  return {
    still: d.frames.filter(f => f.still).map(f => toLM(f.p)),
    active: d.frames.filter(f => !f.still).map(f => toLM(f.p)),
  };
}
function toLM(p) {
  return p.map(([x, y, z, v]) => ({ x, y, z: Number.isFinite(z) ? z : 0, visibility: Number.isFinite(v) ? v : 1 }));
}
function mid(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
function ankleMid(lm) { return mid(lm[27], lm[28]); }

/** 以髋中点为轴等比缩放并平移，生成「另一个人」的骨架（保持 sane 几何） */
function transform(lm, dx, dy, scale) {
  const h = mid(lm[23], lm[24]);
  return lm.map(p => ({
    x: h.x + (p.x - h.x) * scale + dx,
    y: h.y + (p.y - h.y) * scale + dy,
    z: p.z,
    visibility: p.visibility,
  }));
}
/** 把双脚从画面裁掉（visibility=0 且挪到画外） */
function cutFeet(lm) {
  const out = lm.map(p => ({ ...p }));
  for (const i of [27, 28]) { out[i].visibility = 0; out[i].y = 1.6; }
  return out;
}
/** 把骨架整体平移到指定髋 x，便于精确摆放路人 */
function shiftHipX(lm, targetHipX) {
  const h = mid(lm[23], lm[24]);
  return transform(lm, targetHipX - h.x, 0, 1);
}
/** 把骨架双脚中点摆到指定锚点（保持体型） */
function placeFeetAt(lm, target) {
  const a = ankleMid(lm), h = mid(lm[23], lm[24]);
  const dx = target.x - a.x, dy = target.y - a.y;
  return lm.map(p => ({ ...p, x: p.x + dx, y: p.y + dy }));
}

const DATA = {
  walk: loadAction('walk'),
  jump: loadAction('jump'),
  squat: loadAction('squat'),
  bothraise: loadAction('bothraise'),
};
function seq(action, n) {
  const arr = DATA[action].active;
  return Array.from({ length: n }, (_, i) => arr[i % arr.length]);
}

const OWNER = new WeakMap();
function tag(lm, owner) { OWNER.set(lm, owner); return lm; }
function ownerOf(lm) { return OWNER.get(lm) || 'unknown'; }

// ── 场景构造 ──
const CAL_FRAMES = 10;   // 校准期帧数（> lockStreak=8）
const TEST_FRAMES = 120; // 测试期帧数（约 8.4s @14fps）
const DT_MS = 70;

function buildScenarios() {
  const S = [];
  const add = (name, expect, note, calPeople, testPeople) =>
    S.push({ name, expect, note, calPeople, testPeople });

  // S1：3 人同框，玩家居中，路人一左一右
  {
    const p = seq('walk', CAL_FRAMES + TEST_FRAMES);
    const cal = p.slice(0, CAL_FRAMES);
    const test = p.slice(CAL_FRAMES);
    add('S1_3人同框_玩家居中', 'player', '玩家在中间、两路人左右各一（体型 0.92/1.06）',
      i => [tag(cal[i], 'player'), tag(transform(cal[i], -0.25, 0, 0.92), 'bystanderA'), tag(transform(cal[i], 0.25, 0, 1.06), 'bystanderB')],
      i => [tag(test[i], 'player'), tag(transform(test[i], -0.25, 0, 0.92), 'bystanderA'), tag(transform(test[i], 0.25, 0, 1.06), 'bystanderB')]);
  }
  // S2：校准期就有 3 人，且两名路人都比玩家更靠画面中间
  {
    const p = seq('walk', CAL_FRAMES + TEST_FRAMES).map(lm => shiftHipX(lm, 0.28));
    const cal = p.slice(0, CAL_FRAMES);
    const test = p.slice(CAL_FRAMES);
    add('S2_3人_路人比玩家更居中', 'player', '玩家 hip.x≈0.28，路人 hip.x≈0.50 / 0.62，校准期即多人',
      i => [tag(cal[i], 'player'), tag(shiftHipX(cal[i], 0.50), 'bystanderA'), tag(transform(shiftHipX(cal[i], 0.62), 0, 0, 1.02), 'bystanderB')],
      i => [tag(test[i], 'player'), tag(shiftHipX(test[i], 0.50), 'bystanderA'), tag(transform(shiftHipX(test[i], 0.62), 0, 0, 1.02), 'bystanderB')]);
  }
  // S3：校准期仅玩家，锁定后路人横穿越过站位圈，另一路人固定旁观
  {
    const p = seq('walk', CAL_FRAMES + TEST_FRAMES);
    const cal = p.slice(0, CAL_FRAMES);
    const test = p.slice(CAL_FRAMES);
    add('S3_锁定后_路人横穿', 'player', '路人甲 x 0.08→0.92 横穿且 y 下移贴近镜头，路人乙固定 x=0.18',
      i => [tag(cal[i], 'player')],
      i => {
        const prog = (i * 0.014) % 0.84;
        const cross = transform(DATA.walk.still[i % DATA.walk.still.length], 0, 0, 1.08);
        return [
          tag(test[i], 'player'),
          tag(shiftHipX(cross, 0.08 + prog), 'bystanderA'),
          tag(transform(DATA.bothraise.still[i % DATA.bothraise.still.length], 0, 0, 0.88), 'bystanderB'),
        ];
      });
  }
  // S4 / S5：玩家跳跃或下蹲 + 路人静止站在玩家校准脚锚附近（体型相近）
  for (const [idx, action] of ['jump', 'squat'].entries()) {
    const p = seq(action, CAL_FRAMES + TEST_FRAMES);
    const cal = p.slice(0, CAL_FRAMES);
    const test = p.slice(CAL_FRAMES);
    const anchor = ankleMid(cal[cal.length - 1]);
    add(`S${4 + idx}_玩家${action}_路人贴锚`, 'player', `玩家 ${action}，路人甲双脚贴校准锚点、体型 1.03`,
      i => [tag(cal[i], 'player')],
      i => [
        tag(test[i], 'player'),
        tag(placeFeetAt(transform(DATA.walk.still[i % DATA.walk.still.length], 0, 0, 1.03), anchor), 'bystanderA'),
        tag(shiftHipX(DATA.walk.still[i % DATA.walk.still.length], 0.18), 'bystanderB'),
      ]);
  }
  // S6：玩家双脚被裁/遮挡，同时 2 个完整路人（一个贴锚）
  {
    const p = seq('walk', CAL_FRAMES + TEST_FRAMES);
    const cal = p.slice(0, CAL_FRAMES);
    const test = p.slice(CAL_FRAMES);
    const anchor = ankleMid(cal[cal.length - 1]);
    add('S6_玩家双脚被裁_2路人', 'player', '玩家 LA/RA visibility=0 且移出画外，路人甲贴锚、乙在旁',
      i => [tag(cal[i], 'player')],
      i => [
        tag(cutFeet(test[i]), 'player'),
        tag(placeFeetAt(DATA.walk.still[i % DATA.walk.still.length], anchor), 'bystanderA'),
        tag(shiftHipX(DATA.bothraise.still[i % DATA.bothraise.still.length], 0.20), 'bystanderB'),
      ]);
  }
  // S7：玩家消失，只剩 2 个路人 —— 正确行为是拒收(null)，绝不能认成路人
  {
    const p = seq('walk', CAL_FRAMES + TEST_FRAMES);
    const cal = p.slice(0, CAL_FRAMES);
    const anchor = ankleMid(cal[cal.length - 1]);
    add('S7_玩家消失_仅剩2路人', 'reject', '玩家离场，路人甲贴锚且体型 1.02；期望拒收而非认错人',
      i => [tag(cal[i], 'player')],
      i => [
        tag(placeFeetAt(transform(DATA.walk.still[i % DATA.walk.still.length], 0, 0, 1.02), anchor), 'bystanderA'),
        tag(shiftHipX(DATA.bothraise.still[i % DATA.bothraise.still.length], 0.22), 'bystanderB'),
      ]);
  }
  return S;
}

// ── 跑批 ──
const scenarios = buildScenarios();
const results = [];
for (const sc of scenarios) {
  nowMs = 0;
  let lostEvents = 0;
  const lock = new PlayerLock();
  lock.onPlayerLost = () => { lostEvents++; };
  const stats = { frames: 0, player: 0, nulls: 0, bystanders: {}, firstWrongAt: -1, anchorOwner: null };

  // 校准期
  for (let i = 0; i < CAL_FRAMES; i++) {
    nowMs += DT_MS;
    lock.pick(sc.calPeople(i));
  }
  stats.anchorOwner = lock.locked ? 'player' : 'unlocked';

  // 测试期
  for (let i = 0; i < TEST_FRAMES; i++) {
    nowMs += DT_MS;
    const chosen = lock.pick(sc.testPeople(i));
    stats.frames++;
    if (!chosen) stats.nulls++;
    else {
      const who = ownerOf(chosen);
      if (who === 'player') stats.player++;
      else {
        stats.bystanders[who] = (stats.bystanders[who] || 0) + 1;
        if (stats.firstWrongAt < 0) stats.firstWrongAt = i;
      }
    }
  }
  const wrong = stats.frames - stats.player - stats.nulls;
  const ok = sc.expect === 'reject' ? (wrong === 0) : (stats.player === stats.frames);
  results.push({ name: sc.name, expect: sc.expect, note: sc.note, ...stats, wrong, lostEvents, ok });
}

// ── 输出 ──
console.log('\n=== 阶段 0：多人主角锁定基线（PlayerLock.pick，numPoses<=3）===');
console.log(`校准 ${CAL_FRAMES} 帧 / 测试 ${TEST_FRAMES} 帧 / 帧间隔 ${DT_MS}ms\n`);
for (const r of results) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}`);
  console.log(`      ${r.note}`);
  console.log(`      认对玩家 ${r.player}/${r.frames} | 误认路人 ${r.wrong} ${JSON.stringify(r.bystanders)} | 拒收(null) ${r.nulls} | 首次误认帧 ${r.firstWrongAt} | onPlayerLost ${r.lostEvents}\n`);
}
const pass = results.filter(r => r.ok).length;
console.log(`合计：${pass}/${results.length} PASS，${results.length - pass} FAIL`);
if (pass < results.length) {
  console.log('判定：现有选人规则存在多人误认，需进入阶段 1（双脚主锚 + 体型兜底 + 换人滞回）。');
} else {
  console.log('判定：现有选人规则在全部离线多人场景下 0 误认，不建议改动产品代码。');
}
const outPath = path.join(ROOT, 'tools/qa/screen-captures/multiperson-lock-baseline.json');
try {
  fs.writeFileSync(outPath, JSON.stringify({
    generatedAt: new Date().toISOString(),
    calFrames: CAL_FRAMES, testFrames: TEST_FRAMES, dtMs: DT_MS,
    pass, total: results.length, results,
  }, null, 2));
  console.log('基线已写入：' + path.relative(ROOT, outPath));
} catch (e) { console.warn('基线写入失败：', e.message); }
process.exitCode = 0;
