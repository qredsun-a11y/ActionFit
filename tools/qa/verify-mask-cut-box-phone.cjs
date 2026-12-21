/**
 * verify-mask-cut-box-phone.cjs —— 真机确认 3D 面罩裁剪盒（uniform/GUI/截图）
 * 前提：8443 HTTPS 在跑、adb forward 19222、手机解锁+人站摄像头前。
 * 一次连接：reload → init → 藏 UI/GUI → 读状态 → 默认态截图 → 现场开启 box 参考档截图。
 * 输出：G:/tmp/phone-box-default.png / G:/tmp/phone-box-on.png
 */
const boot = require('./cdp-boot.cjs');
const BASE = `http://127.0.0.1:${process.env.CDP_PORT || '19222'}`;

async function shot(send, out) {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  if (s && s.result && s.result.data) { require('fs').writeFileSync(out, Buffer.from(s.result.data, 'base64')); console.log('[shot]', out); }
  else console.log('[shot] FAILED', out);
}

(async () => {
  let ws;
  try {
    const { send, ev, pageUrl, ws: w, errors } = await boot.connect(BASE, { urlMatch: /8443/ });
    ws = w;
    console.log('[cdp]', pageUrl);
    await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });

    let ready = false;
    for (let i = 0; i < 30; i++) {
      await boot.sleep(1000);
      try { ready = await ev(`!!document.getElementById('three-canvas')&&!!window.MF&&!!MF.GLBAvatar`); } catch (e) {}
      if (ready) break;
    }
    if (!ready) { console.log('FAIL: 页面未就绪'); process.exitCode = 1; return; }

    const init = await ev(`(async function(){
      var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); }
      var t0=Date.now(); while(!av._headSwapMounted && Date.now()-t0<20000){ await new Promise(r=>setTimeout(r,400)); }
      document.querySelectorAll('.screen').forEach(function(s){ s.style.display='none'; });
      var game=document.getElementById('screen-game'); if(game){ game.style.display='flex'; game.classList.add('active'); }
      ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
      var hud=document.querySelector('.hud'); if(hud)hud.style.display='none';
      var stage=c.parentNode; if(stage) stage.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.reset(); av.setVisible(true); c.style.display='block'; c.classList.add('active');
      window.__killGui=setInterval(function(){ document.querySelectorAll('.lil-gui').forEach(function(el){ el.style.display='none'; }); }, 100);
      try{ c.style.width='100vw'; c.style.height='100vh'; av.resize(innerWidth, innerHeight); }catch(e){}
      if(av._mixer){ av._poseActive=true; av._mixer.setTime(0); }
      av._model.updateMatrixWorld(true);
      return JSON.stringify({ ready:av.isReady(), mounted:!!av._headSwapMounted, vw:innerWidth, vh:innerHeight });
    })()`);
    console.log('[init]', init);

    // 读状态：配置 + uniform + GUI 文件夹 + cacheKey
    const st = await ev(`(function(){
      var av=MF.GLBAvatar, C=MF.HEAD_SWAP_CONFIG, U=av._maskBoxUniforms;
      var boxes=[]; if(av._headGui&&av._headGui.folders) av._headGui.folders.forEach(function(f){ boxes.push(f.title||'?'); });
      var bMat=null; if(av._model) av._model.traverse(function(o){ if(o.isMesh&&o.name==='vanguard_Mesh'&&o.material) bMat=Array.isArray(o.material)?o.material[0]:o.material; });
      var u = U ? {minX:U.minX.value,maxX:U.maxX.value,minY:U.minY.value,maxY:U.maxY.value,minZ:U.minZ.value,maxZ:U.maxZ.value} : null;
      return JSON.stringify({
        cfg:C.maskCutBox, uniform:u,
        cacheKey: bMat&&bMat.customProgramCacheKey?bMat.customProgramCacheKey():null,
        guiFolders: boxes,
        headPos:C.positionOffset, neckCut:av._neckCutUniform?av._neckCutUniform.value:null,
        sideCurve:av._sideCurveUniform?av._sideCurveUniform.value:null,
        collar:!!av._mechanicalCollar
      });
    })()`);
    console.log('[state-default]', st);

    // 近景相机（领口），默认态截图
    await ev(`(function(){var av=MF.GLBAvatar,c=av._modelCenter||{x:0,z:0};av._camera.position.set(c.x,1.80,Math.min(av._camera.position.z,c.z+1.3));av._camera.lookAt(c.x,1.78,c.z);av._camera.updateProjectionMatrix();av._renderer.render(av._scene,av._camera);return 1;})()`);
    await ev(`(function(){if(window.__killGui)clearInterval(window.__killGui);document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});return 1;})()`);
    await boot.sleep(700);
    await shot(send, 'G:/tmp/phone-box-default.png');

    // 现场开启 box（参考 narrow2 初值），强制 render 后截图
    const onState = await ev(`(function(){
      var av=MF.GLBAvatar, C=MF.HEAD_SWAP_CONFIG, b=C.maskCutBox;
      b.enabled=true; b.minX=-0.12; b.maxX=0.12; b.minY=1.55; b.maxY=1.80; b.minZ=0.06; b.maxZ=0.20;
      if(av._syncMaskBoxUniforms) av._syncMaskBoxUniforms();
      av._model.updateMatrixWorld(true); av._renderer.render(av._scene,av._camera);
      var U=av._maskBoxUniforms;
      return JSON.stringify({enabled:b.enabled, uniform:{minY:U.minY.value,maxY:U.maxY.value,minZ:U.minZ.value,maxZ:U.maxZ.value}});
    })()`);
    console.log('[state-box-on]', onState);
    await boot.sleep(700);
    await shot(send, 'G:/tmp/phone-box-on.png');

    console.log('[errors]', JSON.stringify(errors.filter(e => /shader|glsl|program|compile|error/i.test(e))));
  } catch (e) {
    console.error('FAIL:', e && e.message);
    process.exitCode = 1;
  } finally { try { if (ws) ws.close(); } catch (e) {} }
})();
