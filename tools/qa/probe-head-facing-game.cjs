/**
 * probe-head-facing-game.cjs —— 游戏视角下「绑定姿态 / 动捕驱动」正反面对比（headless）
 * =============================================================================
 * 背景：独立渲染显示 Soldier.glb 文件面朝 -Z（屏幕侧看到的是背包面），
 *       而动捕映射约定「模型面朝 +Z」。需要实证：相机在 +Z 时游戏里看到哪一面，
 *       以及新头 rotationOffset.y 该是 0 还是 π（两种姿态下各拍一组）。
 * 输出：G:/tmp/game-*.png 四张
 *   game-bind-full     绑定姿态全身（reset，无动捕）
 *   game-driven-full   合成动捕驱动全身
 *   game-driven-ry0    驱动态头部特写（rotationOffset.y=0）
 *   game-driven-ryPI   驱动态头部特写（rotationOffset.y=π）
 * 用法：node tools/qa/probe-head-facing-game.cjs
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');

const OUT = (n) => `G:/tmp/${n}.png`;

// 合成「站定、面朝相机」的 33 点（与 verify-avatar-merge 同风格，x/y 归一化）
const SYNTH = `(function(){
  var sw=0.46,sh=0.42,hip=0.82;
  function put(lm,i,x,y){lm[i]={x:x,y:y,z:0,visibility:0.99};}
  var lm=[];put(lm,0,0.5,sh-0.14);
  put(lm,11,0.5-sw/2,sh);put(lm,12,0.5+sw/2,sh);
  put(lm,13,0.5-sw/2-0.06,sh+0.12);put(lm,14,0.5+sw/2+0.06,sh+0.12);
  put(lm,15,0.5-sw/2-0.10,sh+0.22);put(lm,16,0.5+sw/2+0.10,sh+0.22);
  put(lm,23,0.5-sw/3,hip);put(lm,24,0.5+sw/3,hip);
  put(lm,25,0.5-sw/3,hip+0.13);put(lm,26,0.5+sw/3,hip+0.13);
  put(lm,27,0.5-sw/3,hip+0.26);put(lm,28,0.5+sw/3,hip+0.26);
  for(var i=0;i<33;i++){ if(!lm[i]) lm[i]={x:0.5,y:0.5,z:0,visibility:0.5}; }
  return lm;
})()`;

async function shot(send, name) {
  await boot.sleep(350);
  const s = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(OUT(name), Buffer.from(s.result.data, 'base64'));
  console.log(name, '->', OUT(name));
}

(async () => {
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.reload', { ignoreCache: true });
  let ready = false;
  for (let i = 0; i < 25; i++) {
    await boot.sleep(1000);
    try { ready = await ev(`!!document.getElementById('three-canvas') && !!window.MF && !!MF.GLBAvatar`); } catch (e) {}
    if (ready) break;
  }
  if (!ready) { console.log('FAIL 页面未就绪'); process.exitCode = 1; ws.close(); boot.cleanup(); return; }

  await ev(`(async function(){
    var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
    document.querySelectorAll('.screen').forEach(function(s){ s.style.display='none'; });
    var game=document.getElementById('screen-game');
    if(game){ game.style.display='flex'; game.classList.add('active'); }
    ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){
      var e=document.getElementById(id); if(e) e.style.display='none'; });
    var hud=document.querySelector('.hud'); if(hud) hud.style.display='none';
    var panel=document.querySelector('.lil-gui'); if(panel) panel.style.display='none';
    var stage=c.parentNode;
    if(stage) stage.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
    if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); await new Promise(r=>setTimeout(r,1500)); }
    av.reset(); av.setVisible(true);
    c.style.display='block'; c.classList.add('active');
    av.resize(window.innerWidth, window.innerHeight);
    return 'OK mounted='+!!av._headSwapMounted;
  })()`);

  // A. 绑定姿态全身（此时配置保持文件默认 rotationOffset.y=0）
  await ev(`MF.GLBAvatar.reset()`);
  await shot(send, 'game-bind-full');

  // B. 合成动捕驱动全身
  await ev(`MF.GLBAvatar.updateFromPose(${SYNTH})`);
  await shot(send, 'game-driven-full');

  // C/D. 驱动态头部特写：ry=0 vs ry=π
  await ev(`(function(){
    var av=MF.GLBAvatar;
    av._camera.position.set(0,1.82,1.15); av._camera.lookAt(0,1.80,0); av._camera.updateProjectionMatrix();
    MF.HEAD_SWAP_CONFIG.rotationOffset.y=0; av._applyHeadSwapTransform();
    av.updateFromPose(${SYNTH});
  })()`);
  await shot(send, 'game-driven-ry0');

  await ev(`(function(){
    var av=MF.GLBAvatar;
    MF.HEAD_SWAP_CONFIG.rotationOffset.y=Math.PI; av._applyHeadSwapTransform();
    av.updateFromPose(${SYNTH});
  })()`);
  await shot(send, 'game-driven-ryPI');

  ws.close();
  boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
