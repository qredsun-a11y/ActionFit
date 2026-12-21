/**
 * diag-backhead-side.cjs —— 验证 BackHeadShell 改 FrontSide 后后脑勺是否完整，
 * 并测量 node_0_1 / node_0_2 的世界坐标 z 范围与法线朝向。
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
    window.__cam=function(mode){var cc=av._modelCenter||{x:0,z:0};
      if(mode==='front')av._camera.position.set(cc.x,1.80,cc.z+1.3);
      if(mode==='side')av._camera.position.set(0.95,1.80,0.72);
      if(mode==='back')av._camera.position.set(cc.x,1.80,cc.z-1.3);
      av._camera.lookAt(cc.x,1.78,cc.z);av._camera.updateProjectionMatrix();};
    return 'OK';})()`);

  // 测量世界坐标范围 + 法线朝向
  const geo = await ev(`(function(){var av=MF.GLBAvatar,out={};
    var T=av._THREE||null;
    if(av._targetHeadBone)av._targetHeadBone.traverse(function(o){
      if(o.isMesh&&(o.name==='node_0_1'||o.name==='node_0_2')){
        o.updateWorldMatrix(true,false);
        var pos=o.geometry.attributes.position,nor=o.geometry.attributes.normal;
        var m=o.matrixWorld.elements;
        var xmin=1e9,xmax=-1e9,ymin=1e9,ymax=-1e9,zmin=1e9,zmax=-1e9;
        var nOut=0,nIn=0;
        for(var i=0;i<pos.count;i+=7){
          var x=pos.getX(i),y=pos.getY(i),z=pos.getZ(i);
          var wx=m[0]*x+m[4]*y+m[8]*z+m[12];
          var wy=m[1]*x+m[5]*y+m[9]*z+m[13];
          var wz=m[2]*x+m[6]*y+m[10]*z+m[14];
          if(wx<xmin)xmin=wx;if(wx>xmax)xmax=wx;
          if(wy<ymin)ymin=wy;if(wy>ymax)ymax=wy;
          if(wz<zmin)zmin=wz;if(wz>zmax)zmax=wz;
          if(nor){var nx=nor.getX(i),ny=nor.getY(i),nz=nor.getZ(i);
            // 相对椭球中心(0,-0.02,-0.53)判断法线朝外还是朝内
            var dx=x-0,dy=y-(-0.02),dz=z-(-0.53);
            if(nx*dx+ny*dy+nz*dz>0)nOut++;else nIn++;}
        }
        out[o.name]={world:{x:[+xmin.toFixed(3),+xmax.toFixed(3)],y:[+ymin.toFixed(3),+ymax.toFixed(3)],z:[+zmin.toFixed(3),+zmax.toFixed(3)]},nOut:nOut,nIn:nIn,side:o.material.side};
      }
    });
    return JSON.stringify(out);})()`);
  console.log('[geo]', geo);

  // BackHeadShell 单独 FrontSide，截三视角
  await ev(`(function(){var av=MF.GLBAvatar;
    if(av._targetHeadBone)av._targetHeadBone.traverse(function(o){
      if(o.name==='node_0_2'){o.material.side=0;o.material.needsUpdate=true;}});
    return 'OK';})()`);
  for (const v of ['front','side','back']) {
    await ev(`window.__cam('${v}');MF.GLBAvatar._renderer.render(MF.GLBAvatar._scene,MF.GLBAvatar._camera);`);
    await boot.sleep(250);
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    const out = 'G:/tmp/backhead-frontSide-' + v + '.png';
    if (shot && shot.result) fs.writeFileSync(out, Buffer.from(shot.result.data,'base64'));
    console.log('[shot]', out);
  }
  await ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL:', e && e.message); process.exitCode = 1; });
