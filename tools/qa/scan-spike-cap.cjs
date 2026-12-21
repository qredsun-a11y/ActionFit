/**
 * scan-spike-cap.cjs —— 真机上动态试多档护颊块（不改源码、不反复 reload）
 * 前置：adb forward tcp:19222 ...；手机解锁 + Chrome 前台 8443；8443 服务在跑。
 * 说明：复用当前已挂载的 avatar，直接把 _spikeCaps mesh 摆到各档世界坐标/尺寸，
 *       相机聚焦护颈，每档拍一张，一次连接对比。
 * 输出：G:/tmp/spike-cap-A.png ... -D.png
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');

const BASE = `http://127.0.0.1:${process.env.CDP_PORT || '19222'}`;

async function shot(send, out) {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  if (s && s.result && s.result.data) {
    fs.writeFileSync(out, Buffer.from(s.result.data, 'base64'));
    console.log('[shot]', out);
  } else { console.log('[shot] FAILED', out); process.exitCode = 1; }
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
    if (!ready) { console.log('FAIL: 页面未就绪'); return; }
    await ev(`(async function(){
      var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); await new Promise(r=>setTimeout(r,2000)); }
      document.querySelectorAll('.screen').forEach(function(s){ s.style.display='none'; });
      var game=document.getElementById('screen-game'); if(game){ game.style.display='flex'; game.classList.add('active'); }
      ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){ var e=document.getElementById(id); if(e) e.style.display='none'; });
      var hud=document.querySelector('.hud'); if(hud) hud.style.display='none';
      document.querySelectorAll('.lil-gui').forEach(function(el){ el.style.display='none'; });
      var stage=c.parentNode; if(stage) stage.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.reset(); av.setVisible(true); c.style.display='block'; c.classList.add('active');
      try{ av.resize(innerWidth, innerHeight); }catch(e){}
      return 'OK';
    })()`);

    let mounted = false;
    for (let i = 0; i < 20; i++) {
      mounted = await ev(`!!(MF.GLBAvatar && MF.GLBAvatar._headSwapMounted)`);
      if (mounted) break;
      await boot.sleep(1000);
    }
    if (!mounted) { console.log('FAIL: 未挂载'); return; }

    // 相机聚焦护颈
    await ev(`(function(){ var av=MF.GLBAvatar; av._camera.position.set(0,1.82,1.0); av._camera.lookAt(0,1.80,0.05); av._camera.updateProjectionMatrix(); return 'cam'; })()`);

    // 档位：世界中心 xyz + 世界尺寸 whd
    const presets = {
      A: { x: 0.14, y: 1.82, z: 0.10, w: 0.13, h: 0.10, d: 0.13 },
      B: { x: 0.16, y: 1.81, z: 0.12, w: 0.15, h: 0.10, d: 0.13 },
      C: { x: 0.12, y: 1.83, z: 0.09, w: 0.12, h: 0.10, d: 0.12 },
      D: { x: 0.15, y: 1.82, z: 0.10, w: 0.18, h: 0.11, d: 0.14 },
    };

    for (const [key, p] of Object.entries(presets)) {
      const r = await ev(`(function(){
        var av=MF.GLBAvatar, model=av._model, caps=av._spikeCaps||[];
        model.updateMatrixWorld(true);
        var ws=model.getWorldScale(new av._camera.position.constructor()); // Vector3
        var wp=model.getWorldPosition(new av._camera.position.constructor());
        caps.forEach(function(m,idx){
          var sign = idx===0 ? 1 : -1;
          var p=${JSON.stringify(p)};
          // 世界 → 模型根局部
          m.position.set((sign*p.x-wp.x)/ws.x, (p.y-wp.y)/ws.y, (p.z-wp.z)/ws.z);
          var gp=m.geometry.parameters; // 原始 Box 尺寸
          m.scale.set((p.w/gp.width)/ws.x, (p.h/gp.height)/ws.y, (p.d/gp.depth)/ws.z);
          m.material.color.setHex(0x2a4a80);
          if(m.material.emissive) m.material.emissive.setHex(0x000000);
          m.visible=true;
        });
        return 'set '+${JSON.stringify(key)};
      })()`);
      console.log('[preset]', key, r);
      await boot.sleep(600);
      await shot(send, `G:/tmp/spike-cap-${key}.png`);
    }
  } catch (e) {
    console.error('FAIL:', e && (e.message || e));
    process.exitCode = 1;
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
  }
})();
