/**
 * verify-mask-trim-phone.cjs —— 真机确认本轮视觉微调（领口毛刺/下巴/居中）
 * 改：机甲材质不透明+写深度、neckCutHeight 1.78、头 y+0.008 / x-0.003。
 * 一次连接：reload → init → 等挂载 → 藏 UI+GUI → av.resize → 全身+近景截图。
 * 输出：G:/tmp/masktrim-full.png / G:/tmp/masktrim-close.png
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
const BASE = `http://127.0.0.1:${process.env.CDP_PORT || '19222'}`;

async function shot(send, out) {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  if (s && s.result && s.result.data) { fs.writeFileSync(out, Buffer.from(s.result.data, 'base64')); console.log('[shot]', out); }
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
      document.querySelectorAll('.lil-gui').forEach(function(el){ el.style.display='none'; });
      var stage=c.parentNode; if(stage) stage.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.reset(); av.setVisible(true); c.style.display='block'; c.classList.add('active');
      // ★ GUI 是异步 import 创建的，init 时可能还没生成 → 装一个定时器持续隐藏，截图前才停
      window.__killGui=setInterval(function(){ document.querySelectorAll('.lil-gui').forEach(function(el){ el.style.display='none'; }); }, 100);
      document.querySelectorAll('.lil-gui').forEach(function(el){ el.style.display='none'; });
      // 让 canvas 铺满视口后走游戏自己的 resize（历史上取景正确），只额外顶掉 UI 遮挡
      try{ c.style.width='100vw'; c.style.height='100vh'; av.resize(innerWidth, innerHeight); }catch(e){}
      return JSON.stringify({ ready:av.isReady(), mounted:!!av._headSwapMounted, vw:innerWidth, vh:innerHeight });
    })()`);
    console.log('[init]', init);

    const st = await ev(`(function(){
      var av=MF.GLBAvatar;
      var b=null; if(av._model) av._model.traverse(function(o){ if(o.isMesh&&o.name==='vanguard_Mesh'&&o.material) b=Array.isArray(o.material)?o.material[0]:o.material; });
      return JSON.stringify({
        neckCut: av._neckCutUniform?av._neckCutUniform.value:null,
        sideCurve: av._sideCurveUniform?av._sideCurveUniform.value:null,
        transparent: b?b.transparent:null, depthWrite: b?b.depthWrite:null,
        pos: MF.HEAD_SWAP_CONFIG.positionOffset
      });
    })()`);
    console.log('[state]', st);

    // 截图前最后一次清 GUI 并停定时器
    await ev(`(function(){if(window.__killGui)clearInterval(window.__killGui);document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});return 'gui-cleared';})()`);
    await boot.sleep(800);
    await shot(send, 'G:/tmp/masktrim-full.png');

    // 更近的特写：在 resize 后相机基础上把 z 拉近聚焦领口
    await ev(`(function(){var av=MF.GLBAvatar,c=av._modelCenter||{x:0,z:0};var z=av._camera.position.z;av._camera.position.set(c.x,1.80,Math.min(z,c.z+1.3));av._camera.lookAt(c.x,1.78,c.z);av._camera.updateProjectionMatrix();return 'cam z='+av._camera.position.z.toFixed(2);})()`);
    await boot.sleep(700);
    await shot(send, 'G:/tmp/masktrim-close.png');
    console.log('[errors]', JSON.stringify(errors));
  } catch (e) {
    console.error('FAIL:', e && e.message);
    process.exitCode = 1;
  } finally { try { if (ws) ws.close(); } catch (e) {} }
})();
