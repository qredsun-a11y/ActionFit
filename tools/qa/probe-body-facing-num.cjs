/**
 * probe-body-facing-num.cjs —— 数值判定身体朝向：面罩(visor)在世界 +Z 还是 -Z
 * 相机在 +Z（游戏约定）：visor.z > 模型中心.z → 脸朝屏幕（面对）；< → 背对屏幕。
 * 用法：node tools/qa/probe-body-facing-num.cjs
 */
const boot = require('./cdp-boot.cjs');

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
  const raw = await ev(`(async function(){
    var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
    if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); await new Promise(r=>setTimeout(r,1500)); }
    av.reset();
    var V=av._model.position.constructor;
    var center=av._modelBox.getCenter(new V());
    var out={};
    out.modelCenterZ=Number(center.z.toFixed(4));
    if(av._visorMesh){
      var vp=av._visorMesh.getWorldPosition(new V());
      out.visorX=Number(vp.x.toFixed(3));
      out.visorY=Number(vp.y.toFixed(3));
      out.visorZ=Number(vp.z.toFixed(3));
      out.visorMinusCenterZ=Number((vp.z-center.z).toFixed(4));
      out.facing=(vp.z>center.z)?'front(+Z)':'back(-Z)';
    }
    var lf=av._bones['mixamorigLeftFoot'];
    if(lf){ var l=lf.getWorldPosition(new V()); out.leftFootZ=Number(l.z.toFixed(3)); }
    out.cameraZ=Number(av._camera.position.z.toFixed(3));
    return JSON.stringify(out);
  })()`);
  console.log(raw);
  ws.close();
  boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
