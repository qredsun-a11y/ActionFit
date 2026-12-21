/**
 * probe-face-uv-exact.cjs —— 精确反查脸部阴影UV：只 raycast 有贴图的脸部 primitive
 * 输出脸部屏幕上每个采样点的 UV（排除后脑壳），用于定位嘴角阴影的贴图坐标。
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
const OUT = 'G:/StudyS/TraeGame/tools/qa/screen-captures';
(async () => {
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
    var THREE=await import('three');
    var head=av._newHead;
    // 找有贴图的脸部 mesh（后脑壳材质无 map）
    var faceMesh=null;
    head.traverse(function(o){
      if(!o.isMesh) return;
      var m=Array.isArray(o.material)?o.material[0]:o.material;
      if(m&&m.map) faceMesh=o;
    });
    if(!faceMesh) return JSON.stringify({err:'NO_FACE_MESH'});
    var W=c.clientWidth||innerWidth, H=c.clientHeight||innerHeight;
    var rc=new THREE.Raycaster();
    var samples=[];
    // 密集采样脸部下半（嘴/下巴区）sy 0.50~0.66, sx 0.30~0.62
    for(var sy=0.50;sy<=0.66;sy+=0.02){
      for(var sx=0.30;sx<=0.62;sx+=0.02){
        rc.setFromCamera(new THREE.Vector2(sx*2-1,-(sy*2-1)),av._camera);
        var hits=rc.intersectObject(faceMesh,false);
        if(hits.length&&hits[0].uv){
          samples.push({sx:+sx.toFixed(2),sy:+sy.toFixed(2),u:+hits[0].uv.x.toFixed(3),v:+hits[0].uv.y.toFixed(3)});
        }
      }
    }
    return JSON.stringify({W:W,H:H,count:samples.length,samples:samples});
  })()`);
  const r = JSON.parse(res);
  console.log('samples', r.count, 'viewport', r.W, r.H);
  fs.writeFileSync(OUT + '/face-uv-exact.json', JSON.stringify(r, null, 2));
  if (r.err) { console.log('ERR', r.err); }
  else {
    // 打印左嘴角区(sx<0.44, sy 0.56-0.64)的 UV
    console.log('左嘴角/下巴区 UV:');
    r.samples.filter(s=>s.sx<=0.44&&s.sy>=0.56&&s.sy<=0.64).forEach(s=>{
      var tx=Math.round(s.u*512), ty=Math.round(s.v*512);
      console.log(`  sx${s.sx} sy${s.sy} u${s.u} v${s.v} tex(${tx},${ty})`);
    });
  }
  console.log('[saved]', OUT + '/face-uv-exact.json');
  ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
