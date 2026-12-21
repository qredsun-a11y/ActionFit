/**
 * align-head-swap-phone.cjs —— 真机截图对位循环（new_head.glb 挂接微调）
 * =============================================================================
 * 前置：adb forward tcp:19222 localabstract:chrome_devtools_remote；
 *       手机解锁、Chrome 打开着 https://<电脑IP>:8443/index.html；
 *       assets/models/new_head.glb 已就位。
 *
 * 流程：重载页面 → 初始化 avatar（免跑关卡）→ 覆盖 HEAD_SWAP_CONFIG 变换
 *       → 截手机屏幕到 G:/tmp/align-shot.png → 打印当前有效配置。
 *       调参者看截图改参数再跑，收敛后把参数烘进 js/avatar-glb.js。
 *
 * 用法：node tools/qa/align-head-swap-phone.cjs [--scale=1] [--px=0] [--py=0.05] [--pz=0]
 *                                              [--rx=0] [--ry=0] [--rz=0] [--no-reload]
 * 例：  node tools/qa/align-head-swap-phone.cjs --scale=0.9 --py=0.12
 */
const fs = require('fs');
const path = require('path');
const boot = require('./cdp-boot.cjs');

const PORT = process.env.CDP_PORT || '19222';
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = 'G:/tmp/align-shot.png';

function arg(name, dflt) {
  const m = process.argv.find(a => a.startsWith(`--${name}=`));
  return m ? Number(m.split('=')[1]) : dflt;
}
function sarg(name, dflt) {
  const m = process.argv.find(a => a.startsWith(`--${name}=`));
  return m ? m.split('=')[1] : dflt;
}
const cfg = {
  scale: arg('scale', 1.0),
  positionOffset: { x: arg('px', 0), y: arg('py', 0.05), z: arg('pz', 0) },
  rotationOffset: { x: arg('rx', 0), y: arg('ry', 0), z: arg('rz', 0) },
};
const noReload = process.argv.includes('--no-reload');

(async () => {
  let ws;
  try {
    const { send, ev, pageUrl, ws: w } = await boot.connect(BASE, { urlMatch: /8443/ });
    ws = w;
    console.log('[cdp]', pageUrl);
    await send('Runtime.enable'); await send('Page.enable');
    if (!noReload) {
      await send('Page.reload', { ignoreCache: true });   // 让 new_head.glb 重新拉取
    }
    // 轮询等页面就绪（am start/冷加载时 DOM 与模块脚本到位慢，盲等会踩空）
    let ready = false;
    for (let i = 0; i < 25; i++) {
      await boot.sleep(1000);
      try {
        ready = await ev(`!!document.getElementById('three-canvas') && !!window.MF && !!MF.GLBAvatar`);
      } catch (e) { ready = false; }
      if (ready) break;
    }
    if (!ready) { console.log('FAIL: 页面 25s 内未就绪（canvas/MF 缺失）'); process.exitCode = 1; return; }

    const initRet = await ev(`(async function(){
      var c=document.getElementById('three-canvas');
      if(!c) return 'NO_CANVAS';
      var av=MF.GLBAvatar;
      if(!av) return 'NO_GLBAVATAR';
      if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); await new Promise(r=>setTimeout(r,1500)); }
      // 对位需要看清角色：藏掉 UI，只留舞台 + 3D
      document.querySelectorAll('.screen').forEach(function(s){ s.style.display='none'; });
      var game=document.getElementById('screen-game');
      if(game){ game.style.display='flex'; game.classList.add('active'); }
      ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){
        var e=document.getElementById(id); if(e) e.style.display='none';
      });
      var hud=document.querySelector('.hud'); if(hud) hud.style.display='none';
      var panel=document.querySelector('.lil-gui'); if(panel) panel.style.display='none';  // CDP 驱动配置，面板免显示
      var stage=c.parentNode;
      if(stage) stage.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.reset();                     // bind pose 静止参考（无动捕输入）
      av.setVisible(true);
      c.style.display='block'; c.classList.add('active');
      try{ av.resize(window.innerWidth, window.innerHeight); }catch(e){}
      if('${sarg('cam','full')}'==='close'){
        // 头部特写：头骨在身高 2.0 模型上约 y≈1.75
        av._camera.position.set(0, 1.82, 1.15);
        av._camera.lookAt(0, 1.80, 0);
        av._camera.updateProjectionMatrix();
      }
      return 'OK ready='+av.isReady()+' mounted='+!!av._headSwapMounted;
    })()`);
    console.log('[init]', initRet);

    // 轮询等 new_head 挂载完成（28MB GLB over LAN 需要几秒）
    let mounted = false;
    for (let i = 0; i < 15; i++) {
      mounted = await ev(`!!(MF.GLBAvatar && MF.GLBAvatar._headSwapMounted)`);
      if (mounted) break;
      await boot.sleep(1000);
    }
    if (!mounted) { console.log('FAIL: new_head 15s 内未挂载（检查 assets/models/new_head.glb 与控制台）'); process.exitCode = 1; return; }

    // 配置 → 变换（走与 GUI 滑杆完全相同的代码路径）
    const applyRet = await ev(`(function(){
      var av=MF.GLBAvatar, C=MF.HEAD_SWAP_CONFIG;
      if(!av._headSwapMounted) return 'NOT_MOUNTED';
      C.scale=${cfg.scale};
      C.positionOffset.x=${cfg.positionOffset.x}; C.positionOffset.y=${cfg.positionOffset.y}; C.positionOffset.z=${cfg.positionOffset.z};
      C.rotationOffset.x=${cfg.rotationOffset.x}; C.rotationOffset.y=${cfg.rotationOffset.y}; C.rotationOffset.z=${cfg.rotationOffset.z};
      av._applyHeadSwapTransform();
      var b=av._targetHeadBone;
      var ws=b?b.getWorldScale(new (av._newHead.position.constructor)()):null;
      return JSON.stringify({
        mounted:true, bone:b?b.name:null,
        localScale:+av._newHead.scale.x.toFixed(2),
        worldScaleHint: ws? +ws.x.toFixed(4):null,
        cfg:{ scale:C.scale, pos:C.positionOffset, rot:C.rotationOffset }
      });
    })()`);
    console.log('[apply]', applyRet);

    await boot.sleep(400);   // 等一帧渲染
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    if (shot && shot.result && shot.result.data) {
      fs.writeFileSync(OUT, Buffer.from(shot.result.data, 'base64'));
      console.log('[shot]', OUT);
    } else {
      console.log('[shot] FAILED', JSON.stringify(shot).slice(0, 200));
      process.exitCode = 1;
    }
  } catch (e) {
    console.error('FAIL:', e && (e.message || e));
    console.error('提示: adb forward tcp:19222 localabstract:chrome_devtools_remote；解锁手机并把 Chrome 切前台');
    process.exitCode = 1;
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
  }
})();
