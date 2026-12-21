/**
 * probe-squat-mechanics.cjs —— 下蹲/跳跃时模型根节点与关键骨骼的世界/屏幕位置
 * （真机 CDP，喂合成骨架，不占真人）
 *
 * 目的：确认「上下身不同步」根因 —— 真人下蹲时髋 landmark 下降，
 *  模型的髋骨骼(LeftUpLeg)、躯干(Head)、踝骨骼(LeftFoot)分别怎么动，
 *  以及根 y 锁定/跟随对它们的影响。
 *
 * 用法：node tools/qa/probe-squat-mechanics.cjs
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

  // 初始化模型
  await ev(`(function(){MF.App.showGame(MF.Levels.all[0].id);return true;})()`);
  await sleep(600);
  await ev(`(function(){var av=MF.GLBAvatar;if(!av.isReady()) av.init(document.getElementById('three-canvas'), MF.App.gender);return true;})()`);
  let ready = false;
  for (let i = 0; i < 40; i++) { await sleep(300); ready = (await ev('MF.GLBAvatar.isReady()')) === true; if (ready) break; }
  if (!ready) { console.log('FAIL 模型未就绪'); await ev('MF.App.showHome()'); ws.close(); process.exit(1); }

  // 合成骨架：stand / squat(髋降、膝弯、踝不动) / jump(整体上移)
  const mk = (mode) => {
    const pts = new Array(33).fill(null).map(() => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 }));
    const set = (i, x, y) => { pts[i] = { x, y, z: 0, visibility: 1 }; };
    set(0, 0.50, 0.30);
    set(11, 0.57, 0.35); set(12, 0.43, 0.35);
    set(13, 0.62, 0.44); set(14, 0.38, 0.44);
    set(15, 0.65, 0.52); set(16, 0.35, 0.52);
    if (mode === 'stand') {
      set(23, 0.54, 0.52); set(24, 0.46, 0.52);
      set(25, 0.54, 0.68); set(26, 0.46, 0.68);
      set(27, 0.54, 0.82); set(28, 0.46, 0.82);
    } else if (mode === 'squat') {
      // 真人下蹲：髋 0.52→0.66，膝 0.68→0.72 且前移，踝保持 0.82
      set(23, 0.54, 0.66); set(24, 0.46, 0.66);
      set(25, 0.58, 0.72); set(26, 0.42, 0.72);
      set(27, 0.54, 0.82); set(28, 0.46, 0.82);
    } else if (mode === 'jump') {
      // 真人跳跃：整体 y 减小 0.12（起跳）
      set(23, 0.54, 0.40); set(24, 0.46, 0.40);
      set(25, 0.54, 0.56); set(26, 0.46, 0.56);
      set(27, 0.54, 0.70); set(28, 0.46, 0.70);
      set(0, 0.50, 0.18);
    }
    return pts;
  };
  const feed = async (lm, n) => {
    for (let i = 0; i < n; i++) {
      await ev(`(function(){MF.GLBAvatar.updateFromPose(JSON.parse('${JSON.stringify(lm)}'));return true;})()`);
    }
  };
  const snap = async () => ev(`(function(){
    var a=MF.GLBAvatar, m=a._model;
    function ws(name){var b=a._bones[name];return b?b.getWorldPosition(new THREE.Vector3()).y:null;}
    function scr(idx){var s=a.landmarkScreen(idx);return s?{x:+s.x.toFixed(3),y:+s.y.toFixed(3)}:null;}
    return JSON.stringify({
      rootY:+m.position.y.toFixed(4),
      hipW:+(ws('mixamorigLeftUpLeg')||0).toFixed(4),
      headW:+(ws('mixamorigHead')||0).toFixed(4),
      ankleW:+(ws('mixamorigLeftFoot')||0).toFixed(4),
      hipScr:scr('hipMid'), noseScr:scr(0), ankleScr:scr(27),
      rootScr:(function(){var s=a.rootScreen();return s?{x:+s.x.toFixed(3),y:+s.y.toFixed(3)}:null;})(),
    });
  })()`);

  await feed(mk('stand'), 30); await sleep(80);
  const s0 = JSON.parse(await snap());
  await feed(mk('squat'), 30); await sleep(80);
  const s1 = JSON.parse(await snap());
  await feed(mk('stand'), 30); await sleep(80);
  await feed(mk('jump'), 30); await sleep(80);
  const s2 = JSON.parse(await snap());

  console.log('STAND =' + JSON.stringify(s0));
  console.log('SQUAT =' + JSON.stringify(s1));
  console.log('JUMP  =' + JSON.stringify(s2));
  console.log('--- 相对站立的变化 ---');
  console.log('SQUAT: 根Δy=' + (s1.rootY - s0.rootY).toFixed(4)
    + ' 髋Δy=' + (s1.hipW - s0.hipW).toFixed(4)
    + ' 头Δy=' + (s1.headW - s0.headW).toFixed(4)
    + ' 踝Δy=' + (s1.ankleW - s0.ankleW).toFixed(4)
    + ' | 髋屏幕Δy=' + (s1.hipScr.y - s0.hipScr.y).toFixed(3)
    + ' 鼻尖屏幕Δy=' + (s1.noseScr.y - s0.noseScr.y).toFixed(3)
    + ' 踝屏幕Δy=' + (s1.ankleScr.y - s0.ankleScr.y).toFixed(3));
  console.log('JUMP : 根Δy=' + (s2.rootY - s0.rootY).toFixed(4)
    + ' 髋Δy=' + (s2.hipW - s0.hipW).toFixed(4)
    + ' 头Δy=' + (s2.headW - s0.headW).toFixed(4)
    + ' 踝Δy=' + (s2.ankleW - s0.ankleW).toFixed(4)
    + ' | 髋屏幕Δy=' + (s2.hipScr.y - s0.hipScr.y).toFixed(3)
    + ' 鼻尖屏幕Δy=' + (s2.noseScr.y - s0.noseScr.y).toFixed(3));

  await ev(`(function(){MF.App._stopPoseIfRunning();MF.App.showHome();return true;})()`);
  ws.close();
})().catch((e) => { console.error('FATAL: ' + e.message); process.exit(1); });
