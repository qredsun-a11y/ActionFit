/**
 * scan-head-angle.cjs —— 真机扫描 rotationOffset.x/y 几档 + 连拍确认面罩不复现
 * 不改源码，CDP 动态改配置后调 _applyHeadSwapTransform。
 * 输出：G:/tmp/headang-{a,b,c,d}.png + G:/tmp/headang-idle-{1,2,3}.png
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
    console.log('[cdp]', pageUrl);
    await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    let ready=false;
    for(let i=0;i<30;i++){await boot.sleep(1000);try{ready=await ev(`!!document.getElementById('three-canvas')&&!!window.MF&&!!MF.GLBAvatar`);}catch(e){}if(ready)break;}
    if(!ready){console.log('FAIL');return;}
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

    // 近景相机：沿用终验脚本的固定机位（能把脸拍成大特写）
    await ev(`(function(){
      var av=MF.GLBAvatar;
      av._camera.position.set(0,1.82,1.15);
      av._camera.lookAt(0,1.80,0); av._camera.updateProjectionMatrix();
      return 'cam';
    })()`);

    // 档位：x 略低头(正=低头需实测)、y 视线朝向
    const presets = {
      a: { x: 0, y: 0 },
      b: { x: 0.12, y: 0 },
      c: { x: 0.20, y: 0 },
      d: { x: 0.12, y: -0.15 },
    };
    for (const [k, p] of Object.entries(presets)) {
      await ev(`(function(){
        var av=MF.GLBAvatar, c=MF.HEAD_SWAP_CONFIG;
        c.rotationOffset.x=${p.x}; c.rotationOffset.y=${p.y};
        av._applyHeadSwapTransform();
        return '${k}';
      })()`);
      await boot.sleep(400);
      await shot(send, `G:/tmp/headang-${k}.png`);
    }

    // 恢复 x/y=0，连拍 3 帧不同 Idle 相位确认面罩不复现
    await ev(`(function(){var av=MF.GLBAvatar,c=MF.HEAD_SWAP_CONFIG;c.rotationOffset.x=0;c.rotationOffset.y=0;av._applyHeadSwapTransform();return 'reset';})()`);
    for (let i = 1; i <= 3; i++) {
      await boot.sleep(900);
      await shot(send, `G:/tmp/headang-idle-${i}.png`);
    }
  } catch (e) { console.error('FAIL:', e && (e.message||e)); process.exitCode=1; }
  finally { try{if(ws)ws.close();}catch(e){} }
})();
