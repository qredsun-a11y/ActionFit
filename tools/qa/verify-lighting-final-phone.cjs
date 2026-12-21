/**
 * verify-lighting-final-phone.cjs —— 真机终验：光影氛围增强 + 调试面板默认关闭（最终上线收尾）
 * 前置：adb forward tcp:19222 localabstract:chrome_devtools_remote；手机解锁 + Chrome 前台 https://...:8443/；8443 服务在跑。
 * 流程：禁缓存 reload → 等就绪（此时读取 GUI 是否存在，验证 enableDebugGui=false）→
 *       初始化 avatar → 读取光源/阴影配置 → 隐藏 UI → 男/女 全身 + 头部近景各截图。
 * 用法：node tools/qa/verify-lighting-final-phone.cjs
 * 输出：G:/tmp/light-male-full.png / light-male-close.png / light-female-full.png / light-female-close.png
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');

const BASE = `http://127.0.0.1:${process.env.CDP_PORT || '19222'}`;
const OUT = {
  maleFull: 'G:/tmp/light-male-full.png',
  maleClose: 'G:/tmp/light-male-close.png',
  femaleFull: 'G:/tmp/light-female-full.png',
  femaleClose: 'G:/tmp/light-female-close.png',
};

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
    await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });

    let ready = false;
    for (let i = 0; i < 30; i++) {
      await boot.sleep(1000);
      try { ready = await ev(`!!document.getElementById('three-canvas') && !!window.MF && !!MF.GLBAvatar`); } catch (e) { ready = false; }
      if (ready) break;
    }
    if (!ready) { console.log('FAIL: 页面 30s 内未就绪'); return; }

    // ★ 关键：在任何隐藏 UI 操作之前，读取 GUI 默认状态 + enableDebugGui 配置
    const guiCheck = await ev(`(function(){
      var C=MF.HEAD_SWAP_CONFIG;
      return JSON.stringify({
        enableDebugGui: C.enableDebugGui,
        guiDom: !!document.querySelector('.lil-gui'),
        guiObj: !!(MF.GLBAvatar && MF.GLBAvatar._headGui)
      });
    })()`);
    console.log('[guiDefault]', guiCheck);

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
      // 双保险：即便有历史 GUI 残留也隐藏（不影响上面读取的默认状态判定）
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

    // 读取场景光源 / 阴影配置
    const light = await ev(`(function(){
      var av=MF.GLBAvatar, out={lights:[],shadow:null,bodyCast:0,bodyReceive:0,headCast:0,headReceive:0};
      av._scene.traverse(function(o){
        if(o.isAmbientLight) out.lights.push({type:'Ambient',color:'#'+o.color.getHexString(),intensity:o.intensity});
        else if(o.isHemisphereLight) out.lights.push({type:'Hemi',color:'#'+o.color.getHexString(),intensity:o.intensity});
        else if(o.isDirectionalLight) out.lights.push({type:'Dir',color:'#'+o.color.getHexString(),intensity:o.intensity,
          pos:[o.position.x,o.position.y,o.position.z],cast:o.castShadow});
      });
      av._scene.traverse(function(o){
        if(!o.isDirectionalLight || !o.castShadow) return;
        out.shadow={bias:o.shadow.bias,normalBias:o.shadow.normalBias};
      });
      if(av._model) av._model.traverse(function(m){ if(m.isMesh){ if(m.castShadow)out.bodyCast++; if(m.receiveShadow)out.bodyReceive++; }});
      if(av._newHead) av._newHead.traverse(function(m){ if(m.isMesh){ if(m.castShadow)out.headCast++; if(m.receiveShadow)out.headReceive++; }});
      out.shadowMapEnabled=!!(av._renderer&&av._renderer.shadowMap.enabled);
      return JSON.stringify(out);
    })()`);
    console.log('[lighting]', light);

    // 全身档（男）
    await boot.sleep(600);
    await shot(send, OUT.maleFull);
    // 头部近景档（男）
    await ev(`(function(){var av=MF.GLBAvatar;av._camera.position.set(0,1.82,1.15);av._camera.lookAt(0,1.80,0);av._camera.updateProjectionMatrix();return 1;})()`);
    await boot.sleep(600);
    await shot(send, OUT.maleClose);

    // 切女性 + 复位全身相机
    const sw = await ev(`(async function(){
      var av=MF.GLBAvatar;
      av._camera.position.set(0,1.1,3.4);av._camera.lookAt(0,1.0,0);av._camera.updateProjectionMatrix();
      av.setGender('female');
      var t0=Date.now(); while(av._currentHeadGender!=='female'&&Date.now()-t0<8000){await new Promise(r=>setTimeout(r,200));}
      try{ av.resize(innerWidth, innerHeight); }catch(e){}
      return 'gender='+av._currentHeadGender;
    })()`);
    console.log('[switch]', sw);

    await boot.sleep(800);
    await shot(send, OUT.femaleFull);
    await ev(`(function(){var av=MF.GLBAvatar;av._camera.position.set(0,1.82,1.15);av._camera.lookAt(0,1.80,0);av._camera.updateProjectionMatrix();return 1;})()`);
    await boot.sleep(600);
    await shot(send, OUT.femaleClose);
  } catch (e) {
    console.error('FAIL:', e && (e.message || e));
    console.error('提示：adb forward tcp:19222 localabstract:chrome_devtools_remote；解锁手机、Chrome 切前台；8443 服务在跑');
    process.exitCode = 1;
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
  }
})();
