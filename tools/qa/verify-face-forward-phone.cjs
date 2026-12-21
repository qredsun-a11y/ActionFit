/**
 * verify-face-forward-phone.cjs —— 真机确认：面部正视 + 头颈解耦 + 左右镜像
 * 前置：adb forward tcp:19222 localabstract:chrome_devtools_remote；
 *       手机解锁、Chrome 前台在 https://...:8443/；8443 服务器在跑；人站摄像头前1.5~2m。
 * 流程：禁缓存 reload（确保加载改后的代码）→ 校验配置 rotX=0 →
 *       喂 stand-far 远景骨架测头骨世界朝向/脸俯仰 → 喂合成右手骨架测左右映射 → 截图。
 * 用法：node tools/qa/verify-face-forward-phone.cjs
 * 输出：G:/tmp/face-phone-*.png
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
const BASE = `http://127.0.0.1:${process.env.CDP_PORT || '19222'}`;
const FAR = JSON.parse(fs.readFileSync(__dirname + '/fixtures/stand-far.json', 'utf8')).landmarks;
const NEAR = JSON.parse(fs.readFileSync(__dirname + '/fixtures/stand-a.json', 'utf8')).landmarks;

const R = { pass: 0, fail: 0 };
const chk = (name, ok, detail) => {
  ok ? R.pass++ : R.fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
};

(async () => {
  let ws;
  try {
    const conn = await boot.connect(BASE, { urlMatch: /8443/ });
    ws = conn.ws; const { send, ev } = conn;
    console.log('[cdp]', conn.pageUrl);
    await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });

    let ready = false;
    for (let i = 0; i < 30; i++) {
      await boot.sleep(1000);
      try { ready = await ev(`!!document.getElementById('three-canvas') && !!window.MF && !!MF.GLBAvatar`); } catch (e) {}
      if (ready) break;
    }
    if (!ready) { console.log('FAIL: 页面30s未就绪'); return; }

    // 初始化 avatar（禁缓存后可能尚未 init）
    await ev(`(async function(){
      var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); }
      var t0=Date.now(); while(!av._headSwapMounted && Date.now()-t0<15000){ await new Promise(r=>setTimeout(r,200)); }
      return 'OK';})()`);

    // 1. 配置生效校验（必须是新代码）
    const cfg = await ev(`(function(){
      var c=MF.HEAD_SWAP_CONFIG, g=c&&c.GENDER_HEAD_CONFIG;
      return JSON.stringify({
        male: g&&g.male?g.male.rotationOffset.x:null,
        female: g&&g.female?g.female.rotationOffset.x:null,
        global: c&&c.rotationOffset?c.rotationOffset.x:null
      });})()`);
    const c = JSON.parse(cfg);
    console.log('   [真机配置]', JSON.stringify(c));
    chk('真机加载新代码: male rotX=0', c.male === 0, 'male=' + c.male);
    chk('真机加载新代码: female rotX=0', c.female === 0, 'female=' + c.female);
    chk('真机加载新代码: global rotX=0', c.global === 0, 'global=' + c.global);
    if (c.male !== 0 || c.female !== 0) {
      console.log('   ⚠ 配置仍是旧值 → 缓存未刷新。请确认 Chrome 已禁用缓存或手动清缓存后重跑。');
    }

    // 隐藏 UI，露出角色（与 final-verify-head-swap-phone.cjs 同款处理，确保 canvas 有尺寸且可见）
    await ev(`(function(){
      var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
      document.querySelectorAll('.screen').forEach(function(s){s.style.display='none';});
      var g=document.getElementById('screen-game');if(g){g.style.display='flex';g.classList.add('active');}
      ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
      var hud=document.querySelector('.hud');if(hud)hud.style.display='none';
      document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});
      var st=c.parentNode;
      if(st)st.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.setVisible(true); c.style.display='block'; c.classList.add('active');
      try{av.resize(innerWidth, innerHeight);}catch(e){}
      return JSON.stringify({cw:c.width,ch:c.height,style:c.style.display,parentDisp:st?getComputedStyle(st).display:null});})()`).then(r => console.log('   [canvas]', r));

    // 2. 远景骨架 → 头骨世界朝向 + 脸俯仰
    const head = await ev(`(function(){
      var av=MF.GLBAvatar, lm=${JSON.stringify(FAR)};
      for(var i=0;i<12;i++) av.updateFromPose(lm);
      av._model.updateMatrixWorld(true);
      var h=av._newHead, bone=av._bones['mixamorigHead'];
      var V=av._model.position.constructor, Q=h.quaternion.constructor;
      var z=new V(0,0,1).applyQuaternion(h.getWorldQuaternion(new Q()));
      var pitch=Math.asin(Math.max(-1,Math.min(1,z.y)))*180/Math.PI;
      var up=new V(0,1,0).applyQuaternion(bone.getWorldQuaternion(new Q()));
      return JSON.stringify({facePitch:+pitch.toFixed(1), headZ:[+z.x.toFixed(3),+z.y.toFixed(3),+z.z.toFixed(3)], boneUpY:+up.y.toFixed(3)});})()`);
    const h = JSON.parse(head);
    console.log('   [远景头/脸]', JSON.stringify(h));
    chk('真机: 远景脸平视 |pitch|<5°', Math.abs(h.facePitch) < 5, 'pitch=' + h.facePitch + '°');
    chk('真机: 脸朝屏幕外', h.headZ[2] > 0.9, 'z=' + h.headZ[2]);
    chk('真机: 头骨世界竖直(up.y>0.95)', h.boneUpY > 0.95, 'up.y=' + h.boneUpY);

    // 3. 左右映射：喂「抬真人右手」合成骨架
    const map = await ev(`(function(){
      var av=MF.GLBAvatar;
      var base=${JSON.stringify(NEAR)};
      var lm=base.map(function(p){return p?{x:p.x,y:p.y,z:p.z,visibility:p.visibility}:{x:.5,y:.5,z:0,visibility:0};});
      for(var i=0;i<30;i++) av.updateFromPose(lm);
      var qL0=av._bones['mixamorigLeftArm'].quaternion.clone();
      var qR0=av._bones['mixamorigRightArm'].quaternion.clone();
      lm[16]={x:lm[12].x,y:lm[11].y-0.35,z:lm[12].z,visibility:1};
      lm[14]={x:(lm[12].x+lm[16].x)/2,y:(lm[11].y+lm[16].y)/2,z:lm[12].z,visibility:1};
      for(var i=0;i<30;i++) av.updateFromPose(lm);
      var qL1=av._bones['mixamorigLeftArm'].quaternion, qR1=av._bones['mixamorigRightArm'].quaternion;
      var dq=function(a,b){return 2*Math.acos(Math.min(1,Math.abs(a.dot(b))))*180/Math.PI;};
      return JSON.stringify({dL:+dq(qL0,qL1).toFixed(1), dR:+dq(qR0,qR1).toFixed(1)});})()`);
    const m = JSON.parse(map);
    console.log('   [左右映射]', JSON.stringify(m));
    chk('真机: 真人抬右手→模型左臂动(dL>dR)', m.dL > m.dR, `dL=${m.dL}° dR=${m.dR}°`);

    // 4. 截图（正视 + 侧视）：喂骨架会带偏根节点，先把头骨/头模型姿态固化后复位模型位置到基准
    await ev(`(function(){
      var av=MF.GLBAvatar;
      // 复位根节点位移（landmark 跟随导致），保留已验证的骨骼朝向
      if(av._baseModelPos) av._model.position.copy(av._baseModelPos);
      av._model.updateMatrixWorld(true);
      var cc=av._modelCenter||{x:0,z:0};
      var y=1.80, dist=1.4, cx=cc.x||0, cz=cc.z||0;
      av._camera.position.set(cx,y,cz+dist);
      av._camera.lookAt(cx,y-0.05,cz);av._camera.updateProjectionMatrix();
      av._renderer.render(av._scene,av._camera);
      return JSON.stringify({cam:[+cx.toFixed(2),y,+cz.toFixed(2)],modelPos:[+av._model.position.x.toFixed(2),+av._model.position.y.toFixed(2),+av._model.position.z.toFixed(2)]});})()`).then(r=>console.log('   [front cam]',r));
    await boot.sleep(300);
    let s = await send('Page.captureScreenshot', { format: 'png' });
    if (s && s.result) { fs.writeFileSync('G:/tmp/face-phone-front.png', Buffer.from(s.result.data, 'base64')); console.log('[shot] G:/tmp/face-phone-front.png'); }

    await ev(`(function(){
      var av=MF.GLBAvatar, cc=av._modelCenter||{x:0,z:0};
      if(av._baseModelPos) av._model.position.copy(av._baseModelPos);
      av._model.updateMatrixWorld(true);
      av._camera.position.set((cc.x||0)+1.2,1.82,(cc.z||0)+0.05);
      av._camera.lookAt(cc.x||0,1.80,cc.z||0);av._camera.updateProjectionMatrix();
      av._renderer.render(av._scene,av._camera);return 1;})()`);
    await boot.sleep(300);
    s = await send('Page.captureScreenshot', { format: 'png' });
    if (s && s.result) { fs.writeFileSync('G:/tmp/face-phone-side.png', Buffer.from(s.result.data, 'base64')); console.log('[shot] G:/tmp/face-phone-side.png'); }

    console.log(`\n=== 结果: ${R.pass} PASS / ${R.fail} FAIL ===`);
    if (R.fail) process.exitCode = 1;
    ws.close(); boot.cleanup();
  } catch (e) {
    console.error('FAIL', e); if (ws) ws.close(); boot.cleanup(); process.exitCode = 1;
  }
})();
