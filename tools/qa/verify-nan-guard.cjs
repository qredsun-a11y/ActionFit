/**
 * verify-nan-guard.cjs —— L3 坏帧（NaN/Infinity）防护专项闸门（零真人）
 * ---------------------------------------------------------------------------
 * 背景：2026-12-24 真机偶发 MediaPipe 输出非有限坐标，污染 EMA 平滑 →
 *       lockLayout 尺子 → 3D 根节点，造成奖励点消失、活动区恒判外、角色消失。
 * 本脚本在真实页面里注入坏帧，验证三层防护（pose / adapter / reward-points / avatar-glb）：
 *   ① pose._onResults 丢弃坏帧，lastLandmarks 与 detector.smoothLm 不变
 *   ② TasksPoseAdapter._onResults 过滤坏帧
 *   ③ rp.lockLayout 拒绝坏帧，_layout 不被污染；rp.update 坏帧不改写状态
 *   ④ GLBAvatar.updateFromPose 丢弃坏帧；历史 _rootSmooth 污染后自动 reset 自愈
 * 用法：node tools/qa/verify-nan-guard.cjs
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const { sleep } = boot;

(async () => {
  const base = await boot.ensure({ base: boot.DEFAULT_BASE, pageUrl: boot.DEFAULT_PAGE });
  const c = await boot.connect(base, { urlMatch: /8765|8443/ });
  await c.send('Runtime.enable');
  await c.send('Page.enable');
  await c.send('Page.navigate', { url: boot.DEFAULT_PAGE });
  for (let i = 0; i < 60; i++) {
    if (await c.ev('(function(){return !!(window.MF && MF.App && MF.RewardPoints && MF.Pose && MF.TasksPoseAdapter);})()')) break;
    await sleep(250);
  }
  const ready = await c.ev('(function(){return !!(window.MF && MF.App && MF.RewardPoints && MF.Pose && MF.TasksPoseAdapter);})()');
  if (!ready) throw new Error('页面/MF 未就绪');

  // 加载 3D 角色（headless 未启动摄像头，安全），用于覆盖 updateFromPose 分支
  await c.ev('(function(){ try { MF.App.showGame(MF.Levels.all[0].id); MF.App._initAvatar3D(); } catch(e) {} return true; })()');
  for (let i = 0; i < 60; i++) {
    if (await c.ev('(function(){return !!(MF.GLBAvatar && MF.GLBAvatar.isReady && MF.GLBAvatar.isReady());})()')) break;
    await sleep(250);
  }

  const raw = await c.ev(`(function(){
    // 构造合理站立骨架（torsoH≈0.133）
    function good(){
      var a=[];
      for(var i=0;i<33;i++) a.push({x:0.5,y:0.5,z:0,visibility:0.9});
      var set=function(i,x,y){a[i]={x:x,y:y,z:0,visibility:0.9};};
      set(0,0.50,0.22);
      set(11,0.42,0.38); set(12,0.58,0.38);
      set(13,0.36,0.52); set(14,0.64,0.52);
      set(15,0.30,0.66); set(16,0.70,0.66);
      set(23,0.46,0.513); set(24,0.54,0.513);
      set(25,0.45,0.70); set(26,0.55,0.70);
      set(27,0.45,0.88); set(28,0.55,0.88);
      return a;
    }
    function bad(kind){
      var a=good();
      if(kind==='x') a[15].x=NaN;
      if(kind==='y') a[27].y=Infinity;
      if(kind==='z') a[0].z=NaN;
      return a;
    }
    var checks=[];
    var ok=function(name,pass,detail){checks.push({name:name,pass:!!pass,detail:detail||''});};

    // ① pose._onResults 源头拦截（直接调原型，无需启动摄像头）
    var origLock = MF.usePlayerLock; MF.usePlayerLock = false;
    var p = { _readyToSend:false, lastLandmarks:null, detector:new MF.Pose.ActionDetector(), onPose:null };
    MF.Pose.MediaPipePoseAdapter.prototype._onResults.call(p, {poseLandmarks:good()});
    var beforeLm = p.lastLandmarks;
    var beforeSmooth = p.detector.smoothLm && p.detector.smoothLm.map(function(q){return q.x;}).join(',');
    var poseOk = true;
    ['x','y','z'].forEach(function(k){
      MF.Pose.MediaPipePoseAdapter.prototype._onResults.call(p, {poseLandmarks:bad(k)});
      if(p.lastLandmarks!==beforeLm) poseOk=false;
    });
    var afterSmooth = p.detector.smoothLm && p.detector.smoothLm.map(function(q){return q.x;}).join(',');
    MF.usePlayerLock = origLock;
    ok('pose._onResults 丢弃 NaN/Infinity 帧', poseOk && beforeSmooth===afterSmooth,
       'lastLandmarks='+(p.lastLandmarks===beforeLm?'held':'CHANGED')+' smooth='+(beforeSmooth===afterSmooth?'held':'CHANGED'));

    // ② TasksPoseAdapter._onResults 过滤坏帧
    var fake = {_resultTimes:[], lastPeopleCount:0, lastLandmarks:null,
      detector:{feed:function(){throw new Error('BAD_FRAME_FED');}},
      onPose:function(){throw new Error('BAD_FRAME_EMITTED');}};
    var adapterOk = true, adapterErr = '';
    try { MF.TasksPoseAdapter.prototype._onResults.call(fake, {landmarks:[bad('x')]}, 1); }
    catch(e){ adapterOk = false; adapterErr = e.message; }
    ok('TasksPoseAdapter._onResults 过滤坏人帧', adapterOk && fake.lastLandmarks===null, adapterErr);

    // ③ reward-points lockLayout / update
    var rp = MF.RewardPoints;
    var layOk = rp.lockLayout(good());
    var frozen = JSON.stringify(rp._layout);
    var rejectAll = ['x','y','z'].every(function(k){ return rp.lockLayout(bad(k))===false; });
    ok('rp.lockLayout 拒绝坏帧、保留有效尺子', layOk && rejectAll && JSON.stringify(rp._layout)===frozen,
       'locked='+layOk+' rejected='+rejectAll+' layoutUnchanged='+(JSON.stringify(rp._layout)===frozen));
    var hitsBefore = rp.getTotalHits(), zoneBefore = rp._zoneInside;
    var updOk = true;
    try { ['x','y','z'].forEach(function(k){ rp.update(bad(k), 'walk', 0.05); }); }
    catch(e){ updOk = false; }
    ok('rp.update 坏帧无异常、状态未被污染', updOk && rp.getTotalHits()===hitsBefore && rp._zoneInside===zoneBefore,
       'hits='+rp.getTotalHits()+' zone='+rp._zoneInside);

    // ④ avatar-glb updateFromPose 拦截 + 历史污染自愈（需 GLB ready；未 ready 时记 NOT_RUN）
    var gl = MF.GLBAvatar;
    if(gl && gl.isReady && gl.isReady() && gl._model){
      var mp = gl._model.position;
      var beforePos = mp.toArray().join(',');
      var upd3Ok = true;
      try { ['x','y','z'].forEach(function(k){ gl.updateFromPose(bad(k)); }); }
      catch(e){ upd3Ok = false; }
      ok('GLBAvatar.updateFromPose 丢弃坏帧', upd3Ok && mp.toArray().join(',')===beforePos,
         'pos='+(mp.toArray().join(',')===beforePos?'held':'CHANGED'));
      // 人为注入历史污染，下一帧好数据应自动 reset 并恢复有限
      gl._rootSmooth = new THREE.Vector3(NaN, NaN, NaN);
      gl.updateFromPose(good());
      var selfHeal = Number.isFinite(mp.x) && Number.isFinite(mp.y) && Number.isFinite(mp.z) &&
                     (!gl._rootSmooth || Number.isFinite(gl._rootSmooth.x));
      ok('GLBAvatar 历史 NaN 污染自动自愈', selfHeal,
         'pos='+mp.toArray().map(function(v){return Number(v).toFixed(3);}).join(','));
    } else {
      checks.push({name:'GLBAvatar.updateFromPose 坏帧/自愈', pass:null, detail:'NOT_RUN (GLB 未 ready)'});
    }

    return JSON.stringify(checks);
  })()`);

  const checks = JSON.parse(raw);
  let fail = 0;
  for (const q of checks) {
    const tag = q.pass === null ? 'NOT_RUN' : (q.pass ? 'PASS' : 'FAIL');
    if (q.pass === false) fail++;
    console.log(`[${tag}] ${q.name}${q.detail ? '  ' + q.detail : ''}`);
  }
  console.log(fail ? `❌ NAN GUARD FAIL (${fail})` : '✅ NAN GUARD PASS');
  boot.cleanup();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); boot.cleanup(); process.exit(2); });
