/**
 * probe-head-bone-quat.cjs —— 数值确认挂点骨骼世界朝向（决定新头正反的根源）
 * 结论判读：
 *   bone 网络变换把模型局部 +Z 映射到世界 +Z → 新头文件面朝 +Z 就是面对屏幕，无需旋转；
 *   映射到世界 -Z（v.z≈-1）→ 挂上后文件的 +Z 朝屏幕外，需要 rotationOffset.y=π 补偿。
 * 用法：node tools/qa/probe-head-bone-quat.cjs   （headless，不依赖手机）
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
  if (!ready) { console.log('FAIL: 页面未就绪'); process.exitCode = 1; ws.close(); boot.cleanup(); return; }

  const raw = await ev(`(async function(){
    var c=document.getElementById('three-canvas');
    var av=MF.GLBAvatar;
    if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); await new Promise(r=>setTimeout(r,1500)); }
    var b=av._targetHeadBone;
    if(!b) return JSON.stringify({err:'NO_BONE'});
    // 复用页面内的 THREE 构造器
    var V=av._newHead?av._newHead.position.constructor:null;
    if(!V) return JSON.stringify({err:'NO_NEWHEAD'});
    var q=b.getWorldQuaternion(new (b.quaternion.constructor)());
    var plusZ=new V(0,0,1).applyQuaternion(q);
    var plusY=new V(0,1,0).applyQuaternion(q);
    var plusX=new V(0,0,1).applyQuaternion(q);
    // 同时看 new_head 文件自身的朝向：独立场景里 mesh 法线朝向难以直接读，
    // 用「不加旋转直接挂上后脸朝哪」的实证替代（facing-test.html 已证明文件 +Z 是脸）。
    return JSON.stringify({
      bone: b.name,
      localPlusZ_inWorld: [ +plusZ.x.toFixed(3), +plusZ.y.toFixed(3), +plusZ.z.toFixed(3) ],
      localPlusY_inWorld: [ +plusY.x.toFixed(3), +plusY.y.toFixed(3), +plusY.z.toFixed(3) ],
      note: 'facing-test.html: new_head.glb 文件 +Z 侧是脸（面对屏幕约定 +Z）'
    });
  })()`);
  console.log(raw);
  ws.close();
  boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
