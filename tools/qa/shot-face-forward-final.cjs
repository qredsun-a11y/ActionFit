/** 最终目视确认：面部正视前方（正面+侧面），用页面当前生效配置。 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
const OUT = 'G:/StudyS/TraeGame/tools/qa/screen-captures';
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: base ? (process.env.PAGE_URL || boot.DEFAULT_PAGE) : boot.DEFAULT_PAGE });
  await boot.sleep(4500);
  await ev(`(async function(){
    var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
    if(!av.isReady()){av.setGender('male');await av.init(c,'male');}
    var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,300));}
    document.querySelectorAll('.screen').forEach(function(x){x.style.display='none';});
    var g=document.getElementById('screen-game');if(g){g.style.display='flex';g.classList.add('active');}
    ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
    var hud=document.querySelector('.hud');if(hud)hud.style.display='none';
    var st=c.parentNode;if(st)st.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
    av.reset();av.setVisible(true);c.style.display='block';c.classList.add('active');
    try{av.resize(innerWidth,innerHeight);}catch(e){}
    window.__cam=function(mode){var cc=av._modelCenter||{x:0,z:0};
      if(mode==='front')av._camera.position.set(cc.x,1.80,cc.z+1.35);
      if(mode==='side')av._camera.position.set(cc.x+1.2,1.82,cc.z+0.05);
      av._camera.lookAt(cc.x,1.80,cc.z);av._camera.updateProjectionMatrix();};
    return 'OK';})()`);
  for (const gender of ['male', 'female']) {
    await ev(`(async function(){var av=MF.GLBAvatar;av.setGender('${gender}');
      var t0=Date.now();while(av._currentHeadGender!=='${gender}'&&av._newHeadLoading&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,200));}
      av._poseActive=true;if(av._mixer)av._mixer.setTime(0);return 'OK';})()`);
    for (const v of ['front', 'side']) {
      await ev(`window.__cam('${v}');MF.GLBAvatar._renderer.render(MF.GLBAvatar._scene,MF.GLBAvatar._camera);`);
      await boot.sleep(250);
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      const out = `${OUT}/face-forward-final-${gender}-${v}.png`;
      if (shot && shot.result) { fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64')); console.log('[shot]', out); }
    }
  }
  ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
