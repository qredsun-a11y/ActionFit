/**
 * verify-head-bottom-cut.cjs —— 新头底部裁剪自检（2026-12-18）
 * =============================================================================
 * 验证：
 *   ① body 参数锁定未变（neckCutHeight=1.77 / minMaskZ=-0.08 / narrowBandX=0.16 / 对位值）
 *   ② 新头材质注入 headbottom-v1：shader 含 vHeadLocalPos + uHeadBottomCutY，无 body 的 __neckCut 标记
 *   ③ 新头材质 transparent=false / depthWrite=true
 *   ④ uniform 单例：滑块 setValue 实时写 uniform（含渲染强制刷新）
 *   ⑤ GUI 滑块存在且范围 -0.5~0.5 / step 0.005
 *   ⑥ 视觉档位扫描：默认不切脸，cutY 拉高逐档切掉灰白 collar（截图人工判读）
 *
 * 用法：node tools/qa/verify-head-bottom-cut.cjs
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');

(async () => {
  const base = await boot.ensure();
  const { ws, send, ev, errors } = await boot.connect(base, { urlMatch: /8765/ });
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.reload', { ignoreCache: true });

  let mounted = false;
  for (let i = 0; i < 30; i++) {
    await boot.sleep(1000);
    try { mounted = !!(await ev(`!!(window.MF && MF.GLBAvatar)`)); } catch (e) {}
    if (mounted) break;
  }
  if (!mounted) { console.log('FAIL: 30s 内 MF.GLBAvatar 未挂载'); process.exitCode = 1; return; }

  const initRet = await ev(`(async function(){
    var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
    if(!av.isReady()){ try{ av.setGender('male'); await av.init(c,'male'); }catch(e){ return 'INIT_ERR '+e.message; } }
    var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,300));}
    return 'OK ready='+av.isReady();
  })()`);
  console.log('[init]', initRet);

  for (let i = 0; i < 20; i++) {
    const g = await ev(`!!(window.MF && MF.GLBAvatar && MF.GLBAvatar._headGui)`);
    if (g) break;
    await boot.sleep(300);
  }

  const stat = await ev(`(function(){
    var av=MF.GLBAvatar, C=MF.HEAD_SWAP_CONFIG;
    var headShaders=[], headMarkedNeckCut=0, headBottomMarked=0, headNonOpaque=0, headMats=0, headCacheKey=null;
    if(av._newHead) av._newHead.traverse(function(o){
      if(!o.isMesh||!o.material)return;
      var ms=Array.isArray(o.material)?o.material:[o.material];
      ms.forEach(function(m){
        if(!m)return; headMats++;
        if(m.transparent!==false||m.depthWrite!==true) headNonOpaque++;
        if(m.userData&&m.userData.__neckCut) headMarkedNeckCut++;
        if(m.userData&&m.userData.__headBottomCut){
          headBottomMarked++;
          headCacheKey=m.customProgramCacheKey?m.customProgramCacheKey():null;
          try{
            var st={uniforms:{},vertexShader:'#include <begin_vertex>\\n',fragmentShader:'void main() {\\n}'};
            m.onBeforeCompile(st, av._renderer);
            headShaders.push({v:st.vertexShader,f:st.fragmentShader,hasU:!!st.uniforms.uHeadBottomCutY});
          }catch(e){headShaders.push({err:e.message});}
        }
      });
    });
    // GUI 找 headBottomCutY 滑块
    var slider=null, gui=av._headGui;
    if(gui&&gui.folders)gui.folders.forEach(function(f){
      (f.controllers||[]).forEach(function(c){if(c.property==='headBottomCutY')slider=c;});
    });
    var sr=slider?[slider._min!=null?slider._min:slider.min, slider._max!=null?slider._max:slider.max, slider._step!=null?slider._step:slider.step]:null;
    // uniform 联动：setValue 写 uniform，测完还原
    var before = slider ? slider.getValue() : null;
    var Ubefore = av._headBottomUniform ? av._headBottomUniform.value : null;
    if(slider&&slider.setValue) slider.setValue(-0.35);
    var Uafter = av._headBottomUniform ? av._headBottomUniform.value : null;
    if(slider&&slider.setValue&&before!=null) slider.setValue(before);
    return JSON.stringify({
      headMats:headMats, headBottomMarked:headBottomMarked, headMarkedNeckCut:headMarkedNeckCut,
      headNonOpaque:headNonOpaque, headCacheKey:headCacheKey, headShaders:headShaders,
      sliderRange:sr, before:before, Ubefore:Ubefore, Uafter:Uafter,
      cfgHeadBottom: C.headBottomCutY,
      maskCutBox: C.maskCutBox,
      headCfg: C.GENDER_HEAD_CONFIG.male,
      uniformVal: av._headBottomUniform?av._headBottomUniform.value:null
    });
  })()`);
  console.log('[stat]', stat);
  console.log('[errors]', JSON.stringify(errors.filter(e => /shader|glsl|program|compile|onBeforeCompile/i.test(e))));

  let s; try { s = JSON.parse(stat); } catch (e) { console.log('FAIL: stat 非 JSON'); process.exitCode = 1; return; }
  const box = s.maskCutBox || {}, headCfg = s.headCfg || {};
  const bodyLocked = box.neckCutHeight === 1.77 && box.minMaskZ === -0.25 && box.narrowBandX === 0.16
    && box.frontMaskZ === 0.05 && box.frontCutY === 1.70
    && headCfg.scale === 0.289 && headCfg.positionOffset && headCfg.positionOffset.y === 0.032
    && headCfg.positionOffset.z === -0.065
    && headCfg.rotationOffset && headCfg.rotationOffset.x === 0.12;
  const injectOk = s.headBottomMarked === s.headMats && s.headMats >= 1 && s.headMarkedNeckCut === 0
    && s.headCacheKey === 'headbottom-v1';
  const shaderOk = s.headShaders.length > 0 && s.headShaders.every(h =>
    h.hasU === true && h.v && h.f &&
    h.v.indexOf('varying vec3 vHeadLocalPos') >= 0 &&
    h.v.indexOf('vHeadLocalPos = position') >= 0 &&
    h.f.indexOf('uniform float uHeadBottomCutY') >= 0 &&
    h.f.indexOf('vHeadLocalPos.y < uHeadBottomCutY') >= 0 &&
    h.f.indexOf('discard') >= 0);
  const opaqueOk = s.headNonOpaque === 0;
  const rangeOk = Array.isArray(s.sliderRange) && s.sliderRange[0] === -0.5 && s.sliderRange[1] === 0.5 && s.sliderRange[2] === 0.005;
  const uniformOk = s.before === s.cfgHeadBottom && s.Ubefore === s.cfgHeadBottom && s.Uafter === -0.35;
  const visualDefaultOk = s.cfgHeadBottom === 0.03;

  const verdict = { bodyLocked, injectOk, shaderOk, opaqueOk, rangeOk, uniformOk, visualDefaultOk };
  console.log('[verdict]', JSON.stringify(verdict));
  if (Object.values(verdict).some(v => !v)) process.exitCode = 1;

  // ⑥ 视觉档位扫描：隐藏 UI，固定相机，逐档截图
  await ev(`(function(){
    var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
    document.querySelectorAll('.screen').forEach(function(x){x.style.display='none';});
    var g=document.getElementById('screen-game');if(g){g.style.display='flex';g.classList.add('active');}
    ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
    var hud=document.querySelector('.hud');if(hud)hud.style.display='none';
    var st=c.parentNode;if(st)st.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
    av.reset();av.setVisible(true);c.style.display='block';c.classList.add('active');
    try{av.resize(innerWidth,innerHeight);}catch(e){}
    var cc=av._modelCenter||{x:0,z:0};av._camera.position.set(cc.x,1.80,Math.min(av._camera.position.z,cc.z+1.3));av._camera.lookAt(cc.x,1.78,cc.z);av._camera.updateProjectionMatrix();
    av._poseActive=true;if(av._mixer)av._mixer.setTime(0);av._model.updateMatrixWorld(true);
    if(!window.__hideGui)window.__hideGui=setInterval(function(){document.querySelectorAll('.lil-gui').forEach(function(e){e.style.display='none';});},100);
    return 1;
  })()`);
  const levels = [-0.05, 0.0, 0.03, 0.06];
  const views = [
    { tag: 'front', cam: null },
    { tag: 'side', cam: [1.05, 1.80, 0.78] },   // 侧前方，看耳后翻领
  ];
  for (const y of levels) {
    await ev(`(function(){var av=MF.GLBAvatar,C=MF.HEAD_SWAP_CONFIG;C.headBottomCutY=${y};if(av._syncHeadBottomUniform)av._syncHeadBottomUniform();av._model.updateMatrixWorld(true);return 1;})()`);
    for (const v of views) {
      if (v.cam) await ev(`(function(){var av=MF.GLBAvatar;av._camera.position.set(${v.cam[0]},${v.cam[1]},${v.cam[2]});av._camera.lookAt(0,1.78,0);av._camera.updateProjectionMatrix();av._renderer.render(av._scene,av._camera);return 1;})()`);
      else await ev(`(function(){var av=MF.GLBAvatar;var cc=av._modelCenter||{x:0,z:0};av._camera.position.set(cc.x,1.80,Math.min(av._camera.position.z,cc.z+1.3));av._camera.lookAt(cc.x,1.78,cc.z);av._camera.updateProjectionMatrix();av._renderer.render(av._scene,av._camera);return 1;})()`);
      await boot.sleep(250);
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      if (shot && shot.result) {
        const out = 'G:/tmp/hc-' + v.tag + '-' + String(y).replace('-', 'm').replace('.', '_') + '.png';
        fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
        console.log('[shot]', out);
      }
    }
  }

  await ws.close();
})().catch(e => { console.error('FAIL:', e && e.message); process.exitCode = 1; })
  .finally(() => { try { boot.cleanup(); } catch (e) {} });
