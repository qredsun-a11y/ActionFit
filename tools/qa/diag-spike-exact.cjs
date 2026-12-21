/**
 * diag-spike-exact.cjs —— 精准定位白色护颈尖刺 vs 护颊块的实际世界坐标
 * 前置：adb forward tcp:19222 ...；手机解锁 + Chrome 前台 8443；8443 服务在跑。
 * 流程：禁缓存 reload → 初始化 avatar → 等挂载 →
 *   dump vanguard_Mesh 在护颈区域的顶点世界范围 + 护颊块/粗脖/颈环包围盒 →
 *   把护颊块临时染亮红线框 → 拉近相机拍特写。
 * 输出：控制台 JSON + G:/tmp/spike-exact.png
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');

const BASE = `http://127.0.0.1:${process.env.CDP_PORT || '19222'}`;
const OUT = 'G:/tmp/spike-exact.png';

async function shot(send, out) {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  if (s && s.result && s.result.data) {
    fs.writeFileSync(out, Buffer.from(s.result.data, 'base64'));
    console.log('[shot]', out);
  } else {
    console.log('[shot] FAILED', JSON.stringify(s).slice(0, 200));
    process.exitCode = 1;
  }
}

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
    if (!ready) { console.log('FAIL: 页面 30s 内未就绪'); return; }

    await ev(`(async function(){
      var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); await new Promise(r=>setTimeout(r,2000)); }
      document.querySelectorAll('.screen').forEach(function(s){ s.style.display='none'; });
      var game=document.getElementById('screen-game');
      if(game){ game.style.display='flex'; game.classList.add('active'); }
      ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){
        var e=document.getElementById(id); if(e) e.style.display='none';
      });
      var hud=document.querySelector('.hud'); if(hud) hud.style.display='none';
      document.querySelectorAll('.lil-gui').forEach(function(el){ el.style.display='none'; });
      var stage=c.parentNode;
      if(stage) stage.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.reset(); av.setVisible(true);
      c.style.display='block'; c.classList.add('active');
      try{ av.resize(innerWidth, innerHeight); }catch(e){}
      return 'OK';
    })()`);

    let mounted = false;
    for (let i = 0; i < 20; i++) {
      mounted = await ev(`!!(MF.GLBAvatar && MF.GLBAvatar._headSwapMounted)`);
      if (mounted) break;
      await boot.sleep(1000);
    }
    if (!mounted) { console.log('FAIL: 20s 内未挂载'); return; }

    const diag = await ev(`(function(){
      var av=MF.GLBAvatar, model=av._model, out={};
      model.updateMatrixWorld(true);
      // 找身体合并网格
      var body=null;
      model.traverse(function(o){ if(o.isMesh && o.name==='vanguard_Mesh') body=o; });
      // 借一个 Vector3 构造器（Three ESM 不挂全局，从现有对象拿）
      var proto = model.position;
      function worldBB(obj){
        if(!obj) return null;
        var g=obj.geometry; if(!g||!g.getAttribute('position')) return null;
        var pos=g.getAttribute('position'), v=proto.clone();
        var mn=[1e9,1e9,1e9], mx=[-1e9,-1e9,-1e9];
        for(var i=0;i<pos.count;i++){
          v.fromBufferAttribute(pos,i); obj.localToWorld(v);
          mn[0]=Math.min(mn[0],v.x); mn[1]=Math.min(mn[1],v.y); mn[2]=Math.min(mn[2],v.z);
          mx[0]=Math.max(mx[0],v.x); mx[1]=Math.max(mx[1],v.y); mx[2]=Math.max(mx[2],v.z);
        }
        return { xmin:+mn[0].toFixed(3),xmax:+mx[0].toFixed(3),ymin:+mn[1].toFixed(3),ymax:+mx[1].toFixed(3),zmin:+mn[2].toFixed(3),zmax:+mx[2].toFixed(3) };
      }
      // 尖刺区域顶点：右侧 |x| 0.10~0.26, y 1.72~1.94（按 y 分桶看 z 分布）
      if(body){
        var pos=body.geometry.getAttribute('position'), v=proto.clone(), buckets={}, ext=[];
        for(var i=0;i<pos.count;i++){
          v.fromBufferAttribute(pos,i); body.localToWorld(v);
          if(v.x>0.10 && v.x<0.27 && v.y>1.70 && v.y<1.95){
            var key=(Math.round(v.y*20)/20).toFixed(2);
            if(!buckets[key]) buckets[key]={n:0,xmax:-9,zmin:9,zmax:-9};
            var b=buckets[key]; b.n++; b.xmax=Math.max(b.xmax,v.x); b.zmin=Math.min(b.zmin,v.z); b.zmax=Math.max(b.zmax,v.z);
            if(v.x>0.18) ext.push([+v.x.toFixed(3),+v.y.toFixed(3),+v.z.toFixed(3)]);
          }
        }
        Object.keys(buckets).forEach(function(k){ var b=buckets[k]; buckets[k]={n:b.n,xmax:+b.xmax.toFixed(3),zmin:+b.zmin.toFixed(3),zmax:+b.zmax.toFixed(3)}; });
        out.bodySpikeBuckets=buckets;
        out.bodySpikeExtremes=ext.slice(0,40);
      }
      out.headBB = worldBB(av._newHead);
      out.neckBB = worldBB(av._neckLiner);
      out.ringBB = worldBB(av._collarRing);
      out.capsBB = (av._spikeCaps||[]).map(worldBB);
      out.modelScale = [+model.getWorldScale(proto.clone()).x.toFixed(4)];
      // 护颊块临时染亮红 + 线框，便于在特写里辨认位置
      (av._spikeCaps||[]).forEach(function(m){
        m.material.color.setHex(0xff0033);
        m.material.emissive && m.material.emissive.setHex(0x330000);
        m.material.wireframe=false;
      });
      return JSON.stringify(out);
    })()`);
    console.log('[diag]', diag);

    // 拉近相机拍护颈特写
    await ev(`(function(){
      var av=MF.GLBAvatar;
      av._camera.position.set(0,1.84,0.95);
      av._camera.lookAt(0,1.78,0.05);
      av._camera.updateProjectionMatrix();
      return 'close cam';
    })()`);
    await boot.sleep(700);
    await shot(send, OUT);
  } catch (e) {
    console.error('FAIL:', e && (e.message || e));
    console.error('提示：adb forward tcp:19222 ...；解锁手机、Chrome 切前台；8443 服务在跑');
    process.exitCode = 1;
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
  }
})();
