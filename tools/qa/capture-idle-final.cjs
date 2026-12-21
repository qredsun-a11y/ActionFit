/**
 * capture-idle-final.cjs —— 稳定态 Idle 待机截图：等动画稳定，相机对准实际角色中心
 * 输出：G:/tmp/idle-final-full.png / idle-final-close.png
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
      av.resize(innerWidth, innerHeight);
      return 'OK';
    })()`);

    // 等 Idle 稳定 2 秒，然后把相机对准实际（Idle 姿态）角色包围盒中心
    await boot.sleep(2000);
    const cam = await ev(`(function(){
      var av=MF.GLBAvatar, THREEbox=av._modelBox.constructor, V=av._model.position.constructor;
      av._model.updateMatrixWorld(true);
      var box=new THREEbox().setFromObject(av._model);
      var c=box.getCenter(new V()), size=box.getSize(new V());
      var fov=av._camera.fov*Math.PI/180;
      var dist=Math.max(size.y/(2*Math.tan(fov/2)), size.x/(2*Math.tan(fov/2)*av._camera.aspect))*1.15;
      av._camera.position.set(c.x, c.y, c.z+dist);
      av._camera.lookAt(c.x, c.y, c.z);
      av._camera.updateProjectionMatrix();
      return JSON.stringify({center:[+c.x.toFixed(3),+c.y.toFixed(3),+c.z.toFixed(3)],size:[+size.x.toFixed(3),+size.y.toFixed(3),+size.z.toFixed(3)],dist:+dist.toFixed(3)});
    })()`);
    console.log('[cam]', cam);
    await boot.sleep(300); await shot(send, 'G:/tmp/idle-final-full.png');

    // 近景：对准头部
    await ev(`(function(){
      var av=MF.GLBAvatar, V=av._model.position.constructor;
      var h=av._targetHeadBone; av._model.updateMatrixWorld(true);
      var hp=h?h.getWorldPosition(new V()):new V(0,1.8,0);
      av._camera.position.set(hp.x, hp.y+0.02, hp.z+1.25);
      av._camera.lookAt(hp.x, hp.y, hp.z);
      av._camera.updateProjectionMatrix();
      return 'close';
    })()`);
    await boot.sleep(300); await shot(send, 'G:/tmp/idle-final-close.png');
  } catch (e) { console.error('FAIL:', e && (e.message||e)); process.exitCode=1; }
  finally { try{if(ws)ws.close();}catch(e){} }
})();
