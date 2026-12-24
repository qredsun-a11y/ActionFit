/**
 * verify-head-material-isolation.cjs —— 排查 body 裁剪是否误挂新头材质（2026-12-18）
 * 核心：body 裁剪 shader 只作用于机甲 body 材质，绝不挂到 new_head.glb 材质实例上。
 * ① body 材质：有 __neckCut 标记 + cacheKey=neckcut-v10 + shader 含 discard 裁剪
 * ② 新头材质：无 __neckCut / 无 headbottom / cacheKey 非 neckcut* + shader 无 discard
 * ③ 材质实例隔离：body 材质数组与新头材质数组无交集（不是同一实例、不共享）
 * ④ 新头所有 Mesh 材质 side=THREE.DoubleSide(2)
 * ⑤ 新头 GLB 自带 BackHeadShell primitive（后脑完整，非运行时椭球）
 * ⑥ body 参数 + newHead 对位不变
 */
const boot = require('./cdp-boot.cjs');

(async () => {
  const base = await boot.ensure();
  const { ws, send, ev, errors } = await boot.connect(base, { urlMatch: /8765/ });
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.reload', { ignoreCache: true });
  for (let i=0;i<30;i++){await boot.sleep(1000);try{if(await ev('!!(window.MF&&MF.GLBAvatar)'))break;}catch(e){}}
  await ev(`(async function(){var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
    if(!av.isReady()){av.setGender('male');await av.init(c,'male');}
    var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,300));}
    return 'OK';})()`);

  const stat = await ev(`(function(){
    var av=MF.GLBAvatar,C=MF.HEAD_SWAP_CONFIG;
    var bodyMats=[],headMats=[];
    function probe(m){
      var ck=(m.customProgramCacheKey&&typeof m.customProgramCacheKey==='function')?m.customProgramCacheKey():null;
      var shader='';
      try{var st={uniforms:{},vertexShader:'#include <begin_vertex>\\n',fragmentShader:'void main() {\\n}'};
        if(m.onBeforeCompile)m.onBeforeCompile(st,av._renderer);shader=st.fragmentShader;}catch(e){shader='ERR '+e.message;}
      return {uuid:m.uuid,name:m.name||'',side:m.side,
        neckCut:!!(m.userData&&m.userData.__neckCut),headBottom:!!(m.userData&&m.userData.__headBottomCut),
        cacheKey:ck,hasDiscard:shader.indexOf('discard')>=0};
    }
    if(av._model)av._model.traverse(function(o){
      if(!o.isMesh||!o.material)return;
      for(var p=o;p;p=p.parent)if(p.name==='NewHeadGLB')return; // 排除新头
      var ms=Array.isArray(o.material)?o.material:[o.material];
      ms.forEach(function(m){if(m)bodyMats.push(probe(m));});
    });
    if(av._newHead)av._newHead.traverse(function(o){
      if(!o.isMesh||!o.material)return;
      var ms=Array.isArray(o.material)?o.material:[o.material];
      ms.forEach(function(m){if(m)headMats.push(probe(m));});
    });
    // body 材质 uuid 集合 vs 新头材质 uuid 交集
    var bodyUUIDs={};bodyMats.forEach(function(x){bodyUUIDs[x.uuid]=1;});
    var shared=headMats.filter(function(x){return bodyUUIDs[x.uuid];});
    return JSON.stringify({
      bodyMats:bodyMats,headMats:headMats,sharedCount:shared.length,
      hasRuntimeBack:!!av._backHeadMesh,hasBackCfg:!!C.backHead,hasHeadBottom:C.headBottomCutY!=null,
      box:C.maskCutBox,headCfg:C.GENDER_HEAD_CONFIG.male
    });
  })()`);
  console.log('[stat]', stat);
  console.log('[errors]', JSON.stringify(errors.filter(e => /shader|glsl|compile/i.test(e))));
  let s; try { s = JSON.parse(stat); } catch (e) { console.log('FAIL: stat 非 JSON'); process.exitCode = 1; return; }

  const bodyMats = s.bodyMats || [], headMats = s.headMats || [];
  // ① body 材质被裁剪（至少一个有 __neckCut + neckcut-v1x + discard）
  const bodyCutOk = bodyMats.length > 0 && bodyMats.some(x => x.neckCut && /neckcut-v1\d/.test(x.cacheKey||'') && x.hasDiscard);
  // ② 新头材质无裁剪
  const headNoCut = headMats.length > 0 && headMats.every(x => !x.neckCut && !x.headBottom && !/neckcut/.test(x.cacheKey||'') && !x.hasDiscard);
  // ③ 实例隔离
  const isolated = s.sharedCount === 0;
  // ④ 双面
  const doubleSide = headMats.every(x => x.side === 2);
  // ⑤ 自带后脑 primitive（新头材质里有 BackHeadShell）
  const embeddedBack = headMats.some(x => x.name === 'BackHeadShell') && !s.hasRuntimeBack && !s.hasBackCfg;
  // ⑥ 参数不变
  const box = s.box || {}, hc = s.headCfg || {};
  const paramsLocked = box.neckCutHeight === 1.77 && box.minMaskZ === -0.25 && box.narrowBandX === 0.16
    && box.frontMaskZ === 0.05 && box.frontCutY === 1.70
    && hc.scale === 0.289 && hc.positionOffset && hc.positionOffset.y === 0.032 && hc.positionOffset.z === -0.065
    // ★ 2026-12-20 面部正视修复后 rotationOffset.x 由 0.12 改为 0（male/female/全局三处统一）；
    //   此判据须同步跟随产品基准，否则永远是过期的假 FAIL（判据错≠产品 bug）。
    && hc.rotationOffset && hc.rotationOffset.x === 0 && !s.hasHeadBottom;

  const verdict = { bodyCutOk, headNoCut, isolated, doubleSide, embeddedBack, paramsLocked };
  console.log('[verdict]', JSON.stringify(verdict));
  if (Object.values(verdict).some(v => !v)) process.exitCode = 1;
  await ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL:', e && e.message); process.exitCode = 1; });
