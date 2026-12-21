/**
 * smoke-head-swap-headless.cjs —— headless 冒烟：加载真 new_head.glb，
 * 按 HEAD_SWAP_CONFIG（烘焙值）挂接后近距离截图，验证贴图有纹理（非白模）。
 * 用法：node tools/qa/smoke-head-swap-headless.cjs
 */
const boot = require('./cdp-boot.cjs');

(async () => {
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });   // 防浏览器缓存旧 GLB
  await send('Page.reload', { ignoreCache: true });
  let ready = false;
  for (let i = 0; i < 25; i++) {
    await boot.sleep(1000);
    try { ready = await ev(`!!document.getElementById('three-canvas') && !!window.MF && !!MF.GLBAvatar`); } catch (e) {}
    if (ready) break;
  }
  const st = await ev(`(async function(){
    var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
    if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); await new Promise(r=>setTimeout(r,2500)); }
    var t0=Date.now();
    while(!av._headSwapMounted && Date.now()-t0<15000){ await new Promise(r=>setTimeout(r,500)); }
    // 藏掉 UI，只留舞台 + 3D（与 align-head-swap-phone.cjs 同款）
    document.querySelectorAll('.screen').forEach(function(s){ s.style.display='none'; });
    var game=document.getElementById('screen-game');
    if(game){ game.style.display='flex'; game.classList.add('active'); }
    ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){
      var e=document.getElementById(id); if(e) e.style.display='none';
    });
    var hud=document.querySelector('.hud'); if(hud) hud.style.display='none';
    document.querySelectorAll('.lil-gui').forEach(function(el){ el.style.display='none'; });
    var st=document.getElementById('three-canvas').parentNode;
    if(st) st.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
    av.reset();
    av.setVisible(true);
    var cv=document.getElementById('three-canvas');
    cv.style.display='block'; cv.classList.add('active');
    try{ av.resize(innerWidth, innerHeight); }catch(e){}
    av._camera.position.set(0,1.82,1.15);
    av._camera.lookAt(0,1.80,0);
    av._camera.updateProjectionMatrix();
    var out={ mounted: !!av._headSwapMounted };
    if(av._newHead){
      var mats=[];
      av._newHead.traverse(function(m){ if(m.isMesh && m.material){ mats.push({ name:m.name||'?', hasMap: !!m.material.map, color: m.material.color?m.material.color.getHexString():null }); } });
      out.meshes=mats;
    }
    out.config=JSON.parse(JSON.stringify(MF.HEAD_SWAP_CONFIG));
    return JSON.stringify(out);
  })()`);
  console.log(st);
  await boot.sleep(800);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  if (shot && shot.result && shot.result.data) {
    require('fs').writeFileSync('G:/tmp/head-swap-smoke.png', Buffer.from(shot.result.data, 'base64'));
    console.log('shot: G:/tmp/head-swap-smoke.png');
  } else {
    console.log('[shot] FAILED', JSON.stringify(shot).slice(0, 200));
    process.exitCode = 1;
  }
  await ws.close();
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
