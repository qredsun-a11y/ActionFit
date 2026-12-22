/**
 * verify-fixed-zone.cjs —— 固定奖励点 + 活动区域看门 离线验证（零浏览器零真人）
 * ---------------------------------------------------------------------------
 * 直接加载产品 js/reward-points.js，stub 掉 GLBAvatar / MF.App，验证 2026-12-21 三项改动：
 *   A) 判定源切回真人骨架：即使 GLBAvatar.landmarkScreen 返回扭曲坐标，判定仍按真人骨架算。
 *   B) 固定点位：lockLayout 后，喂不同骨架帧，_pointPos 坐标恒定不变。
 *   C) 活动区域 inZone：站位附近=true，走出容差=false。
 *   D) game.pause/resume：暂停时间线冻结，恢复后 elapsed 连续（用 stub Game 状态机模拟）。
 *
 * 用法：node tools/qa/verify-fixed-zone.cjs
 * 前置：无（纯 Node）
 */
'use strict';
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');

// ---- stub 全局环境（reward-points.js 依赖 MF / window）----
globalThis.window = globalThis;
globalThis.MF = globalThis.MF || {};

// 假 GLBAvatar：isReady=true，landmarkScreen 返回明显扭曲的坐标（用于验证判定不走它）
const DISTORT = { x: 0.99, y: 0.99 };
globalThis.MF.GLBAvatar = {
  _visible: true,
  _rootRef: { hip: { x: 0.5, y: 0.5 }, modelPos: { x: 0, y: 0, z: 0, clone: () => ({ x: 0, y: 0, z: 0 }) } },
  isReady: () => true,
  landmarkScreen: () => ({ ...DISTORT }),
  rootScreenBase: () => ({ ...DISTORT }),
  rootScreen: () => ({ ...DISTORT }),
};
// 假 App.pose.detector.baseline（setBodyScale 读取）
globalThis.MF.App = { pose: { detector: { baseline: { torsoHeight: 0.133 } } } };

require(path.join(ROOT, 'js', 'reward-points.js'));
const RP = globalThis.MF.RewardPoints;

const fixture = require(path.join(__dirname, 'fixtures', 'stand-a.json'));
const LM = fixture.landmarks;

let pass = 0, fail = 0;
const check = (name, ok, info) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? ' :: ' + info : ''}`);
  ok ? pass++ : fail++;
};

// ---- A) 判定源：_joint 必须返回真人骨架坐标，不是 3D 投影 ----
RP.reset();
const jWrist = RP._joint(15, LM);
check('A1 _joint 用真人骨架(非3D投影)',
  jWrist && Math.abs(jWrist.x - LM[15].x) < 1e-9 && Math.abs(jWrist.y - LM[15].y) < 1e-9,
  `joint=${JSON.stringify(jWrist)} real=${JSON.stringify({ x: LM[15].x, y: LM[15].y })} distort=${JSON.stringify(DISTORT)}`);

const jHip = RP._joint('hipMid', LM);
const realHipX = (LM[23].x + LM[24].x) / 2;
check('A2 hipMid 用真人骨架', jHip && Math.abs(jHip.x - realHipX) < 1e-9,
  `hipMid.x=${jHip && jHip.x.toFixed(4)}`);

const gBase = RP._groundBase(LM);
const realAnkleX = (LM[27].x + LM[28].x) / 2;
check('A3 groundBase 用真人双踝', gBase && Math.abs(gBase.x - realAnkleX) < 1e-9,
  `ground.x=${gBase && gBase.x.toFixed(4)}`);

// ---- B) 固定点位：lockLayout 后多帧坐标恒定 ----
RP.reset();
const locked = RP.lockLayout(LM);
check('B1 lockLayout 成功', locked === true && !!RP._layout,
  `layout=${JSON.stringify(RP._layout && { scale: RP._layout.scale, ankle: RP._layout.ankleMid })}`);

const P = RP._pointPos.bind(RP);
const pt = { id: 't', anchor: 'torso', joint: 15, dx: 0.1, dy: -0.1, rx: 0.07, ry: 0.06 };
const pos0 = P(pt, LM);
// 构造一个"身体整体右移 0.05、手腕上举"的骨架帧
const LM2 = LM.map((p, i) => ({ ...p, x: p.x + 0.05, y: (i === 15 ? p.y - 0.1 : p.y) }));
const pos1 = P(pt, LM2);
check('B2 锁定后点位不随骨架漂移',
  pos0 && pos1 && Math.abs(pos0.x - pos1.x) < 1e-9 && Math.abs(pos0.y - pos1.y) < 1e-9,
  `pos0=${JSON.stringify(pos0)} pos1=${JSON.stringify(pos1)}`);
check('B3 锁定后 scale 恒定', pos0 && pos1 && pos0.s === pos1.s, `s=${pos0 && pos0.s}`);

// 对比：无锁定时点位会随骨架移动（证明锁定确实起作用）
RP.reset();
const free0 = P(pt, LM);
const free1 = P(pt, LM2);
check('B4 无锁定时点位随骨架移动(对照组)',
  free0 && free1 && Math.abs(free0.x - free1.x) > 0.01,
  `Δx=${free0 && free1 ? (free1.x - free0.x).toFixed(4) : 'n/a'}`);

// ---- C) 活动区域 inZone ----
RP.reset();
RP.lockLayout(LM);
check('C1 站位原地 inZone=true', RP.inZone(LM) === true);
check('C2 无骨架不误判离开', RP.inZone(null) === true);
const smallShift = LM.map(p => ({ ...p, x: p.x + 0.05, y: p.y + 0.03 }));
check('C3 小幅移动(容差内)仍在区', RP.inZone(smallShift) === true);
const bigShift = LM.map(p => ({ ...p, x: p.x + 0.30, y: p.y }));
check('C4 横向走出容差 inZone=false', RP.inZone(bigShift) === false);
const bigShiftY = LM.map(p => ({ ...p, x: p.x, y: p.y + 0.25 }));
check('C5 纵向走出容差 inZone=false', RP.inZone(bigShiftY) === false);
// 2026-12-22 椭圆 + 模型站位中心 + 方向语音
check('C6 椭圆中心惰性锁定为模型脚底基准',
  RP._layout.zoneCenter && Math.abs(RP._layout.zoneCenter.x - DISTORT.x) < 1e-9
  && Math.abs(RP._layout.zoneCenter.y - DISTORT.y) < 1e-9,
  `zoneCenter=${JSON.stringify(RP._layout.zoneCenter)} offset=${JSON.stringify(RP._layout.zoneOffset)}`);
const shift = (dx, dy) => LM.map(p => ({ ...p, x: p.x + dx, y: p.y + dy }));
check('C7 矩形角点(0.12,0.10)在椭圆外', RP.inZone(shift(0.12, 0.10)) === false);
check('C8 椭圆长轴内端(0.118,0)仍在区', RP.inZone(shift(0.118, 0)) === true);
const hintOf = (dx, dy) => { RP.zoneDelta(shift(dx, dy)); return RP._zoneDir && RP._zoneDir.text; };
check('C9 偏左提示往右', /请往右移/.test(hintOf(-0.25, 0) || ''), hintOf(-0.25, 0));
check('C10 偏右提示往左', /请往左移/.test(hintOf(0.25, 0) || ''), hintOf(0.25, 0));
check('C11 偏下(离摄像头近)提示往后退', /请往后退/.test(hintOf(0, 0.25) || ''), hintOf(0, 0.25));
check('C12 偏上(离摄像头远)提示往前走', /请往前走/.test(hintOf(0, -0.25) || ''), hintOf(0, -0.25));
check('C13 绘制中心映射与判定等价', (() => {
  const lay = RP._layout, d = RP.zoneDelta(shift(0.07, 0.04));
  // 真人踝点平移 zoneOffset 后即模型系坐标，相对 zoneCenter 的椭圆距离应一致
  const vx = (lay.ankleMid.x + d.dx + lay.zoneOffset.x - lay.zoneCenter.x) / 0.12;
  const vy = (lay.ankleMid.y + d.dy + lay.zoneOffset.y - lay.zoneCenter.y) / 0.10;
  return Math.abs(vx * vx + vy * vy - ((d.dx / 0.12) ** 2 + (d.dy / 0.10) ** 2)) < 1e-9;
})());

// ---- D) pause/resume 时间线冻结（用产品 Game 类）----
require(path.join(ROOT, 'js', 'actions.js'));
require(path.join(ROOT, 'js', 'platform.js'));
const GameSrc = require('fs').readFileSync(path.join(ROOT, 'js', 'game.js'), 'utf8');
// game.js 会在末尾挂 MF.Game；它依赖 window/requestAnimationFrame，stub 之
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
globalThis.performance = globalThis.performance || { now: () => Date.now() };
let nowMs = 1000;
globalThis.performance = { now: () => nowMs };
require(path.join(ROOT, 'js', 'game.js'));
const Game = globalThis.MF.Game.Game;
const g = new Game();
g.level = { sequence: [{ action: 'walk', duration: 10 }], difficulty: 'easy' };
g.state = 'playing';
g.startTime = 0;
g.elapsed = 5;
nowMs = 6000; // elapsed=(6000-0)/1000=6
const paused = g.pause();
check('D1 pause 切到 PAUSED', paused === true && g.state === 'paused', `state=${g.state}`);
nowMs = 16000; // 暂停 10 秒
const stillPaused = g.state === 'paused';
check('D2 暂停期间状态保持', stillPaused);
g.resume();
check('D3 resume 回到 PLAYING', g.state === 'playing', `state=${g.state}`);
// 恢复后 elapsed 应从冻结处继续：startTime 被平移 10000ms → (16000-10000)/1000=6
const resumedElapsed = (nowMs - g.startTime) / 1000;
check('D4 恢复后 elapsed 连续(不跳变)',
  Math.abs(resumedElapsed - 6) < 0.01,
  `elapsed=${resumedElapsed.toFixed(3)} (期望≈6, 暂停10s被扣除)`);

console.log(`\nSUMMARY=${JSON.stringify({ pass, fail })}`);
process.exit(fail ? 1 : 0);
