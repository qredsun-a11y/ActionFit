/**
 * diag-gray-collar-owner.cjs —— 判定"下巴两侧灰白残余领片"归属（headless）
 * 拍两张近景：①新头显示（基线）②新头隐藏。灰白片若在②消失→属于 new_head.glb；
 * 若仍在→属于 body（受 shader 裁剪）。同时验证 setInterval 持续隐藏 lil-gui 可避免挡脸。
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9415' });
    const { ws: w, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
    ws = w;
    await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    let mounted = false;
    for (let i = 0; i < 30; i++) { await boot.sleep(1000); try { mounted = await ev(`!!(window.MF&&MF.GLBAvatar)`); } catch (e) {} if (mounted) break; }
    if (!mounted) { console.log('FAIL'); return; }
    console.log('[init]', await ev(`(async function(){
      var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); }
      var t0=Date.now(); while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,400));}
      document.querySelectorAll('.screen').forEach(function(s){s.style.display='none';});
      var g=document.getElementById('screen-game'); if(g){g.style.display='flex';g.classList.add('active');}
      ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
      var hud=document.querySelector('.hud'); if(hud)hud.style.display='none';
      var st=c.parentNode; if(st)st.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.reset(); av.setVisible(true); c.style.display='block'; c.classList.add('active');
      try{av.resize(innerWidth,innerHeight);}catch(e){}
      av._poseActive=true; if(av._mixer)av._mixer.setTime(0); av._model.updateMatrixWorld(true);
      // GUI 异步创建：持续隐藏，截图前再清
      window.__hideGui=setInterval(function(){document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});},100);
      av._camera.position.set(0,1.80,0.92); av._camera.lookAt(0,1.76,0); av._camera.updateProjectionMatrix();
      return 'OK mounted='+!!av._headSwapMounted;
    })()`));

    const shots = [
      { tag:'head-on',  head:true,  collar:false },
      { tag:'head-off', head:false, collar:false },
    ];
    for (const s of shots) {
      await ev(`(function(){var av=MF.GLBAvatar;
        if(av._newHead)av._newHead.visible=${s.head};
        if(av._mechanicalCollar)av._mechanicalCollar.visible=${s.collar};
        av._model.updateMatrixWorld(true);return 1;})()`);
      await boot.sleep(500);
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      if (shot && shot.result && shot.result.data) {
        const out = `G:/tmp/grayowner-${s.tag}.png`;
        fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
        console.log('[shot]', out);
      }
    }
    await ev(`clearInterval(window.__hideGui)`);
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally { try { if (ws) ws.close(); } catch (e) {} try { boot.cleanup(); } catch (e) {} process.exit(process.exitCode || 0); }
})();
