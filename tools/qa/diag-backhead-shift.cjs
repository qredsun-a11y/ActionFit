/**
 * diag-backhead-shift.cjs —— 保持 DoubleSide，仅把 BackHeadShell 沿局部 z 后移，
 * 扫描不同位移下 正面额头 / 后脑 的效果，找最优补丁球位置。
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
    window.__back=o;window.__backOrigZ=o?o.position.z:0;
    return 'OK';})()`);

  const init = await ev(`(function(){var o=window.__back;o.updateWorldMatrix(true,false);
    return JSON.stringify({origZ:window.__backOrigZ,w:[+o.matrixWorld.elements[12].toFixed(3),+o.matrixWorld.elements[13].toFixed(3),+o.matrixWorld.elements[14].toFixed(3)],side:o.material.side});})()`);
  console.log('[init]', init);

  const shifts = [0, -0.05, -0.10, -0.15, -0.20];
  for (let i=0;i<shifts.length;i++) {
    const dz = shifts[i];
    const w = await ev(`(function(){var o=window.__back;o.position.z=window.__backOrigZ+(${dz});o.updateWorldMatrix(true,false);
      return JSON.stringify([+o.matrixWorld.elements[12].toFixed(3),+o.matrixWorld.elements[13].toFixed(3),+o.matrixWorld.elements[14].toFixed(3)]);})()`);
    for (const v of ['front','back']) {
      await ev(`(function(){var av=MF.GLBAvatar,cc=av._modelCenter||{x:0,z:0};
        if('${v}'==='front')av._camera.position.set(cc.x,1.88,cc.z+0.55);
        else av._camera.position.set(cc.x,1.88,cc.z-0.55);
        av._camera.lookAt(cc.x,1.88,cc.z);av._camera.updateProjectionMatrix();
        av._renderer.render(av._scene,av._camera);})()`);
      await boot.sleep(200);
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      const out = 'G:/tmp/shift-' + i + '-' + v + '.png';
      if (shot && shot.result) fs.writeFileSync(out, Buffer.from(shot.result.data,'base64'));
    }
    console.log('[shift]', i, 'dz=' + dz, 'world=' + w);
  }
  await ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL:', e && e.message); process.exitCode = 1; });
