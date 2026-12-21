/**
 * scan-idle-compare.cjs —— 同相机对比 bind(T pose) vs Idle 姿态，定位角色偏右的原因
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
const BASE = `http://127.0.0.1:${process.env.CDP_PORT || '19222'}`;
async function shot(send, out) {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  if (s && s.result && s.result.data) { fs.writeFileSync(out, Buffer.from(s.result.data, 'base64')); console.log('[shot]', out); }
}
(async () => {
  let ws;
  try {
    const { send, ev, pageUrl, ws: w } = await boot.connect(BASE, { urlMatch: /8443/ });
    ws = w;
    await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    let ready = false;
    for (let i = 0; i < 30; i++) { await boot.sleep(1000); try { ready = await ev(`!!document.getElementById('three-canvas')&&!!window.MF&&!!MF.GLBAvatar`); } catch (e) {} if (ready) break; }
    if (!ready) { console.log('FAIL'); return; }
    await ev(`(async function(){
      var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); await new Promise(r=>setTimeout(r,2200)); }
      document.querySelectorAll('.screen').forEach(function(s){s.style.display='none';});
      var game=document.getElementById('screen-game'); if(game){game.style.display='flex';game.classList.add('active');}
      ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
      var hud=document.querySelector('.hud'); if(hud)hud.style.display='none';
      document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});
      var stage=c.parentNode; if(stage)stage.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.reset(); av.setVisible(true); c.style.display='block'; c.classList.add('active');
      return 'OK';
    })()`);
    await boot.sleep(600);

    // 用与终验一致的全身相机
    await ev(`(function(){var av=MF.GLBAvatar;av.resize(innerWidth,innerHeight);return 'resize';})()`);

    // A: 停 mixer + bind pose
    await ev(`(function(){var av=MF.GLBAvatar; if(av._idleAction)av._idleAction.stop();
      Object.keys(av._bones).forEach(function(n){var r=av._rest[n];if(r&&r.localQuat)av._bones[n].quaternion.copy(r.localQuat);});
      av._model.updateMatrixWorld(true); return 'bind';})()`);
    await boot.sleep(300); await shot(send, 'G:/tmp/idle-cmp-bind.png');

    // B: 播 Idle
    await ev(`(function(){var av=MF.GLBAvatar; av._poseActive=false; if(av._idleAction){av._idleAction.reset();av._idleAction.play();} return 'idle';})()`);
    await boot.sleep(1500); await shot(send, 'G:/tmp/idle-cmp-idle.png');
  } catch (e) { console.error('FAIL:', e && (e.message||e)); process.exitCode=1; }
  finally { try { if(ws)ws.close(); }catch(e){} }
})();
