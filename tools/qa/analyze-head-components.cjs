/**
 * analyze-head-components.cjs —— 分析 new_head 网格的连通块，找灰角是否为独立块（headless）
 * 若灰角是独立连通块/小块，可离线按块删面（不伤脸）。输出每块顶点数 + 世界 y/x/z 范围。
 */
const boot = require('./cdp-boot.cjs');
(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9425' });
    const { ws: w, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
    ws = w;
    await send('Runtime.enable'); await send('Page.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    let ok = false;
    for (let i = 0; i < 30; i++) { await boot.sleep(1000); try { ok = await ev(`!!(window.MF&&MF.GLBAvatar)`); } catch (e) {} if (ok) break; }
    if (!ok) { console.log('FAIL'); return; }
    await ev(`(async function(){var av=MF.GLBAvatar;if(!av.isReady()){av.setGender('male');await av.init(document.getElementById('three-canvas'),'male');}var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,400));}av._poseActive=true;if(av._mixer)av._mixer.setTime(0);av._model.updateMatrixWorld(true);return 1;})()`);
    const info = await ev(`(function(){
      var mesh=null; MF.GLBAvatar._newHead.traverse(function(o){if(o.isMesh&&o.geometry&&o.geometry.getAttribute('position'))mesh=o;});
      if(!mesh) return 'NO_MESH';
      var g=mesh.geometry, pos=g.getAttribute('position'), idx=g.index;
      var V=MF.GLBAvatar._camera.position.constructor;
      var n=pos.count;
      // 世界坐标缓存
      var wx=new Float32Array(n),wy=new Float32Array(n),wz=new Float32Array(n);
      for(var i=0;i<n;i++){var v=new V(pos.getX(i),pos.getY(i),pos.getZ(i));mesh.localToWorld(v);wx[i]=v.x;wy[i]=v.y;wz[i]=v.z;}
      // 并查集
      var p=new Int32Array(n); for(var i=0;i<n;i++)p[i]=i;
      function find(x){while(p[x]!==x){p[x]=p[p[x]];x=p[x];}return x;}
      function uni(a,b){a=find(a);b=find(b);if(a!==b)p[b]=a;}
      var ic=idx?idx.count:n;
      for(var t=0;t+2<ic;t+=3){var a=idx?idx.getX(t):t,b=idx?idx.getX(t+1):t+1,c=idx?idx.getX(t+2):t+2;uni(a,b);uni(b,c);}
      // 汇总每根
      var comps={};
      for(var i=0;i<n;i++){var r=find(i),c=comps[r];if(!c)c=comps[r]={n:0,xmin:9,xmax:-9,ymin:9,ymax:-9,zmin:9,zmax:-9};
        c.n++;c.xmin=Math.min(c.xmin,wx[i]);c.xmax=Math.max(c.xmax,wx[i]);c.ymin=Math.min(c.ymin,wy[i]);c.ymax=Math.max(c.ymax,wy[i]);c.zmin=Math.min(c.zmin,wz[i]);c.zmax=Math.max(c.zmax,wz[i]);}
      var arr=Object.keys(comps).map(function(k){var c=comps[k];return {n:c.n,x:[+c.xmin.toFixed(3),+c.xmax.toFixed(3)],y:[+c.ymin.toFixed(3),+c.ymax.toFixed(3)],z:[+c.zmin.toFixed(3),+c.zmax.toFixed(3)]};});
      arr.sort(function(a,b){return b.n-a.n;});
      return JSON.stringify({totalVerts:n,totalComp:arr.length,comps:arr.slice(0,20)});
    })()`);
    console.log(info);
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally { try { if (ws) ws.close(); } catch (e) {} try { boot.cleanup(); } catch (e) {} process.exit(process.exitCode || 0); }
})();
