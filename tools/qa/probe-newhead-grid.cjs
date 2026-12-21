/**
 * probe-newhead-grid.cjs —— 新头 node_0 低 y 区按 |x|×y 分格的顶点分布（headless）
 * 每格输出顶点数 + z 范围，用于找"下巴(居中靠前)"与"灰白脖颈片(两侧/靠后)"分离判据。
 */
const boot = require('./cdp-boot.cjs');
(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9417' });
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
      var mesh=null; av._newHead.traverse(function(o){if(o.isMesh&&o.geometry)mesh=o;});
      var out={grid:[]};
      if(mesh){
        var pos=mesh.geometry.getAttribute('position');
        var g={};
        for(var i=0;i<pos.count;i++){
          var v=new V(pos.getX(i),pos.getY(i),pos.getZ(i)); mesh.localToWorld(v);
          if(v.y<1.74||v.y>1.94) continue;
          var ax=Math.abs(v.x); if(ax>0.20) continue;
          var xk=(Math.round(ax*50)/50).toFixed(2), yk=(Math.round(v.y*50)/50).toFixed(2);
          var k=xk+'|'+yk;
          if(!g[k])g[k]={ax:+xk,n:0,zmin:9,zmax:-9};
          var c=g[k]; c.n++; c.zmin=Math.min(c.zmin,v.z); c.zmax=Math.max(c.zmax,v.z);
        }
        Object.keys(g).forEach(function(k){out.grid.push(Object.assign({k:k},g[k]));});
        out.grid.sort(function(a,b){return b.y||a.ax ? (b.k.split('|')[1]-a.k.split('|')[1])||(a.ax-b.ax) :0;});
      }
      return JSON.stringify(out);
    })()`);
    console.log(info);
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally { try { if (ws) ws.close(); } catch (e) {} try { boot.cleanup(); } catch (e) {} process.exit(process.exitCode || 0); }
})();
