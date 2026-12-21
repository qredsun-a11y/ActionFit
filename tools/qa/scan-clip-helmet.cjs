/**
 * scan-clip-helmet.cjs —— 机甲转正后：CDP 注入裁剪平面去掉原生头盔，试多档 y 阈值截图
 * 不改源码，仅真机验证。前置：adb forward tcp:19222；手机解锁 + Chrome 前台 8443。
 * 输出：G:/tmp/clip-helmet-{180,186,192,none}.png
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
const BASE = `http://127.0.0.1:${process.env.CDP_PORT || '19222'}`;

async function shot(send, out) {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  if (s && s.result && s.result.data) { fs.writeFileSync(out, Buffer.from(s.result.data, 'base64')); console.log('[shot]', out); }
  else { console.log('[shot] FAILED', out); process.exitCode = 1; }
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
      if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); await new Promise(r=>setTimeout(r,2200)); }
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
    for (let i = 0; i < 20; i++) { mounted = await ev(`!!(MF.GLBAvatar && MF.GLBAvatar._headSwapMounted)`); if (mounted) break; await boot.sleep(1000); }
    if (!mounted) { console.log('FAIL: 未挂载'); return; }

    // 准备：缓存 vanguard_Mesh 材质、开 localClipping、拉近相机
    const prep = await ev(`(async function(){
      var av=MF.GLBAvatar, THREE=await import('three');
      var mat=null; av._model.traverse(function(o){ if(o.isMesh&&o.name==='vanguard_Mesh') mat=o.material; });
      window.__clipMat=mat; window.__THREE=THREE;
      av._renderer.localClippingEnabled=true;
      av._camera.position.set(0,1.85,1.0); av._camera.lookAt(0,1.82,0.05); av._camera.updateProjectionMatrix();
      return 'mat='+!!mat;
    })()`);
    console.log('[prep]', prep);

    // 先拍不裁剪基准
    await ev(`(function(){ window.__clipMat.clippingPlanes=null; window.__clipMat.needsUpdate=true; return 'none'; })()`);
    await boot.sleep(500);
    await shot(send, 'G:/tmp/clip-helmet-none.png');

    for (const y of [1.80, 1.86, 1.92]) {
      const r = await ev(`(function(){
        var T=window.__THREE, m=window.__clipMat;
        // 保留 y <= threshold：法线(0,-1,0), constant=threshold → -y+threshold>=0
        m.clippingPlanes=[new T.Plane(new T.Vector3(0,-1,0), ${y})];
        m.needsUpdate=true;
        return 'clip y<='+${y};
      })()`);
      console.log('[clip]', r);
      await boot.sleep(500);
      await shot(send, `G:/tmp/clip-helmet-${String(y).replace('.','')}.png`);
    }
  } catch (e) {
    console.error('FAIL:', e && (e.message || e));
    process.exitCode = 1;
  } finally { try { if (ws) ws.close(); } catch (e) {} }
})();
