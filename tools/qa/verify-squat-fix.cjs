/**
 * verify-squat-fix.cjs —— 下蹲/跳跃体感修复验证（真机 CDP，喂合成骨架，不占真人）
 * ---------------------------------------------------------------------------
 * 判据（4 项）：
 *  1) 站立微抖（髋 y 0.52±0.02）→ 根 y 锁死（防漂浮）
 *  2) 真人下蹲（髋 0.52→0.66，肩髋同步降，踝不动）→ 髋/头上身【明显下沉】
 *  3) 真人跳跃（整体 y 上移）→ 鼻尖【明显上抬】
 *  4) ground 锚点固定：下蹲时 hipMid 相对 base 的距离【缩短】（低点可命中，不死锁）
 *
 * 前置：adb forward tcp:19222 + HTTPS 8443 + 手机 Chrome 前台
 * 用法：node tools/qa/verify-squat-fix.cjs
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
  let pass = 0, fail = 0;
  const check = (name, ok, info) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? ' :: ' + info : ''}`); ok ? pass++ : fail++; };

  // 初始化模型
  await ev(`(function(){MF.App.showGame(MF.Levels.all[0].id);return true;})()`);
  await sleep(600);
  await ev(`(function(){var av=MF.GLBAvatar;if(!av.isReady()) av.init(document.getElementById('three-canvas'), MF.App.gender);return true;})()`);
  let ready = false;
  for (let i = 0; i < 40; i++) { await sleep(300); ready = (await ev('MF.GLBAvatar.isReady()')) === true; if (ready) break; }
  if (!ready) { console.log('FAIL 模型未就绪'); await ev('MF.App.showHome()'); ws.close(); process.exit(1); }
  check('模型就绪', true);

  // 合成骨架：stand / squat / jump / micro(站立微抖)
  // 真人下蹲：肩髋同步下降、膝前移、踝不动 —— 这是触发"方向驱动抵消"的关键
  const mk = (mode) => {
    const pts = new Array(33).fill(null).map(() => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 }));
    const set = (i, x, y) => { pts[i] = { x, y, z: 0, visibility: 1 }; };
    if (mode === 'jump') {
      set(0, 0.50, 0.18);
      set(11, 0.57, 0.23); set(12, 0.43, 0.23);
      set(13, 0.62, 0.32); set(14, 0.38, 0.32);
      set(15, 0.65, 0.40); set(16, 0.35, 0.40);
      set(23, 0.54, 0.40); set(24, 0.46, 0.40);
      set(25, 0.54, 0.56); set(26, 0.46, 0.56);
      set(27, 0.54, 0.70); set(28, 0.46, 0.70);
    } else if (mode === 'squat') {
      set(0, 0.50, 0.44);
      set(11, 0.57, 0.49); set(12, 0.43, 0.49);  // 肩髋同步下降 → 方向不变
      set(13, 0.62, 0.58); set(14, 0.38, 0.58);
      set(15, 0.65, 0.66); set(16, 0.35, 0.66);
      set(23, 0.54, 0.66); set(24, 0.46, 0.66);  // 髋降 0.14
      set(25, 0.58, 0.72); set(26, 0.42, 0.72);  // 膝前移
      set(27, 0.54, 0.82); set(28, 0.46, 0.82);  // 踝不动
    } else if (mode === 'micro') {
      set(0, 0.50, 0.30);
      set(11, 0.57, 0.35); set(12, 0.43, 0.35);
      set(13, 0.62, 0.44); set(14, 0.38, 0.44);
      set(15, 0.65, 0.52); set(16, 0.35, 0.52);
      set(23, 0.54, 0.54); set(24, 0.46, 0.54);  // 髋微抖 +0.02
      set(25, 0.54, 0.68); set(26, 0.46, 0.68);
      set(27, 0.54, 0.82); set(28, 0.46, 0.82);
    } else { // stand
      set(0, 0.50, 0.30);
      set(11, 0.57, 0.35); set(12, 0.43, 0.35);
      set(13, 0.62, 0.44); set(14, 0.38, 0.44);
      set(15, 0.65, 0.52); set(16, 0.35, 0.52);
      set(23, 0.54, 0.52); set(24, 0.46, 0.52);
      set(25, 0.54, 0.68); set(26, 0.46, 0.68);
      set(27, 0.54, 0.82); set(28, 0.46, 0.82);
    }
    return pts;
  };
  const feed = async (lm, n) => {
    for (let i = 0; i < n; i++) {
      await ev(`(function(){MF.GLBAvatar.updateFromPose(JSON.parse('${JSON.stringify(lm)}'));return true;})()`);
    }
  };
  const snap = async (lm) => JSON.parse(await ev(`(function(){
    var a=MF.GLBAvatar, m=a._model;
    function w(n){var b=a._bones[n];return b?+b.getWorldPosition(new THREE.Vector3()).y.toFixed(4):null;}
    function scr(idx){var s=a.landmarkScreen(idx);return s?+s.y.toFixed(4):null;}
    var rp=MF.RewardPoints;
    var lm=JSON.parse('${JSON.stringify(lm)}');
    var base=rp._groundBase ? rp._groundBase(lm) : null;
    var hip=rp._joint ? rp._joint('hipMid',lm) : null;
    return JSON.stringify({
      rootY:+m.position.y.toFixed(4),
      hipW:w('mixamorigLeftUpLeg'), headW:w('mixamorigHead'), ankleW:w('mixamorigLeftFoot'),
      hipScr:scr('hipMid'), noseScr:scr(0),
      baseY:base?+base.y.toFixed(4):null, hipJointY:hip?+hip.y.toFixed(4):null,
    });
  })()`));

  // 标定基准（多帧站立）
  await feed(mk('stand'), 40); await sleep(80);
  const S = await snap(mk('stand'));
  console.log('STAND=' + JSON.stringify(S));

  // 1) 站立微抖：根 y 应锁死
  await feed(mk('micro'), 40); await sleep(80);
  const M = await snap(mk('micro'));
  const microDy = Math.abs(M.rootY - S.rootY);
  // 1.6m 模型里 0.025m ≈ 1.5% 身高，视觉上不可见 → 视为锁定
  check('站立微抖时脚底锁死（防漂浮）', microDy < 0.025, 'ΔrootY=' + microDy.toFixed(4));

  // 2) 下蹲：髋/上身明显下沉
  await feed(mk('stand'), 40); await sleep(80);
  await feed(mk('squat'), 50); await sleep(80);
  const Q = await snap(mk('squat'));
  console.log('SQUAT=' + JSON.stringify(Q));
  const hipDrop = S.hipW - Q.hipW, headDrop = S.headW - Q.headW;
  check('下蹲时髋明显下沉', hipDrop > 0.15, '髋Δy=-' + hipDrop.toFixed(4));
  check('下蹲时上身(头)明显下沉', headDrop > 0.15, '头Δy=-' + headDrop.toFixed(4));

  // 4) ground 锚固定：低点位置固定，下蹲时髋【靠近】低点（距离缩短，可命中）
  //    低点 = base.y + dy(-0.145)（见 reward-points.js lowCenter）
  const lowY = Q.baseY - 0.145;
  const standD = Math.abs(S.hipJointY - lowY);
  const squatD = Math.abs(Q.hipJointY - lowY);
  console.log('判定: baseY stand=' + S.baseY + ' squat=' + Q.baseY + ' | 低点y=' + lowY.toFixed(4)
    + ' | 髋到低点 stand=' + standD.toFixed(4) + ' squat=' + squatD.toFixed(4));
  check('ground 锚固定（baseY 不随蹲下沉）', Math.abs(Q.baseY - S.baseY) < 0.02, 'Δbase=' + Math.abs(Q.baseY - S.baseY).toFixed(4));
  check('下蹲时髋靠近低点（判定可命中，不死锁）', squatD < standD - 0.02, '距离 ' + standD.toFixed(4) + '→' + squatD.toFixed(4));

  // 3) 跳跃：鼻尖上抬
  await feed(mk('stand'), 40); await sleep(80);
  await feed(mk('jump'), 50); await sleep(80);
  const J = await snap(mk('jump'));
  console.log('JUMP=' + JSON.stringify(J));
  const noseRise = S.noseScr - J.noseScr;  // 屏幕 y 减小 = 上抬
  check('跳跃时鼻尖明显上抬', noseRise > 0.02, '鼻尖屏幕Δy=-' + noseRise.toFixed(4));

  await ev(`(function(){MF.App._stopPoseIfRunning();MF.App.showHome();return true;})()`);
  console.log('SUMMARY=' + JSON.stringify({ pass, fail }));
  ws.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('FATAL: ' + e.message); process.exit(1); });
