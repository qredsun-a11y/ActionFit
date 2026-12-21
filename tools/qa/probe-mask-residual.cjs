/**
 * probe-mask-residual.cjs —— 探测机甲胸口前方"白色面罩护颚残余"的世界坐标范围（headless）
 *
 * 目标：现有碗状高度裁剪切的是 y > (1.78 - x²*3)，但胸口前方仍悬着一片白色面罩下半截（护颚）。
 * 本脚本按世界 bind 坐标 (modelMatrix*position) 对 vanguard_Mesh 顶点分桶，
 * 结合贴图颜色（采样顶点 UV 的像素）区分「白色面罩 / 蓝色内领 / 胸甲」，
 * 找出护颚残余独占的 x/y/z 区间，为 3D 包围盒裁剪盒定值。
 *
 * 用法：CDP_BASE=http://127.0.0.1:94xx node tools/qa/probe-mask-residual.cjs
 */
const boot = require('./cdp-boot.cjs');
(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9430' });
    const { ws: w, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
    ws = w;
    await send('Runtime.enable'); await send('Page.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    let ok = false;
    for (let i = 0; i < 30; i++) { await boot.sleep(1000); try { ok = await ev(`!!(window.MF&&MF.GLBAvatar)`); } catch (e) {} if (ok) break; }
    if (!ok) { console.log('FAIL: 未挂载'); return; }
    await ev(`(async function(){var av=MF.GLBAvatar;if(!av.isReady()){av.setGender('male');await av.init(document.getElementById('three-canvas'),'male');}var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,400));}av._poseActive=true;if(av._mixer)av._mixer.setTime(0);av._model.updateMatrixWorld(true);return 1;})()`);

    const info = await ev(`(function(){
      var av=MF.GLBAvatar;
      var body=null; av._model.traverse(function(o){if(o.isMesh&&o.name==='vanguard_Mesh')body=o;});
      if(!body) return JSON.stringify({err:'NO_BODY'});
      var g=body.geometry, pos=g.getAttribute('position'), uv=g.getAttribute('uv'), idx=g.index;
      var V=av._camera.position.constructor;
      // 贴图 → canvas 像素缓存
      var mat=Array.isArray(body.material)?body.material[0]:body.material;
      var px=null, img=mat.map&&mat.map.image;
      if(img){var cv=document.createElement('canvas');cv.width=img.width;cv.height=img.height;
        var cx=cv.getContext('2d',{willReadFrequently:true});cx.drawImage(img,0,0);px=cx.getImageData(0,0,img.width,img.height).data;}
      function colorAt(i){
        if(!px||!uv) return null;
        var u=uv.getX(i), v=uv.getY(i);
        var x=Math.min(img.width-1,Math.max(0,Math.round(u*(img.width-1))));
        var y=Math.min(img.height-1,Math.max(0,Math.round((1-v)*(img.height-1))));
        var o=(y*img.width+x)*4;
        return [px[o],px[o+1],px[o+2]];
      }
      // 分类：白(RGB都高且接近) / 蓝(B明显>R) / 肤(R>G>B,R高) / 深(都低)
      function cls(c){
        if(!c) return '?';
        var r=c[0],gg=c[1],b=c[2];
        if(r>185&&gg>185&&b>185) return 'white';
        if(b>r+25 && b>gg+10 && b>90) return 'blue';
        if(r>140&&r>gg+15&&gg>b) return 'skin';
        if(r<70&&gg<70&&b<90) return 'dark';
        return 'other';
      }
      // 遍历三角形：三顶点 bind 世界坐标质心 + 三顶点颜色类众数
      var n=pos.count, wx=new Float32Array(n),wy=new Float32Array(n),wz=new Float32Array(n);
      for(var i=0;i<n;i++){var v=new V(pos.getX(i),pos.getY(i),pos.getZ(i));
        // 关键：用 modelMatrix * position（蒙皮前 bind 世界坐标），与 shader 注入一致
        v.applyMatrix4(body.matrixWorld);
        wx[i]=v.x;wy[i]=v.y;wz[i]=v.z;}
      var out={counts:{},buckets:{}};
      var ic=idx?idx.count:n;
      for(var t=0;t+2<ic;t+=3){
        var a=idx?idx.getX(t):t,b=idx?idx.getX(t+1):t+1,c=idx?idx.getX(t+2):t+2;
        var cx=(wx[a]+wx[b]+wx[c])/3, cy=(wy[a]+wy[b]+wy[c])/3, cz=(wz[a]+wz[b]+wz[c])/3;
        // 只关心胸口前方领口区
        if(cy<1.45||cy>1.95) continue;
        if(Math.abs(cx)>0.30) continue;
        if(cz< -0.05) continue;
        var cnt={};[a,b,c].forEach(function(k){var q=cls(colorAt(k));cnt[q]=(cnt[q]||0)+1;});
        var dom=Object.keys(cnt).sort(function(x,y){return cnt[y]-cnt[x];})[0];
        out.counts[dom]=(out.counts[dom]||0)+1;
        // 按 y(0.02) × z(0.02) 分桶，记录每类的数量（聚焦 x≈0 正中 ±0.16）
        if(Math.abs(cx)>0.16) continue;
        var yk=(Math.round(cy*50)/50).toFixed(2), zk=(Math.round(cz*50)/50).toFixed(2);
        var key=dom+'|y'+yk+'|z'+zk;
        out.buckets[key]=(out.buckets[key]||0)+1;
      }
      return JSON.stringify(out);
    })()`);
    // 精简输出：counts + 白色/蓝色三角形在 y/z 的分布
    try {
      const d = JSON.parse(info);
      console.log('[counts]', JSON.stringify(d.counts));
      const rows = Object.entries(d.buckets || {})
        .map(([k,n]) => { const m = k.match(/^(\w+)\|y([\d.]+)\|z([\d.]+)$/); return m ? {c:m[1],y:+m[2],z:+m[3],n} : null; })
        .filter(Boolean).sort((a,b) => b.y - a.y || b.z - a.z);
      console.log('cls   y     z     n');
      rows.filter(r => r.c==='white'||r.c==='blue').forEach(r => console.log(`${r.c.padEnd(5)} ${r.y.toFixed(2)}  ${r.z.toFixed(2)}  ${r.n}`));
    } catch (e) { console.log('[raw]', info); }
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally { try { if (ws) ws.close(); } catch (e) {} try { boot.cleanup(); } catch (e) {} process.exit(process.exitCode || 0); }
})();
