/**
 * diag-idle-offset.cjs —— 诊断 Idle 动画导致的角色偏移：对比 mixer 开/关时根节点与髋骨骼世界位置
 * 前置：adb forward tcp:19222；Chrome 前台 8443。
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
const BASE = `http://127.0.0.1:${process.env.CDP_PORT || '19222'}`;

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
    for (let i = 0; i < 30; i++) { await boot.sleep(1000); try { ready = await ev(`!!document.getElementById('three-canvas')&&!!window.MF&&!!MF.GLBAvatar`); } catch (e) {} if (ready) break; }
    if (!ready) { console.log('FAIL 未就绪'); return; }

    const info = await ev(`(async function(){
      var av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(document.getElementById('three-canvas'),'male'); await new Promise(r=>setTimeout(r,2200)); }
      var V=av._model.position.constructor;
      function dump(tag){
        av._model.updateMatrixWorld(true);
        var hips=av._bones['mixamorigHips'];
        var hp=hips.getWorldPosition(new V());
        var head=av._targetHeadBone;
        var hd=head?head.getWorldPosition(new V()):null;
        var box=new (av._modelBox.constructor)().setFromObject(av._model);
        var c=box.getCenter(new V());
        return {tag,modelPos:[+av._model.position.x.toFixed(3),+av._model.position.y.toFixed(3),+av._model.position.z.toFixed(3)],
          hipsWorld:[+hp.x.toFixed(3),+hp.y.toFixed(3),+hp.z.toFixed(3)],
          headWorld:hd?[+hd.x.toFixed(3),+hd.y.toFixed(3),+hd.z.toFixed(3)]:null,
          boxCenter:[+c.x.toFixed(3),+c.y.toFixed(3),+c.z.toFixed(3)],
          poseActive:av._poseActive, mixer:!!av._mixer};
      }
      var out=[];
      // mixer 状态
      out.push({mixer:!!av._mixer, idleAction:!!av._idleAction, clipTracks:av._idleAction?av._idleAction.getClip().tracks.length:0,
        trackNames:av._idleAction?av._idleAction.getClip().tracks.slice(0,6).map(t=>t.name):[]});
      // reset（会 play idle）
      av.reset(); await new Promise(r=>setTimeout(r,600));
      out.push(dump('afterReset/idlePlay'));
      // 停 mixer，手动回 bind
      if(av._idleAction) av._idleAction.stop();
      Object.keys(av._bones).forEach(function(n){var r=av._rest[n]; if(r&&r.localQuat) av._bones[n].quaternion.copy(r.localQuat);});
      av._model.updateMatrixWorld(true); await new Promise(r=>setTimeout(r,100));
      out.push(dump('mixerStop/bindPose'));
      return JSON.stringify(out);
    })()`);
    console.log('[info]', info);
  } catch (e) { console.error('FAIL:', e && (e.message || e)); process.exitCode = 1; }
  finally { try { if (ws) ws.close(); } catch (e) {} }
})();
