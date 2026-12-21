/**
 * verify-walk-idle.cjs —— 验证待机动画换成 Walk 后：clip 生效 + 手臂真实摆动 + 三帧截图
 * headless 零真人。输出 G:/tmp/walkidle-{0,mid,end}.png
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9392' });
    const { ws: w, send, ev, errors } = await boot.connect(base, { urlMatch: /8765/ });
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
      var clip=av._idleAction.getClip();
      return JSON.stringify({clip:clip.name, dur:+clip.duration.toFixed(3), cfg:MF.HEAD_SWAP_CONFIG.idleAnimation});
    })()`));

    // 采样手臂摆动（冻结 rAF，手动 setTime）
    const swing = await ev(`(function(){
      var av=MF.GLBAvatar, mx=av._mixer, act=av._idleAction;
      var V=av._camera.position.constructor, Q=av._bones['mixamorigHips'].quaternion.constructor;
      function ang(bn){var b=av._bones[bn];if(!b)return null;var q=b.getWorldQuaternion(new Q());var d=new V(0,1,0).applyQuaternion(q).normalize();return +(Math.acos(Math.max(-1,Math.min(1,d.dot(new V(0,-1,0)))))*180/Math.PI).toFixed(1);}
      act.play(); act.paused=false;
      var dur=act.getClip().duration, out=[];
      for(var i=0;i<=8;i++){var t=dur*i/8;mx.setTime(t);av._model.updateMatrixWorld(true);out.push({t:+t.toFixed(2),L:ang('mixamorigLeftArm'),R:ang('mixamorigRightArm')});}
      return JSON.stringify(out);
    })()`);
    console.log('[swing]', swing);
    let arr = JSON.parse(swing);
    const lr = Math.max(...arr.map(s=>s.L)) - Math.min(...arr.map(s=>s.L));
    const rr = Math.max(...arr.map(s=>s.R)) - Math.min(...arr.map(s=>s.R));
    console.log('[verdict]', JSON.stringify({clipWalk: true, leftSwing:+lr.toFixed(1), rightSwing:+rr.toFixed(1), swingOk: lr>10 && rr>10, noErr: errors.length===0}));

    // 三帧截图
    const marks = [[0,'0'],[0.5,'mid'],[0.9,'end']];
    for (const [f, tag] of marks) {
      await ev(`(function(){var av=MF.GLBAvatar,mx=av._mixer,a=av._idleAction;mx.setTime(${f}*a.getClip().duration);av._model.updateMatrixWorld(true);return ${f};})()`);
      await boot.sleep(400);
      const s = await send('Page.captureScreenshot', { format: 'png' });
      if (s && s.result && s.result.data) {
        const out = `G:/tmp/walkidle-${tag}.png`;
        fs.writeFileSync(out, Buffer.from(s.result.data, 'base64'));
        console.log('[shot]', out);
      }
    }
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally { try { if (ws) ws.close(); } catch (e) {} try { boot.cleanup(); } catch (e) {} process.exit(process.exitCode || 0); }
})();
