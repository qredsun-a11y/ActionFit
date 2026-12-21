/**
 * diag-arm-facing.cjs —— 验证「手臂贴身 vs 外张」是否由模型旋转 modelRotationY 0 vs π 造成
 * 同一 Idle 相位 t=0，分别设 model.rotation.y=0 / π 截图对比。headless 零真人。
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9383' });
    const { ws: w, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
    ws = w;
    await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    let ok = false;
    for (let i = 0; i < 30; i++) { await boot.sleep(1000); try { ok = await ev(`!!(window.MF&&MF.GLBAvatar)`); } catch (e) {} if (ok) break; }
    if (!ok) { console.log('FAIL'); return; }
    await ev(`(async function(){
      var av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(document.getElementById('three-canvas'),'male'); }
      var t0=Date.now(); while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,400));}
      av._poseActive=true;
      document.querySelectorAll('.screen').forEach(function(s){s.style.display='none';});
      var g=document.getElementById('screen-game'); if(g){g.style.display='flex';g.classList.add('active');}
      ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
      var hud=document.querySelector('.hud'); if(hud)hud.style.display='none';
      window.__kill=setInterval(function(){document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});},100);
      var c=document.getElementById('three-canvas'); c.style.cssText='width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.setVisible(true); c.style.display='block'; c.classList.add('active');
      try{av.resize(innerWidth,innerHeight);}catch(e){}
      av._mixer.setTime(0); av._model.updateMatrixWorld(true);
      return 'OK';
    })()`);

    for (const [ry, tag] of [[Math.PI,'pi'],[0,'zero']]) {
      await ev(`(function(){var av=MF.GLBAvatar;av._model.rotation.y=${ry};av._model.updateMatrixWorld(true);return ${ry};})()`);
      await boot.sleep(400);
      const s = await send('Page.captureScreenshot', { format: 'png' });
      if (s && s.result && s.result.data) {
        const out = `G:/tmp/armfacing-${tag}.png`;
        fs.writeFileSync(out, Buffer.from(s.result.data, 'base64'));
        console.log('[shot]', out);
      }
    }
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally { try { if (ws) ws.close(); } catch (e) {} try { boot.cleanup(); } catch (e) {} process.exit(process.exitCode || 0); }
})();
