/**
 * probe-mouth-uv.cjs —— 反查"左嘴角阴影"屏幕位置对应的贴图 UV（headless）
 * 把头模型材质换成 UV 编码贴图(R=u,G=v)，脸部特写渲染，
 * 同时 raycast 网格采样输出屏幕点→UV，用于精确定位阴影在 512x512 贴图上的像素。
 * 用法：node tools/qa/probe-mouth-uv.cjs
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
    av.setVisible(true);c.style.display='block';c.classList.add('active');
    try{av.resize(innerWidth,innerHeight);}catch(e){}
    av.reset();av._poseActive=true;if(av._mixer)av._mixer.setTime(0);
    var cc=av._modelCenter||{x:0,z:0};
    av._camera.position.set(cc.x||0,1.86,(cc.z||0)+0.95);
    av._camera.lookAt(cc.x||0,1.84,cc.z||0);av._camera.updateProjectionMatrix();
    av._model.updateMatrixWorld(true);

    var THREE = await import('three');
    var head = av._newHead;
    // 嘴部区域顶点 UV（世界坐标筛选：下巴/嘴角高度 y≈1.74~1.82，前方 z 较大）
    var uvPts = [];
    head.traverse(function(o){
      if(!o.isMesh||!o.geometry) return;
      var pos=o.geometry.getAttribute('position'), uv=o.geometry.getAttribute('uv');
      if(!pos||!uv) return;
      var V=av._model.position.constructor;
      for(var i=0;i<pos.count;i++){
        var v=new V(pos.getX(i),pos.getY(i),pos.getZ(i)).applyMatrix4(o.matrixWorld);
        // 嘴/下巴附近：世界 y 1.72~1.84，|x|<0.18，z 在前半球
        if(v.y>1.70&&v.y<1.86&&Math.abs(v.x)<0.18&&v.z>0.05){
          uvPts.push({u:+uv.getX(i).toFixed(3), v:+uv.getY(i).toFixed(3), wy:+v.y.toFixed(3), wx:+v.x.toFixed(3), wz:+v.z.toFixed(3)});
        }
      }
    });

    // raycast 网格采样：屏幕 x∈[0.3w,0.7w], y∈[0.35h,0.75h]
    var W=c.clientWidth||innerWidth, H=c.clientHeight||innerHeight;
    var rc=new THREE.Raycaster();
    var samples=[];
    for(var sy=0.38;sy<=0.72;sy+=0.04){
      for(var sx=0.32;sx<=0.68;sx+=0.04){
        rc.setFromCamera(new THREE.Vector2(sx*2-1, -(sy*2-1)), av._camera);
        var hits=rc.intersectObject(head,true);
        if(hits.length&&hits[0].uv){
          samples.push({sx:+sx.toFixed(2),sy:+sy.toFixed(2),u:+hits[0].uv.x.toFixed(3),v:+hits[0].uv.y.toFixed(3)});
        }
      }
    }
    av._renderer.render(av._scene,av._camera);
    return JSON.stringify({W:W,H:H,viewport:[innerWidth,innerHeight],uvCount:uvPts.length,uvPts:uvPts.slice(0,80),samples:samples});
  })()`);
  const r = JSON.parse(res);
  console.log('viewport', r.viewport, 'W/H', r.W, r.H, 'uvPts', r.uvCount, 'samples', r.samples.length);
  fs.writeFileSync(OUT + '/mouth-uv-probe.json', JSON.stringify(r, null, 2));
  console.log('[saved]', OUT + '/mouth-uv-probe.json');
  // 打印嘴部顶点 UV 的包围范围
  if (r.uvPts.length) {
    const us = r.uvPts.map(p => p.u), vs = r.uvPts.map(p => p.v);
    console.log('嘴部顶点 UV 范围: u', Math.min(...us).toFixed(3), '~', Math.max(...us).toFixed(3),
                ' v', Math.min(...vs).toFixed(3), '~', Math.max(...vs).toFixed(3));
  }
  ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
