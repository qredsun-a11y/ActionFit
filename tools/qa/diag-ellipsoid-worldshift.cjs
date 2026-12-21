/**
 * diag-ellipsoid-worldshift.cjs —— 在世界坐标里平移 BackHeadShell 椭球顶点，
 * 扫描后移量，找到既露出额头又补住后脑的位置。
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
      if(mode==='front'){av._camera.position.set(cc.x,1.80,cc.z+0.62);av._camera.lookAt(cc.x,1.82,cc.z);}
      if(mode==='side'){av._camera.position.set(0.95,1.80,0.72);av._camera.lookAt(cc.x,1.78,cc.z);}
      if(mode==='back'){av._camera.position.set(cc.x,1.80,cc.z-0.62);av._camera.lookAt(cc.x,1.82,cc.z);}
      av._camera.updateProjectionMatrix();};
    var o=null;if(av._targetHeadBone)av._targetHeadBone.traverse(function(x){if(x.name==='node_0_2')o=x;});
    window.__ell=o;window.__orig=Float32Array.from(o.geometry.attributes.position.array);
    window.__M=o.matrixWorld.clone();window.__Minv=o.matrixWorld.clone().invert();
    o.updateWorldMatrix(true,false);window.__M=o.matrixWorld.clone();window.__Minv=o.matrixWorld.clone().invert();
    return 'OK verts='+o.geometry.attributes.position.count;})()`).then(r=>console.log('[init]',r));

  const tags = [
    {name:'dz0', dz:0, sy:1},
    {name:'dzm06', dz:-0.06, sy:1},
    {name:'dzm09', dz:-0.09, sy:1},
    {name:'dzm12', dz:-0.12, sy:1},
  ];
  for (const t of tags) {
    const r = await ev(`(function(){var o=window.__ell,pos=o.geometry.attributes.position,orig=window.__orig;
      var M=window.__M,Minv=window.__Minv;
      for(var i=0;i<pos.count;i++){
        var w=o.position.clone().set(orig[i*3],orig[i*3+1],orig[i*3+2]).applyMatrix4(M);
        w.z+=(${t.dz});
        var v=w.clone().applyMatrix4(Minv);
        pos.setXYZ(i,v.x,v.y,v.z);
      }
      pos.needsUpdate=true;o.geometry.computeBoundingSphere();
      var zmin=1e9,zmax=-1e9,ymin=1e9,ymax=-1e9;
      for(var i=0;i<pos.count;i++){var w=o.position.clone().set(pos.getX(i),pos.getY(i),pos.getZ(i)).applyMatrix4(M);
        if(w.z<zmin)zmin=w.z;if(w.z>zmax)zmax=w.z;if(w.y<ymin)ymin=w.y;if(w.y>ymax)ymax=w.y;}
      return JSON.stringify({z:[+zmin.toFixed(3),+zmax.toFixed(3)],y:[+ymin.toFixed(3),+ymax.toFixed(3)]});})()`);
    for (const v of ['front','side','back']) {
      await ev(`window.__cam('${v}');MF.GLBAvatar._renderer.render(MF.GLBAvatar._scene,MF.GLBAvatar._camera);`);
      await boot.sleep(150);
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      const out = 'G:/tmp/ws-' + t.name + '-' + v + '.png';
      if (shot && shot.result) fs.writeFileSync(out, Buffer.from(shot.result.data,'base64'));
    }
    console.log('[' + t.name + ']', r);
  }
  await ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL:', e && e.message); process.exitCode = 1; });
