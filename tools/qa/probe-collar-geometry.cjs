/**
 * probe-collar-geometry.cjs —— 量领口各部位世界坐标，给颈环挂载/裁剪定值（headless）
 * 输出：头骨/neck骨世界位置缩放、深蓝领圈与白V领交界附近的顶点 y/x/z 分桶。
 */
const boot = require('./cdp-boot.cjs');
(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9401' });
    const { ws: w, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
    ws = w;
    await send('Runtime.enable'); await send('Page.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    let ok = false;
    for (let i = 0; i < 30; i++) { await boot.sleep(1000); try { ok = await ev(`!!(window.MF&&MF.GLBAvatar)`); } catch (e) {} if (ok) break; }
    if (!ok) { console.log('FAIL'); return; }
    const info = await ev(`(async function(){
      var av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(document.getElementById('three-canvas'),'male'); }
      var t0=Date.now(); while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,400));}
      av._poseActive=true; av._mixer.setTime(0); av._model.updateMatrixWorld(true);
      var V=av._camera.position.constructor;
      var out={bones:{}};
      ['mixamorigHead','mixamorigNeck','mixamorigSpine2'].forEach(function(n){
        var b=av._bones[n]; if(!b) return;
        var p=b.getWorldPosition(new V()), s=b.getWorldScale(new V());
        out.bones[n]={pos:[+p.x.toFixed(3),+p.y.toFixed(3),+p.z.toFixed(3)],scale:+s.x.toFixed(4)};
      });
      out.targetHeadBone=av._targetHeadBone?av._targetHeadBone.name:null;
      // 量 vanguard_Mesh 顶点 bind 世界坐标：y 1.55~1.90 分桶，统计 x/z 范围
      var body=null; av._model.traverse(function(o){if(o.isMesh&&o.name==='vanguard_Mesh')body=o;});
      if(body){
        var pos=body.geometry.getAttribute('position');
        var buckets={}; // key: y取整到0.02
        for(var i=0;i<pos.count;i++){
          var v=new V(pos.getX(i),pos.getY(i),pos.getZ(i)); body.localToWorld(v);
          if(v.y<1.55||v.y>1.92) continue;
          var k=(Math.round(v.y*50)/50).toFixed(2);
          if(!buckets[k])buckets[k]={n:0,xmin:9,xmax:-9,zmin:9,zmax:-9};
          var b=buckets[k]; b.n++;
          b.xmin=Math.min(b.xmin,v.x);b.xmax=Math.max(b.xmax,v.x);
          b.zmin=Math.min(b.zmin,v.z);b.zmax=Math.max(b.zmax,v.z);
        }
        out.vertexBuckets=buckets;
      }
      return JSON.stringify(out);
    })()`);
    console.log(info);
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally { try { if (ws) ws.close(); } catch (e) {} try { boot.cleanup(); } catch (e) {} process.exit(process.exitCode || 0); }
})();
