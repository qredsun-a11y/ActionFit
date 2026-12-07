/**
 * capture-avatar-showcase.cjs —— 警官兔全身立绘展示图（零真人）
 * =============================================================================
 * 与 verify-fixA.cjs 的区别：
 *   fixA 截的是游戏内真实画面（角色只占中间一小块、带 HUD），用于几何验证；
 *   本脚本拉近相机、隐藏 UI、换干净背景，出一张角色占满画面的全身立绘，
 *   用于看清形象细节 / 对外展示。
 *
 * 用法：node tools/qa/capture-avatar-showcase.cjs [站位 sw，默认 0.30]
 * 输出：.screenshots/.tmp/avatar-showcase.png（gitignore，不入库）
 */
const fs = require('fs');
const path = require('path');
const boot = require('./cdp-boot.cjs');

const OUT = path.join(boot.ROOT, '.screenshots', '.tmp', 'avatar-showcase.png');
const sw = Number(process.argv[2]) || 0.30;

(async () => {
  const base = await boot.ensure();
  const { ws, send, ev, errors } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  // 高分辨率竖屏画布，角色更清晰
  await send('Emulation.setDeviceMetricsOverride', {
    width: 900, height: 1200, deviceScaleFactor: 2, mobile: false,
  });
  await send('Page.reload', { ignoreCache: true });
  await boot.sleep(2200);

  const prep = await ev(`(function(){
    // 只留游戏页；隐藏所有 UI / 摄像头 / 2D 层，露出干净的 3D 角色
    document.querySelectorAll('.screen').forEach(function(s){ s.style.display='none'; });
    var game=document.getElementById('screen-game');
    if(game){ game.style.display='flex'; game.classList.add('active'); }
    ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){
      var e=document.getElementById(id); if(e) e.style.display='none';
    });
    var hud=document.querySelector('.hud'); if(hud) hud.style.display='none';
    // 干净的中性背景，让深藏青制服清晰
    var stage=document.querySelector('.stage');
    if(stage) stage.style.cssText='background:#232838;width:900px;height:1200px;position:relative;';

    var a=MF.Avatar3D, c=document.getElementById('three-canvas');
    if(!c) return 'NO_CANVAS';
    if(!a._renderer && !a.init(c)) return 'INIT_FAIL';
    a.reset();
    a.resize(900,1200);
    a.setVisible(true);
    c.style.display='block'; c.classList.add('active');

    // 注入 mid 档肩宽站姿。⚠️ y 值必须与 _applyDefaultPose 完全一致：
    // 否则躯干高被拉长 → grow>1 → 头被顶离肩膀（游戏内默认站姿 grow=1，头不浮）。
    var w=${sw};
    function put(lm,i,x,y){lm[i]={x:x,y:y,z:0,visibility:0.99};}
    var lm=[]; put(lm,0,0.5,0.30);
    var swL=(0.5-w/2).toFixed(3),swR=(0.5+w/2).toFixed(3);
    var elL=(0.5-w/2-0.02).toFixed(3),elR=(0.5+w/2+0.02).toFixed(3);
    var wrL=(0.5-w/2-0.03).toFixed(3),wrR=(0.5+w/2+0.03).toFixed(3);
    put(lm,11,swL,0.36); put(lm,12,swR,0.36);
    put(lm,13,elL,0.48); put(lm,14,elR,0.48);
    put(lm,15,wrL,0.60); put(lm,16,wrR,0.60);
    put(lm,23,0.46,0.55); put(lm,24,0.54,0.55);
    put(lm,25,0.46,0.70); put(lm,26,0.54,0.70);
    put(lm,27,0.46,0.86); put(lm,28,0.54,0.86);
    a.updateFromPose(lm);

    // 立绘独立相机：禁止游戏自适应覆盖（_manualCamera），头定档已改 0.653。
    // z=5.0 时 fov42° 可见高约 3.84，足够装下全身且角色占画面约 3/4。
    a._manualCamera = true;
    a._camera.position.set(0, 0.85, 5.0);
    a._camera.lookAt(0, 0.85, 0);
    a._camera.updateProjectionMatrix();
    a.render(0.016);
    var bbHead=new THREE.Box3().setFromObject(a._head);
    var bbBody=new THREE.Box3().setFromObject(a._body);
    return JSON.stringify({sw:w, bones:a._boneMeshes.length,
      covers:(a._limbCovers||[]).filter(function(m){return m&&m.visible;}).length,
      camZ:a._camera.position.z, canvas:[c.width,c.height],
      headBottom:+bbHead.min.y.toFixed(3), bodyTop:+bbBody.max.y.toFixed(3),
      neckGap:+(bbHead.min.y-bbBody.max.y).toFixed(3),
      grow:+(a._head.scale.x/0.653).toFixed(3)});
  })()`);
  console.log('PREP=' + prep);
  if (String(prep).indexOf('FAIL') === 0 || String(prep) === 'NO_CANVAS') {
    console.error('FATAL: 初始化失败'); ws.close(); boot.cleanup(); process.exit(1);
  }

  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, Buffer.from((r.result && r.result.data) || r.data, 'base64'));
  console.log('OUT=' + OUT);
  console.log('JS_ERRORS=' + (errors.length ? JSON.stringify(errors.slice(0, 2)) : 'none'));
  ws.close(); boot.cleanup(); process.exit(0);
})().catch(e => { console.error('FATAL:', e.message); boot.cleanup(); process.exit(1); });
