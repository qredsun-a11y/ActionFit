/**
 * verify-backhead.cjs —— 后脑勺补全 + 新头解除裁剪自检（2026-12-18）
 * =============================================================================
 * 验证：
 *   ① body 裁剪参数完全不变（1.77/-0.25/0.16/front*、对位 0.032/-0.065）
 *   ② 新头材质无任何 onBeforeCompile 裁剪（无 __headBottomCut / __neckCut / headbottom cacheKey）
 *   ③ 新头材质 side = THREE.DoubleSide（2）
 *   ④ 后脑勺椭球 BackHeadShell 存在、scale/position 与配置一致、castShadow
 *   ⑤ GUI 面板「后脑勺补全 (BackHead)」含 visible + scale(x,y,z) + position(y,z) 六控件，联动生效
 *   ⑥ 三视角截图（正/侧/后）人工判读后脑融合
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');

(async () => {
  const base = await boot.ensure();
  const { ws, send, ev, errors } = await boot.connect(base, { urlMatch: /8765/ });
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.reload', { ignoreCache: true });
  let mounted = false;
  for (let i = 0; i < 30; i++) { await boot.sleep(1000); try { mounted = !!(await ev(`!!(window.MF&&MF.GLBAvatar)`)); } catch (e) {} if (mounted) break; }
  if (!mounted) { console.log('FAIL: 30s 未挂载'); process.exitCode = 1; return; }
  const initRet = await ev(`(async function(){
    var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
    if(!av.isReady()){try{av.setGender('male');await av.init(c,'male');}catch(e){return 'INIT_ERR '+e.message;}}
    var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,300));}
    return 'OK';
  })()`);
  console.log('[init]', initRet);
  for (let i = 0; i < 20; i++) { const g = await ev(`!!(window.MF&&MF.GLBAvatar&&MF.GLBAvatar._headGui)`); if (g) break; await boot.sleep(300); }

  const stat = await ev(`(function(){
    var av=MF.GLBAvatar,C=MF.HEAD_SWAP_CONFIG;
    var headMats=0, glbMats=0, headCustomCut=0, headNotDouble=0, headMarkedNeckCut=0, headCacheKeys=[];
    if(av._newHead)av._newHead.traverse(function(o){
      if(!o.isMesh||!o.material)return;
      // 椭球是程序化补全件，不算 GLB 原网格的双面检查
      var isShell = (o.name==='BackHeadShell');
      var ms=Array.isArray(o.material)?o.material:[o.material];
      ms.forEach(function(m){
        if(!m)return; headMats++;
        if(!isShell){ glbMats++; if(m.side!==2) headNotDouble++; }
        if(m.userData&&m.userData.__headBottomCut) headCustomCut++;
        if(m.userData&&m.userData.__neckCut) headMarkedNeckCut++;
        var ck=(m.customProgramCacheKey&&typeof m.customProgramCacheKey==='function')?m.customProgramCacheKey():null;
        if(ck&&ck.indexOf('headbottom')>=0) headCacheKeys.push(ck);
      });
    });
    var bh=av._backHeadMesh;
    var backHead=bh?{name:bh.name,visible:bh.visible,castShadow:bh.castShadow,
      scale:{x:+bh.scale.x.toFixed(3),y:+bh.scale.y.toFixed(3),z:+bh.scale.z.toFixed(3)},
      pos:{x:+bh.position.x.toFixed(3),y:+bh.position.y.toFixed(3),z:+bh.position.z.toFixed(3)},
      parentIsHead: !!(bh.parent&&bh.parent.name==='NewHeadGLB'),
      geoType: bh.geometry?bh.geometry.type:null,
      color: bh.material&&bh.material.color?bh.material.color.getHexString():null,
      roughness: bh.material?bh.material.roughness:null,
      metalness: bh.material?bh.material.metalness:null
    }:null;
    // GUI 控件：BackHead folder 特征是首个 controller 为 visible（其他 folder 都没有）
    var backFolder=null, gui=av._headGui;
    if(gui&&gui.folders)gui.folders.forEach(function(f){
      var props=(f.controllers||[]).map(function(c){return c.property;});
      if(props.length>=6 && props[0]==='visible' && props.indexOf('x')>=0 && props.indexOf('z')>=0){
        backFolder={title:String(f.title||''),props:props};
      }
    });
    return JSON.stringify({
      headMats:headMats,glbMats:glbMats,headCustomCut:headCustomCut,headNotDouble:headNotDouble,
      headMarkedNeckCut:headMarkedNeckCut,headCacheKeys:headCacheKeys,
      backHead:backHead,backFolder:backFolder,
      cfgBackHead:C.backHead,
      maskCutBox:C.maskCutBox, headCfg:C.GENDER_HEAD_CONFIG.male
    });
  })()`);
  console.log('[stat]', stat);
  console.log('[errors]', JSON.stringify(errors.filter(e => /shader|glsl|compile/i.test(e))));
  let s; try { s = JSON.parse(stat); } catch (e) { console.log('FAIL: stat 非 JSON'); process.exitCode = 1; return; }

  // GUI 联动单独测：visible 开关 setValue 后 mesh.visible 同步，测完还原
  const visTest = await ev(`(function(){
    var av=MF.GLBAvatar,gui=av._headGui,bh=av._backHeadMesh;
    if(!gui||!bh)return JSON.stringify({ok:false});
    var vc=null;
    gui.folders.forEach(function(f){
      var props=(f.controllers||[]).map(function(c){return c.property;});
      if(props.length>=6 && props[0]==='visible')(f.controllers||[]).forEach(function(c){
        if(c.property==='visible')vc=c;
      });
    });
    if(!vc)return JSON.stringify({ok:false});
    var before=bh.visible;
    vc.setValue(false);var after=bh.visible;
    vc.setValue(before);
    return JSON.stringify({ok:true,before:before,after:after});
  })()`);
  let vt; try { vt = JSON.parse(visTest); } catch (e) { vt = {}; }

  const box = s.maskCutBox || {}, hc = s.headCfg || {};
  const bodyLocked = box.neckCutHeight === 1.77 && box.minMaskZ === -0.25 && box.narrowBandX === 0.16
    && box.frontMaskZ === 0.05 && box.frontCutY === 1.70
    && hc.scale === 0.289 && hc.positionOffset && hc.positionOffset.y === 0.032 && hc.positionOffset.z === -0.065
    && hc.rotationOffset && hc.rotationOffset.x === 0.12;
  const noCustomCut = s.headCustomCut === 0 && s.headMarkedNeckCut === 0 && s.headCacheKeys.length === 0;
  const doubleSide = s.glbMats >= 1 && s.headNotDouble === 0;
  const bh = s.backHead || {}, cfg = s.cfgBackHead || {};
  const backHeadOk = !!s.backHead && bh.name === 'BackHeadShell' && bh.parentIsHead === true
    && bh.castShadow === true && bh.geoType === 'SphereGeometry'
    && bh.scale && bh.scale.x === cfg.scale.x && bh.scale.y === cfg.scale.y && bh.scale.z === cfg.scale.z
    && bh.pos && bh.pos.y === cfg.position.y && bh.pos.z === cfg.position.z
    && bh.color === '182436' && bh.roughness === 0.65 && bh.metalness === 0.05;
  const guiProps = (s.backFolder && s.backFolder.props) || [];
  const guiOk = !!s.backFolder && ['visible','x','y','z'].every(k => guiProps.indexOf(k) >= 0)
    && guiProps.length >= 6 && vt.ok === true && vt.before === true && vt.after === false;

  const verdict = { bodyLocked, noCustomCut, doubleSide, backHeadOk, guiOk };
  console.log('[verdict]', JSON.stringify(verdict));
  if (Object.values(verdict).some(v => !v)) process.exitCode = 1;

  // 三视角截图
  await ev(`(function(){
    var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
    document.querySelectorAll('.screen').forEach(function(x){x.style.display='none';});
    var g=document.getElementById('screen-game');if(g){g.style.display='flex';g.classList.add('active');}
    ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
    var hud=document.querySelector('.hud');if(hud)hud.style.display='none';
    var st=c.parentNode;if(st)st.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
    av.reset();av.setVisible(true);c.style.display='block';c.classList.add('active');
    try{av.resize(innerWidth,innerHeight);}catch(e){}
    av._poseActive=true;if(av._mixer)av._mixer.setTime(0);av._model.updateMatrixWorld(true);
    if(!window.__hideGui)window.__hideGui=setInterval(function(){document.querySelectorAll('.lil-gui').forEach(function(e){e.style.display='none';});},100);
    window.__cam=function(mode){var cc=av._modelCenter||{x:0,z:0};
      if(mode==='front')av._camera.position.set(cc.x,1.80,cc.z+1.3);
      if(mode==='side')av._camera.position.set(0.95,1.80,0.72);
      if(mode==='back')av._camera.position.set(-0.75,1.85,-0.85);
      av._camera.lookAt(cc.x,1.78,cc.z);av._camera.updateProjectionMatrix();av._renderer.render(av._scene,av._camera);};
    return 1;
  })()`);
  for (const v of ['front', 'side', 'back']) {
    await ev(`window.__cam('${v}')`);
    await boot.sleep(250);
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    if (shot && shot.result) {
      const out = 'G:/tmp/backhead-' + v + '.png';
      fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
      console.log('[shot]', out);
    }
  }
  await ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL:', e && e.message); process.exitCode = 1; })
  .finally(() => { try { boot.cleanup(); } catch (e) {} });
