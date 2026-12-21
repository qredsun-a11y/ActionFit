/**
 * verify-head-refine.cjs —— 验证男性后脑材质=深藏蓝烤漆；女性头=图生3D长发头像正常加载。
 * 男性 new_head.glb 自带 BackHeadShell（node_0_2）；
 * 女性 female_head.glb 已换成图生3D单网格（Material.001 + 贴图），不再有 BackHeadShell。
 */
const boot = require('./cdp-boot.cjs');
(async () => {
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.reload', { ignoreCache: true });
  for (let i=0;i<30;i++){await boot.sleep(1000);try{if(await ev('!!(window.MF&&MF.GLBAvatar)'))break;}catch(e){}}
  await ev(`(async function(){var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
    if(!av.isReady()){av.setGender('male');await av.init(c,'male');}
    var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,300));}
    return 'OK';})()`);

  // 男性：检查后脑壳材质（node_0_2）
  const male = JSON.parse(await ev(`(function(){var av=MF.GLBAvatar,o=null;
    if(av._targetHeadBone)av._targetHeadBone.traverse(function(x){if(x.name==='node_0_2')o=x;});
    if(!o)return JSON.stringify({err:'no shell'});
    var m=o.material,col=m.color;
    return JSON.stringify({url:av._activeHeadCfg.url,mat:m.name,
      colorLinear:[+col.r.toFixed(4),+col.g.toFixed(4),+col.b.toFixed(4)],
      vertexColors:!!m.vertexColors,rough:m.roughness,metal:m.metalness,side:m.side});})()`));
  console.log('[male]', JSON.stringify(male));

  // 女性：检查图生3D头（单网格，带贴图，双面）
  const female = JSON.parse(await ev(`(async function(){var av=MF.GLBAvatar;
    av.setGender('female');var t0=Date.now();while(av._currentHeadGender!=='female'&&Date.now()-t0<8000){await new Promise(r=>setTimeout(r,200));}
    await new Promise(r=>requestAnimationFrame(r));
    var h=av._currentHeadMesh,mesh=null,tris=0;
    h.traverse(function(x){if(x.isMesh&&x.geometry){if(!mesh)mesh=x;var idx=x.geometry.index;tris+=(idx?idx.count:x.geometry.attributes.position.count)/3;}});
    if(!mesh)return JSON.stringify({err:'no mesh'});
    var m=mesh.material;
    return JSON.stringify({url:av._activeHeadCfg.url,mat:m.name,hasMap:!!m.map,
      vertexColors:!!m.vertexColors,side:m.side,tris:tris,
      scale:av._activeHeadCfg.scale,pos:av._activeHeadCfg.positionOffset,rot:av._activeHeadCfg.rotationOffset});})()`));
  console.log('[female]', JSON.stringify(female));

  const cfg = JSON.parse(await ev(`JSON.stringify({box:MF.HEAD_SWAP_CONFIG.maskCutBox,
    male:MF.HEAD_SWAP_CONFIG.GENDER_HEAD_CONFIG.male,
    female:MF.HEAD_SWAP_CONFIG.GENDER_HEAD_CONFIG.female})`));
  console.log('[cfg]', JSON.stringify(cfg));

  // 男性后脑纯色烤漆深蓝 0x17294a→linear≈[0.00857,0.02217,0.06848]，rough0.38/metal0.08，无顶点色
  const maleMat = male && male.vertexColors===false && male.colorLinear &&
    Math.abs(male.colorLinear[0]-0.00857)<0.002 && Math.abs(male.colorLinear[1]-0.02217)<0.002 && Math.abs(male.colorLinear[2]-0.06848)<0.002 &&
    Math.abs(male.rough-0.38)<0.02 && Math.abs(male.metal-0.08)<0.02 && male.side===2;
  // 女性图生3D头：单网格 Material.001、带贴图、双面、约30万三角、对位参数已切换到新值
  const femaleOk = female && !female.err && female.mat==='Material.001' && female.hasMap===true
    && female.side===2 && female.tris>250000
    && female.scale===0.40 && female.pos && female.pos.y===0.008 && female.pos.z===-0.130
    && female.rot && female.rot.x===0.08;
  const v = {
    maleMat: !!maleMat,
    femaleAigc: !!femaleOk,
    genderFiles: male.url.indexOf('new_head.glb')>=0 && female.url.indexOf('female_head.glb')>=0,
    bodyLocked: cfg.box.neckCutHeight===1.77 && cfg.box.frontCutY===1.70 && cfg.box.minMaskZ===-0.25,
  };
  console.log('[verdict]', JSON.stringify(v));
  await ws.close(); boot.cleanup();
  if (Object.values(v).some(x=>!x)) process.exitCode = 1;
})().catch(e=>{console.error('FAIL:',e&&e.message);process.exitCode=1;});
