/**
 * diag-forehead-2.cjs —— 逐个把头部 mesh 的 side 从 DoubleSide 改 FrontSide，
 * 每次截图，定位是哪一层网格的背面盖住了额头。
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
    window.__cam=function(){var cc=av._modelCenter||{x:0,z:0};
      av._camera.position.set(cc.x,1.80,cc.z+1.3);
      av._camera.lookAt(cc.x,1.78,cc.z);av._camera.updateProjectionMatrix();};
    // 记录 visible 状态
    window.__headMeshes=[];
    if(av._targetHeadBone)av._targetHeadBone.traverse(function(o){
      if(o.isMesh)window.__headMeshes.push({o:o,name:o.name,origSide:o.material.side});
    });
    window.__resetSides=function(){window.__headMeshes.forEach(function(x){x.o.material.side=x.origSide;x.o.material.needsUpdate=true;});};
    return 'OK';})()`);

  const list = JSON.parse(await ev(`JSON.stringify(window.__headMeshes.map(function(x){return {name:x.name,origSide:x.origSide,visible:x.o.visible};}))`));
  console.log('[list]', JSON.stringify(list));

  // 目标：只把某一层改 FrontSide
  const targets = ['AvatarHairMesh','node_0_1','node_0_2'];
  for (const t of targets) {
    const r = await ev(`(function(){var av=MF.GLBAvatar;window.__resetSides();
      var found=null;window.__headMeshes.forEach(function(x){if(x.name==='${t}')found=x.o;});
      if(found){found.material.side=0;found.material.needsUpdate=true;}
      window.__cam();av._renderer.render(av._scene,av._camera);
      return found?('OK side->0 '+found.material.name):'NOT FOUND';})()`);
    await boot.sleep(250);
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    const out = 'G:/tmp/forehead-onlyFront-' + t + '.png';
    if (shot && shot.result) fs.writeFileSync(out, Buffer.from(shot.result.data,'base64'));
    console.log('[shot]', t, r, out);
  }
  await ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL:', e && e.message); process.exitCode = 1; });
