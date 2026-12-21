/**
 * probe-shadow-4way.cjs —— 四向对照，彻底分离"贴图烘焙"与"光照阴影"
 *   A 有贴图 + 原光照
 *   B 有贴图 + 纯均匀环境光（无方向光阴影）  → 若仍有暗带=贴图烘焙
 *   C 无贴图 + 原光照
 *   D 无贴图 + 纯均匀环境光
 * 同会话同相机，像素严格对齐。用法：node tools/qa/probe-shadow-4way.cjs
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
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
    av._camera.position.set(cc.x||0,1.86,(cc.z||0)+0.95);av._camera.lookAt(cc.x||0,1.84,cc.z||0);av._camera.updateProjectionMatrix();
    window.__mmm=[];window.__ll=[];window.__sm=av._renderer.shadowMap;
    av._newHead.traverse(function(o){if(o.isMesh){var ms=Array.isArray(o.material)?o.material:[o.material];ms.forEach(function(m){if(m&&m.map)window.__mmm.push({m:m,map:m.map});});}});
    av._scene.traverse(function(o){if(o.isLight)window.__ll.push({o:o,i:o.intensity});});
    av._renderer.render(av._scene,av._camera);return 1;
  })()`);
  const shot = async (name) => {
    await ev(`MF.GLBAvatar._renderer.render(MF.GLBAvatar._scene,MF.GLBAvatar._camera);`);
    const s = await send('Page.captureScreenshot', { format: 'png' });
    if (s && s.result) fs.writeFileSync(`G:/tmp/4way-${name}.png`, Buffer.from(s.result.data, 'base64'));
    console.log('[shot]', name);
  };
  await shot('A-map-light');
  // B: 贴图 + 纯环境光
  await ev(`window.__ll.forEach(function(x){x.o.intensity=0;});window.__ll.forEach(function(x){if(x.o.isAmbientLight)x.o.intensity=3.0;});window.__sm.enabled=false;1`);
  await shot('B-map-flat');
  // 还原光照
  await ev(`window.__ll.forEach(function(x){x.o.intensity=x.i;});window.__sm.enabled=true;1`);
  // C: 无贴图 + 原光照
  await ev(`window.__mmm.forEach(function(x){x.m.map=null;x.m.needsUpdate=true;});1`);
  await shot('C-nomap-light');
  // D: 无贴图 + 纯环境光
  await ev(`window.__ll.forEach(function(x){x.o.intensity=0;});window.__ll.forEach(function(x){if(x.o.isAmbientLight)x.o.intensity=3.0;});window.__sm.enabled=false;1`);
  await shot('D-nomap-flat');
  ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
