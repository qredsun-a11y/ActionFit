/**
 * dump-newhead-texture.cjs —— 导出 new_head.glb 的贴图到 G:/tmp（headless）
 * 用于看灰白脖颈片在贴图上的位置（是否有独立 UV 岛），决定改贴图 UV 而非切几何。
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || boot.DEFAULT_BASE });
    const { ws: w, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
    ws = w;
    await send('Runtime.enable'); await send('Page.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    let ok = false;
    for (let i = 0; i < 30; i++) { await boot.sleep(1000); try { ok = await ev(`!!(window.MF&&MF.GLBAvatar)`); } catch (e) {} if (ok) break; }
    if (!ok) { console.log('FAIL'); return; }
    await ev(`(async function(){var av=MF.GLBAvatar;if(!av.isReady()){av.setGender('male');await av.init(document.getElementById('three-canvas'),'male');}var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,400));}return 1;})()`);
    const dataUrl = await ev(`(function(){
      var mesh=null; MF.GLBAvatar._newHead.traverse(function(o){if(o.isMesh&&o.geometry)mesh=o;});
      var m=Array.isArray(mesh.material)?mesh.material[0]:mesh.material;
      if(!m.map||!m.map.image) return 'NO_MAP';
      var img=m.map.image;
      var cv=document.createElement('canvas'); cv.width=img.width; cv.height=img.height;
      cv.getContext('2d').drawImage(img,0,0);
      return cv.toDataURL('image/png');
    })()`);
    if (dataUrl && dataUrl.startsWith('data:image/png;base64,')) {
      const b64 = dataUrl.slice('data:image/png;base64,'.length);
      fs.writeFileSync('G:/tmp/newhead-texture.png', Buffer.from(b64, 'base64'));
      console.log('[dump] G:/tmp/newhead-texture.png');
    } else {
      console.log('[dump] FAIL', dataUrl);
    }
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally { try { if (ws) ws.close(); } catch (e) {} try { boot.cleanup(); } catch (e) {} process.exit(process.exitCode || 0); }
})();
