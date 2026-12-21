/**
 * probe-emissive.cjs —— 测试给新头材质加自发光填光，减轻嘴角背光暗带（headless 预览，不改代码）
 * 用法：node tools/qa/probe-emissive.cjs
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
    var T=await import('three');
    window.__fm=[];av._newHead.traverse(function(o){if(o.isMesh){var ms=Array.isArray(o.material)?o.material:[o.material];ms.forEach(function(m){if(m&&m.map)window.__fm.push(m);});}});
    window.__origEm=window.__fm.map(function(m){return {e:m.emissive?m.emissive.clone():null,i:m.emissiveIntensity};});
    av._renderer.render(av._scene,av._camera);return 1;
  })()`);
  const shot = async (name) => {
    await ev(`MF.GLBAvatar._renderer.render(MF.GLBAvatar._scene,MF.GLBAvatar._camera);`);
    const s = await send('Page.captureScreenshot', { format: 'png' });
    if (s && s.result) fs.writeFileSync(`G:/tmp/emi-${name}.png`, Buffer.from(s.result.data, 'base64'));
    console.log('[shot]', name);
  };
  await shot('0-none');
  const levels = [0.08, 0.15, 0.25];
  for (const lv of levels) {
    await ev(`(function(){var T=MF.GLBAvatar._scene.constructor;window.__fm.forEach(function(m,idx){
      if(!m.emissive){return;}
      m.emissive.setRGB(1.0,0.86,0.72);m.emissiveIntensity=${lv};m.needsUpdate=true;
    });return 1;})()`);
    await shot('lv' + String(lv).replace('.','_'));
  }
  ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
