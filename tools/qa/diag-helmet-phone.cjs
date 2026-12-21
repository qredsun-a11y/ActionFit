/**
 * diag-helmet-phone.cjs —— 机甲转正后诊断原生头盔/面罩遮挡：dump 头部区域网格与材质结构
 * 前置：adb forward tcp:19222；手机解锁 + Chrome 前台 8443；8443 服务在跑。
 * 输出：控制台 JSON（头部区域 mesh 名/材质名/包围盒/是否多材质）。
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
    let ready = false;
    for (let i = 0; i < 30; i++) {
      await boot.sleep(1000);
      try { ready = await ev(`!!document.getElementById('three-canvas') && !!window.MF && !!MF.GLBAvatar`); } catch (e) { ready = false; }
      if (ready) break;
    }
    if (!ready) { console.log('FAIL: 页面未就绪'); return; }
    await ev(`(async function(){
      var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); await new Promise(r=>setTimeout(r,2200)); }
      return 'OK';
    })()`);
    let mounted = false;
    for (let i = 0; i < 20; i++) { mounted = await ev(`!!(MF.GLBAvatar && MF.GLBAvatar._headSwapMounted)`); if (mounted) break; await boot.sleep(1000); }
    if (!mounted) { console.log('FAIL: 未挂载'); return; }

    const diag = await ev(`(function(){
      var av=MF.GLBAvatar, model=av._model, out={meshes:[],modelRotY:0};
      model.updateMatrixWorld(true);
      out.modelRotY=+model.rotation.y.toFixed(4);
      var V=model.position.constructor;
      function bb(o){
        var g=o.geometry; if(!g||!g.getAttribute('position')) return null;
        var pos=g.getAttribute('position'), v=new V(), mn=[1e9,1e9,1e9], mx=[-1e9,-1e9,-1e9];
        for(var i=0;i<pos.count;i++){ v.fromBufferAttribute(pos,i); o.localToWorld(v);
          mn[0]=Math.min(mn[0],v.x); mn[1]=Math.min(mn[1],v.y); mn[2]=Math.min(mn[2],v.z);
          mx[0]=Math.max(mx[0],v.x); mx[1]=Math.max(mx[1],v.y); mx[2]=Math.max(mx[2],v.z); }
        return {ymin:+mn[1].toFixed(3),ymax:+mx[1].toFixed(3),xmin:+mn[0].toFixed(3),xmax:+mx[0].toFixed(3),zmin:+mn[2].toFixed(3),zmax:+mx[2].toFixed(3)};
      }
      model.traverse(function(o){
        if(!o.isMesh) return;
        var b=bb(o); if(!b) return;
        var mats=Array.isArray(o.material)?o.material:[o.material];
        var mnames=mats.map(function(m){return (m&&m.name)||'?';});
        // 只关注头部区域（y 上缘 > 1.7）或名字含关键
        var n=(o.name||'').toLowerCase();
        if(b.ymax>1.7 || n.indexOf('head')>=0 || n.indexOf('visor')>=0 || n.indexOf('helmet')>=0){
          out.meshes.push({name:o.name||'?',isNew:!!(o.parent&&o.parent.name==='NewHeadGLB')||(o===av._newHead),
            multi:Array.isArray(o.material),matCount:mats.length,mats:mnames.slice(0,8),visible:o.visible,bb:b});
        }
      });
      out.visorMesh=av._visorMesh?av._visorMesh.name:null;
      return JSON.stringify(out);
    })()`);
    console.log('[diag]', diag);
  } catch (e) {
    console.error('FAIL:', e && (e.message || e));
    process.exitCode = 1;
  } finally { try { if (ws) ws.close(); } catch (e) {} }
})();
