/**
 * final-verify-head-swap-phone.cjs —— 真机终验：验证烘焙进 avatar-glb.js 的配置（不覆盖）
 * 前置：adb forward tcp:19222 ...；手机解锁 + Chrome 前台 https://...:8443/；8443 服务在跑。
 * 流程：禁缓存 reload → 等页面就绪 → 初始化 avatar → 轮询 new_head 挂接 →
 *       读取实际生效的 MF.HEAD_SWAP_CONFIG（烘焙值）→ 校验贴图/挂接节点 →
 *       隐藏 UI → 全身档 + 头部近景档各截一张。
 * 用法：node tools/qa/final-verify-head-swap-phone.cjs
 * 输出：G:/tmp/final-head-full.png / G:/tmp/final-head-close.png
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');

const BASE = `http://127.0.0.1:${process.env.CDP_PORT || '19222'}`;
const FULL = 'G:/tmp/final-head-full.png';
const CLOSE = 'G:/tmp/final-head-close.png';

async function shot(send, out) {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  if (s && s.result && s.result.data) {
    fs.writeFileSync(out, Buffer.from(s.result.data, 'base64'));
    console.log('[shot]', out);
  } else {
    console.log('[shot] FAILED', JSON.stringify(s).slice(0, 200));
    process.exitCode = 1;
  }
}

(async () => {
  let ws;
  try {
    const { send, ev, pageUrl, ws: w } = await boot.connect(BASE, { urlMatch: /8443/ });
    ws = w;
    console.log('[cdp]', pageUrl);
    await send('Runtime.enable'); await send('Page.enable');
    await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });  // 防真机缓存旧 GLB 白模
    await send('Page.reload', { ignoreCache: true });

    let ready = false;
    for (let i = 0; i < 30; i++) {
      await boot.sleep(1000);
      try { ready = await ev(`!!document.getElementById('three-canvas') && !!window.MF && !!MF.GLBAvatar`); } catch (e) { ready = false; }
      if (ready) break;
    }
    if (!ready) { console.log('FAIL: 页面 30s 内未就绪'); return; }

    const init = await ev(`(async function(){
      var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); await new Promise(r=>setTimeout(r,2000)); }
      document.querySelectorAll('.screen').forEach(function(s){ s.style.display='none'; });
      var game=document.getElementById('screen-game');
      if(game){ game.style.display='flex'; game.classList.add('active'); }
      ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){
        var e=document.getElementById(id); if(e) e.style.display='none';
      });
      var hud=document.querySelector('.hud'); if(hud) hud.style.display='none';
      document.querySelectorAll('.lil-gui').forEach(function(el){ el.style.display='none'; });
      var stage=c.parentNode;
      if(stage) stage.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.reset(); av.setVisible(true);
      c.style.display='block'; c.classList.add('active');
      try{ av.resize(innerWidth, innerHeight); }catch(e){}
      return 'OK ready='+av.isReady();
    })()`);
    console.log('[init]', init);

    let mounted = false;
    for (let i = 0; i < 20; i++) {
      mounted = await ev(`!!(MF.GLBAvatar && MF.GLBAvatar._headSwapMounted)`);
      if (mounted) break;
      await boot.sleep(1000);
    }
    if (!mounted) { console.log('FAIL: 20s 内未挂载'); return; }

    // 校验：读实际生效配置、挂接骨骼、贴图、旧头隐藏、GUI 状态
    const check = await ev(`(function(){
      var av=MF.GLBAvatar, out={};
      out.config=JSON.parse(JSON.stringify(MF.HEAD_SWAP_CONFIG));
      var b=av._targetHeadBone; out.bone=b?b.name:null;
      var mats=[]; if(av._newHead) av._newHead.traverse(function(m){
        if(m.isMesh&&m.material) mats.push({name:m.name||'?',hasMap:!!m.material.map});
      });
      out.meshes=mats;
      out.oldHeadHidden=!!(av._headSprite&&!av._headSprite.visible);
      out.guiPresent=!!document.querySelector('.lil-gui');
      out.cameraZ=+av._camera.position.z.toFixed(3);
      return JSON.stringify(out);
    })()`);
    console.log('[check]', check);

    // 全身档
    await boot.sleep(500);
    await shot(send, FULL);

    // 头部近景档
    await ev(`(function(){
      var av=MF.GLBAvatar;
      av._camera.position.set(0,1.82,1.15);
      av._camera.lookAt(0,1.80,0);
      av._camera.updateProjectionMatrix();
      return 'close cam set';
    })()`);
    await boot.sleep(600);
    await shot(send, CLOSE);
  } catch (e) {
    console.error('FAIL:', e && (e.message || e));
    console.error('提示：adb forward tcp:19222 localabstract:chrome_devtools_remote；解锁手机、Chrome 切前台；8443 服务在跑');
    process.exitCode = 1;
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
  }
})();
