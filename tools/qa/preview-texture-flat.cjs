/**
 * preview-texture-flat.cjs —— 预览"肤色抹平贴图"效果（headless，不落盘资产）
 * 用法：node tools/qa/preview-texture-flat.cjs
 * 参数：贴图路径环境变量 TEX（默认 G:/tmp/head-texture-flat.png）
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
const TEX = process.env.TEX || 'G:/tmp/head-texture-flat.png';
const OUT = 'G:/StudyS/TraeGame/tools/qa/screen-captures';
(async () => {
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: process.env.PAGE_URL || boot.DEFAULT_PAGE });
  await boot.sleep(4500);

  const b64 = fs.readFileSync(TEX).toString('base64');
  const info = await ev(`(async function(){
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
    var cc=av._modelCenter||{x:0,z:0};
    av._camera.position.set(cc.x||0,1.86,(cc.z||0)+0.95);
    av._camera.lookAt(cc.x||0,1.84,cc.z||0);av._camera.updateProjectionMatrix();

    var THREE=await import('three');
    var head=av._newHead, target=null;
    head.traverse(function(o){if(o.isMesh){var ms=Array.isArray(o.material)?o.material:[o.material];ms.forEach(function(m){if(m&&m.map)target=m;});}});
    if(!target) return JSON.stringify({err:'NO_MAP'});
    window.__origMap=target.map; window.__targetMat=target;
    var img=new Image();
    await new Promise(function(res,rej){img.onload=res;img.onerror=rej;img.src='data:image/png;base64,'+'${b64}';});
    var tex=new THREE.Texture(img); tex.needsUpdate=true; tex.colorSpace=THREE.SRGBColorSpace;
    tex.flipY=false;   // GLTF 贴图约定：flipY=false（与 GLTFLoader 一致）
    tex.wrapS=window.__origMap.wrapS; tex.wrapT=window.__origMap.wrapT;
    tex.minFilter=window.__origMap.minFilter; tex.magFilter=window.__origMap.magFilter;
    tex.anisotropy=window.__origMap.anisotropy;
    target.map=tex; target.needsUpdate=true;
    av._renderer.render(av._scene,av._camera);
    return JSON.stringify({ok:true});
  })()`);
  console.log('[setup]', info);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const out = OUT + '/texture-flat-preview.png';
  if (shot && shot.result) fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
  console.log('[shot]', out);
  await ev(`(function(){if(window.__targetMat&&window.__origMap){window.__targetMat.map=window.__origMap;window.__targetMat.needsUpdate=true;}return 1;})()`);
  ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
