/**
 * shot-squat-lowpoint.cjs —— 合成下蹲姿态抓真机截图，目视核对低点罗盘与模型髋/脚的对齐
 * 不占真人；只喂平滑插值的合成骨架。
 * 用法：node tools/qa/shot-squat-lowpoint.cjs [输出路径]
 */
'use strict';
const fs = require('fs');
const WebSocket = require('ws');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT = process.argv[2] || 'tools/qa/screen-captures/squat-lowpoint-adjusted.png';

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
  const mk = (ratio) => {
    const pts = new Array(33).fill(null).map(() => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 }));
    const set = (i, x, y) => { pts[i] = { x, y, z: 0, visibility: 1 }; };
    const L = (a, b) => a + (b - a) * ratio;
    // 以真人下蹲截图（device-8actions-rewards.png 第 4 格）为基准：
    // 髋下沉约 0.20 屏高（0.52→0.72）、膝外展、双臂前伸垂到膝侧保持平衡。
    set(0,  0.50, L(0.30, 0.48));
    set(11, 0.57, L(0.35, 0.53)); set(12, 0.43, L(0.35, 0.53));
    set(13, 0.62, L(0.44, 0.62)); set(14, 0.38, L(0.44, 0.62));
    set(15, 0.65, L(0.52, 0.71)); set(16, 0.35, L(0.52, 0.71));
    set(23, 0.54, L(0.52, 0.72)); set(24, 0.46, L(0.52, 0.72));
    set(25, 0.58, L(0.68, 0.75)); set(26, 0.42, L(0.68, 0.75));
    set(27, 0.54, 0.82); set(28, 0.46, 0.82);
    return pts;
  };
  const feed = async (lm, n) => {
    for (let i = 0; i < n; i++) await ev(`(function(){MF.GLBAvatar.updateFromPose(${JSON.stringify(lm)});return true;})()`);
  };

  // ★ 样式表 opaque 坑：reload 后 cssRules 可能不可读、CSS 未生效（canvas 退回 300×150）
  let cssOk = false;
  for (let t = 0; t < 12; t++) {
    cssOk = (await ev(`(function(){for(var k=0;k<document.styleSheets.length;k++){try{if(document.styleSheets[k].cssRules.length>0)return true;}catch(e){}}return false;})()`)) === true;
    if (cssOk) break;
    await send('Page.reload', { ignoreCache: true });
    await sleep(1800);
  }
  if (!cssOk) { console.log('FAIL 样式表始终未就绪'); ws.close(); process.exit(1); }
  await ev(`(function(){window.scrollTo(0,0);MF.App.showGame('neimenggu');return true;})()`);
  await sleep(600);
  let ready = (await ev('MF.GLBAvatar.isReady()')) === true;
  if (!ready) {
    await ev(`(function(){var a=MF.GLBAvatar;if(!a.isReady()) a.init(document.getElementById('three-canvas'), MF.App.gender);return true;})()`);
    for (let i = 0; i < 40; i++) { await sleep(300); ready = (await ev('MF.GLBAvatar.isReady()')) === true; if (ready) break; }
  }
  if (!ready) { console.log('FAIL 模型未就绪'); ws.close(); process.exit(1); }
  await ev(`(function(){
    var mc=document.getElementById('mission-card'); if(mc) mc.classList.add('hidden');
    var st=document.querySelector('.stage');
    var g=MF.App.game;
    g.loadLevel('neimenggu', document.getElementById('game-canvas'));
    var tc=document.getElementById('three-canvas'); if(tc) tc.classList.add('active');
    g._render();
    MF.GLBAvatar.resize(st?st.clientWidth:393, st?st.clientHeight:631);
    MF.GLBAvatar._visible=true;
    MF.GLBAvatar.reset();
    if(g.state!=="idle") g.state="idle";
    return true;
  })()`);
  await sleep(200);
  await feed(mk(0), 60);
  for (let i = 1; i <= 40; i++) await feed(mk(i / 40), 1);
  await sleep(120);

  const info = await ev(`(function(){
    var rp=MF.RewardPoints, lm=${JSON.stringify(mk(1))}, rc=document.getElementById('reward-canvas');
    var stage=document.querySelector('.stage');
    rp.reset();
    rp.setBodyScale(0.133);
    rp.lockLayout(${JSON.stringify(mk(0))});
    rp.beginPhase('squat', 5, 0.133);
    rp.update(lm, 'squat', 0.05);
    if(rc){rc.classList.add('active');rc.style.display='block';}
    var dw=stage?stage.clientWidth:(rc?rc.clientWidth:0);
    var dh=stage?stage.clientHeight:(rc?rc.clientHeight:0);
    if(rc&&dw>0&&dh>0) rp.draw(rc,dw,dh);
    if(stage) window.scrollTo(0, Math.max(0, stage.getBoundingClientRect().top + window.scrollY - 60));
    var r=stage?stage.getBoundingClientRect():{x:0,y:0,width:innerWidth,height:innerHeight};
    var top=Math.max(0, r.top), h=Math.min(r.height, innerHeight-top);
    return JSON.stringify({x:Math.round(r.left),y:Math.round(top),width:Math.round(r.width),height:Math.round(h),dw:dw,dh:dh,
      hipModel:MF.GLBAvatar.landmarkScreen('hipMid'), base:MF.GLBAvatar.rootScreenBase()});
  })()`);
  await sleep(150);
  const rect = JSON.parse(info);
  console.log('RECT=' + JSON.stringify(rect));
  const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 } });
  fs.writeFileSync(OUT, Buffer.from(shot.result.data, 'base64'));
  console.log('SAVED=' + OUT);
  ws.close();
})();
