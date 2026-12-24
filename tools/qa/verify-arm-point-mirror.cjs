/**
 * verify-arm-point-mirror.cjs —— 左右臂上举奖励点镜像一致性验证（L3 headless，合成骨架，零真人）
 * ---------------------------------------------------------------------------
 * 背景：BONE_MAP 把「真人左腕 LW」交叉驱动到「模型右臂」，
 *       但 landmarkScreen() 的 BONE_OF 把 LW 直接映射到 mixamorigLeftHand（模型左腕）
 *       → _joint(J.LW) 取到的是「另一侧手臂」的投影，导致单手举奖励点左右颠倒。
 *
 * 本脚本用 stand-a 站立骨架 + 合成单手上举骨架喂 GLBAvatar.updateFromPose()，
 * 断言：
 *   1. 站立时 landmarkScreen(15).x < landmarkScreen(16).x（左腕投影在屏幕左）
 *   2. leftraise 时 landmarkScreen(15) 大幅位移、landmarkScreen(16) 基本不动
 *   3. rightraise 对称成立
 *   4. _joint(15) 与 landmarkScreen(15) 同源，points 的左点在屏幕左
 *
 * 用法：node tools/qa/verify-arm-point-mirror.cjs
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const stand = require('./fixtures/stand-a.json').landmarks;

const PAGE_URL = process.env.PAGE_URL || boot.DEFAULT_PAGE;
const CDP_BASE = process.env.CDP_BASE || boot.DEFAULT_BASE;
const sleep = boot.sleep;

let pass = 0, fail = 0;
const chk = (name, ok, detail) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
};

function actionLm(edits) {
  const lm = stand.map(p => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility }));
  edits.forEach(([i, dx, dy]) => { lm[i].x += dx; lm[i].y += dy; });
  return lm;
}
const LEFT_UP = actionLm([[15, 0.06, -0.20], [13, 0.03, -0.10]]);
const RIGHT_UP = actionLm([[16, -0.06, -0.20], [14, -0.03, -0.10]]);

(async () => {
  console.log('=== 左右臂上举奖励点镜像一致性（headless + 合成骨架） ===');
  const base = await boot.ensure({ base: CDP_BASE, pageUrl: PAGE_URL });
  const { send, ev, errors } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url: PAGE_URL });
  await sleep(3500);

  await ev("(function(){ MF.App.showGame(MF.Levels.all[0].id); MF.App._initAvatar3D(); })()");
  let ready = false;
  for (let i = 0; i < 25; i++) {
    ready = await ev("(function(){var g=MF.GLBAvatar;return !!(g&&g.isReady&&g.isReady()&&g._visible)})()") === true;
    if (ready) break;
    await sleep(400);
  }
  chk('3D 模型 ready', ready);
  if (!ready) { boot.cleanup(); process.exit(2); }

  const raw = await ev(`(function(){
    var g = MF.GLBAvatar;
    var STAND = ${JSON.stringify(stand)};
    function feed(lm, n){ for(var i=0;i<n;i++) g.updateFromPose(lm); }
    function scr(k){ var s=g.landmarkScreen(k); return s?{x:+s.x.toFixed(4),y:+s.y.toFixed(4)}:null; }
    g.reset(); feed(STAND, 25);
    return JSON.stringify({ stand: { lw: scr(15), rw: scr(16), ls: scr(11), rs: scr(12) } });
  })()`);

  // 分别喂两个动作帧，读取投影位移（分开 reset 避免互相污染）
  const moves = JSON.parse(await ev(`(function(){
    var g = MF.GLBAvatar;
    var STAND = ${JSON.stringify(stand)};
    var LEFT = ${JSON.stringify(LEFT_UP)};
    var RIGHT = ${JSON.stringify(RIGHT_UP)};
    function feed(lm, n){ for(var i=0;i<n;i++) g.updateFromPose(lm); }
    function scr(k){ var s=g.landmarkScreen(k); return s?{x:s.x,y:s.y}:null; }
    function run(act){
      g.reset(); feed(STAND, 25);
      var a = { lw: scr(15), rw: scr(16) };
      feed(act, 25);
      var b = { lw: scr(15), rw: scr(16) };
      return {
        dLW: Math.hypot(b.lw.x-a.lw.x, b.lw.y-a.lw.y),
        dRW: Math.hypot(b.rw.x-a.rw.x, b.rw.y-a.rw.y),
        lw: b.lw, rw: b.rw
      };
    }
    return JSON.stringify({ left: run(LEFT), right: run(RIGHT) });
  })()`));

  const st = JSON.parse(raw);
  const fmt = v => v ? `(${v.x.toFixed(3)},${v.y.toFixed(3)})` : 'null';
  console.log('  站立投影: landmarkScreen(15/LW)=' + fmt(st.stand.lw) + '  (16/RW)=' + fmt(st.stand.rw));
  console.log('  真人左腕上举: dLW=' + moves.left.dLW.toFixed(4) + ' dRW=' + moves.left.dRW.toFixed(4) +
    '  末帧 15=' + fmt(moves.left.lw) + ' 16=' + fmt(moves.left.rw));
  console.log('  真人右腕上举: dLW=' + moves.right.dLW.toFixed(4) + ' dRW=' + moves.right.dRW.toFixed(4) +
    '  末帧 15=' + fmt(moves.right.lw) + ' 16=' + fmt(moves.right.rw));

  chk('站立时 LW 投影在屏幕左、RW 在右',
    st.stand.lw && st.stand.rw && st.stand.lw.x < st.stand.rw.x,
    `LW.x=${st.stand.lw && st.stand.lw.x.toFixed(3)} RW.x=${st.stand.rw && st.stand.rw.x.toFixed(3)}`);
  chk('真人左腕上举 → landmarkScreen(15) 明显位移',
    moves.left.dLW > 0.03, 'dLW=' + moves.left.dLW.toFixed(4));
  chk('真人左腕上举 → landmarkScreen(16) 基本不动',
    moves.left.dRW < 0.02, 'dRW=' + moves.left.dRW.toFixed(4));
  chk('真人右腕上举 → landmarkScreen(16) 明显位移',
    moves.right.dRW > 0.03, 'dRW=' + moves.right.dRW.toFixed(4));
  chk('真人右腕上举 → landmarkScreen(15) 基本不动',
    moves.right.dLW < 0.02, 'dLW=' + moves.right.dLW.toFixed(4));

  // 同源校验（2026-12-22 定案）：_joint(15/16) 走真人原始骨架系，
  //   与 lm[15/16] 完全一致，且与镜像交叉后的 landmarkScreen 同侧。
  const jm = JSON.parse(await ev(`(function(){
    var g = MF.GLBAvatar, rp = MF.RewardPoints;
    var lm = ${JSON.stringify(LEFT_UP)};
    var p15 = g.landmarkScreen(15), p16 = g.landmarkScreen(16);
    var j15 = rp._joint(15, lm), j16 = rp._joint(16, lm);
    return JSON.stringify({
      same15: !!(j15 && Math.abs(lm[15].x-j15.x)<1e-9 && Math.abs(lm[15].y-j15.y)<1e-9),
      same16: !!(j16 && Math.abs(lm[16].x-j16.x)<1e-9 && Math.abs(lm[16].y-j16.y)<1e-9),
      sideOk: !!(p15 && p16 && j15 && j16 && (p15.x < p16.x) === (j15.x < j16.x)),
      j15: j15, j16: j16
    });
  })()`));
  chk('_joint(15/16) 与真人骨架同源且与模型投影同侧', jm.same15 && jm.same16 && jm.sideOk,
    'j15=' + fmt(jm.j15) + ' j16=' + fmt(jm.j16) + ' sideOk=' + jm.sideOk);

  // 静态校验产品点位定义：成对点位必须「左负右正」
  // ★ 2026-12-24 单臂上举改 raisedHandScreen(side) 自适应锚，左右由 side 与投影共同保证
  const src = await ev(`fetch('js/reward-points.js?v=20261224k').then(r=>r.text())`);
  const getDx = (id) => {
    const m = src.match(new RegExp("id: '" + id + "'[^\\n]*dx:\\s*([+-]?[0-9.]+)"));
    return m ? parseFloat(m[1]) : NaN;
  };
  const getSide = (id) => {
    const m = src.match(new RegExp("id: '" + id + "'[^\\n]*side:\\s*'([LR])'"));
    return m ? m[1] : null;
  };
  const rh = await ev(`(function(){
    var g=MF.GLBAvatar; return g && g.raisedHandScreen ? {L:g.raisedHandScreen('L'),R:g.raisedHandScreen('R')} : null;
  })()`);
  const raiseOk = getSide('leftUpper') === 'L' && getSide('rightUpper') === 'R'
    && !!(rh && rh.L && rh.R && rh.L.x < 0.5 && rh.R.x > 0.5 && rh.L.x < rh.R.x);
  const pairOk = raiseOk
    && getDx('bothLeftUp') < 0 && getDx('bothRightUp') > 0
    && getDx('leftSide') < 0 && getDx('rightSide') > 0;
  chk('手臂成对点位遵循「左负右正」镜像系', pairOk,
    `raiseL=${rh && rh.L && rh.L.x.toFixed(3)} raiseR=${rh && rh.R && rh.R.x.toFixed(3)} leftSide=${getDx('leftSide')} rightSide=${getDx('rightSide')}`);

  const realErrors = errors.filter(e => !/favicon|Failed to load resource/i.test(e));
  chk('页面无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

  console.log(`\n=== 结果：${pass} PASS / ${fail} FAIL ===`);
  boot.cleanup();
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('FATAL', e);
  boot.cleanup();
  process.exit(2);
});
