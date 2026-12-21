/**
 * scan-mask-cut-box.cjs —— headless 扫描 3D 面罩裁剪盒，验证挖除护颚且不伤蓝内领/胸甲
 * 动态改 6 个 uniform（走与 GUI 同一份 _maskBoxUniforms），近景连拍对比。
 * 用法：CDP_BASE=http://127.0.0.1:9433 node tools/qa/scan-mask-cut-box.cjs
 * 输出：G:/tmp/maskbox-*.png
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9433' });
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
      window.__hideGui=setInterval(function(){document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});},100);
      // 领口近景
      av._camera.position.set(0,1.78,0.82); av._camera.lookAt(0,1.74,0); av._camera.updateProjectionMatrix();
      return 'OK U='+!!av._maskBoxUniforms;
    })()`));

    // 每档：enabled + 6 边界。null 表示用配置默认
    // 关机械颈环，避免遮挡观察护颚残余
    await ev(`(function(){var av=MF.GLBAvatar;if(av._mechanicalCollar)av._mechanicalCollar.visible=false;return 1;})()`);
    // 碗状已切头盔上半，box 挖残留「深蓝碗 + 白色护颚面罩」，守住蓝领圈/白V护领/胸甲
    // 保胸甲：逐步上调 MinY，看胸甲黑洞何时消失、面罩残留何时出现（找折中）
    // SCAN_WHITE=1：固定扩宽盒（MinY 下压、X 扩宽），只扫白阈值——看白碎块清干净没有、蓝胸甲是否完好
    const whiteBox = [-0.22,0.22, 1.72,1.88, 0.10,0.20];
    // SCAN_LEVELS='[{"tag":"a","on":true,"b":[...],"w":0.45}]' 可临时扫任意档，无需改代码
    const envLevels = process.env.SCAN_LEVELS ? JSON.parse(process.env.SCAN_LEVELS) : null;
    const levels = envLevels || ((process.env.SCAN_WHITE === '1') ? [
      { tag:'white-off', on:false, b:whiteBox, w:0.45 },
      { tag:'w035', on:true, b:whiteBox, w:0.35 },
      { tag:'w045', on:true, b:whiteBox, w:0.45 },
      { tag:'w055', on:true, b:whiteBox, w:0.55 },
      { tag:'w065', on:true, b:whiteBox, w:0.65 },
    ] : [
      { tag:'off',  on:false, b:[0,0,0,0,0,0] },
      { tag:'y165', on:true,  b:[-0.12,0.12, 1.65,1.80, 0.06,0.20] },
      { tag:'y168', on:true,  b:[-0.12,0.12, 1.68,1.82, 0.06,0.20] },
      { tag:'y170', on:true,  b:[-0.14,0.14, 1.70,1.82, 0.08,0.20] },
      { tag:'y172', on:true,  b:[-0.12,0.12, 1.72,1.84, 0.10,0.20] },
    ]);
    for (const lv of levels) {
      await ev(`(function(){
        var av=MF.GLBAvatar, C=MF.HEAD_SWAP_CONFIG, U=av._maskBoxUniforms, b=C.maskCutBox;
        b.enabled=${lv.on};
        var v=${lv.b ? JSON.stringify(lv.b) : 'null'};
        if(v){b.minX=v[0];b.maxX=v[1];b.minY=v[2];b.maxY=v[3];b.minZ=v[4];b.maxZ=v[5];}
        if(${lv.w != null ? lv.w : 'null'} != null) b.whiteThreshold=${lv.w != null ? lv.w : 'null'};
        if(av._syncMaskBoxUniforms) av._syncMaskBoxUniforms();
        av._model.updateMatrixWorld(true);
        av._renderer.render(av._scene, av._camera);   // headless rAF 被节流：必须强制重绘，否则截图是缓存帧
        return 1;
      })()`);
      await boot.sleep(200);
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      if (shot && shot.result && shot.result.data) {
        const out = `G:/tmp/maskbox-${lv.tag}.png`;
        fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
        console.log('[shot]', out);
      }
    }
    await ev(`clearInterval(window.__hideGui)`);
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally { try { if (ws) ws.close(); } catch (e) {} try { boot.cleanup(); } catch (e) {} process.exit(process.exitCode || 0); }
})();
