/**
 * probe-newhead-local.cjs —— 探测 new_head.glb 各 mesh 的【几何局部坐标】范围，
 * 为 headBottomCutY（vHeadLocalPos.y < 阈值 discard）选默认值。只读，不改任何东西。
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
    if(!h) return JSON.stringify({err:'no head'});
    h.updateMatrixWorld(true);
    h.traverse(function(o){
      if(!o.isMesh)return;
      var g=o.geometry; if(!g.boundingBox)g.computeBoundingBox();
      var bb=g.boundingBox;
      var mats=Array.isArray(o.material)?o.material:[o.material];
      out.push({
        name:o.name,
        min:{x:+bb.min.x.toFixed(4),y:+bb.min.y.toFixed(4),z:+bb.min.z.toFixed(4)},
        max:{x:+bb.max.x.toFixed(4),y:+bb.max.y.toFixed(4),z:+bb.max.z.toFixed(4)},
        nodePos:{x:+o.position.x.toFixed(4),y:+o.position.y.toFixed(4),z:+o.position.z.toFixed(4)},
        nodeScale:{x:+o.scale.x.toFixed(4),y:+o.scale.y.toFixed(4),z:+o.scale.z.toFixed(4)},
        mats:mats.map(function(m){return m?{name:m.name,color:m.color?m.color.getHexString():null,map:!!m.map}:null;})
      });
    });
    return JSON.stringify({meshCount:out.length,cfg:MF.HEAD_SWAP_CONFIG.maskCutBox,meshes:out});
  })()`);
  console.log(ret);
  await ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL:', e && e.message); process.exitCode = 1; });
