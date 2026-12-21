/**
 * verify-female-headdown-phone.cjs —— 真机验证女性头部下移微调（y 0.015 → 0.008）
 * 前置：adb forward tcp:19222 localabstract:chrome_devtools_remote；Chrome 前台 https://...:8443/；8443 服务在跑。
 * 用法：node tools/qa/verify-female-headdown-phone.cjs
 * 输出：G:/tmp/headdown-female-close.png / G:/tmp/headdown-female-full.png
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');

const BASE = `http://127.0.0.1:${process.env.CDP_PORT || '19222'}`;
// 可选：临时覆盖女性头部 y（对比用），以及截图路径前缀
const OVERRIDE_Y = process.env.HEADDown_Y != null ? parseFloat(process.env.HEADDown_Y) : null;
const PREFIX = process.env.SHOT_PREFIX || 'G:/tmp/headdown-female';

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
      av.setGender('female');
      var t0=Date.now(); while(av._currentHeadGender!=='female'&&Date.now()-t0<8000){await new Promise(r=>setTimeout(r,200));}
      // 停掉体感驱动：手机摄像头在跑时 updateFromPose 每帧把角色推离基准位。
      // 关闭 pose 活跃标记并持续把根节点归位到 baseModelPos（覆盖驱动写入）。
      av._poseActive=false; av._lastPoseAt=0;
      if(window.__pinModel) clearInterval(window.__pinModel);
      window.__pinModel=setInterval(function(){
        try{ if(av._baseModelPos&&av._model) av._model.position.copy(av._baseModelPos); }catch(e){}
      },16);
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
      return 1;
    })()`);

    let mounted = false;
    for (let i = 0; i < 20; i++) {
      mounted = await ev(`!!(MF.GLBAvatar && MF.GLBAvatar._headSwapMounted)`);
      if (mounted) break;
      await boot.sleep(1000);
    }
    if (!mounted) { console.log('FAIL: 20s 内未挂载'); return; }

    const check = await ev(`(function(){
      var av=MF.GLBAvatar, C=MF.HEAD_SWAP_CONFIG.GENDER_HEAD_CONFIG.female;
      return JSON.stringify({gender:av._currentHeadGender, scale:C.scale,
        pos:C.positionOffset, rot:C.rotationOffset,
        url:C.url, mounted:av._headSwapMounted});
    })()`);
    console.log('[femaleCfg]', check);

    // 临时覆盖 y（对比用）
    if (OVERRIDE_Y != null) {
      const ov = await ev(`(function(){var C=MF.HEAD_SWAP_CONFIG.GENDER_HEAD_CONFIG.female,av=MF.GLBAvatar;C.positionOffset.y=${OVERRIDE_Y};av._applyHeadSwapTransform();return C.positionOffset.y;})()`);
      console.log('[overrideY]', ov);
    }

    // 头部近景
    await ev(`(function(){var av=MF.GLBAvatar;av._camera.position.set(0,1.82,1.15);av._camera.lookAt(0,1.80,0);av._camera.updateProjectionMatrix();return 1;})()`);
    await boot.sleep(700);
    await shot(send, PREFIX + '-close.png');

    // 全身
    await ev(`(function(){var av=MF.GLBAvatar;av._camera.position.set(0,1.1,3.4);av._camera.lookAt(0,1.0,0);av._camera.updateProjectionMatrix();try{av.resize(innerWidth,innerHeight);}catch(e){}return 1;})()`);
    await boot.sleep(700);
    await shot(send, PREFIX + '-full.png');
  } catch (e) {
    console.error('FAIL:', e && (e.message || e));
    process.exitCode = 1;
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
  }
})();
