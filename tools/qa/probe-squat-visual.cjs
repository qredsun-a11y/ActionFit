/**
 * probe-squat-visual.cjs —— 下蹲时「模型脚底 / 模型髋 / 低点罗盘 / 活动区」几何诊断
 * 用合成骨架平滑插值喂给真机 3D 模型（不占真人），量化视觉错位。
 * 前置：adb forward tcp:19222 + HTTPS 8443 + 手机 Chrome 前台
 * 用法：node tools/qa/probe-squat-visual.cjs
 */
'use strict';
const WebSocket = require('ws');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const tabs = (await (await fetch('http://127.0.0.1:19222/json')).json())
    .filter((x) => x.type === 'page' && x.url.includes('8443'));
  if (!tabs.length) { console.log('NO_TAB'); process.exit(2); }
  const ws = new WebSocket(tabs[0].webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  let id = 0; const pend = new Map();
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  const send = (method, params = {}) => new Promise((res) => {
    const n = ++id; pend.set(n, res); ws.send(JSON.stringify({ id: n, method, params }));
  });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return 'ERR:' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return r.result && r.result.result ? r.result.result.value : undefined;
  };

  const mk = (squatRatio) => {
    const pts = new Array(33).fill(null).map(() => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 }));
    const set = (i, x, y) => { pts[i] = { x, y, z: 0, visibility: 1 }; };
    const L = (a, b) => a + (b - a) * squatRatio;
    set(0,  0.50, L(0.30, 0.44));
    set(11, 0.57, L(0.35, 0.49)); set(12, 0.43, L(0.35, 0.49));
    set(13, 0.62, L(0.44, 0.58)); set(14, 0.38, L(0.44, 0.58));
    set(15, 0.65, L(0.52, 0.66)); set(16, 0.35, L(0.52, 0.66));
    set(23, 0.54, L(0.52, 0.66)); set(24, 0.46, L(0.52, 0.66));
    set(25, 0.58, L(0.68, 0.72)); set(26, 0.42, L(0.68, 0.72));
    set(27, 0.54, 0.82); set(28, 0.46, 0.82);   // 真人双脚不动
    return pts;
  };
  const feed = async (lm, n) => {
    for (let i = 0; i < n; i++) {
      await ev(`(function(){MF.GLBAvatar.updateFromPose(${JSON.stringify(lm)});return true;})()`);
    }
  };
  const snap = async (lm) => JSON.parse(await ev(`(function(){
    var a=MF.GLBAvatar, rp=MF.RewardPoints, lm=${JSON.stringify(lm)};
    function w(n){var b=a._bones[n];return b?+b.getWorldPosition(new THREE.Vector3()).y.toFixed(4):null;}
    function scr(n){var s=a.landmarkScreen(n);return s?+s.y.toFixed(4):null;}
    var ground=rp._groundBase(lm), hip=rp._joint('hipMid',lm);
    var base=a.rootScreenBase(), rootScr=a.rootScreen();
    return JSON.stringify({
      rootY:+a._model.position.y.toFixed(4),
      hipW:w('mixamorigLeftUpLeg'), ankleW:w('mixamorigLeftFoot'), kneeW:w('mixamorigLeftLeg'),
      hipScr:scr('hipMid'), noseScr:scr(0),
      ankleLScr:scr(27), ankleRScr:scr(28),
      base:+(base?base.y:NaN).toFixed(4),
      rootScr:+(rootScr?rootScr.y:NaN).toFixed(4),
      groundY:+(ground&&ground.y).toFixed(4),
      realHipY:+(hip&&hip.y).toFixed(4),
      lowY:+(ground.y-0.145).toFixed(4),
    });
  })()`));

  // 确保模型就绪（reload 后可能停在首页）
  let ready = (await ev('MF.GLBAvatar.isReady()')) === true;
  if (!ready) {
    await ev(`(function(){MF.App.showGame(MF.Levels.all[0].id);return true;})()`);
    await sleep(500);
    await ev(`(function(){var a=MF.GLBAvatar;if(!a.isReady()) a.init(document.getElementById('three-canvas'), MF.App.gender);return true;})()`);
    for (let i = 0; i < 40; i++) { await sleep(300); ready = (await ev('MF.GLBAvatar.isReady()')) === true; if (ready) break; }
  }
  if (!ready) { console.log('FAIL 模型未就绪'); ws.close(); process.exit(1); }
  // 复位被历史 QA 污染的 _rootRef，从干净站立重新标定
  await ev('(function(){MF.GLBAvatar.reset();return true;})()');
  await feed(mk(0), 60); await sleep(80);
  const S = await snap(mk(0));
  // 平滑渐变到下蹲，避免 ROOT_JUMP_FREEZE 触发
  for (let i = 1; i <= 40; i++) await feed(mk(i / 40), 1);
  await sleep(80);
  const Q = await snap(mk(1));
  await ev('(function(){MF.GLBAvatar.reset();return true;})()');

  console.log('STAND=' + JSON.stringify(S));
  console.log('SQUAT=' + JSON.stringify(Q));
  console.log('--- 相对站立变化（屏幕 y 增大=往下，模型世界 y 减小=往下） ---');
  console.log('模型根 Δy(world)=', (Q.rootY - S.rootY).toFixed(4),
              '髋 Δy(world)=', (Q.hipW - S.hipW).toFixed(4),
              '踝 Δy(world)=', (Q.ankleW - S.ankleW).toFixed(4));
  console.log('模型髋 Δy(scr)=', (Q.hipScr - S.hipScr).toFixed(4),
              '模型踝 Δy(scr)=', (Q.ankleLScr - S.ankleLScr).toFixed(4),
              '站立基准 Δ=', (Q.base - S.base).toFixed(4));
  console.log('低点罗盘 y=', Q.lowY, ' 下蹲模型髋 y=', Q.hipScr, ' 差=', (Q.hipScr - Q.lowY).toFixed(4),
              '（负=模型髋在罗盘上方）');
  console.log('活动区中心 y=', Q.base, ' 下蹲模型踝 y=', Q.ankleLScr, ' 差=', (Q.ankleLScr - Q.base).toFixed(4),
              '（正=模型脚比站立基准更低/沉进地面）');
  ws.close();
})();
