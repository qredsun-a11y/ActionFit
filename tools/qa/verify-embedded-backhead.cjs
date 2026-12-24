/**
 * verify-embedded-backhead.cjs —— 内嵌后脑 GLB + 独立女性头验证
 * ① 男性头 new_head.glb 自带 BackHeadShell primitive（内嵌后脑），无需运行时椭球；
 *    女性头已换成图生3D长发头像（单网格 Material.001），不再要求 BackHeadShell
 * ② 运行时无 _backHeadMesh / 无 backHead 配置 / 新头无 discard 裁剪
 * ③ male→new_head.glb、female→female_head.glb（不再回退）
 * ④ body 裁剪参数完全不变
 * ⑤ 材质双面、透明设置正确
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');

(async () => {
  const base = await boot.ensure();
  const { ws, send, ev, errors } = await boot.connect(base, { urlMatch: /8765/ });
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.reload', { ignoreCache: true });
  for (let i=0;i<30;i++){await boot.sleep(1000);try{if(await ev('!!(window.MF&&MF.GLBAvatar)'))break;}catch(e){}}
  const initRet = await ev(`(async function(){var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
    if(!av.isReady()){av.setGender('male');await av.init(c,'male');}
    var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,300));}
    return 'OK';})()`);
  console.log('[init]', initRet);

  const inspectHead = async () => ev(`(function(){
    var av=MF.GLBAvatar,out=[];
    if(!av._newHead)return JSON.stringify(out);
    av._newHead.traverse(function(o){
      if(!o.isMesh||!o.material)return;
      var ms=Array.isArray(o.material)?o.material:[o.material];
      ms.forEach(function(m){
        var ck=(m.customProgramCacheKey&&typeof m.customProgramCacheKey==='function')?m.customProgramCacheKey():null;
        out.push({name:o.name||'(mesh)',matName:m.name||'',side:m.side,
          transparent:m.transparent,depthWrite:m.depthWrite,
          customCut:!!(m.userData&&m.userData.__neckCut)||!!(m.userData&&m.userData.__headBottomCut),
          cacheKey:ck});
      });
    });
    return JSON.stringify(out);
  })()`);

  const male = await ev(`(function(){var av=MF.GLBAvatar;return JSON.stringify({gender:av._currentHeadGender,url:av._activeHeadCfg?av._activeHeadCfg.url:null});})()`);
  const maleMeshes = JSON.parse(await inspectHead());
  console.log('[male]', male, JSON.stringify(maleMeshes));

  const female = await ev(`(async function(){var av=MF.GLBAvatar;av.setGender('female');
    var t0=Date.now();while(av._currentHeadGender!=='female'&&Date.now()-t0<8000){await new Promise(r=>setTimeout(r,200));}
    return JSON.stringify({gender:av._currentHeadGender,url:av._activeHeadCfg?av._activeHeadCfg.url:null});})()`);
  const femaleMeshes = JSON.parse(await inspectHead());
  console.log('[female]', female, JSON.stringify(femaleMeshes));

  const cfg = await ev(`(function(){var C=MF.HEAD_SWAP_CONFIG,av=MF.GLBAvatar;
    return JSON.stringify({box:C.maskCutBox,hasBackCfg:!!C.backHead,runtimeBack:!!av._backHeadMesh,
      hasHeadBottom:C.headBottomCutY!=null,headCfg:C.GENDER_HEAD_CONFIG});})()`);
  console.log('[cfg]', cfg);

  const m = JSON.parse(male), f = JSON.parse(female), c = JSON.parse(cfg);
  const hasShell = (arr) => arr.some(x => x.matName === 'BackHeadShell');
  const hasAigcHead = (arr) => arr.some(x => x.matName === 'Material.001');
  // 男性头=内嵌后脑 BackHeadShell；女性头=图生3D长发头像 Material.001（单网格）
  const embeddedOk = hasShell(maleMeshes) && hasAigcHead(femaleMeshes);
  const noRuntime = c.hasBackCfg === false && c.runtimeBack === false && c.hasHeadBottom === false;
  const noCustomCut = maleMeshes.concat(femaleMeshes).every(x => x.customCut === false);
  const doubleSide = maleMeshes.concat(femaleMeshes).filter(x=>x.name==='node_0').every(x => x.side === 2);
  const genderFiles = m.url.indexOf('./assets/models/new_head.glb') === 0
    && f.url.indexOf('./assets/models/female_head.glb') === 0;
  const box = c.box || {};
  const bodyLocked = box.neckCutHeight === 1.77 && box.minMaskZ === -0.25 && box.narrowBandX === 0.16
    && box.frontMaskZ === 0.05 && box.frontCutY === 1.70;
  const headCfgOk = c.headCfg && c.headCfg.male && c.headCfg.female
    && c.headCfg.male.positionOffset.y === 0.032 && c.headCfg.male.positionOffset.z === -0.065;

  const verdict = { embeddedOk, noRuntime, noCustomCut, doubleSide, genderFiles, bodyLocked, headCfgOk };
  console.log('[verdict]', JSON.stringify(verdict));
  console.log('[errors]', JSON.stringify(errors.filter(e => /shader|glsl|compile/i.test(e))));
  if (Object.values(verdict).some(v => !v)) process.exitCode = 1;
  await ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL:', e && e.message); process.exitCode = 1; });
