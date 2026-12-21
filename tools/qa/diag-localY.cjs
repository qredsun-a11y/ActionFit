/**
 * diag-localY.cjs —— 诊断 vanguard_Mesh  geometry 局部 Y 分布 + 相对 model 变换，
 * 为 onBeforeCompile 局部 Y discard 定阈值。只读。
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
      var body=null;
      av._model.traverse(function(o){if(o.isMesh&&o.name==='vanguard_Mesh')body=o;});
      if(!body) return 'NO_BODY';
      var pos=body.geometry.getAttribute('position');
      // geometry 局部 Y 分布：分桶统计
      var buckets={}, ymin=1e9, ymax=-1e9;
      for(var i=0;i<pos.count;i++){
        var y=pos.getY(i);
        ymin=Math.min(ymin,y); ymax=Math.max(ymax,y);
        var k=(Math.round(y*20)/20).toFixed(2);
        buckets[k]=(buckets[k]||0)+1;
      }
      // vanguard_Mesh 相对 model 的变换
      var lp=body.position, ls=body.scale, lr=body.rotation;
      return JSON.stringify({
        attrCount:pos.count,
        geomLocalY:{min:+ymin.toFixed(4),max:+ymax.toFixed(4)},
        meshLocalPos:[+lp.x.toFixed(4),+lp.y.toFixed(4),+lp.z.toFixed(4)],
        meshScale:[+ls.x.toFixed(4),+ls.y.toFixed(4),+ls.z.toFixed(4)],
        meshRot:[+lr.x.toFixed(4),+lr.y.toFixed(4),+lr.z.toFixed(4)],
        meshParent:body.parent?body.parent.name||body.parent.type:'?',
        modelScale:+av._model.scale.x.toFixed(4),
        buckets:Object.keys(buckets).filter(function(k){return +k>1.2&&+k<2.2;}).map(function(k){return [k,buckets[k]];}).sort(function(a,b){return +a[0]-+b[0];})
      });
    })()`);
    console.log('[info]', info);
  } catch(e){ console.error('FAIL', e.message); process.exitCode=1; }
  finally { try{if(ws)ws.close();}catch(e){} }
})();
