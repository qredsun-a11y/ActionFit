/**
 * shot-squat-compare.cjs —— 下蹲幅度对照截图（真机 CDP，合成骨架，不占真人）
 * 停真人 pose → 显示模型 → 固定相机（站立位）→ 喂 stand/squat 骨架 → canvas.toDataURL 导出
 * 输出：tools/qa/screen-captures/squat-stand.png / squat-squat.png
 * 用法：node tools/qa/shot-squat-compare.cjs
 */
'use strict';
const fs = require('fs');
const WebSocket = require('ws');
const OUT = 'G:/StudyS/TraeGame/tools/qa/screen-captures';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const tabs = (await (await fetch('http://127.0.0.1:19222/json')).json())
    .filter(x => x.type === 'page' && x.url.includes('8443'));
  if (!tabs.length) { console.log('NO_TAB'); process.exit(2); }
  const ws = new WebSocket(tabs[0].webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 4 * 1024 * 1024 });
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  let id = 0; const pend = new Map();
  ws.on('message', raw => { let m; try { m = JSON.parse(raw.toString()); } catch { return; } if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (method, params = {}) => new Promise(res => { const n = ++id; pend.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return 'ERR:' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  const grab = async (name) => {
    const dataUrl = await ev(`(function(){var a=MF.GLBAvatar;a._renderer.render(a._scene,a._camera);return document.getElementById('three-canvas').toDataURL('image/png')})()`);
    if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image')) {
      const out = `${OUT}/${name}.png`;
      fs.writeFileSync(out, Buffer.from(dataUrl.split(',')[1], 'base64'));
      console.log('[shot]', out, fs.statSync(out).size + 'B');
    } else console.log('[shot FAIL]', String(dataUrl).slice(0, 120));
  };

  await send('Runtime.enable');
  const setup = await ev(`(async function(){
    if(MF.App._stopPoseIfRunning) MF.App._stopPoseIfRunning();
    MF.App.showGame('hainan');
    var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
    if(!av.isReady()) await av.init(c, MF.App.gender);
    document.querySelectorAll('.screen').forEach(function(s){s.style.display='none';});
    var g=document.getElementById('screen-game'); if(g){g.style.display='flex';g.classList.add('active');}
    ['video','pose-canvas','game-canvas','action-indicator','action-flash','mission-card','calibrate-card'].forEach(function(x){var e=document.getElementById(x);if(e)e.style.display='none';});
    var hud=document.querySelector('.hud'); if(hud)hud.style.display='none';
    document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});
    var stage=c.parentNode; if(stage)stage.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
    av.reset(); av.setVisible(true); c.style.display='block'; c.classList.add('active');
    av.resize(innerWidth, innerHeight);
    return JSON.stringify({ready:av.isReady(),w:innerWidth,h:innerHeight});
  })()`);
  console.log('[setup]', setup);
  await sleep(400);

  const mk = mode => {
    const p = new Array(33).fill(null).map(() => ({ x: .5, y: .5, z: 0, visibility: 1 }));
    const s = (i, x, y) => { p[i] = { x, y, z: 0, visibility: 1 }; };
    // 与 verify-squat-fix.cjs 一致的下蹲骨架：肩髋同步降、膝前移、踝不动（腿真正弯曲）
    if (mode === 'squat') {
      s(0,.50,.44);
      s(11,.57,.49); s(12,.43,.49);
      s(13,.62,.58); s(14,.38,.58);
      s(15,.65,.66); s(16,.35,.66);
      s(23,.54,.66); s(24,.46,.66);   // 髋降 0.14
      s(25,.58,.72); s(26,.42,.72);   // 膝前移
      s(27,.54,.82); s(28,.46,.82);   // 踝不动
    } else { // stand
      s(0,.50,.30);
      s(11,.57,.35); s(12,.43,.35);
      s(13,.62,.44); s(14,.38,.44);
      s(15,.65,.52); s(16,.35,.52);
      s(23,.54,.52); s(24,.46,.52);
      s(25,.54,.68); s(26,.46,.68);
      s(27,.54,.82); s(28,.46,.82);
    }
    return p;
  };
  const feed = async (lm, n) => {
    const payload = JSON.stringify(lm);
    for (let i = 0; i < n; i++) await ev(`(function(){MF.GLBAvatar.updateFromPose(JSON.parse('${payload}'));return true})()`);
  };

  await feed(mk('stand'), 60); await sleep(150);
  const cam = await ev(`(function(){
    var av=MF.GLBAvatar, Box=av._modelBox.constructor, V=av._model.position.constructor;
    av._model.updateMatrixWorld(true);
    var box=new Box().setFromObject(av._model);
    var c=box.getCenter(new V()), size=box.getSize(new V());
    var fov=av._camera.fov*Math.PI/180;
    var dist=size.y/(2*Math.tan(fov/2))*1.15;
    av._camera.position.set(c.x, c.y, c.z+dist);
    av._camera.lookAt(c.x, c.y, c.z);
    av._camera.updateProjectionMatrix();
    return JSON.stringify({center:[+c.x.toFixed(3),+c.y.toFixed(3),+c.z.toFixed(3)],size:[+size.x.toFixed(3),+size.y.toFixed(3)],dist:+dist.toFixed(3)});
  })()`);
  console.log('[cam fixed]', cam);
  await sleep(150);

  const rootY = async () => +await ev('+MF.GLBAvatar._model.position.y.toFixed(4)');
  console.log('[stand rootY]', await rootY());
  await grab('squat-stand');

  await feed(mk('squat'), 70); await sleep(200);
  console.log('[squat rootY]', await rootY());
  await grab('squat-squat');

  ws.close();
})().catch(e => { console.error('FATAL ' + e.message); process.exit(1); });
