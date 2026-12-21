/**
 * scan-backhead.cjs —— 扫描后脑勺椭球 scale/position，找与头发融合的档位（侧视+后视）。
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
(async () => {
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.reload', { ignoreCache: true });
  for (let i=0;i<30;i++){await boot.sleep(1000);try{if(await ev('!!(window.MF&&MF.GLBAvatar)'))break;}catch(e){}}
  await ev(`(async function(){var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
    if(!av.isReady()){av.setGender('male');await av.init(c,'male');}
    var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,300));}
    document.querySelectorAll('.screen').forEach(function(x){x.style.display='none';});
    var g=document.getElementById('screen-game');if(g){g.style.display='flex';g.classList.add('active');}
    ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
    var hud=document.querySelector('.hud');if(hud)hud.style.display='none';
    var st=c.parentNode;if(st)st.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
    av.reset();av.setVisible(true);c.style.display='block';c.classList.add('active');
    try{av.resize(innerWidth,innerHeight);}catch(e){}
    av._poseActive=true;if(av._mixer)av._mixer.setTime(0);av._model.updateMatrixWorld(true);
    if(!window.__hideGui)window.__hideGui=setInterval(function(){document.querySelectorAll('.lil-gui').forEach(function(e){e.style.display='none';});},100);
    window.__cam=function(mode){var cc=av._modelCenter||{x:0,z:0};
      if(mode==='side')av._camera.position.set(0.95,1.80,0.72);
      if(mode==='back')av._camera.position.set(-0.75,1.85,-0.85);
      av._camera.lookAt(cc.x,1.78,cc.z);av._camera.updateProjectionMatrix();av._renderer.render(av._scene,av._camera);};
    return 'OK';})()`);

  // 档位：scale(x,y,z) + position(y,z)
  const levels = [
    { tag: 'off',    off:true, s:[0.30,0.31,0.30], p:[-0.05,-0.52] },
    { tag: 'base',   s:[0.30,0.31,0.30], p:[-0.05,-0.52] },
    { tag: 'flat',   s:[0.30,0.30,0.24], p:[-0.04,-0.50] },
    { tag: 'small',  s:[0.27,0.28,0.24], p:[-0.03,-0.52] },
    { tag: 'up',     s:[0.28,0.30,0.26], p:[ 0.04,-0.54] },
    { tag: 'tuck',   s:[0.29,0.30,0.22], p:[-0.02,-0.56] },
  ];
  for (const lv of levels) {
    await ev(`(function(){var av=MF.GLBAvatar,cfg=MF.HEAD_SWAP_CONFIG.backHead,m=av._backHeadMesh;
      cfg.scale.x=${lv.s[0]};cfg.scale.y=${lv.s[1]};cfg.scale.z=${lv.s[2]};
      cfg.position.y=${lv.p[0]};cfg.position.z=${lv.p[1]};
      if(m){m.scale.set(cfg.scale.x,cfg.scale.y,cfg.scale.z);m.position.set(cfg.position.x,cfg.position.y,cfg.position.z);m.visible=${lv.off ? 'false' : 'true'};}
      return 1;})()`);
    for (const v of ['side','back']) {
      await ev(`window.__cam('${v}')`);
      await boot.sleep(200);
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      if (shot && shot.result) {
        const out = 'G:/tmp/bh-' + lv.tag + '-' + v + '.png';
        fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
        console.log('[shot]', out);
      }
    }
  }
  await ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL:', e && e.message); process.exitCode = 1; });
