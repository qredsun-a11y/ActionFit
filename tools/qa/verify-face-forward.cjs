/**
 * verify-face-forward.cjs —— L3 headless:验证新头面部正视前方（不占真人）
 * 加载页面生效配置 → 喂远景骨架(stand-far) → 测头模型 +Z 的世界俯仰：
 *   facePitch = asin(headZ.y)，0°=平视，负=低头，正=仰头
 * 断言男女均 |facePitch| < 5°，且 headZ.z > 0.9（脸朝屏幕外=面对真人）。
 * 用法：node tools/qa/verify-face-forward.cjs
 */
const boot = require('./cdp-boot.cjs');
const fs = require('fs');
const path = require('path');
const PAGE_URL = process.env.PAGE_URL || boot.DEFAULT_PAGE;
const CDP_BASE = process.env.CDP_BASE || boot.DEFAULT_BASE;
const FAR = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/stand-far.json'), 'utf8')).landmarks;

const R = { pass: 0, fail: 0 };
const chk = (name, ok, detail) => {
  ok ? R.pass++ : R.fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
};

(async () => {
  console.log('=== L3 headless:面部正视前方 ===');
  await boot.ensure({ base: CDP_BASE, pageUrl: PAGE_URL });
  const { ws, send, ev, errors } = await boot.connect(CDP_BASE, { urlMatch: /8765|8443/ });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: PAGE_URL });
  await boot.sleep(4500);

  const ready = await ev(`(async function(){
    var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
    if(!av.isReady()){av.setGender('male');await av.init(c,'male');}
    var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,300));}
    return !!av.isReady();})()`);
  chk('GLBAvatar 就绪', !!ready);

  for (const gender of ['male', 'female']) {
    const res = await ev(`(async function(){
      var av=MF.GLBAvatar;
      av.setGender('${gender}');
      var t0=Date.now();
      while(av._currentHeadGender!=='${gender}'&&av._newHeadLoading&&Date.now()-t0<20000){await new Promise(r=>setTimeout(r,200));}
      // 喂远景骨架多帧，让头骨稳定在 bind（头颈已解耦，不吃 landmark）
      var lm=${JSON.stringify(FAR)};
      for(var i=0;i<10;i++) av.updateFromPose(lm);
      av._model.updateMatrixWorld(true);
      var h=av._newHead, bone=av._bones['mixamorigHead'];
      var V=av._model.position.constructor, Q=h.quaternion.constructor;
      var z=new V(0,0,1).applyQuaternion(h.getWorldQuaternion(new Q()));
      var pitch=Math.asin(Math.max(-1,Math.min(1,z.y)))*180/Math.PI;
      var bq=bone.getWorldQuaternion(new Q());
      var up=new V(0,1,0).applyQuaternion(bq);
      return JSON.stringify({
        gender: av._currentHeadGender,
        cfgRotX: av._activeHeadCfg && av._activeHeadCfg.rotationOffset.x,
        facePitch: +pitch.toFixed(1),
        headZ: [+z.x.toFixed(3),+z.y.toFixed(3),+z.z.toFixed(3)],
        boneUpY: +up.y.toFixed(3)
      });})()`);
    const r = JSON.parse(res);
    console.log(`   [${gender}]`, JSON.stringify(r));

    chk(`${gender} 生效配置为 0`, Math.abs(r.cfgRotX - 0) < 1e-6, 'rotX=' + r.cfgRotX);
    chk(`${gender} 面部平视 |pitch|<5°`, Math.abs(r.facePitch) < 5, 'pitch=' + r.facePitch + '°');
    chk(`${gender} 脸朝屏幕外(headZ.z>0.9)`, r.headZ[2] > 0.9, 'z=' + r.headZ[2]);
    chk(`${gender} 头骨仍 bind 正视(up.y>0.85)`, r.boneUpY > 0.85, 'up.y=' + r.boneUpY);
  }

  const errFatal = errors.filter(e => /SyntaxError|ReferenceError|TypeError/.test(e));
  chk('无 JS 运行时错误', errFatal.length === 0, errFatal.slice(0, 2).join(' | '));

  console.log(`\n=== 结果: ${R.pass} PASS / ${R.fail} FAIL ===`);
  ws.close(); boot.cleanup();
  if (R.fail) process.exitCode = 1;
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
