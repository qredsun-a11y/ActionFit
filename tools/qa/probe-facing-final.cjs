/**
 * probe-facing-final.cjs —— 一次性定案身体朝向：
 *   ① visor(面罩)包围盒中心 Z 相对模型中心的符号 → 脸在 +Z 还是 -Z
 *   ② 绑定姿态左右手的世界 X → 解剖学左手在 -X 还是 +X
 *   ③ 头骨局部 +Z 的世界方向
 * 相机在 +Z（游戏约定）：脸朝 -Z ⇒ 背对屏幕。
 * 用法：node tools/qa/probe-facing-final.cjs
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
    out.modelCenter={x:+center.x.toFixed(4), y:+center.y.toFixed(4), z:+center.z.toFixed(4)};
    if(av._visorMesh){
      av._visorMesh.updateWorldMatrix(true,true);
      var bb=new (av._modelBox.constructor)().setFromObject(av._visorMesh);
      var vp=bb.getCenter(new V());
      out.visorCenter={x:+vp.x.toFixed(4), y:+vp.y.toFixed(4), z:+vp.z.toFixed(4)};
      out.visorMinusCenterZ=+(vp.z-center.z).toFixed(4);
    }
    ['mixamorigLeftHand','mixamorigRightHand','mixamorigLeftFoot','mixamorigRightFoot'].forEach(function(n){
      var b=av._bones[n]; if(!b){ out[n]=null; return; }
      b.updateWorldMatrix(true,false);
      var p=b.getWorldPosition(new V());
      out[n]={x:+p.x.toFixed(3), y:+p.y.toFixed(3), z:+p.z.toFixed(3)};
    });
    var hb=av._bones['mixamorigHead'];
    if(hb){
      hb.updateWorldMatrix(true,false);
      var dir=new V(0,0,1).transformDirection(hb.matrixWorld);
      out.headLocalZ_world={x:+dir.x.toFixed(3), y:+dir.y.toFixed(3), z:+dir.z.toFixed(3)};
    }
    out.cameraZ=+av._camera.position.z.toFixed(3);
    return JSON.stringify(out);
  })()`);
  console.log(raw);
  await ws.close();
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
