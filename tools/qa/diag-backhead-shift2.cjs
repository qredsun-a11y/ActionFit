/**
 * diag-backhead-shift2.cjs —— 沿正确方向扫描 BackHeadShell 位移。
 * 上一轮确认：position.z 负 -> 世界前上方；故本轮扫描 position.z 正值（世界后下方）。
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
    var o=null;if(av._targetHeadBone)av._targetHeadBone.traverse(function(x){if(x.name==='node_0_2')o=x;});
    window.__back=o;window.__backOrig=o?o.position.clone():null;
    window.__cam=function(mode){var cc=av._modelCenter||{x:0,z:0};
      if(mode==='front'){av._camera.position.set(cc.x,1.80,cc.z+0.62);av._camera.lookAt(cc.x,1.82,cc.z);}
      if(mode==='side'){av._camera.position.set(0.95,1.80,0.72);av._camera.lookAt(cc.x,1.78,cc.z);}
      if(mode==='back'){av._camera.position.set(cc.x,1.80,cc.z-0.62);av._camera.lookAt(cc.x,1.82,cc.z);}
      av._camera.updateProjectionMatrix();};
    return 'OK';})()`);

  // 扫描 position.z 正值（世界后下方）—— 椭球中心当前偏前
  const shifts = [0, 0.3, 0.6, 0.9, 1.2, 1.5];
  for (let i=0;i<shifts.length;i++) {
    const dz = shifts[i];
    const w = await ev(`(function(){var o=window.__back;o.position.z=window.__backOrig.z+(${dz});o.updateWorldMatrix(true,false);
      return JSON.stringify([+o.matrixWorld.elements[12].toFixed(3),+o.matrixWorld.elements[13].toFixed(3),+o.matrixWorld.elements[14].toFixed(3)]);})()`);
    for (const v of ['front','side','back']) {
      await ev(`window.__cam('${v}');MF.GLBAvatar._renderer.render(MF.GLBAvatar._scene,MF.GLBAvatar._camera);`);
      await boot.sleep(180);
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      const out = 'G:/tmp/shift2-' + i + '-' + v + '.png';
      if (shot && shot.result) fs.writeFileSync(out, Buffer.from(shot.result.data,'base64'));
    }
    console.log('[shift2]', i, 'dz=' + dz, 'world=' + w);
  }
  await ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL:', e && e.message); process.exitCode = 1; });
