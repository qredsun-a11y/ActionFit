/**
 * probe-texel-white.cjs —— 决定性实验：只把阴影映射到的贴图像素改成纯白，
 * 用原光照渲染。暗带消失=贴图驱动；仍在=光照/几何驱动。
 * 用法：TEXWHITE=<path> node tools/qa/probe-texel-white.cjs
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
const TEX = process.env.TEXWHITE || 'G:/tmp/tex-whitened.png';
(async () => {
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: process.env.PAGE_URL || boot.DEFAULT_PAGE });
  await boot.sleep(4500);
  const b64 = fs.readFileSync(TEX).toString('base64');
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
    var mm=null;av._newHead.traverse(function(o){if(o.isMesh){var ms=Array.isArray(o.material)?o.material:[o.material];ms.forEach(function(m){if(m&&m.map&&!mm)mm=m;});}});
    window.__mm=mm;window.__origMap=mm.map;
    var img=new Image();await new Promise(function(res,rej){img.onload=res;img.onerror=rej;img.src='data:image/png;base64,'+'${b64}';});
    var tex=new T.Texture(img);tex.needsUpdate=true;tex.colorSpace=T.SRGBColorSpace;
    tex.flipY=false;tex.wrapS=window.__origMap.wrapS;tex.wrapT=window.__origMap.wrapT;
    tex.minFilter=window.__origMap.minFilter;tex.magFilter=window.__origMap.magFilter;tex.anisotropy=window.__origMap.anisotropy;
    mm.map=tex;mm.needsUpdate=true;
    av._renderer.render(av._scene,av._camera);return 1;
  })()`);
  await ev(`MF.GLBAvatar._renderer.render(MF.GLBAvatar._scene,MF.GLBAvatar._camera);`);
  const s = await send('Page.captureScreenshot', { format: 'png' });
  if (s && s.result) fs.writeFileSync('G:/tmp/texwhite-result.png', Buffer.from(s.result.data, 'base64'));
  console.log('[shot] G:/tmp/texwhite-result.png');
  ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
