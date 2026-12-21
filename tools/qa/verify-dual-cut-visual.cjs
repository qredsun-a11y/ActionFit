/**
 * verify-dual-cut-visual.cjs —— v8 前后双段裁剪 + 头部对位的视觉验证（2026-12-18）
 * 三视角截图：正面 / 侧前方（看前胸翘起白面罩 + 头坐进领子）/ 侧后方（看脑后白弧线）。
 * 档位：默认双段 vs 关掉前胸段（frontCutY 拉到与头颈同高）对比，验证前胸段确实在削白面罩。
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');

(async () => {
  const base = await boot.ensure();
  const { ws, send, ev, errors } = await boot.connect(base, { urlMatch: /8765/ });
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.reload', { ignoreCache: true });
  for (let i = 0; i < 30; i++) { await boot.sleep(1000); try { if (await ev(`!!(window.MF&&MF.GLBAvatar)`)) break; } catch (e) {} }

  await ev(`(async function(){
    var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
    if(!av.isReady()){av.setGender('male');await av.init(c,'male');}
    var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,300));}
    document.querySelectorAll('.screen').forEach(function(x){x.style.display='none';});
    var g=document.getElementById('screen-game');if(g){g.style.display='flex';g.classList.add('active');}
    ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
    var hud=document.querySelector('.hud');if(hud)hud.style.display='none';
    var st=c.parentNode;if(st)st.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
    av.reset();av.setVisible(true);c.style.display='block';c.classList.add('active');
    try{av.resize(innerWidth,innerHeight);}catch(e){}
    av._poseActive=true;if(av._mixer)av._mixer.setTime(0);av._model.updateMatrixWorld(true);
    if(!window.__hideGui)window.__hideGui=setInterval(function(){document.querySelectorAll('.lil-gui').forEach(function(e){e.style.display='none';});},100);
    window.__cam=function(mode){
      var cc=av._modelCenter||{x:0,z:0};
      if(mode==='front') av._camera.position.set(cc.x,1.80,cc.z+1.3);
      if(mode==='side')  av._camera.position.set(0.95,1.80,0.72);
      if(mode==='back')  av._camera.position.set(-0.75,1.85,-0.85);
      av._camera.lookAt(cc.x,1.78,cc.z);av._camera.updateProjectionMatrix();av._renderer.render(av._scene,av._camera);
    };
    return 'OK';
  })()`);

  // 档位：default=双段；noFront=前胸段失效(frontCutY 拉到头颈同高)；deepNeck=只动深度下限看脑后
  const def = await ev(`(function(){var b=MF.HEAD_SWAP_CONFIG.maskCutBox;return JSON.stringify({fz:b.frontMaskZ,fy:b.frontCutY,mz:b.minMaskZ});})()`);
  const d = JSON.parse(def);
  const configs = [
    { tag: 'default', fz: d.fz, fy: d.fy, mz: d.mz },
    { tag: 'nofront', fz: d.fz, fy: 1.77, mz: d.mz },
    { tag: 'widefront', fz: 0.12, fy: d.fy, mz: d.mz },
  ];
  const views = ['front', 'side', 'back'];
  for (const cfg of configs) {
    await ev(`(function(){var C=MF.HEAD_SWAP_CONFIG,b=C.maskCutBox;b.frontMaskZ=${cfg.fz};b.frontCutY=${cfg.fy};b.minMaskZ=${cfg.mz};if(MF.GLBAvatar._syncMaskBoxUniforms)MF.GLBAvatar._syncMaskBoxUniforms();return 1;})()`);
    for (const v of views) {
      await ev(`window.__cam('${v}')`);
      await boot.sleep(250);
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      if (shot && shot.result) {
        const out = 'G:/tmp/v8-' + cfg.tag + '-' + v + '.png';
        fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
        console.log('[shot]', out);
      }
    }
  }
  console.log('[errors]', JSON.stringify(errors.filter(e => /shader|glsl|compile/i.test(e))));
  await ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL:', e && e.message); process.exitCode = 1; })
  .finally(() => { try { boot.cleanup(); } catch (e) {} });
