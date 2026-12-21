/**
 * diag-backhead-cause.cjs —— 诊断"后脑勺缺失"根因（2026-12-18）
 * 对照：关椭球后，body 裁剪 ON vs OFF 拍后脑；并读新头材质属性 + 后脑区法线方向。
 * 只读诊断：不改配置文件，只在运行时切换。
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
(async () => {
  const base = await boot.ensure();
  const { ws, send, ev, errors } = await boot.connect(base, { urlMatch: /8765/ });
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
    return 'OK';})()`);

  // ① 新头材质属性（是否有 alphaTest/transparent 把后脑抠掉）
  const matInfo = await ev(`(function(){var a=[];MF.GLBAvatar._newHead&&MF.GLBAvatar._newHead.traverse(function(o){
    if(!o.isMesh||!o.material||o.name==='BackHeadShell')return;
    var m=o.material;
    a.push({name:o.name,transparent:m.transparent,alphaTest:m.alphaTest,opacity:m.opacity,
      side:m.side,depthWrite:m.depthWrite,hasAlphaMap:!!m.alphaMap,map:!!m.map,
      mapAlpha: !!(m.map&&m.map.image&&m.map.image.getContext&&(function(){
        try{var cv=m.map.image,d=cv.getContext('2d').getImageData(0,0,cv.width,cv.height).data;
          for(var i=3;i<d.length;i+=4)if(d[i]<250)return true;return false;}catch(e){return 'ERR';}
      })())});
  });return JSON.stringify(a);})()`);
  console.log('[newHeadMat]', matInfo);

  // ② 后脑区(z<-0.5)顶点法线朝向统计：nz<0 朝后(外表面正确)，nz>0 朝前(内表面)
  const normalInfo = await ev(`(function(){
    var out={};MF.GLBAvatar._newHead&&MF.GLBAvatar._newHead.traverse(function(o){
      if(!o.isMesh||!o.geometry||!o.geometry.attributes.normal||o.name==='BackHeadShell')return;
      var p=o.geometry.attributes.position,nn=o.geometry.attributes.normal;
      var back={total:0,nzNeg:0,nzPos:0},front={total:0,nzNeg:0,nzPos:0};
      for(var i=0;i<p.count;i++){
        var z=p.getZ(i),nz=nn.getZ(i);
        var b=(z< -0.5)?back:(z> -0.05?front:null);
        if(!b)continue;
        b.total++;if(nz<0)b.nzNeg++;else b.nzPos++;
      }
      out[o.name]={back:back,front:front};
    });return JSON.stringify(out);})()`);
  console.log('[normals]', normalInfo);

  // ③ 关椭球，body 裁剪 ON/OFF 对照拍后脑
  await ev(`(function(){if(MF.GLBAvatar._backHeadMesh)MF.GLBAvatar._backHeadMesh.visible=false;return 1;})()`);
  const views = [
    { tag: 'bodycut-on',  enabled: true },
    { tag: 'bodycut-off', enabled: false },
  ];
  for (const v of views) {
    await ev(`(function(){var av=MF.GLBAvatar,C=MF.HEAD_SWAP_CONFIG;C.maskCutBox.enabled=${v.enabled};
      if(av._syncMaskBoxUniforms)av._syncMaskBoxUniforms();
      var cc=av._modelCenter||{x:0,z:0};av._camera.position.set(-0.75,1.85,-0.85);av._camera.lookAt(cc.x,1.78,cc.z);av._camera.updateProjectionMatrix();
      av._model.updateMatrixWorld(true);av._renderer.render(av._scene,av._camera);return 1;})()`);
    await boot.sleep(300);
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    if (shot && shot.result) {
      const out = 'G:/tmp/diag-' + v.tag + '-back.png';
      fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
      console.log('[shot]', out);
    }
  }
  console.log('[errors]', JSON.stringify(errors.slice(0,5)));
  await ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL:', e && e.message); process.exitCode = 1; });
