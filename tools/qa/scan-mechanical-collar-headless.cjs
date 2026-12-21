/**
 * scan-mechanical-collar-headless.cjs —— headless 领口精修近景扫描
 * 目的：对比机械颈环开/关 + 多档 y/radius，确认：
 *   ① 下巴后方灰白残余圆领是否仍在（决定要不要微调裁剪盒）
 *   ② 白 V 领顶部锯齿是否被光滑几何盖住
 *   ③ 正中深蓝高领圈 + 胸口白 V 护领是否完整保留（不能被切）
 * 自举 headless Chrome，主动 init，固定近景相机对准领口。
 * 用法：CDP_BASE=http://127.0.0.1:9412 node tools/qa/scan-mechanical-collar-headless.cjs
 * 输出：G:/tmp/collar-{off,default-low,default,wide}.png
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');

(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9412' });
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
      var st=c.parentNode; if(st)st.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.reset(); av.setVisible(true); c.style.display='block'; c.classList.add('active');
      try{av.resize(innerWidth,innerHeight);}catch(e){}
      // 冻结 Idle 到 bind pose，避免动画相位影响对比
      av._poseActive=true; if(av._mixer)av._mixer.setTime(0); av._model.updateMatrixWorld(true);
      // GUI 异步创建：持续隐藏，截图前再清
      window.__hideGui=setInterval(function(){document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});},100);
      // 近景正对领口（y≈1.78）
      av._camera.position.set(0,1.84,0.86); av._camera.lookAt(0,1.80,0); av._camera.updateProjectionMatrix();
      return 'OK mounted='+!!av._headSwapMounted+' collar='+!!av._mechanicalCollar;
    })()`));

    // 档位：颈环可见性 + y + radius
    const levels = [
      { tag:'off',        vis:false, y:1.748, r:0.115 },
      { tag:'default',    vis:true,  y:1.748, r:0.115 },
      { tag:'y180',       vis:true,  y:1.800, r:0.125 },
      { tag:'y182',       vis:true,  y:1.820, r:0.135 },
      { tag:'y184',       vis:true,  y:1.840, r:0.145 },
    ];
    for (const lv of levels) {
      await ev(`(function(){var av=MF.GLBAvatar,C=MF.HEAD_SWAP_CONFIG,ring=av._mechanicalCollar;
        if(ring){ring.visible=${lv.vis};C.mechanicalCollar.y=${lv.y};C.mechanicalCollar.radius=${lv.r};
        av._applyMechanicalCollarTransform();}
        av._model.updateMatrixWorld(true);return C.mechanicalCollar.y;})()`);
      await boot.sleep(500);
      const s = await send('Page.captureScreenshot', { format: 'png' });
      if (s && s.result && s.result.data) {
        const out = `G:/tmp/collar-${lv.tag}.png`;
        fs.writeFileSync(out, Buffer.from(s.result.data, 'base64'));
        console.log('[shot]', out, `y=${lv.y} r=${lv.r} vis=${lv.vis}`);
      }
    }
    await ev(`clearInterval(window.__hideGui)`);
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally {
    try { if (ws) ws.close(); } catch (e) {}
    try { boot.cleanup(); } catch (e) {}
    process.exit(process.exitCode || 0);
  }
})();
