/**
 * render-uv-debug.cjs —— 渲染脸部 UV 编码调试图（headless）
 * 把新头贴图临时换成 UV 编码图：R=u*255, G=v*255, B=128。
 * 输出脸部特写截图 + 头模型原贴图。之后从截图阴影区像素的 R/G 反推 UV，
 * 再在贴图上定位对应像素。不修改任何资产文件。
 * 用法：node tools/qa/render-uv-debug.cjs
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
    var head=av._newHead;
    // 找带 map 的 mesh，保存原材质，换成不受光照的 BasicMaterial + UV 编码贴图
    var target=null;
    head.traverse(function(o){if(o.isMesh){var ms=Array.isArray(o.material)?o.material:[o.material];ms.forEach(function(m){if(m&&m.map)target=o;});}});
    if(!target) return JSON.stringify({err:'NO_MAP_MAT'});
    window.__origMat=target.material;
    window.__targetMesh=target;
    var cv=document.createElement('canvas');cv.width=512;cv.height=512;
    var ctx=cv.getContext('2d');var img=ctx.createImageData(512,512);
    for(var y=0;y<512;y++){for(var x=0;x<512;x++){
      var u=x/512, v=1-y/512;  // canvas y 向下，UV v 向上
      var i=(y*512+x)*4;
      img.data[i]=Math.round(u*255); img.data[i+1]=Math.round(v*255); img.data[i+2]=128; img.data[i+3]=255;
    }}
    ctx.putImageData(img,0,0);
    var tex=new THREE.CanvasTexture(cv);
    tex.colorSpace=THREE.NoColorSpace;   // 线性：像素值=UV值，不经 sRGB
    tex.flipY=true;
    target.material=new THREE.MeshBasicMaterial({map:tex,side:THREE.DoubleSide});
    // 关掉色调映射，保证输出像素=UV
    window.__origTone=av._renderer.toneMapping;
    av._renderer.toneMapping=THREE.NoToneMapping;
    av._renderer.render(av._scene,av._camera);
    return JSON.stringify({ok:true,viewport:[innerWidth,innerHeight]});
  })()`);
  console.log('[setup]', info);

  await ev(`MF.GLBAvatar._renderer.render(MF.GLBAvatar._scene,MF.GLBAvatar._camera);`);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const out = OUT + '/uv-debug-face.png';
  if (shot && shot.result) fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
  console.log('[shot]', out);

  // 还原材质与色调映射（不落盘，仅页面内）
  await ev(`(function(){if(window.__targetMesh&&window.__origMat)window.__targetMesh.material=window.__origMat;if(window.__origTone!==undefined)MF.GLBAvatar._renderer.toneMapping=window.__origTone;return 1;})()`);
  ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
