/**
 * probe-newhead-material.cjs —— 查 new_head node_0 材质细节：贴图/顶点色/组/属性
 * 目的是找能区分"灰白脖颈片"与"脸/下巴"的现成判据（vertexColor / UV / material group）。
 */
const boot = require('./cdp-boot.cjs');
(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9418' });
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
      var mesh=null; av._newHead.traverse(function(o){if(o.isMesh&&o.geometry)mesh=o;});
      var out={};
      if(mesh){
        var g=mesh.geometry, m=Array.isArray(mesh.material)?mesh.material[0]:mesh.material;
        out.attrs=Object.keys(g.attributes);
        out.groups=(g.groups||[]).length;
        out.index=g.index?g.index.count:null;
        out.materials=Array.isArray(mesh.material)?mesh.material.length:1;
        out.mat={
          type:m.type, color:m.color?('#'+m.color.getHexString()):null,
          hasMap:!!m.map, mapImage:m.map&&m.map.image?(m.map.image.width+'x'+m.map.image.height):null,
          vertexColors:!!m.vertexColors, roughness:m.roughness, metalness:m.metalness
        };
        // 顶点色抽样：低 y 区(灰白片) vs 脸区，看 color 是否不同
        var pos=g.getAttribute('position'), col=g.getAttribute('color');
        var V=av._camera.position.constructor;
        if(col){
          var low=[], high=[];
          for(var i=0;i<pos.count;i+=97){
            var v=new V(pos.getX(i),pos.getY(i),pos.getZ(i)); mesh.localToWorld(v);
            var c=[+col.getX(i).toFixed(2),+col.getY(i).toFixed(2),+col.getZ(i).toFixed(2)];
            if(v.y<1.79)low.push(c); else if(v.y>1.88)high.push(c);
          }
          out.colorLow=low.slice(0,12); out.colorHigh=high.slice(0,12);
        }
        // 贴图 UV：低 y 区 vs 脸区的 uv 范围
        var uv=g.getAttribute('uv');
        if(uv){
          var uvl=[], uvh=[];
          for(var i=0;i<pos.count;i+=97){
            var v=new V(pos.getX(i),pos.getY(i),pos.getZ(i)); mesh.localToWorld(v);
            var t=[+uv.getX(i).toFixed(2),+uv.getY(i).toFixed(2)];
            if(v.y<1.79)uvl.push(t); else if(v.y>1.88)uvh.push(t);
          }
          out.uvLowCount=uvl.length; out.uvHighCount=uvh.length;
          out.uvLowSample=uvl.slice(0,10); out.uvHighSample=uvh.slice(0,10);
        }
      }
      return JSON.stringify(out);
    })()`);
    console.log(info);
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally { try { if (ws) ws.close(); } catch (e) {} try { boot.cleanup(); } catch (e) {} process.exit(process.exitCode || 0); }
})();
