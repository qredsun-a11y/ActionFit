/**
 * verify-multiperson-lock-stage1.cjs —— 阶段 1 验收：双脚主锚 + 体型兜底 + 换人滞回
 * ============================================================
 * 与阶段 0 基线脚本同场景，但在「校准结束 → 关卡开启」处模拟 main.js:_startLevel
 * 把 RewardPoints.lockLayout 锁定的真人双踝中点同步给 PlayerLock.setFootAnchor()。
 * 纯 Node、零浏览器零真人；产物 tools/qa/screen-captures/multiperson-lock-stage1.json
 *
 * 判据说明：
 *  - S1/S3~S6：expect=player，100% 认对玩家
 *  - S2：校准期就有 3 人、玩家明显偏左且无任何身份先验 → 信息不足，
 *        expect=no-wrong（不得锁错人，必须拒锁并提示清场）
 *  - S7：玩家离场，expect=reject（不得认路人，应拒收并报失）
 *
 * 运行：node tools/qa/verify-multiperson-lock-stage1.cjs [--diag]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '../..');
const FIX = path.join(ROOT, 'tools/qa/fixtures');
const DIAG = process.argv.includes('--diag');

let nowMs = 0;
const sandbox = { console, Math, Date, performance: { now: () => nowMs } };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/player-lock.js'), 'utf8'), sandbox);
const { PlayerLock, PlayerLockCFG: CFG } = sandbox.MF;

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
function transform(lm, dx, dy, scale) {
  const h = mid(lm[23], lm[24]);
  return lm.map(p => ({
    x: h.x + (p.x - h.x) * scale + dx,
    y: h.y + (p.y - h.y) * scale + dy,
    z: p.z, visibility: p.visibility,
  }));
}
function cutFeet(lm) {
  const out = lm.map(p => ({ ...p }));
  for (const i of [27, 28]) { out[i].visibility = 0; out[i].y = 1.6; }
  return out;
}
function shiftHipX(lm, targetHipX) {
  return transform(lm, targetHipX - mid(lm[23], lm[24]).x, 0, 1);
}
function placeFeetAt(lm, target) {
  const a = ankleMid(lm);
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

const CAL_FRAMES = 10, TEST_FRAMES = 120, DT_MS = 70;

function buildScenarios() {
  const S = [];
  const add = (name, expect, note, calPeople, testPeople) =>
    S.push({ name, expect, note, calPeople, testPeople });

  // S1：3 人同框，玩家居中、两侧路人
  {
    const p = seq('walk', CAL_FRAMES + TEST_FRAMES);
    const cal = p.slice(0, CAL_FRAMES), test = p.slice(CAL_FRAMES);
    add('S1_3人同框_玩家居中', 'player', '玩家独占中心，两路人左右各一（体型 0.92/1.06）',
      i => [tag(cal[i], 'player'), tag(transform(cal[i], -0.25, 0, 0.92), 'bystanderA'), tag(transform(cal[i], 0.25, 0, 1.06), 'bystanderB')],
      i => [tag(test[i], 'player'), tag(transform(test[i], -0.25, 0, 0.92), 'bystanderA'), tag(transform(test[i], 0.25, 0, 1.06), 'bystanderB')]);
  }
  // S2：校准期 3 人且两名路人都比玩家居中 → 信息不足，只能拒锁
  {
    const p = seq('walk', CAL_FRAMES + TEST_FRAMES).map(lm => shiftHipX(lm, 0.28));
    const cal = p.slice(0, CAL_FRAMES), test = p.slice(CAL_FRAMES);
    add('S2_3人_路人比玩家更居中', 'no-wrong', '玩家 hip.x≈0.28，路人≈0.50/0.62；无身份先验，期望拒锁不误认',
      i => [tag(cal[i], 'player'), tag(shiftHipX(cal[i], 0.50), 'bystanderA'), tag(transform(shiftHipX(cal[i], 0.62), 0, 0, 1.02), 'bystanderB')],
      i => [tag(test[i], 'player'), tag(shiftHipX(test[i], 0.50), 'bystanderA'), tag(transform(shiftHipX(test[i], 0.62), 0, 0, 1.02), 'bystanderB')]);
  }
  // S3：校准期仅玩家，锁定后路人横穿 + 路人乙旁观
  {
    const p = seq('walk', CAL_FRAMES + TEST_FRAMES);
    const cal = p.slice(0, CAL_FRAMES), test = p.slice(CAL_FRAMES);
    add('S3_锁定后_路人横穿', 'player', '路人甲 x 0.08→0.92 横穿贴近镜头，路人乙固定 x=0.18',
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
  // S4/S5：玩家跳跃/下蹲 + 路人贴锚
  for (const [idx, action] of ['jump', 'squat'].entries()) {
    const p = seq(action, CAL_FRAMES + TEST_FRAMES);
    const cal = p.slice(0, CAL_FRAMES), test = p.slice(CAL_FRAMES);
    const anchor = ankleMid(cal[cal.length - 1]);
    add(`S${4 + idx}_玩家${action}_路人贴锚`, 'player', `玩家 ${action}，路人甲双脚贴校准锚点、体型 1.03`,
      i => [tag(cal[i], 'player')],
      i => [
        tag(test[i], 'player'),
        tag(placeFeetAt(transform(DATA.walk.still[i % DATA.walk.still.length], 0, 0, 1.03), anchor), 'bystanderA'),
        tag(shiftHipX(DATA.walk.still[i % DATA.walk.still.length], 0.18), 'bystanderB'),
      ]);
  }
  // S6：玩家双脚被裁 + 2 个完整路人（甲贴锚）
  {
    const p = seq('walk', CAL_FRAMES + TEST_FRAMES);
    const cal = p.slice(0, CAL_FRAMES), test = p.slice(CAL_FRAMES);
    const anchor = ankleMid(cal[cal.length - 1]);
    add('S6_玩家双脚被裁_2路人', 'player', '玩家 LA/RA visibility=0 且移出画外，路人甲贴锚、乙在旁',
      i => [tag(cal[i], 'player')],
      i => [
        tag(cutFeet(test[i]), 'player'),
        tag(placeFeetAt(DATA.walk.still[i % DATA.walk.still.length], anchor), 'bystanderA'),
        tag(shiftHipX(DATA.bothraise.still[i % DATA.bothraise.still.length], 0.20), 'bystanderB'),
      ]);
  }
  // S7：玩家消失，只剩 2 个路人（甲贴锚）→ 必须拒收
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
  // S8：玩家双脚被裁 + 2 路人不贴锚（常见竖屏裁腿）
  {
    const p = seq('walk', CAL_FRAMES + TEST_FRAMES);
    const cal = p.slice(0, CAL_FRAMES), test = p.slice(CAL_FRAMES);
    add('S8_玩家双脚被裁_路人不贴锚', 'player', '竖屏裁腿，路人一左一右不贴锚',
      i => [tag(cal[i], 'player')],
      i => [
        tag(cutFeet(test[i]), 'player'),
        tag(shiftHipX(DATA.walk.still[i % DATA.walk.still.length], 0.18), 'bystanderA'),
        tag(shiftHipX(DATA.bothraise.still[i % DATA.bothraise.still.length], 0.82), 'bystanderB'),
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
  const stats = { frames: 0, player: 0, nulls: 0, bystanders: {}, firstWrongAt: -1, anchorOwner: null, footAnchorSet: false };

  for (let i = 0; i < CAL_FRAMES; i++) { nowMs += DT_MS; lock.pick(sc.calPeople(i)); }
  stats.anchorOwner = lock.locked ? 'player' : 'unlocked';

  // 模拟 main.js:_startLevel → RewardPoints.lockLayout(pose.lastLandmarks) → setFootAnchor
  const lastCal = sc.calPeople(CAL_FRAMES - 1).find(lm => ownerOf(lm) === 'player');
  if (lock.locked && lastCal) {
    lock.setFootAnchor(ankleMid(lastCal));
    stats.footAnchorSet = true;
  }

  for (let i = 0; i < TEST_FRAMES; i++) {
    nowMs += DT_MS;
    const people = sc.testPeople(i);
    const chosen = lock.pick(people);
    stats.frames++;
    if (!chosen) stats.nulls++;
    else {
      const who = ownerOf(chosen);
      if (who === 'player') stats.player++;
      else {
        stats.bystanders[who] = (stats.bystanders[who] || 0) + 1;
        if (stats.firstWrongAt < 0) stats.firstWrongAt = i;
        if (DIAG && (i === stats.firstWrongAt || i === stats.firstWrongAt + 1)) {
          const pred = lock._predictHip();
          const a = lock.anchor;
          console.log(`  [DIAG] ${sc.name} frame=${i} chosen=${who} pred=${pred && pred.x.toFixed(4)+','+pred.y.toFixed(4)} vel=${lock._vel.x.toFixed(4)},${lock._vel.y.toFixed(4)} anchorH=${a.bodyH.toFixed(4)} anchorW=${a.shoulderW.toFixed(4)} footAnchor=${JSON.stringify(lock.footAnchor)}`);
          for (const lm of people) {
            const f = { hip: mid(lm[23], lm[24]), shoulder: mid(lm[11], lm[12]), bodyH: 0, shoulderW: Math.abs(lm[12].x - lm[11].x), torsoH: 0, feetOk: lm[27].visibility > 0.3 && lm[28].visibility > 0.3, ankle: f0 => f0 };
            const an = f.feetOk ? mid(lm[27], lm[28]) : null;
            f.ankle = an;
            f.torsoH = f.hip.y - f.shoulder.y;
            f.bodyH = an ? an.y - f.shoulder.y : f.torsoH * 2.2;
            const predD = Math.hypot(f.hip.x - pred.x, f.hip.y - pred.y);
            const sizeD = Math.abs(Math.log(f.bodyH / a.bodyH));
            const widthD = Math.abs(Math.log(Math.max(0.01, f.shoulderW / a.shoulderW)));
            const footD = lock.footDistance(f);
            const footPen = footD == null ? 0 : footD;
            const score = predD * 4 + sizeD * 2 + widthD * 1.5 + footPen;
            console.log(`    ${ownerOf(lm)}: hip=${f.hip.x.toFixed(3)},${f.hip.y.toFixed(3)} predD=${predD.toFixed(4)} sizeD=${sizeD.toFixed(4)} widthD=${widthD.toFixed(4)} footD=${footD == null ? 'null' : footD.toFixed(3)} score=${score.toFixed(4)}`);
          }
        }
      }
    }
  }
  const wrong = stats.frames - stats.player - stats.nulls;
  let ok;
  if (sc.expect === 'player') ok = stats.player === stats.frames;
  else if (sc.expect === 'reject') ok = wrong === 0 && stats.nulls === stats.frames;
  else if (sc.expect === 'no-wrong') ok = wrong === 0 && !lock.locked && lostEvents > 0;
  results.push({ name: sc.name, expect: sc.expect, note: sc.note, ...stats, wrong, lostEvents, ok });
}

console.log('\n=== 阶段 1：双脚主锚 + 体型兜底 + 换人滞回（PlayerLock.pick，numPoses<=3）===');
console.log(`校准 ${CAL_FRAMES} 帧 / 测试 ${TEST_FRAMES} 帧 / 帧间隔 ${DT_MS}ms / 脚锚口径 ${CFG.footZoneRx},${CFG.footZoneRy}\n`);
for (const r of results) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}`);
  console.log(`      ${r.note}`);
  console.log(`      认对玩家 ${r.player}/${r.frames} | 误认路人 ${r.wrong} ${JSON.stringify(r.bystanders)} | 拒收(null) ${r.nulls} | 首次误认帧 ${r.firstWrongAt} | onPlayerLost ${r.lostEvents} | 脚锚已设 ${r.footAnchorSet}\n`);
}
const pass = results.filter(r => r.ok).length;
console.log(`合计：${pass}/${results.length} PASS，${results.length - pass} FAIL`);
const outPath = path.join(ROOT, 'tools/qa/screen-captures/multiperson-lock-stage1.json');
try {
  fs.writeFileSync(outPath, JSON.stringify({
    generatedAt: new Date().toISOString(),
    calFrames: CAL_FRAMES, testFrames: TEST_FRAMES, dtMs: DT_MS,
    cfg: CFG, pass, total: results.length, results,
  }, null, 2));
  console.log('阶段1结果已写入：' + path.relative(ROOT, outPath));
} catch (e) { console.warn('结果写入失败：', e.message); }
process.exitCode = 0;
