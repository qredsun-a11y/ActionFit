/**
 * probe-newhead-collar.cjs —— 量 new_head.glb 自带灰白脖颈片的世界坐标（headless）
 * 新头各 Mesh 顶点按世界 y 分桶，按材质颜色区分（灰白片 vs 皮肤脸/下巴），
 * 找一条能切掉灰白片又保住下巴 minimum-y 的高度线。
 */
const boot = require('./cdp-boot.cjs');
(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9416' });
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
      av._poseActive=true; if(av._mixer)av._mixer.setTime(0); av._model.updateMatrixWorld(true);
      var V=av._camera.position.constructor;
      var out={meshes:[]};
      if(av._newHead) av._newHead.traverse(function(o){
        if(!o.isMesh||!o.geometry) return;
        var pos=o.geometry.getAttribute('position'); if(!pos) return;
        var mat=Array.isArray(o.material)?o.material[0]:o.material;
        var col=mat&&mat.color?('#'+mat.color.getHexString()):'?';
        var rec={name:o.name||'(unnamed)',color:col,n:pos.count,yBuckets:{}};
        for(var i=0;i<pos.count;i++){
          var v=new V(pos.getX(i),pos.getY(i),pos.getZ(i)); o.localToWorld(v);
          var k=(Math.round(v.y*50)/50).toFixed(2);
          if(!rec.yBuckets[k])rec.yBuckets[k]=0;
          rec.yBuckets[k]++;
        }
        // y 范围
        var ys=Object.keys(rec.yBuckets).map(Number).sort(function(a,b){return a-b;});
        rec.yMin=ys[0]; rec.yMax=ys[ys.length-1];
        out.meshes.push(rec);
      });
      return JSON.stringify(out);
    })()`);
    console.log(info);
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally { try { if (ws) ws.close(); } catch (e) {} try { boot.cleanup(); } catch (e) {} process.exit(process.exitCode || 0); }
})();
