/**
 * probe-shadow-source.cjs —— 判定嘴角阴影来源：自投影 vs 深色 mesh 穿出
 * 用法：node tools/qa/probe-shadow-source.cjs
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
const OUT = 'G:/tmp';
(async () => {
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: process.env.PAGE_URL || boot.DEFAULT_PAGE });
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
    av.setVisible(true);c.style.display='block';c.classList.add('active');av.resize(innerWidth,innerHeight);
    av.reset();av._poseActive=true;if(av._mixer)av._mixer.setTime(0);
    var cc=av._modelCenter||{x:0,z:0};
    av._camera.position.set(cc.x||0,1.86,(cc.z||0)+0.95);
    av._camera.lookAt(cc.x||0,1.84,cc.z||0);av._camera.updateProjectionMatrix();
    window.__headMeshes=[];av._newHead.traverse(function(o){if(o.isMesh)window.__headMeshes.push(o);});
    window.__lights=[];av._scene.traverse(function(o){if(o.isLight)window.__lights.push(o);});
    window.__sm=av._renderer.shadowMap;
    av._renderer.render(av._scene,av._camera);
    return 1;
  })()`);
  const shot = async (name) => {
    await ev(`MF.GLBAvatar._renderer.render(MF.GLBAvatar._scene,MF.GLBAvatar._camera);`);
    const s = await send('Page.captureScreenshot', { format: 'png' });
    if (s && s.result) fs.writeFileSync(`${OUT}/shadow-src-${name}.png`, Buffer.from(s.result.data, 'base64'));
    console.log('[shot]', name);
  };
  await shot('A-base');
  // 关阴影贴图
  await ev(`window.__sm.enabled=false;window.__headMeshes.forEach(function(o){o.castShadow=false;o.receiveShadow=false;window.__lights.forEach(function(l){l.castShadow=false;});});1`);
  await shot('B-noshadow');
  await ev(`window.__sm.enabled=true;window.__headMeshes.forEach(function(o){o.castShadow=true;o.receiveShadow=true;});window.__lights.forEach(function(l){if(l.type==='DirectionalLight')l.castShadow=true;});1`);
  // 隐藏深色小 mesh (node_0_2..5)
  await ev(`window.__headMeshes.forEach(function(o){if(o.name!=='node_0_1')o.visible=false;});1`);
  await shot('C-hide-darkmesh');
  await ev(`window.__headMeshes.forEach(function(o){o.visible=true;});1`);
  // 只关主方向光阴影投射
  await ev(`window.__lights.forEach(function(l){if(l.type==='DirectionalLight')l.castShadow=false;});1`);
  await shot('D-nodirshadow');
  ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
