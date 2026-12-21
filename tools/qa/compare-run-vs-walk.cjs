/**
 * compare-run-vs-walk.cjs —— headless 临时把待机切到 Run，截三帧对比摆臂视觉效果
 * 不改源码，仅运行时改 _idleAction 的 clip。输出 G:/tmp/runidle-{0,mid,end}.png
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9393' });
    const { ws: w, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
    ws = w;
    await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    let ok = false;
    for (let i = 0; i < 30; i++) { await boot.sleep(1000); try { ok = await ev(`!!(window.MF&&MF.GLBAvatar)`); } catch (e) {} if (ok) break; }
    if (!ok) { console.log('FAIL'); return; }
    console.log('[init]', await ev(`(async function(){
      var av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(document.getElementById('three-canvas'),'male'); }
      var t0=Date.now(); while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,400));}
      av._poseActive=true;
      document.querySelectorAll('.screen').forEach(function(s){s.style.display='none';});
      var g=document.getElementById('screen-game'); if(g){g.style.display='flex';g.classList.add('active');}
      ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
      var hud=document.querySelector('.hud'); if(hud)hud.style.display='none';
      window.__kill=setInterval(function(){document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});},100);
      var c=document.getElementById('three-canvas'); c.style.cssText='width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.setVisible(true); c.style.display='block'; c.classList.add('active');
      try{av.resize(innerWidth,innerHeight);}catch(e){}
      // 切到 Run clip（从 window.__gltf 需重新 load；这里从 idleAction 的 mixer._actions 找）
      if(!window.__gltf){
        var mods=await Promise.all([import('three'),import('three/addons/GLTFLoader.js')]);
        window.__gltf=await new Promise(function(res,rej){new mods[1].GLTFLoader().load('./assets/models/Soldier.glb',res,undefined,rej);});
      }
      var runClip=window.__gltf.animations.find(function(a){return a.name==='Run';});
      if(av._idleAction) av._idleAction.stop();
      av._idleAction=av._mixer.clipAction(runClip);
      av._idleAction.play(); av._idleAction.paused=false;
      return 'OK clip='+av._idleAction.getClip().name;
    })()`));
    for (const [f, tag] of [[0,'0'],[0.5,'mid'],[0.9,'end']]) {
      const info = await ev(`(function(){var av=MF.GLBAvatar,mx=av._mixer,a=av._idleAction;mx.setTime(${f}*a.getClip().duration);av._model.updateMatrixWorld(true);return +a.time.toFixed(2);})()`);
      await boot.sleep(400);
      const s = await send('Page.captureScreenshot', { format: 'png' });
      if (s && s.result && s.result.data) {
        const out = `G:/tmp/runidle-${tag}.png`;
        fs.writeFileSync(out, Buffer.from(s.result.data, 'base64'));
        console.log('[shot]', out, 't=' + info);
      }
    }
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally { try { if (ws) ws.close(); } catch (e) {} try { boot.cleanup(); } catch (e) {} process.exit(process.exitCode || 0); }
})();
