/**
 * scan-side-curve-headless.cjs —— headless 扫描碗状切割 sideCurveFactor 多档近景
 * 目的：找能切平白 V 领两侧上翘白刺、又完整保留正中蓝领圈/白 V 领的 factor 默认值。
 * 自举 headless Chrome，主动 init，固定近景相机，动态改 _sideCurveUniform.value 连拍。
 * 输出：G:/tmp/sidecurve-{0p6,1p5,3p0,6p0}.png
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');

(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9371' });
    const { ws: w, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
    ws = w;
    await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    let mounted = false;
    for (let i = 0; i < 30; i++) {
      await boot.sleep(1000);
      try { mounted = await ev(`!!(window.MF&&MF.GLBAvatar)`); } catch (e) {}
      if (mounted) break;
    }
    if (!mounted) { console.log('FAIL: 未挂载'); return; }
    console.log('[init]', await ev(`(async function(){
      var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); }
      var t0=Date.now(); while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,400));}
      document.querySelectorAll('.screen').forEach(function(s){s.style.display='none';});
      var g=document.getElementById('screen-game'); if(g){g.style.display='flex';g.classList.add('active');}
      ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
      var hud=document.querySelector('.hud'); if(hud)hud.style.display='none';
      document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});
      var st=c.parentNode; if(st)st.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.reset(); av.setVisible(true); c.style.display='block'; c.classList.add('active');
      try{av.resize(innerWidth,innerHeight);}catch(e){}
      document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});
      av._camera.position.set(0,1.82,1.15); av._camera.lookAt(0,1.80,0); av._camera.updateProjectionMatrix();
      return 'OK mounted='+!!av._headSwapMounted;
    })()`));

    const levels = [[0.6,'0p6'],[1.5,'1p5'],[3.0,'3p0'],[6.0,'6p0']];
    for (const [v, tag] of levels) {
      await ev(`(function(){var av=MF.GLBAvatar;if(av._sideCurveUniform)av._sideCurveUniform.value=${v};return ${v};})()`);
      await boot.sleep(600);
      const s = await send('Page.captureScreenshot', { format: 'png' });
      if (s && s.result && s.result.data) {
        const out = `G:/tmp/sidecurve-${tag}.png`;
        fs.writeFileSync(out, Buffer.from(s.result.data, 'base64'));
        console.log('[shot]', out);
      }
    }
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally {
    try { if (ws) ws.close(); } catch (e) {}
    try { boot.cleanup(); } catch (e) {}
    process.exit(process.exitCode || 0);   // 强制退出，避免 headless 子进程残留挂住
  }
})();
