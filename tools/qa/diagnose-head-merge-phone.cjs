/**
 * diagnose-head-merge-phone.cjs —— 诊断新头/原头融合 + 一次跑多档下移量截图
 * 前置：adb forward 19222；手机 Chrome 前台 8443。
 * 流程：连接(不 reload) → 初始化 avatar → dump 头部区域可见网格 →
 *       当前档 + py 候选档各截头部近景。
 * 输出：G:/tmp/merge-current.png / merge-py{0.15,0.12,0.09,0.06}.png
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
const BASE = `http://127.0.0.1:${process.env.CDP_PORT || '19222'}`;

async function shot(send, out) {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  if (s && s.result && s.result.data) {
    fs.writeFileSync(out, Buffer.from(s.result.data, 'base64'));
    console.log('[shot]', out);
  } else console.log('[shot] FAIL', out);
}

(async () => {
  let ws;
  try {
    const { send, ev, pageUrl, ws: w } = await boot.connect(BASE, { urlMatch: /8443/ });
    ws = w;
    console.log('[cdp]', pageUrl);
    await send('Runtime.enable'); await send('Page.enable');

    const init = await ev(`(async function(){
      var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); await new Promise(r=>setTimeout(r,2000)); }
      document.querySelectorAll('.screen').forEach(function(s){ s.style.display='none'; });
      var game=document.getElementById('screen-game'); if(game){ game.style.display='flex'; game.classList.add('active'); }
      ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){ var e=document.getElementById(id); if(e) e.style.display='none'; });
      var hud=document.querySelector('.hud'); if(hud) hud.style.display='none';
      document.querySelectorAll('.lil-gui').forEach(function(el){ el.style.display='none'; });
      var stage=c.parentNode; if(stage) stage.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.reset(); av.setVisible(true);
      c.style.display='block'; c.classList.add('active');
      try{ av.resize(innerWidth,innerHeight); }catch(e){}
      var t0=Date.now(); while(!av._headSwapMounted && Date.now()-t0<15000){ await new Promise(r=>setTimeout(r,500)); }
      return 'OK mounted='+!!av._headSwapMounted;
    })()`);
    console.log('[init]', init);

    // dump 头部区域(y>1.55)可见网格：名字 / 类型 / 世界 Y 范围
    const dump = await ev(`(function(){
      var av=MF.GLBAvatar, out=[], V=av._model.position.constructor, B=av._modelBox.constructor;
      av._model.updateWorldMatrix(true,true);
      av._model.traverse(function(m){
        if(!m.isMesh || !m.visible) return;
        var bb=new B().setFromObject(m);
        if(bb.max.y<1.50 || bb.min.y>2.10) return;
        out.push({
          name:(m.name||'(anon)').slice(0,40),
          parent:(m.parent&&m.parent.name||'').slice(0,30),
          ymin:+bb.min.y.toFixed(3), ymax:+bb.max.y.toFixed(3),
          zmid:+((bb.min.z+bb.max.z)/2).toFixed(3),
          isNew: !!(av._newHead && (m===av._newHead || av._newHead.getObjectById(m.id)))
        });
      });
      out.sort(function(a,b){ return b.ymax-a.ymax; });
      return JSON.stringify(out.slice(0,30));
    })()`);
    console.log('[dump]', dump);

    // 近景相机
    await ev(`(function(){ var av=MF.GLBAvatar; av._camera.position.set(0,1.82,1.15); av._camera.lookAt(0,1.80,0); av._camera.updateProjectionMatrix(); return 'ok'; })()`);

    await boot.sleep(500);
    await shot(send, 'G:/tmp/merge-current.png');

    for (const py of [0.15, 0.12, 0.09, 0.06]) {
      const applied = await ev(`(function(){
        var C=MF.HEAD_SWAP_CONFIG, av=MF.GLBAvatar;
        C.positionOffset.y=${py};
        av._applyHeadSwapTransform();
        return 'py='+C.positionOffset.y;
      })()`);
      console.log('[apply]', applied);
      await boot.sleep(500);
      await shot(send, `G:/tmp/merge-py${String(py).replace('.','')}.png`);
    }
    // 复原到烘焙值，免得留下临时状态
    await ev(`(function(){ var C=MF.HEAD_SWAP_CONFIG, av=MF.GLBAvatar; C.positionOffset.y=0.19; av._applyHeadSwapTransform(); return 'restored'; })()`);
  } catch (e) {
    console.error('FAIL:', e && (e.message || e));
    process.exitCode = 1;
  } finally { try { if (ws) ws.close(); } catch (e) {} }
})();
