/**
 * probe-head-slices.cjs —— 探测 new_head.glb 在局部 z 各切片的 x/y 截面，
 * 判断脸部朝向与后脑位置，为后脑勺椭球的 position/scale 选默认值。只读。
 */
const boot = require('./cdp-boot.cjs');
(async () => {
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.reload', { ignoreCache: true });
  for (let i = 0; i < 30; i++) { await boot.sleep(1000); try { if (await ev(`!!(window.MF&&MF.GLBAvatar)`)) break; } catch (e) {} }
  const ret = await ev(`(async function(){
    var av=MF.GLBAvatar,c=document.getElementById('three-canvas');
    if(!av.isReady()){av.setGender('male');await av.init(c,'male');}
    var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,300));}
    var h=av._newHead,out=[];
    if(!h)return JSON.stringify({err:'no head'});
    h.traverse(function(o){
      if(!o.isMesh||!o.geometry)return;
      var p=o.geometry.attributes.position, n=p.count;
      // 按 z 分 9 档统计 x/y 范围与点数
      var bins={};
      for(var i=0;i<n;i++){
        var x=p.getX(i),y=p.getY(i),z=p.getZ(i);
        var k=Math.round((z+0.9)/0.1); // -0.9→0, 0→9
        if(!bins[k])bins[k]={z0:-0.9+k*0.1,n:0,minx:9,maxx:-9,miny:9,maxy:-9};
        var b=bins[k];b.n++;b.minx=Math.min(b.minx,x);b.maxx=Math.max(b.maxx,x);b.miny=Math.min(b.miny,y);b.maxy=Math.max(b.maxy,y);
      }
      out.push({name:o.name,verts:n,bins:bins});
    });
    return JSON.stringify(out);
  })()`);
  console.log(ret);
  await ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL:', e && e.message); process.exitCode = 1; });
