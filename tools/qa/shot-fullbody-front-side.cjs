/**
 * shot-fullbody-front-side.cjs —— 修复后全身正面 / 侧面展示照（headless，零真人）
 * 用模型包围盒自动算相机距离，确保全身入镜；隐藏所有 UI 露出干净 3D 角色。
 * 输出：tools/qa/screen-captures/fullbody-front.png / fullbody-side.png
 * 用法：node tools/qa/shot-fullbody-front-side.cjs
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
const OUT = 'G:/StudyS/TraeGame/tools/qa/screen-captures';
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.navigate', { url: process.env.PAGE_URL || boot.DEFAULT_PAGE });
  await boot.sleep(4500);

  const setup = await ev(`(async function(){
    var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
    if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); }
    var t0=Date.now(); while(!av._headSwapMounted && Date.now()-t0<15000){ await new Promise(r=>setTimeout(r,300)); }
    document.querySelectorAll('.screen').forEach(function(s){s.style.display='none';});
    var game=document.getElementById('screen-game'); if(game){game.style.display='flex';game.classList.add('active');}
    ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
    var hud=document.querySelector('.hud'); if(hud)hud.style.display='none';
    document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});
    var stage=c.parentNode; if(stage)stage.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
    av.reset(); av.setVisible(true); c.style.display='block'; c.classList.add('active');
    av.resize(innerWidth, innerHeight);
    // 有 map 的皮肤材质应已被 faceShadowFill 填补
    var fill=[]; av._newHead.traverse(function(o){if(o.isMesh){var ms=Array.isArray(o.material)?o.material:[o.material];ms.forEach(function(m){if(m&&m.map)fill.push({emap:!!m.emissiveMap,i:m.emissiveIntensity});});}});
    return JSON.stringify({ready:!!av._newHead,fill:fill});
  })()`);
  console.log('[setup]', setup);

  const place = async (mode) => {
    const cam = await ev(`(function(){
      var av=MF.GLBAvatar, Box=av._modelBox.constructor, V=av._model.position.constructor;
      av._model.updateMatrixWorld(true);
      var box=new Box().setFromObject(av._model);
      var c=box.getCenter(new V()), size=box.getSize(new V());
      var fov=av._camera.fov*Math.PI/180;
      // 竖屏画布(522x928)：按竖直高度定距即可，水平项会把距离撑得过大导致角色太小。
      // 侧面时角色"宽度"是 size.z≈0.5，远小于画布可用宽度，无需纳入。
      var dist=size.y/(2*Math.tan(fov/2))*1.15;
      if('${mode}'==='front') av._camera.position.set(c.x, c.y, c.z+dist);
      else                   av._camera.position.set(c.x+dist, c.y, c.z);  // 右侧看（+X 方向）
      av._camera.lookAt(c.x, c.y, c.z);
      av._camera.updateProjectionMatrix();
      av._renderer.render(av._scene, av._camera);
      return JSON.stringify({mode:'${mode}',center:[+c.x.toFixed(3),+c.y.toFixed(3),+c.z.toFixed(3)],
        size:[+size.x.toFixed(3),+size.y.toFixed(3),+size.z.toFixed(3)],dist:+dist.toFixed(3),
        pos:[+av._camera.position.x.toFixed(3),+av._camera.position.y.toFixed(3),+av._camera.position.z.toFixed(3)]});
    })()`);
    console.log('[cam]', cam);
    await boot.sleep(350);
    const s = await send('Page.captureScreenshot', { format: 'png' });
    const out = `${OUT}/fullbody-${mode}.png`;
    if (s && s.result) fs.writeFileSync(out, Buffer.from(s.result.data, 'base64'));
    console.log('[shot]', out);
  };
  await place('front');
  await place('side');
  ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
