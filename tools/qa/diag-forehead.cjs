/**
 * diag-forehead.cjs —— 诊断额头深蓝色来源：
 *  A) 统计头部网格/材质结构；
 *  B) 分别用 DoubleSide / FrontSide 渲染正面并截图对比。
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
    return 'OK';})()`);

  // A) 结构统计
  const info = await ev(`(function(){var av=MF.GLBAvatar,out=[];
    if(av._targetHeadBone)av._targetHeadBone.traverse(function(o){
      if(o.isMesh){var m=o.material;out.push({name:o.name,matName:m.name,side:m.side,
        geoVerts:o.geometry&&o.geometry.attributes&&o.geometry.attributes.position?o.geometry.attributes.position.count:0,
        hasMap:!!m.map,transparent:m.transparent,opacity:m.opacity});}
    });
    return JSON.stringify(out);})()`);
  console.log('[meshes]', info);

  // B) DoubleSide 截图（当前）
  await ev(`window.__cam();MF.GLBAvatar._renderer.render(MF.GLBAvatar._scene,MF.GLBAvatar._camera);`);
  await boot.sleep(300);
  let shot = await send('Page.captureScreenshot', { format: 'png' });
  if (shot && shot.result) fs.writeFileSync('G:/tmp/forehead-double.png', Buffer.from(shot.result.data,'base64'));

  // C) 强制 FrontSide 截图
  await ev(`(function(){var av=MF.GLBAvatar;
    if(av._targetHeadBone)av._targetHeadBone.traverse(function(o){
      if(o.isMesh){o.material.side=0;o.material.needsUpdate=true;}});
    av._renderer.render(av._scene,av._camera);})()`);
  await boot.sleep(300);
  shot = await send('Page.captureScreenshot', { format: 'png' });
  if (shot && shot.result) fs.writeFileSync('G:/tmp/forehead-front.png', Buffer.from(shot.result.data,'base64'));

  console.log('[shot] G:/tmp/forehead-double.png , G:/tmp/forehead-front.png');
  await ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL:', e && e.message); process.exitCode = 1; });
