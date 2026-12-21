/**
 * verify-mouth-shadow-fill.cjs —— 验证嘴角阴影填补已在代码中生效（headless）
 * 加载真实 index.html → 新头挂载 → 检查带 map 的皮肤材质 emissiveMap/intensity；
 * 并出一张正面特写截图供目视。用法：node tools/qa/verify-mouth-shadow-fill.cjs
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
const OUT = 'G:/StudyS/TraeGame/tools/qa/screen-captures';
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: process.env.PAGE_URL || boot.DEFAULT_PAGE });
  await boot.sleep(4500);

  const res = await ev(`(async function(){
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
    var info={mats:[]};
    av._newHead.traverse(function(o){if(!o.isMesh)return;var ms=Array.isArray(o.material)?o.material:[o.material];ms.forEach(function(m){
      if(m&&m.map)info.mats.push({name:o.name,hasEmissiveMap:!!m.emissiveMap,
        sameAsMap:m.emissiveMap===m.map,emissive:m.emissive?m.emissive.getHexString():null,
        intensity:m.emissiveIntensity});});});
    av._renderer.render(av._scene,av._camera);
    return JSON.stringify(info);
  })()`);
  console.log('[verify]', res);
  const o = JSON.parse(res);
  const ok = o.mats.length > 0 && o.mats.every(m => m.hasEmissiveMap && m.sameAsMap && Math.abs(m.intensity - 0.20) < 0.001);
  console.log(ok ? '[PASS] 嘴角阴影填补已在代码中生效' : '[FAIL] 未生效');
  const s = await send('Page.captureScreenshot', { format: 'png' });
  if (s && s.result) fs.writeFileSync(OUT + '/mouth-shadow-fill-final.png', Buffer.from(s.result.data, 'base64'));
  console.log('[shot]', OUT + '/mouth-shadow-fill-final.png');
  ws.close(); boot.cleanup();
  if (!ok) process.exitCode = 1;
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
