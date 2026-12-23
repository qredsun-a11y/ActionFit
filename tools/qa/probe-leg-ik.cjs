/**
 * probe-leg-ik.cjs —— 下蹲时腿部骨骼世界坐标诊断（合成骨架，不占真人）
 */
'use strict';
const WebSocket = require('ws');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const tabs = (await (await fetch('http://127.0.0.1:19222/json')).json())
    .filter((x) => x.type === 'page' && x.url.includes('8443'));
  const ws = new WebSocket(tabs[0].webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((r) => ws.once('open', r));
  let id = 0; const pend = new Map();
  ws.on('message', (raw) => { let m; try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (method, params = {}) => new Promise((res) => {
    const n = ++id; pend.set(n, res); ws.send(JSON.stringify({ id: n, method, params }));
  });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return 'ERR:' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  const mk = (ratio) => {
    const pts = new Array(33).fill(null).map(() => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 }));
    const set = (i, x, y) => { pts[i] = { x, y, z: 0, visibility: 1 }; };
    const L = (a, b) => a + (b - a) * ratio;
    // 与 shot-squat-lowpoint.cjs 同源：按真人下蹲截图校准的深蹲合成骨架
    set(0, 0.50, L(0.30, 0.48));
    set(11, 0.57, L(0.35, 0.53)); set(12, 0.43, L(0.35, 0.53));
    set(13, 0.62, L(0.44, 0.62)); set(14, 0.38, L(0.44, 0.62));
    set(15, 0.65, L(0.52, 0.71)); set(16, 0.35, L(0.52, 0.71));
    set(23, 0.54, L(0.52, 0.72)); set(24, 0.46, L(0.52, 0.72));
    set(25, 0.58, L(0.68, 0.75)); set(26, 0.42, L(0.68, 0.75));
    set(27, 0.54, 0.82); set(28, 0.46, 0.82);
    return pts;
  };
  const feed = async (lm, n) => { for (let i = 0; i < n; i++) await ev(`(function(){MF.GLBAvatar.updateFromPose(${JSON.stringify(lm)});return true;})()`); };
  const snap = async () => JSON.parse(await ev(`(function(){
    var a=MF.GLBAvatar, out={};
    ['mixamorigLeftUpLeg','mixamorigLeftLeg','mixamorigLeftFoot','mixamorigRightUpLeg','mixamorigRightLeg','mixamorigRightFoot','mixamorigHips'].forEach(function(n){
      var b=a._bones[n]; if(b){var p=b.getWorldPosition(new THREE.Vector3()); out[n]=[+p.x.toFixed(3),+p.y.toFixed(3),+p.z.toFixed(3)];}
    });
    out.rootY=+a._model.position.y.toFixed(3);
    out.rotY=+a._model.rotation.y.toFixed(3);
    return JSON.stringify(out);
  })()`));

  let ready = (await ev('MF.GLBAvatar.isReady()')) === true;
  if (!ready) {
    await ev(`(function(){MF.App.showGame('neimenggu');return true;})()`);
    await sleep(500);
    await ev(`(function(){var a=MF.GLBAvatar;if(!a.isReady()) a.init(document.getElementById('three-canvas'), MF.App.gender);return true;})()`);
    for (let i = 0; i < 40; i++) { await sleep(300); ready = (await ev('MF.GLBAvatar.isReady()')) === true; if (ready) break; }
  }
  if (!ready) { console.log('FAIL 模型未就绪'); ws.close(); process.exit(1); }
  await ev(`(function(){
    var mc=document.getElementById('mission-card'); if(mc) mc.classList.add('hidden');
    var st=document.querySelector('.stage');
    var g=MF.App.game; g.loadLevel('neimenggu',document.getElementById('game-canvas'));
    var tc=document.getElementById('three-canvas'); if(tc) tc.classList.add('active');
    g._render(); MF.GLBAvatar.resize(st?st.clientWidth:393,st?st.clientHeight:631);
    MF.GLBAvatar._visible=true; MF.GLBAvatar.reset(); g.state='idle'; return true;
  })()`);
  await feed(mk(0), 60); await sleep(60);
  const S = await snap();
  for (let i = 1; i <= 40; i++) await feed(mk(i / 40), 1);
  await sleep(60);
  const Q = await snap();
  console.log('STAND=' + JSON.stringify(S));
  console.log('SQUAT=' + JSON.stringify(Q));
  const d = (a, b) => Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]).toFixed(3);
  for (const s of ['Left', 'Right']) {
    const H = 'mixamorig' + s + 'UpLeg', K = 'mixamorig' + s + 'Leg', F = 'mixamorig' + s + 'Foot';
    console.log(s, 'L1(髋→膝) stand=', d(S[H], S[K]), 'squat=', d(Q[H], Q[K]),
      '| L2(膝→踝) stand=', d(S[K], S[F]), 'squat=', d(Q[K], Q[F]),
      '| 髋→踝 stand=', d(S[H], S[F]), 'squat=', d(Q[H], Q[F]));
  }
  ws.close();
})();
