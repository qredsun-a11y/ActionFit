/**
 * probe-head-face-pitch.cjs —— 诊断新头模型脸部的实际世界俯仰（male/female）
 * 自举 headless，头骨保持 bind，测头模型 group +Z 的世界朝向，并扫 rotationOffset.x
 * 若mers值截侧视图，找出让脸水平平视的补偿角。
 * 用法：node tools/qa/probe-head-face-pitch.cjs
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
const PAGE_URL = process.env.PAGE_URL || boot.DEFAULT_PAGE;
const CDP_BASE = process.env.CDP_BASE || boot.DEFAULT_BASE;
const OUT = 'G:/StudyS/TraeGame/tools/qa/screen-captures';

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  await boot.ensure({ base: CDP_BASE, pageUrl: PAGE_URL });
  const { ws, send, ev } = await boot.connect(CDP_BASE, { urlMatch: /8765|8443/ });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: PAGE_URL });
  await boot.sleep(4500);

  // 初始化 + 舞台布局（复用 shot-gender-heads 的做法）
  await ev(`(async function(){
    var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
    if(!av.isReady()){av.setGender('male');await av.init(c,'male');}
    var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,300));}
    document.querySelectorAll('.screen').forEach(function(x){x.style.display='none';});
    var g=document.getElementById('screen-game');if(g){g.style.display='flex';g.classList.add('active');}
    ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
    var hud=document.querySelector('.hud');if(hud)hud.style.display='none';
    var st=c.parentNode;if(st)st.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
    av.reset();av.setVisible(true);c.style.display='block';c.classList.add('active');
    try{av.resize(innerWidth,innerHeight);}catch(e){}
    av._poseActive=true;if(av._mixer)av._mixer.setTime(0);
    window.__cam=function(mode){var cc=av._modelCenter||{x:0,z:0};
      if(mode==='side')av._camera.position.set(cc.x+1.2,1.82,cc.z+0.05);
      av._camera.lookAt(cc.x,1.80,cc.z);av._camera.updateProjectionMatrix();};
    return 'OK';})()`);

  for (const gender of ['male', 'female']) {
    const info = await ev(`(async function(){var av=MF.GLBAvatar;
      av.setGender('${gender}');
      var t0=Date.now();
      while(av._currentHeadGender!=='${gender}'&&av._newHeadLoading&&Date.now()-t0<20000){await new Promise(r=>setTimeout(r,200));}
      av._poseActive=true;if(av._mixer)av._mixer.setTime(0);
      return JSON.stringify({gender:av._currentHeadGender,cfg:av._activeHeadCfg&&av._activeHeadCfg.rotationOffset,
        url:av._activeHeadCfg&&av._activeHeadCfg.url, loading:av._newHeadLoading,
        cache:av._headCache?Array.from(av._headCache.keys()):[]});})()`);
    console.log('[' + gender + ']', info);

    // 测头模型 group +Z 的世界方向 + 骨骼朝向
    const geo = await ev(`(function(){
      var av=MF.GLBAvatar, h=av._newHead, bone=av._bones['mixamorigHead'];
      if(!h||!bone) return {err:'NO_HEAD'};
      av._model.updateMatrixWorld(true);
      var V=av._model.position.constructor, Q=h.quaternion.constructor;
      var qh=h.getWorldQuaternion(new Q());
      var z=new V(0,0,1).applyQuaternion(qh);
      var y=new V(0,1,0).applyQuaternion(qh);
      var qb=bone.getWorldQuaternion(new Q());
      var zb=new V(0,0,1).applyQuaternion(qb);
      // 脸部俯仰：head +Z 偏离世界水平面的角度（y=0 为平视；y<0 朝下）
      var pitch=Math.asin(Math.max(-1,Math.min(1,z.y)))*180/Math.PI;
      return { headZ:[+z.x.toFixed(3),+z.y.toFixed(3),+z.z.toFixed(3)],
               headY:[+y.x.toFixed(3),+y.y.toFixed(3),+y.z.toFixed(3)],
               boneZ:[+zb.x.toFixed(3),+zb.y.toFixed(3),+zb.z.toFixed(3)],
               facePitchDeg:+pitch.toFixed(1),
               localRot:[+h.rotation.x.toFixed(3),+h.rotation.y.toFixed(3),+h.rotation.z.toFixed(3)] };})()`);
    console.log('   ' + gender + ' 当前朝向:', JSON.stringify(geo));

    // 扫 rotationOffset.x：从当前值往下调，找 facePitch≈0 的侧视图
    const baseRot = (info.cfg && info.cfg.x) || 0;   // ★ 用配置原值，不用被上一轮污染的 localRot
    // female 头模型 node 自带 X+90°，脸部基准俯仰与 male 不同，单独给一组候选
    const cands = [baseRot, -0.18, -0.22, -0.24, -0.26];
    for (const rot of cands) {
      const r = await ev(`(function(){
        var av=MF.GLBAvatar, h=av._newHead, cfg=av._activeHeadCfg;
        cfg.rotationOffset.x=${rot};
        av._applyHeadSwapTransform();
        av._model.updateMatrixWorld(true);
        var V=av._model.position.constructor,Q=h.quaternion.constructor;
        var z=new V(0,0,1).applyQuaternion(h.getWorldQuaternion(new Q()));
        return Math.asin(Math.max(-1,Math.min(1,z.y)))*180/Math.PI;})()`);
      await ev(`window.__cam('side');MF.GLBAvatar._renderer.render(MF.GLBAvatar._scene,MF.GLBAvatar._camera);`);
      await boot.sleep(200);
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      const tag = rot.toFixed(2).replace('-', 'm').replace('.', '_');
      const out = `${OUT}/face-pitch-${gender}-rot${tag}-pitch${Math.round(r)}.png`;
      if (shot && shot.result) fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
      console.log(`   rotX=${rot.toFixed(2)} → facePitch=${r.toFixed(1)}°  ${out}`);
    }
  }
  ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
