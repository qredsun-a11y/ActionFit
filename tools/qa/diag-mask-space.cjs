/**
 * diag-mask-space.cjs —— bind pose 下统计 vanguard_Mesh 顶点世界坐标分布，
 * 区分「脸前白色面罩」(正前方 Z 大、Y 高) 与「环绕白高领」(Z 正负都有、Y 较低)。
 * 为局部/世界复合裁剪 discard 定阈值。只读。
 */
const boot = require('./cdp-boot.cjs');
const BASE = `http://127.0.0.1:${process.env.CDP_PORT || '19222'}`;
(async () => {
  let ws;
  try {
    const { send, ev, pageUrl, ws: w } = await boot.connect(BASE, { urlMatch: /8443/ });
    ws = w;
    console.log('[cdp]', pageUrl);
    await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    let ready=false;
    for(let i=0;i<30;i++){await boot.sleep(1000);try{ready=await ev(`!!document.getElementById('three-canvas')&&!!window.MF&&!!MF.GLBAvatar`);}catch(e){}if(ready)break;}
    if(!ready){console.log('FAIL');return;}
    const info = await ev(`(async function(){
      var av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(document.getElementById('three-canvas'),'male'); await new Promise(r=>setTimeout(r,2200)); }
      // 停 Idle，恢复 bind pose
      if(av._idleAction) av._idleAction.stop();
      Object.keys(av._bones).forEach(function(n){var r=av._rest[n];if(r&&r.localQuat)av._bones[n].quaternion.copy(r.localQuat);});
      av._model.updateMatrixWorld(true);
      var body=null; av._model.traverse(function(o){if(o.isMesh&&o.name==='vanguard_Mesh')body=o;});
      if(!body) return 'NO_BODY';
      var V=av._model.position.constructor;
      var pos=body.geometry.getAttribute('position'), v=new V();
      var buckets={};
      for(var i=0;i<pos.count;i++){
        v.set(pos.getX(i),pos.getY(i),pos.getZ(i));
        body.localToWorld(v);
        if(v.y<1.55||v.y>2.15) continue;
        var k=(Math.round(v.y*20)/20).toFixed(2); // 0.05 分桶
        var b=buckets[k]||(buckets[k]={n:0,xmin:9,xmax:-9,zmin:9,zmax:-9,front:0});
        b.n++;
        b.xmin=Math.min(b.xmin,v.x); b.xmax=Math.max(b.xmax,v.x);
        b.zmin=Math.min(b.zmin,v.z); b.zmax=Math.max(b.zmax,v.z);
        if(Math.abs(v.x)<0.14 && v.z>0.03) b.front++; // 脸正前方中央区
      }
      var out=Object.keys(buckets).sort(function(a,c){return +a-+c;}).map(function(k){
        var b=buckets[k];
        return {y:k,n:b.n,x:[+b.xmin.toFixed(3),+b.xmax.toFixed(3)],z:[+b.zmin.toFixed(3),+b.zmax.toFixed(3)],frontCenter:b.front};
      });
      // 新头包围盒
      var nb=null; if(av._newHead){var box=new (av._modelBox.constructor)().setFromObject(av._newHead);nb={ymin:+box.min.y.toFixed(3),ymax:+box.max.y.toFixed(3),zmin:+box.min.z.toFixed(3),zmax:+box.max.z.toFixed(3)};}
      return JSON.stringify({buckets:out,newHeadBB:nb});
    })()`);
    console.log('[space]', info);
  } catch(e){ console.error('FAIL', e.message); process.exitCode=1; }
  finally { try{if(ws)ws.close();}catch(e){} }
})();
