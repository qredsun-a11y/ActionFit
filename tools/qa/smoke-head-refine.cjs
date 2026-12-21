/**
 * smoke-head-refine.cjs —— headless 冒烟：四项头部改动（缩放/粗脖/颈环/阴影）
 * 校验：挂接、newHead 贴图、neckLiner/collarRing 存在、阴影开关、材质色，近景截图。
 * 用法：node tools/qa/smoke-head-refine.cjs
 */
const boot = require('./cdp-boot.cjs');

(async () => {
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.reload', { ignoreCache: true });

  let ready = false;
  for (let i = 0; i < 25; i++) {
    await boot.sleep(1000);
    try { ready = await ev(`!!document.getElementById('three-canvas') && !!window.MF && !!MF.GLBAvatar`); } catch (e) {}
    if (ready) break;
  }
  const st = await ev(`(async function(){
    var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
    if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); await new Promise(r=>setTimeout(r,2000)); }
    var t0=Date.now(); while(!av._headSwapMounted && Date.now()-t0<15000){ await new Promise(r=>setTimeout(r,500)); }
    document.querySelectorAll('.screen').forEach(function(s){ s.style.display='none'; });
    var game=document.getElementById('screen-game'); if(game){ game.style.display='flex'; game.classList.add('active'); }
    ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){ var e=document.getElementById(id); if(e) e.style.display='none'; });
    var hud=document.querySelector('.hud'); if(hud) hud.style.display='none';
    document.querySelectorAll('.lil-gui').forEach(function(el){ el.style.display='none'; });
    var stage=c.parentNode; if(stage) stage.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
    av.reset(); av.setVisible(true);
    c.style.display='block'; c.classList.add('active');
    try{ av.resize(innerWidth,innerHeight); }catch(e){}
    av._camera.position.set(0,1.82,1.15); av._camera.lookAt(0,1.80,0); av._camera.updateProjectionMatrix();
    var out={
      mounted:!!av._headSwapMounted,
      config:JSON.parse(JSON.stringify(MF.HEAD_SWAP_CONFIG)),
      shadowMapEnabled: !!(av._renderer&&av._renderer.shadowMap.enabled),
      headMeshes:[], bodyReceive:0
    };
    if(av._newHead) av._newHead.traverse(function(m){ if(m.isMesh&&m.material) out.headMeshes.push({name:m.name||'?',hasMap:!!m.material.map,castShadow:!!m.castShadow}); });
    if(av._model) av._model.traverse(function(m){ if(m.isMesh&&m.receiveShadow) out.bodyReceive++; });
    out.neckLiner = av._neckLiner ? { color:av._neckLiner.material.color.getHexString(), y:+av._neckLiner.position.y.toFixed(2), sy:+av._neckLiner.scale.y.toFixed(2) } : null;
    out.collarRing = av._collarRing ? { color:av._collarRing.material.color.getHexString(), rotX:+av._collarRing.rotation.x.toFixed(2) } : null;
    return JSON.stringify(out);
  })()`);
  console.log(st);
  await boot.sleep(700);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  if (shot && shot.result && shot.result.data) {
    require('fs').writeFileSync('G:/tmp/head-refine-smoke.png', Buffer.from(shot.result.data, 'base64'));
    console.log('shot: G:/tmp/head-refine-smoke.png');
  } else console.log('shot FAIL');
  await ws.close();
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
