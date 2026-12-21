/**
 * diag-collar-clip.cjs —— 对比 shader 裁剪开/关的领口特写，定位"下巴后灰白圆弧"该切哪
 * headless。输出 G:/tmp/collarclip-on.png / collarclip-off.png（特写机位）。
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9402' });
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
      av._poseActive=true; av._mixer.setTime(0); av._model.updateMatrixWorld(true);
      document.querySelectorAll('.screen').forEach(function(s){s.style.display='none';});
      var g=document.getElementById('screen-game'); if(g){g.style.display='flex';g.classList.add('active');}
      ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
      var hud=document.querySelector('.hud'); if(hud)hud.style.display='none';
      window.__kill=setInterval(function(){document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});},100);
      var c=document.getElementById('three-canvas'); c.style.cssText='width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.setVisible(true); c.style.display='block'; c.classList.add('active');
      try{av.resize(innerWidth,innerHeight);}catch(e){}
      // 特写机位聚焦下巴+领口
      av._camera.position.set(0,1.80,0.95); av._camera.lookAt(0,1.76,0); av._camera.updateProjectionMatrix();
      return 'OK';
    })()`);
    // on: 正常裁剪
    await boot.sleep(500);
    let s = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync('G:/tmp/collarclip-on.png', Buffer.from(s.result.data, 'base64'));
    console.log('[shot] on');
    // off: 把裁剪高度抬到 99（等效关闭裁剪）
    await ev(`(function(){var av=MF.GLBAvatar;av._neckCutUniform.value=99;return 'off';})()`);
    await boot.sleep(500);
    s = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync('G:/tmp/collarclip-off.png', Buffer.from(s.result.data, 'base64'));
    console.log('[shot] off');
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally { try { if (ws) ws.close(); } catch (e) {} try { boot.cleanup(); } catch (e) {} process.exit(process.exitCode || 0); }
})();
