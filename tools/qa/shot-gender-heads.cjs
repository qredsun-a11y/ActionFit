/**
 * shot-gender-heads.cjs —— 分别截男/女性别当前头部模型（头部近景，正+侧）。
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
    av._poseActive=true;if(av._mixer)av._mixer.setTime(0);
    if(!window.__hideGui)window.__hideGui=setInterval(function(){document.querySelectorAll('.lil-gui').forEach(function(e){e.style.display='none';});},100);
    window.__cam=function(mode){var cc=av._modelCenter||{x:0,z:0};
      if(mode==='front')av._camera.position.set(cc.x,1.80,cc.z+1.3);
      if(mode==='side')av._camera.position.set(0.95,1.80,0.72);
      av._camera.lookAt(cc.x,1.78,cc.z);av._camera.updateProjectionMatrix();};
    return 'OK';})()`);

  for (const gender of ['male','female']) {
    const info = await ev(`(async function(){var av=MF.GLBAvatar;
      av.setGender('${gender}');
      var t0=Date.now();while(av._currentHeadGender!=='${gender}'&&Date.now()-t0<8000){await new Promise(r=>setTimeout(r,200));}
      var heads=0;if(av._targetHeadBone)av._targetHeadBone.traverse(function(o){if(o.name==='NewHeadGLB')heads++;});
      return JSON.stringify({gender:av._currentHeadGender,url:av._activeHeadCfg?av._activeHeadCfg.url:null,heads:heads,hasBack:!!av._backHeadMesh});})()`);
    console.log('[' + gender + ']', info);
    for (const v of ['front','side']) {
      await ev(`window.__cam('${v}');MF.GLBAvatar._renderer.render(MF.GLBAvatar._scene,MF.GLBAvatar._camera);`);
      await boot.sleep(300);
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      if (shot && shot.result) {
        const out = 'G:/tmp/gender-' + gender + '-' + v + '.png';
        fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
        console.log('[shot]', out);
      }
    }
  }
  await ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL:', e && e.message); process.exitCode = 1; });
