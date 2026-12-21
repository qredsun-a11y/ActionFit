/**
 * diag-mouth-shadow.cjs —— 诊断嘴角灰黑阴影来源（headless，不占真机）
 * 三组对照：A 原样 / B 去头贴图(map=null) / C 关灯+均匀环境光
 * 若 B 阴影消失→贴图自带；若 C 消失→光照/阴影；若都在→几何穿模/后脑壳。
 * 用法：node tools/qa/diag-mouth-shadow.cjs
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

  // 初始化 + 舞台 + 正面相机特写
  const setup = await ev(`(async function(){
    var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
    if(!av.isReady()){av.setGender('male');await av.init(c,'male');}
    var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,300));}
    document.querySelectorAll('.screen').forEach(function(x){x.style.display='none';});
    var g=document.getElementById('screen-game');if(g){g.style.display='flex';g.classList.add('active');}
    ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
    var hud=document.querySelector('.hud');if(hud)hud.style.display='none';
    var st=c.parentNode;if(st)st.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
    av.setVisible(true);c.style.display='block';c.classList.add('active');
    try{av.resize(innerWidth,innerHeight);}catch(e){}
    av.reset();av._poseActive=true;if(av._mixer)av._mixer.setTime(0);
    // 正面脸部特写相机（对准头部 y≈1.85）
    var cc=av._modelCenter||{x:0,z:0};
    av._camera.position.set(cc.x||0,1.86,(cc.z||0)+0.95);
    av._camera.lookAt(cc.x||0,1.84,cc.z||0);av._camera.updateProjectionMatrix();
    // 记录头模型材质与光源，供对照还原
    var h=av._newHead, mats=[];
    h.traverse(function(o){if(o.isMesh){var ms=Array.isArray(o.material)?o.material:[o.material];ms.forEach(function(m){if(m&&m.map)mats.push({m:m,map:m.map});});}});
    window.__mouthMats=mats;
    var lights=[]; av._scene.traverse(function(o){if(o.isLight)lights.push({o:o,i:o.intensity});});
    window.__mouthLights=lights;
    av._renderer.render(av._scene,av._camera);
    return JSON.stringify({mats:mats.length,lights:lights.length});})()`);
  console.log('[setup]', setup);

  const shot = async (name) => {
    await ev(`MF.GLBAvatar._renderer.render(MF.GLBAvatar._scene,MF.GLBAvatar._camera);`);
    await boot.sleep(200);
    const s = await send('Page.captureScreenshot', { format: 'png' });
    const out = `${OUT}/mouth-shadow-${name}.png`;
    if (s && s.result) fs.writeFileSync(out, Buffer.from(s.result.data, 'base64'));
    console.log('[shot]', out);
  };

  await shot('A-original');

  // B: 去贴图
  await ev(`(function(){window.__mouthMats.forEach(function(x){x.m.map=null;x.m.needsUpdate=true;});return 1;})()`);
  await shot('B-no-texture');
  // 还原贴图
  await ev(`(function(){window.__mouthMats.forEach(function(x){x.m.map=x.map;x.m.needsUpdate=true;});return 1;})()`);

  // C: 关灯 + 均匀强环境光
  await ev(`(function(){
    window.__mouthLights.forEach(function(x){x.o.intensity=0;});
    var av=MF.GLBAvatar;
    // 加一个均匀环境光
    var Amb=av._scene.children.find(function(o){return o.isAmbientLight;});
    if(!Amb){var V=av._model.position.constructor; /* 需 THREE，用现有光源构造器兜底 */}
    window.__mouthLights.forEach(function(x){ if(x.o.isAmbientLight) x.o.intensity=2.2; });
    return window.__mouthLights.map(function(x){return x.o.type+':'+x.o.intensity;}).join(',');})()`).then(r=>console.log('[lights C]',r));
  await shot('C-flat-light');

  ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
