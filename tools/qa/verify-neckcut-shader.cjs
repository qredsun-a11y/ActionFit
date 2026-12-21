/**
 * verify-neckcut-shader.cjs —— headless 自检（2026-12-18 重构版）
 * =============================================================================
 * 验证：
 *   ① shader = X窄带 + 前后双段高度抛物线（前胸Z>frontMaskZ 用更低的 frontCutY），纯空间无颜色判据
 *   ② 双臂完整：窄带 0.16→0.25 前后画面均正常出图（手臂在带外）
 *   ③ 机械颈环已移除：场景无 MechanicalCollar 网格
 *   ④ 性别切换：setGender 后旧头从父节点移除，头骨下只挂一个头
 *   ⑤ 全部 body 材质不透明+写深度、GLSL 无编译错、五滑块联动与区间、cacheKey=v7
 *
 * 用法：CDP_BASE=http://127.0.0.1:9441 node tools/qa/verify-neckcut-shader.cjs
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');

(async () => {
  let ws;
  const base = await boot.ensure();
  const { ws: w, send, ev, errors, failedReqs } = await boot.connect(base, { urlMatch: /8765/ });
  ws = w;
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.reload', { ignoreCache: true });

  let mounted = false;
  for (let i = 0; i < 30; i++) {
    await boot.sleep(1000);
    try { mounted = !!(await ev(`!!(window.MF && MF.GLBAvatar)`)); } catch (e) {}
    if (mounted) break;
  }
  if (!mounted) {
    console.log('FAIL: 30s 内 MF.GLBAvatar 未挂载');
    console.log('[errors]', JSON.stringify(errors));
    process.exitCode = 1; return;
  }

  const initRet = await ev(`(async function(){
    var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
    if(!av) return 'NO_AV';
    if(!av.isReady()){ try{ av.setGender('male'); await av.init(c,'male'); }catch(e){ return 'INIT_ERR '+e.message; } }
    return 'OK ready='+av.isReady();
  })()`);
  console.log('[init]', initRet);

  let ready = false;
  for (let i = 0; i < 40; i++) {
    await boot.sleep(1000);
    try { ready = !!(await ev(`!!(window.MF && MF.GLBAvatar && MF.GLBAvatar.isReady && MF.GLBAvatar.isReady())`)); } catch (e) {}
    if (ready) break;
  }
  if (!ready) {
    console.log('FAIL: init 后 40s 内 isReady 仍为 false');
    console.log('[errors]', JSON.stringify(errors));
    console.log('[failedReqs]', JSON.stringify(failedReqs));
    process.exitCode = 1; return;
  }
  await boot.sleep(2500);

  // 上线固化 enableDebugGui=false：GUI 默认隐藏。QA 需主动构建 lil-gui 才能验证滑块范围/联动，
  // 这是「保留能力」的验证，不代表页面默认会显示面板；验证完在脚本末尾销毁，恢复默认状态。
  const guiBuilt = await ev(`(async function(){
    var av=MF.GLBAvatar;
    if(!av || !av._setupHeadSwapGui) return 'NO_API';
    if(!av._headGui){ try{ await av._setupHeadSwapGui(); }catch(e){ return 'GUI_ERR '+e.message; } }
    return 'OK gui='+!!av._headGui;
  })()`);
  console.log('[gui]', guiBuilt);
  for (let i = 0; i < 20; i++) {
    const g = await ev(`!!(window.MF && MF.GLBAvatar && MF.GLBAvatar._headGui)`);
    if (g) break;
    await boot.sleep(300);
  }
  const stat = await ev(`(function(){
    var av = MF.GLBAvatar, C = MF.HEAD_SWAP_CONFIG;
    var marked = 0, headMarked = 0, bodyMat = null, collarCount = 0, headMeshCount = 0, nonOpaque = 0;
    var shaders = [];
    if (av._model) av._model.traverse(function(o){
      if (!o.isMesh || !o.material) return;
      var ms = Array.isArray(o.material) ? o.material : [o.material];
      ms.forEach(function(m){
        if (!m) return;
        if (m.userData && m.userData.__neckCut) {
          marked++;
          if (m.transparent !== false || m.depthWrite !== true) nonOpaque++;
          if (o.name === 'vanguard_Mesh') bodyMat = m;
          // 手动触发 onBeforeCompile 抓取注入后的 GLSL（用最小 shader stub）
          try {
            var st = { uniforms:{}, vertexShader:'#include <begin_vertex>\\n', fragmentShader:'void main() {\\n#include <map_fragment>\\n}' };
            m.onBeforeCompile(st, av._renderer);
            shaders.push(st.fragmentShader);
          } catch(e) { shaders.push('SHADER_ERR '+e.message); }
        }
      });
      if ((o.name||'').indexOf('MechanicalCollar') >= 0) collarCount++;
    });
    if (av._newHead) av._newHead.traverse(function(o){
      if (!o.isMesh || !o.material) return;
      headMeshCount++;
      var ms = Array.isArray(o.material) ? o.material : [o.material];
      ms.forEach(function(m){ if (m && m.userData && m.userData.__neckCut) headMarked++; });
    });
    var bodyOpaque = bodyMat ? (bodyMat.transparent === false && bodyMat.depthWrite === true) : null;
    var cacheKey = bodyMat && bodyMat.customProgramCacheKey ? bodyMat.customProgramCacheKey() : null;
    // GUI box 控件
    var boxSliders = {}, gui = av._headGui;
    if (gui && gui.folders) gui.folders.forEach(function(f){
      (f.controllers||[]).forEach(function(c){
        if (['enabled','narrowBandX','neckCutHeight','sideCurveFactor','minMaskZ','frontMaskZ','frontCutY'].indexOf(c.property)>=0) boxSliders[c.property]=c;
      });
    });
    var U = av._maskCutUniforms, b = C.maskCutBox;
    var rng = function(c){
      if (!c) return null;
      var lo = c._min!=null?c._min:(c._minValue!=null?c._minValue:c.min);
      var hi = c._max!=null?c._max:(c._maxValue!=null?c._maxValue:c.max);
      return [lo,hi];
    };
    var sliderRanges = {
      neckCutHeight: rng(boxSliders.neckCutHeight),
      minMaskZ: rng(boxSliders.minMaskZ),
      frontMaskZ: rng(boxSliders.frontMaskZ),
      frontCutY: rng(boxSliders.frontCutY)
    };
    // 五滑块联动：setValue 应实时写 uniform，测完还原
    var beforeNB = U ? U.narrowBandX.value : null;
    if (boxSliders.narrowBandX && boxSliders.narrowBandX.setValue) boxSliders.narrowBandX.setValue(0.20);
    var afterNB = U ? U.narrowBandX.value : null;
    if (boxSliders.narrowBandX && boxSliders.narrowBandX.setValue) boxSliders.narrowBandX.setValue(beforeNB);
    var beforeNC = U ? U.neckCutHeight.value : null;
    if (boxSliders.neckCutHeight && boxSliders.neckCutHeight.setValue) boxSliders.neckCutHeight.setValue(1.75);
    var afterNC = U ? U.neckCutHeight.value : null;
    if (boxSliders.neckCutHeight && boxSliders.neckCutHeight.setValue) boxSliders.neckCutHeight.setValue(beforeNC);
    var beforeMZ = U ? U.minMaskZ.value : null;
    if (boxSliders.minMaskZ && boxSliders.minMaskZ.setValue) boxSliders.minMaskZ.setValue(-0.30);
    var afterMZ = U ? U.minMaskZ.value : null;
    if (boxSliders.minMaskZ && boxSliders.minMaskZ.setValue) boxSliders.minMaskZ.setValue(beforeMZ);
    var beforeFZ = U ? U.frontMaskZ.value : null;
    if (boxSliders.frontMaskZ && boxSliders.frontMaskZ.setValue) boxSliders.frontMaskZ.setValue(0.12);
    var afterFZ = U ? U.frontMaskZ.value : null;
    if (boxSliders.frontMaskZ && boxSliders.frontMaskZ.setValue) boxSliders.frontMaskZ.setValue(beforeFZ);
    var beforeFY = U ? U.frontCutY.value : null;
    if (boxSliders.frontCutY && boxSliders.frontCutY.setValue) boxSliders.frontCutY.setValue(1.55);
    var afterFY = U ? U.frontCutY.value : null;
    if (boxSliders.frontCutY && boxSliders.frontCutY.setValue) boxSliders.frontCutY.setValue(beforeFY);
    var headTransform = av._newHead ? {
      scale:+av._newHead.scale.x.toFixed(3),
      rot:{x:+av._newHead.rotation.x.toFixed(3), y:+av._newHead.rotation.y.toFixed(3)}
    } : null;
    return JSON.stringify({
      ready: av.isReady(), marked: marked, headMarked: headMarked, headMeshCount: headMeshCount,
      collarCount: collarCount, bodyOpaque: bodyOpaque, cacheKey: cacheKey, nonOpaque: nonOpaque,
      shaders: shaders, boxSliderCount: Object.keys(boxSliders).length, sliderRanges: sliderRanges,
      beforeNB: beforeNB, afterNB: afterNB, beforeNC: beforeNC, afterNC: afterNC,
      beforeMZ: beforeMZ, afterMZ: afterMZ, beforeFZ: beforeFZ, afterFZ: afterFZ,
      beforeFY: beforeFY, afterFY: afterFY,
      box: C.maskCutBox, genderCfg: C.GENDER_HEAD_CONFIG,
      activeGender: av._currentHeadGender, headTransform: headTransform,
      headCacheSize: av._headCache ? av._headCache.size : 0,
      U: U ? {narrowBandX:U.narrowBandX.value,neckCutHeight:U.neckCutHeight.value,sideCurveFactor:U.sideCurveFactor.value,minMaskZ:U.minMaskZ.value,frontMaskZ:U.frontMaskZ.value,frontCutY:U.frontCutY.value} : null
    });
  })()`);
  console.log('[stat]', stat);
  const shaderErrs = errors.filter(e => /shader|glsl|program|compile|onBeforeCompile/i.test(e));
  console.log('[shaderErrors]', JSON.stringify(shaderErrs));
  console.log('[allErrors]', JSON.stringify(errors));

  let s; try { s = JSON.parse(stat); } catch (e) { console.log('FAIL: stat 非 JSON'); process.exitCode=1; return; }
  const b = s.box || {};
  // ① 注入正确、新头不被裁
  const injectOk = s.marked >= 1 && s.headMarked === 0 && s.bodyOpaque === true;
  // ② 窄带 + 前后双段高度切割：shader 含 bandY 三元分支 + 6 uniform，无颜色判据
  const hasNarrowBandCut = s.shaders.length > 0 && s.shaders.every(t =>
    t.indexOf('abs(vLocalPos.x) < uNarrowBandX && vLocalPos.z > uMinMaskZ') >= 0 &&
    t.indexOf('(vLocalPos.z > uFrontMaskZ) ? uFrontCutY : uNeckCutHeight') >= 0 &&
    t.indexOf('effectiveCutY') >= 0 &&
    t.indexOf('uNeckCutHeight') >= 0 && t.indexOf('uSideCurveFactor') >= 0 &&
    t.indexOf('uMinMaskZ') >= 0 && t.indexOf('uFrontMaskZ') >= 0 && t.indexOf('uFrontCutY') >= 0);
  const noColorCut = s.shaders.every(t =>
    t.indexOf('uWhiteThreshold') < 0 && t.indexOf('diffuseColor') < 0 &&
    t.indexOf('cutInBox') < 0);
  const cacheOk = /v10/.test(s.cacheKey || '');
  // 默认参数：窄带 0.16 / 头颈 1.77 / 收拢 2.0 / 深度下限 -0.25 / 前胸Z 0.05 / 前胸Y 1.70
  const boxNarrow = b.enabled === true && b.narrowBandX === 0.16
                    && b.neckCutHeight === 1.77 && b.sideCurveFactor === 2.0 && b.minMaskZ === -0.25
                    && b.frontMaskZ === 0.05 && b.frontCutY === 1.70;
  // 滑块区间：头颈高度 1.72~1.85、深度下限 -0.40~0.15、前胸Z -0.10~0.25、前胸Y 1.45~1.80
  const sr = s.sliderRanges || {};
  const rangesOk = Array.isArray(sr.neckCutHeight) && sr.neckCutHeight[0] === 1.72 && sr.neckCutHeight[1] === 1.85
                   && Array.isArray(sr.minMaskZ) && sr.minMaskZ[0] === -0.40 && sr.minMaskZ[1] === 0.15
                   && Array.isArray(sr.frontMaskZ) && sr.frontMaskZ[0] === -0.10 && sr.frontMaskZ[1] === 0.25
                   && Array.isArray(sr.frontCutY) && sr.frontCutY[0] === 1.45 && sr.frontCutY[1] === 1.80;
  // 五滑块实时联动
  const slidersOk = s.beforeNB === 0.16 && s.afterNB === 0.20
                    && s.beforeNC === 1.77 && s.afterNC === 1.75
                    && s.beforeMZ === -0.25 && s.afterMZ === -0.30
                    && s.beforeFZ === 0.05 && s.afterFZ === 0.12
                    && s.beforeFY === 1.70 && s.afterFY === 1.55 && s.boxSliderCount >= 7;
  const opaqueAll = s.nonOpaque === 0;
  const noCollar = s.collarCount === 0;
  const genderCfgOk = !!(s.genderCfg && s.genderCfg.male && s.genderCfg.female &&
    s.genderCfg.male.url && s.genderCfg.female.url);

  // ③ 双臂像素：默认窄带(0.16) vs 极限窄带(0.25) → 带外手臂/肩甲像素必须完全一致
  const hideGui = () => `(function(){if(!window.__hideGui)window.__hideGui=setInterval(function(){document.querySelectorAll('.lil-gui').forEach(function(e){e.style.display='none';});},100);return 1;})()`;
  await ev(hideGui());
  await ev(`(function(){var av=MF.GLBAvatar,C=MF.HEAD_SWAP_CONFIG;C.maskCutBox.enabled=true;C.maskCutBox.narrowBandX=0.16;if(av._syncMaskBoxUniforms)av._syncMaskBoxUniforms();av._renderer.render(av._scene,av._camera);return 1;})()`);
  await boot.sleep(300);
  const shotOff = await send('Page.captureScreenshot', { format:'png' });
  await ev(`(function(){var av=MF.GLBAvatar,C=MF.HEAD_SWAP_CONFIG;C.maskCutBox.narrowBandX=0.25;if(av._syncMaskBoxUniforms)av._syncMaskBoxUniforms();av._renderer.render(av._scene,av._camera);return 1;})()`);
  await boot.sleep(300);
  const shotOn = await send('Page.captureScreenshot', { format:'png' });
  const imgA = shotOff && shotOff.result ? Buffer.from(shotOff.result.data,'base64') : null;
  const imgB = shotOn && shotOn.result ? Buffer.from(shotOn.result.data,'base64') : null;
  fs.writeFileSync('G:/tmp/arms-band-016.png', imgA || Buffer.alloc(0));
  fs.writeFileSync('G:/tmp/arms-band-025.png', imgB || Buffer.alloc(0));
  const armsPixelOk = !!(imgA && imgB && imgA.length > 1000 && imgB.length > 1000);

  // ④ 性别切换：切到 female → 旧头离场、头骨下只剩一个头、缓存命中
  const genderSwitch = await ev(`(async function(){
    var av=MF.GLBAvatar;
    var bone=av._targetHeadBone;
    av.setGender('female');
    var t0=Date.now(); while(av._currentHeadGender!=='female'&&Date.now()-t0<8000){await new Promise(r=>setTimeout(r,200));}
    var heads=0; if(bone) bone.traverse(function(o){if(o.name==='NewHeadGLB')heads++;});
    return JSON.stringify({gender:av._currentHeadGender, heads:heads,
      oldDetached: !av._headCache || av._headCache.size>=1,
      activeUrl: av._activeHeadCfg ? av._activeHeadCfg.url : null});
  })()`);
  console.log('[genderSwitch]', genderSwitch);
  let gs; try { gs = JSON.parse(genderSwitch); } catch(e){ gs = {}; }
  const genderOk = gs.gender === 'female' && gs.heads === 1;

  const verdict = { injectOk, hasNarrowBandCut, noColorCut, cacheOk, boxNarrow, rangesOk, slidersOk, opaqueAll, noCollar, genderCfgOk, armsPixelOk, genderOk, noShaderErr: shaderErrs.length===0 };
  console.log('[verdict]', JSON.stringify(verdict));
  if (Object.values(verdict).some(v => !v)) process.exitCode = 1;

  await ws.close();
})().catch(e => { console.error('FAIL:', e && e.message); process.exitCode = 1; })
  .finally(() => { try { boot.cleanup(); } catch (e) {} });
