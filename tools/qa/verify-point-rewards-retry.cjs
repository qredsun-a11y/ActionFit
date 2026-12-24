/**
 * verify-point-rewards-live.cjs —— 真机八动作「奖励点」检查
 * ---------------------------------------------------------------------------
 * 与 verify-all-actions-v5.cjs 的区别：
 *   v5 检查“动作识别器”是否认出八个动作；
 *   本脚本检查“奖励点玩法”是否八动作都能被身体部位真正碰到并计分。
 *
 * 做法：
 *   1) 屏蔽 _startLevel，关卡不启动，摄像头留在校准页持续运行；
 *   2) 逐动作调用 RewardPoints.beginPhase(action) 点亮对应奖励点；
 *   3) 用 setInterval 手动驱动 RewardPoints.update/draw（游戏 tick 因关卡未启动而停摆）；
 *   4) 每个动作先静止 1.5s 记录“站立距离”，再播报动作并采样命中；
 *   5) 记录 hits / expected / 各判定关节到点位的最小归一化椭圆距离。
 *
 * 判据：
 *   PASS = hits > 0（该动作至少碰到一次奖励点）
 *   WARN = 站立距离 <= 1（没做动作就已进入点位，设计上不应发生）
 *
 * 用法：node tools/qa/verify-point-rewards-live.cjs [每动作秒数，默认10]
 * 前置：adb forward tcp:19222 localabstract:chrome_devtools_remote
 *       手机 Chrome 前台、已解锁、人站摄像头前 1.5~2m 全身入镜
 *       HTTPS 服务器 https://192.168.101.10:8443 正在运行
 */
'use strict';

const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wd = (p, ms = 12000) => Promise.race([
  p,
  new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms)),
]);

// 默认跑全部八个动作；可用 RETRY_KEYS 覆盖为子集。提示加"做到什么程度"的具体指引
const RETRY_KEYS = (process.env.RETRY_KEYS || 'armstretch,leftraise,rightraise,bothraise,walk,run,jump,squat').split(',');
const ALL_ACTIONS = [
  { key: 'armstretch', label: '展臂平举（双臂水平打开）', hint: '两只手臂向两侧平平打开，与肩同高，手腕尽量往外伸到画面边缘', voice: '请把双臂水平打开，碰到两边的点' },
  { key: 'leftraise', label: '左臂上举（举你的左手，过肩）', hint: '举起你的左手，越过肩膀尽量往上伸', voice: '请举起你的左手，碰到左上方的点' },
  { key: 'rightraise', label: '右臂上举（举你的右手，过肩）', hint: '举起你的右手，越过肩膀尽量往上伸', voice: '请举起你的右手，碰到右上方的点' },
  { key: 'bothraise', label: '双臂上举（双手都过肩）', hint: '两只手同时举过头顶,尽量往上伸直', voice: '请把双手都举到上方的点' },
  { key: 'walk', label: '原地走（原地踏步，中等抬腿）', hint: '原地踏步，脚抬到发光的点', voice: '请原地踏步，脚踩到发光的点' },
  { key: 'run', label: '原地跑（高抬腿，快节奏）', hint: '原地快速跑步，膝盖抬高', voice: '请原地跑步，脚踩到发光的点' },
  { key: 'jump', label: '跳跃（跳起来）', hint: '双脚离地向上跳，跳到最高点', voice: '请跳起来，碰到头顶上方的点' },
  { key: 'squat', label: '下蹲（蹲下去）', hint: '蹲下去，蹲到最低，屁股贴近脚踝', voice: '请蹲下去，碰到下方的点' },
];
const ACTIONS = ALL_ACTIONS.filter((a) => RETRY_KEYS.indexOf(a.key) >= 0);

// 与 js/reward-points.js 的 POINTS 保持同步（2026-12-22 镜像统一：真人系左负右正）
const POINTS = [
  { id: 'leftUpper',  anchor: 'model',  joint: 15,         dx: 0, dy: 0.006, rx: 0.085, ry: 0.060, side: 'L' },
  { id: 'rightUpper', anchor: 'model',  joint: 16,         dx: 0, dy: 0.006, rx: 0.085, ry: 0.060, side: 'R' },
  { id: 'bothLeftUp',  anchor: 'model',  joint: 15,         dx: -0.150, dy: -0.200, rx: 0.075, ry: 0.050 },
  { id: 'bothRightUp', anchor: 'model',  joint: 16,         dx:  0.100, dy: -0.210, rx: 0.075, ry: 0.050 },
  { id: 'leftSide',   anchor: 'torso',  joint: 15,         dx: -0.200, dy: -0.054, rx: 0.070, ry: 0.060 },
  { id: 'rightSide',  anchor: 'torso',  joint: 16,         dx:  0.185, dy: -0.054, rx: 0.070, ry: 0.060 },
  { id: 'leftFoot',   anchor: 'torso',  joint: 27,         dx: -0.050, dy:  0.192, rx: 0.030, ry: 0.055 },
  { id: 'rightFoot',  anchor: 'torso',  joint: 28,         dx:  0.016, dy:  0.192, rx: 0.030, ry: 0.055 },
  { id: 'lowCenter',  anchor: 'ground', joint: 'hipMid',   dx:  0,     dy: -0.145, rx: 0.075, ry: 0.075 },
  { id: 'highCenter', anchor: 'ground', joint: 0,          dx:  0,     dy: -0.572, rx: 0.075, ry: 0.060 },
];
const POINTS_JSON = JSON.stringify(POINTS);

// 与 js/reward-points.js 的 GROUPS 保持同步
const REQUIRED = {
  armstretch: ['leftSide', 'rightSide'],
  leftraise: ['leftUpper'],
  rightraise: ['rightUpper'],
  bothraise: ['bothLeftUp', 'bothRightUp'],
  walk: ['leftFoot', 'rightFoot'],
  run: ['leftFoot', 'rightFoot'],
  jump: ['highCenter'],
  squat: ['lowCenter'],
};

(async () => {
  const windowSec = parseInt(process.argv[2] || '10', 10);
  const base = 'http://127.0.0.1:19222';
  const tabs = (await (await fetch(base + '/json')).json())
    .filter((x) => x.type === 'page' && x.url.includes('8443'));
  if (!tabs.length) { console.log('NO_TAB'); process.exit(2); }

  const ws = new WebSocket(tabs[0].webSocketDebuggerUrl, { perMessageDeflate: false });
  await wd(new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); }));
  let id = 0;
  const pend = new Map();
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  const send = (method, params = {}) => wd(new Promise((res) => {
    const n = ++id;
    pend.set(n, res);
    ws.send(JSON.stringify({ id: n, method, params }));
  }));
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', {
      expression: expr, returnByValue: true, awaitPromise: true,
    });
    if (r.result && r.result.exceptionDetails) {
      return 'ERR:' + (r.result.exceptionDetails.text || '?');
    }
    return r.result && r.result.result ? r.result.result.value : undefined;
  };

  // keepHtml 非空：保留提示层显示最终结果汇总 + 保留模型可见（本次要求"保留提示信息"）。
  // keepHtml 为空（abort 路径）：还原页面，恢复干净首页，避免残留 interval / 屏蔽函数污染下次测试。
  const cleanup = async (keepHtml) => {
    try {
      await ev(`(function(){
        if(window.__rpDrive){clearInterval(window.__rpDrive);window.__rpDrive=null;}
        var keep=${keepHtml ? JSON.stringify(keepHtml) : 'null'};
        if(!keep){
          if(window.__rpModelLoop){cancelAnimationFrame(window.__rpModelLoop);window.__rpModelLoop=null;}
          if(window.__rpModel && MF.GLBAvatar && MF.GLBAvatar.setVisible) MF.GLBAvatar.setVisible(false);
        }
        var rp=MF.RewardPoints;
        if(rp){
          if(window.__origOnReward) rp.onReward=window.__origOnReward;
          if(window.__origOnMiss) rp.onMiss=window.__origOnMiss;
          if(window.__origOnWrong) rp.onWrongPoint=window.__origOnWrong;
          if(!keep) rp.reset();
        }
        if(window.__origStartLevel) MF.App._startLevel=window.__origStartLevel;
        var rc=document.getElementById('reward-canvas'); if(rc) rc.classList.remove('active');
        var o=document.getElementById('rp-verify-overlay');
        if(keep && o){ o.innerHTML=keep; }
        else if(o){ o.remove(); }
        return true;})()`);
      if (!keepHtml) {
        // abort 路径：测试未完成，恢复干净首页
        await send('Page.navigate', { url: 'https://192.168.101.10:8443/?v=done' + Date.now() });
        await sleep(2500);
      }
    } catch { /* 页面可能已关闭，忽略 */ }
  };

  await send('Runtime.enable');
  await send('Page.enable');
  try { await send('Page.bringToFront'); } catch { /* 忽略 */ }
  try {
    await send('Browser.grantPermissions', {
      permissions: [{ name: 'camera' }], origin: 'https://192.168.101.10:8443',
    });
  } catch { /* 忽略 */ }

  // ── 1) 屏蔽关卡 + 安装奖励点驱动 ─────────────────────────────────────
  const prep = await ev(`(function(){
    window.__alerts=[];
    window.alert=function(m){window.__alerts.push(String(m));console.warn('[ALERT]',m);};
    if(!window.__origStartLevel) window.__origStartLevel=MF.App._startLevel;
    MF.App._startLevel=function(){console.log('[VERIFY] _startLevel 已屏蔽，关卡不启动');};
    var rp=MF.RewardPoints;
    if(!rp) return 'NO_REWARD_POINTS';
    if(!window.__origOnReward) window.__origOnReward=rp.onReward;
    if(!window.__origOnMiss) window.__origOnMiss=rp.onMiss;
    if(!window.__origOnWrong) window.__origOnWrong=rp.onWrongPoint;
    window.__rpLog=[];
    window.__rpPoints=${POINTS_JSON};
    window.__rpIds=[];
    window.__rpAction=null;
    rp.onReward=function(info){
      window.__rpLog.push({
        t:+(performance.now()/1000).toFixed(3),
        action:info.action, point:info.point, label:info.label,
        x:+info.x.toFixed(3), y:+info.y.toFixed(3)
      });
      if(window.__origOnReward) window.__origOnReward(info);
    };
    rp.onMiss=function(){};        // 测试期静音，避免语音干扰动作提示
    rp.onWrongPoint=function(){};
    if(window.__rpDrive) clearInterval(window.__rpDrive);
    window.__rpDrive=setInterval(function(){
      var p=MF.App&&MF.App.pose, lm=p&&p.lastLandmarks;
      if(!rp||!p||!lm||!lm.length) return;
      rp.update(lm, window.__rpAction, 0.033);
      var rc=document.getElementById('reward-canvas');
      if(rc){
        rc.classList.add('active');
        rp.draw(rc, rc.clientWidth||window.innerWidth, rc.clientHeight||window.innerHeight);
      }
    }, 33);
    window.__rpModel=${process.env.SHOW_MODEL === '0' ? 'false' : 'true'};
    var box=document.getElementById('rp-verify-overlay'); if(box) box.remove();
    box=document.createElement('div'); box.id='rp-verify-overlay';
    // ★ 调试浮层放屏幕最底部窄条：不遮挡模型上半身与上举奖励点
    box.style.cssText='position:fixed;left:0;right:0;bottom:0;top:auto;width:auto;z-index:99999;background:rgba(0,0,0,.82);color:#fff;font-family:monospace;padding:5px 10px;pointer-events:none;border-radius:0;line-height:1.35;';
    box.innerHTML='<div style="display:flex;flex-wrap:wrap;gap:2px 10px;align-items:baseline;">'+
      '<span id="rvo-title" style="font-size:14px;font-weight:bold;color:#22d3ee;"></span>'+
      '<span id="rvo-dist" style="font-size:15px;color:#7CFC00;font-weight:bold;"></span>'+
      '<span id="rvo-status" style="font-size:12px;color:#9FE8FF;"></span>'+
      '<span id="rvo-sub" style="font-size:12px;color:#FFD700;"></span>'+
      '</div><div id="rvo-hint" style="font-size:11px;color:#FFD700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"></div>';
    (document.body||document.documentElement).appendChild(box);
    return 'OK';})()`);
  console.log('PREP=' + prep + ' PTS=' + (await ev('window.__rpPoints ? window.__rpPoints.length : -1')));
  if (prep !== 'OK') { await cleanup(); ws.close(); process.exit(2); }

  let st = null, frame = {}, lockMeta = {};
  let frameOK = true, inFrame = true, thOK = true, visOK = true;
  const setPrompt = (a, b, c, d, e) => ev(`(function(){
    var t=document.getElementById('rvo-title'),s=document.getElementById('rvo-sub'),st=document.getElementById('rvo-status');
    var h=document.getElementById('rvo-hint'),ds=document.getElementById('rvo-dist');
    if(t)t.textContent=${JSON.stringify(a)};
    if(s)s.textContent=${JSON.stringify(b)};
    if(st)st.textContent=${JSON.stringify(c)};
    if(h&&${JSON.stringify(d||'')})h.textContent=${JSON.stringify(d||'')};
    if(ds&&${JSON.stringify(e||'')})ds.textContent=${JSON.stringify(e||'')};
    return true;})()`);
  if (!process.env.REUSE_LIVE) {

  // ── 2) 切到 game 屏 + 手动初始化 3D 角色（不启动关卡时间线）──────────
  await ev('MF.App.showGame(MF.Levels.all[0].id)');
  await sleep(900);

  // ★ 真机踩坑（2026-12-22）：不能在 pose.start() 之前调 _initAvatar3D()——
  //   GLB/WebGL 初始化会与 MediaPipe WASM 抢占资源，导致姿态链路迟迟不启动。
  //   改为先点 mc-start-btn 完成校准（产品代码会在 _startLevel 自动初始化 3D 角色），
  //   校准成功后再等模型 ready 并立即冻结时间线（state='idle'），避免关卡结束回收链路。
  await ev("(function(){var b=document.getElementById('mc-start-btn');if(b)b.click();return true;})()");

  for (let i = 0; i < 90; i++) {
    st = await ev(`(function(){var p=MF.App.pose||{},d=p.detector||{};
      return JSON.stringify({running:p.running,lm:(p.lastLandmarks||[]).length,
        th:d.baseline?+d.baseline.torsoHeight.toFixed(4):null,
        state:(MF.App.game||{}).state,alerts:(window.__alerts||[]).length});})()`);
    if (st && /"th":[0-9.]/.test(st)) break;
    if (st && /"alerts":[1-9]/.test(st)) console.log('ALERT! ' + st);
    if (i % 8 === 0) console.log('  ' + st);
    await sleep(1000);
  }
  console.log('CALIB=' + st);
  if (!st || !/"th":[0-9.]/.test(st)) {
    console.log('ABORT: 基线未校准'); await cleanup(); ws.close(); process.exit(2);
  }

  // 校准完成（产品 _startLevel 已自动初始化 3D 角色）：等模型 ready，再冻结时间线
  let modelReady = false;
  for (let i = 0; i < 24; i++) {
    modelReady = await ev("(function(){var g=MF.GLBAvatar;return !!(g&&g.isReady&&g.isReady()&&g._visible)})()") === true;
    if (modelReady) break;
    if (i === 12 && process.env.SHOW_MODEL !== '0') {
      await ev(`(function(){
        if(!window.__rpModel) return 'OFF';
        try{
          MF.App._initAvatar3D();
          if(window.__rpModelLoop) cancelAnimationFrame(window.__rpModelLoop);
          (function loop(){
            var p=MF.App&&MF.App.pose, lm=p&&p.lastLandmarks, g=MF.GLBAvatar;
            if(lm && g && g.isReady && g.isReady()) { try{ g.updateFromPose(lm); }catch(e){} }
            window.__rpModelLoop=requestAnimationFrame(loop);
          })();
          return 'STARTED';
        }catch(e){ return 'ERR:'+(e.message||e); }
      })()`);
    }
    await sleep(500);
  }
  console.log('MODEL_READY=' + modelReady);
  await ev("(function(){if(MF.App.game)MF.App.game.state='idle';return true;})()");

  // ── 3) 全身入镜硬校验（沿用 v5 判据） ────────────────────────────────
  const frameRaw = await ev(`(function(){
    var p=MF.App.pose||{},d=p.detector||{},lm=p.lastLandmarks||[];
    function vis(i){return lm[i]?+((lm[i].visibility==null?1:lm[i].visibility)).toFixed(2):null;}
    function y(i){return lm[i]?+lm[i].y.toFixed(3):null;}
    var b=d.baseline||{};
    var ay=(y(27)!=null&&y(28)!=null)?(y(27)+y(28))/2:(y(27)!=null?y(27):y(28));
    var th=b.torsoHeight||0;
    return JSON.stringify({
      lhip:vis(23),rhip:vis(24),lknee:vis(25),rknee:vis(26),lank:vis(27),rank:vis(28),
      ankleY:[y(27),y(28)],th:th?+th.toFixed(4):null
    });})()`);
  try { frame = JSON.parse(frameRaw || '{}'); } catch { frame = {}; }
  const legVis = [frame.lhip, frame.rhip, frame.lknee, frame.rknee, frame.lank, frame.rank];
  const visMin = legVis.filter((v) => v != null).length ? Math.min(...legVis.filter((v) => v != null)) : 0;
  const ankleMaxY = Math.max(...(frame.ankleY || [0]).map((v) => (v == null ? 0 : v)));
  const inFrame = ankleMaxY <= 0.98;
  const thOK = frame.th != null && frame.th >= 0.10 && frame.th <= 0.45;
  const visOK = visMin >= 0.25;
  frameOK = inFrame && thOK && visOK;
  const reasons = [];
  if (!inFrame) reasons.push('踝关键点 y=' + ankleMaxY + '（需 ≤0.98，请后退 0.3~0.5m）');
  if (!thOK) reasons.push('躯干高=' + frame.th + '（需 0.10~0.45）');
  if (!visOK) reasons.push('腿部最低可见度=' + visMin + '（需 ≥0.25）');
  console.log('FRAME=' + JSON.stringify(frame));
  console.log('FRAME_CHECK=' + JSON.stringify({ frameOK, inFrame, thOK, visOK, reasons }));
  if (!frameOK) {
    reasons.forEach((r) => console.log('       · ' + r));
    console.log('ABORT: 未满足全身入镜条件');
    await cleanup(); ws.close(); process.exit(3);
  }

  // ★ 固定点位：本脚本屏蔽了 _startLevel（lockLayout 正常在里面调用），
  //   这里用校准成功帧手动锁定锚点/scale，使八动作点位全程不动。
  const lockRaw = await ev(`(function(){var rp=MF.RewardPoints,p=MF.App.pose;
    if(!rp||!p||typeof rp.lockLayout!=='function') return JSON.stringify({locked:false});
    var ok=rp.lockLayout(p.lastLandmarks);
    return JSON.stringify({locked:ok,layout:!!rp._layout,scale:+(rp._scale||1).toFixed(3)});})()`);
  console.log('LOCK_LAYOUT=' + lockRaw);
  try { lockMeta = JSON.parse(lockRaw || '{}'); } catch { lockMeta = {}; }
  } else {
    // REUSE_LIVE：复用已就绪的真人链路（校准+模型已就绪），避免重复开摄像头抢占 WebGL
    const liveRaw = await ev(`(function(){
      var p=MF.App.pose||{},d=p.detector||{},lm=p.lastLandmarks||[],rp=MF.RewardPoints;
      function vis(i){return lm[i]?+((lm[i].visibility==null?1:lm[i].visibility)).toFixed(2):null;}
      function y(i){return lm[i]?+lm[i].y.toFixed(3):null;}
      var b=d.baseline||{};
      return JSON.stringify({
        frame:{lhip:vis(23),rhip:vis(24),lknee:vis(25),rknee:vis(26),lank:vis(27),rank:vis(28),
          ankleY:[y(27),y(28)],th:b.torsoHeight?+b.torsoHeight.toFixed(4):null},
        lockMeta:{locked:!!(rp&&rp._layout),layout:!!(rp&&rp._layout),scale:+(rp&&rp._scale||1).toFixed(3)},
        running:!!p.running,lm:lm.length,
        ready:!!(MF.GLBAvatar&&MF.GLBAvatar.isReady&&MF.GLBAvatar.isReady()&&MF.GLBAvatar._visible)
      });})()`);
    let live;
    try { live = JSON.parse(liveRaw || '{}'); } catch { live = {}; }
    frame = live.frame || {}; lockMeta = live.lockMeta || {};
    const ankleMaxY = Math.max(...(frame.ankleY || [0]).map((v) => (v == null ? 0 : v)));
    const legVals = [frame.lhip, frame.rhip, frame.lknee, frame.rknee, frame.lank, frame.rank].filter((v) => v != null);
    inFrame = ankleMaxY <= 0.98;
    thOK = frame.th != null && frame.th >= 0.10 && frame.th <= 0.45;
    visOK = legVals.length > 0 && Math.min(...legVals) >= 0.25;
    frameOK = inFrame && thOK && visOK;
    console.log('REUSE_LIVE=' + JSON.stringify({ running: live.running, lm: live.lm, ready: live.ready, th: frame.th, scale: lockMeta.scale, frameOK }));
    if (!live.running || !live.lm || !live.ready) {
      console.log('ABORT: 复用链路未就绪'); await cleanup(); ws.close(); process.exit(2);
    }
  }

  await ev("(function(){MF.App.game.state='idle';return true;})()");

  // ── 4) 逐动作检查 ────────────────────────────────────────────────────
  const results = [];
  let squatShotTaken = false;   // 下蹲截图标记（汇总要用，必须在循环外声明）
  let snapErrShown = false;
  for (let i = 0; i < ACTIONS.length; i++) {
    const ac = ACTIONS[i];
    const ids = REQUIRED[ac.key];

    const OTHER_IDS = {
      leftraise: ['rightUpper'], rightraise: ['leftUpper'],
      bothraise: [], armstretch: [],
    }[ac.key] || [];
    const begin = await ev(`(function(){var rp=MF.RewardPoints;
      if(MF.App.game) MF.App.game.state='idle';
      rp.beginPhase(${JSON.stringify(ac.key)}, ${windowSec});
      window.__rpIds=${JSON.stringify(ids)};
      window.__rpOtherIds=${JSON.stringify(OTHER_IDS)};
      window.__rpAction=${JSON.stringify(ac.key)};
      window.__rpLog=[];
      return JSON.stringify({expected:rp._phaseExpected,group:rp._activeGroup,
        scale:+(rp._scale||1).toFixed(3),bodyH:rp._bodyH?+rp._bodyH.toFixed(4):null});})()`);
    let meta = {};
    try { meta = JSON.parse(begin || '{}'); } catch { meta = {}; }

    await setPrompt(`[${i + 1}/${ACTIONS.length}] 请做：${ac.label}`, ac.hint, '先站好不动 1.5 秒，然后开始', ac.hint, '距离 → 越小越好，<1.0 命中');
    await sleep(1500);

    const idleRaw = await ev(`(function(){
      var rp=MF.RewardPoints,lm=MF.App.pose&&MF.App.pose.lastLandmarks;
      if(!lm||!lm.length) return JSON.stringify({});
      var PTS=${POINTS_JSON}, out={};
      window.__rpIds.forEach(function(id){
        var p=PTS.filter(function(x){return x.id===id;})[0];
        var pos=rp._pointPos(p,lm), j=rp._midJoint(lm,p.joint,p);
        if(pos&&j){ var s=pos.s||1; out[id]=+Math.hypot((j.x-pos.x)/(p.rx*s),(j.y-pos.y)/(p.ry*s)).toFixed(3); }
      });
      return JSON.stringify(out);})()`);
    let idleDist = {};
    try { idleDist = JSON.parse(idleRaw || '{}'); } catch { idleDist = {}; }
    const idleVals = ids.map((k) => idleDist[k]).filter((v) => v != null && Number.isFinite(v));
    const idleDistMin = idleVals.length ? Math.min(...idleVals) : null;

    const sp = await ev(`(function(){try{
      var V=MF.Voice; if(V&&V.speak){V.cancel();V.speak(${JSON.stringify(ac.voice)},{priority:'high',rate:1.0,pitch:1.05});return 'SPOKE';}
      return 'NO_VOICE';}catch(e){return 'ERR:'+e.message;}})()`);
    console.log(`  🔊 ${i + 1}/${ACTIONS.length} ${ac.key}: ${ac.voice} (${sp})`);
    await setPrompt(`[${i + 1}/${ACTIONS.length}] 请做：${ac.label}`, ac.hint, '做到动作到位，看下方距离变成 <1.0 并保持', ac.hint, '距离 → 越小越好，<1.0 命中');

    const minDist = {};
    const bestCoord = {};
    ids.forEach((k) => { minDist[k] = Infinity; bestCoord[k] = null; });
    const start = Date.now();
    let samples = 0, alive = true, maxHits = 0, crossMin = Infinity;
    while ((Date.now() - start) / 1000 < windowSec) {
      const snap = await ev(`(function(){
        var p=(MF.App&&MF.App.pose)||{}, rp=MF.RewardPoints, lm=p.lastLandmarks||[];
        var out={alive:!!(p.running&&lm.length),lm:lm.length,hits:rp?rp.getPhaseHits():0,
          scale:rp?+(rp._scale||1).toFixed(3):null,dist:{},coord:{}};
        if(lm.length&&rp){
          var PTS=${POINTS_JSON};
          window.__rpIds.concat(window.__rpOtherIds||[]).forEach(function(id){
            var pt=PTS.filter(function(x){return x.id===id;})[0];
            var pos=rp._pointPos(pt,lm), j=rp._midJoint(lm,pt.joint,pt);
            if(pos&&j){
              var ps=pos.s||1;
              out.dist[id]=+Math.hypot((j.x-pos.x)/(pt.rx*ps),(j.y-pos.y)/(pt.ry*ps)).toFixed(3);
              // ★ 捕获坐标：记录最近帧的 joint/pos（归一化坐标），用于离线精确反推点位。
              //   ps = 点位实际缩放系数（=pos.s），rx/ry 用产品口径（pt.rx*ps）。
              var ps=pos.s||1;
              out.coord[id]={jx:+j.x.toFixed(4),jy:+j.y.toFixed(4),
                px:+pos.x.toFixed(4),py:+pos.y.toFixed(4),
                ps:+ps.toFixed(4),rx:+(pt.rx*ps).toFixed(4),ry:+(pt.ry*ps).toFixed(4)};
            }
          });
        }
        return JSON.stringify(out);})()`);
      if (snap && snap.indexOf('ERR:') === 0 && !snapErrShown) {
        console.log('  SNAP_ERR=' + snap);
        snapErrShown = true;
      }
      if (snap && snap.indexOf('ERR:') !== 0) {
        let s;
        try { s = JSON.parse(snap); } catch { s = null; }
        if (s) {
          samples++;
          if (!s.alive) { alive = false; break; }
          if (s.hits > maxHits) maxHits = s.hits;
          Object.keys(s.dist || {}).forEach((k) => {
            const v = s.dist[k];
            if (Number.isFinite(v) && ids.indexOf(k) >= 0 && v < minDist[k]) {
              minDist[k] = v;
              if (s.coord && s.coord[k]) bestCoord[k] = s.coord[k];
            }
            if (Number.isFinite(v) && OTHER_IDS.indexOf(k) >= 0 && v < crossMin) crossMin = v;
          });
          // ★ 下蹲目视确认：真人蹲到位（lowCenter 距离 < 1.2）时抓一帧，供目视核对机甲原头不露出。
          if (ac.key === 'squat' && !squatShotTaken && s.dist && s.dist.lowCenter != null && s.dist.lowCenter < 1.2) {
            try {
              const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: false });
              const b64 = shot.result && shot.result.data;
              if (b64) {
                const shotPath = path.join(__dirname, 'squat-head-visual.png');
                fs.writeFileSync(shotPath, Buffer.from(b64, 'base64'));
                console.log('SQUAT_SHOT=' + shotPath + ' dist=' + s.dist.lowCenter);
                squatShotTaken = true;
              }
            } catch (e) { console.log('SQUAT_SHOT_ERR=' + e.message); }
          }

          const distTxt = Object.keys(s.dist || {}).map((k) => {
            const v = s.dist[k];
            return k + '=' + (Number.isFinite(v) ? v.toFixed(2) : '--');
          }).join(' ') || '等待骨架…';
          await setPrompt(
            `[${i + 1}/${ACTIONS.length}] 请做：${ac.label}`,
            ac.hint,
            `命中 ${s.hits} 次  |  骨架 ${s.lm} 点  |  总距离越小越好`,
            ac.hint,
            distTxt,
          );
        }
      }
      await sleep(250);
    }

    ids.forEach((k) => { if (!Number.isFinite(minDist[k])) minDist[k] = null; });
    const minVals = ids.map((k) => minDist[k]).filter((v) => v != null);
    const minDistMax = minVals.length ? Math.max(...minVals) : null;

    const post = await ev(`(function(){var rp=MF.RewardPoints;
      return JSON.stringify({hits:rp.getPhaseHits(),total:rp.getTotalHits(),log:(window.__rpLog||[]).slice(-30)});})()`);
    let pv = {};
    try { pv = JSON.parse(post || '{}'); } catch { pv = {}; }
    const hits = maxHits > 0 ? maxHits : (pv.hits || 0);
    const pass = hits > 0;
    const idleWarn = idleDistMin != null && idleDistMin <= 1;

    const r = {
      action: ac.key, group: meta.group || null, expected: meta.expected || 0,
      scale: meta.scale || null, bodyH: meta.bodyH || null,
      hits, totalHits: pv.total || 0, minDist, minDistMax,
      crossMin: Number.isFinite(crossMin) ? crossMin : null,
      idleDist, idleDistMin, idleWarn, samples, alive, pass,
      // ★ 最近帧坐标（joint/pos/缩放系数/缩放后半径），供离线精确反推点位
      bestCoord,
      hitLog: pv.log || [],
    };
    results.push(r);
    console.log(`RESULT ${ac.key}: hits=${hits}/${meta.expected || 0} minDist=${JSON.stringify(minDist)} ` +
      `crossMin=${r.crossMin} idleDist=${JSON.stringify(idleDist)} samples=${samples} alive=${alive} ` +
      `status=${pass ? 'PASS' : 'FAIL'}${idleWarn ? ' WARN(站立已在点内)' : ''}`);
    if (!alive) { console.log('ABORT: 姿态链路掉线，后续动作未测'); break; }
  }

  // ── 5) 汇总数据 + 保留提示层显示结果 ────────────────────────────────
  const summary = {
    ts: new Date().toISOString(), windowSec, frame, frameCheck: { frameOK, inFrame, thOK, visOK },
    lockMeta, squatShotTaken,
    results, measured: results.length, total: ACTIONS.length,
    passCount: results.filter((r) => r.pass).length,
    notMeasured: ACTIONS.slice(results.length).map((a) => a.key),
  };

  // 结果汇总 HTML：写在提示层里保留（不清空），便于真人当场核对八个动作
  const rowsHtml = results.map((r) => {
    const color = r.pass ? '#7CFC00' : '#ff6b6b';
    const md = Object.keys(r.minDist || {}).map((k) => {
      const v = r.minDist[k];
      return k.replace('both', '').replace('Upper', 'U').replace('Side', 'S')
        .replace('Foot', 'F').replace('Center', 'C') + ':' + (v == null ? '-' : v);
    }).join(' ');
    return `<div style="font-size:11px;color:${color};margin-top:1px;">${r.pass ? 'PASS' : 'FAIL'} ${r.action.padEnd(11)} 命中${r.hits}/${r.expected || 0} 距离[${md}]</div>`;
  }).join('');
  const keepHtml = '<div style="font-size:14px;font-weight:bold;color:#22d3ee;">奖励点测试结果</div>'
    + `<div style="font-size:11px;color:#FFD700;">通过 ${summary.passCount}/${summary.total} ｜ 躯干高 ${frame && frame.th} ｜ scale ${results[0] && results[0].scale}</div>`
    + rowsHtml
    + '<div style="font-size:10px;color:#9FE8FF;">完成后由调试端复位页面</div>';
  await cleanup(keepHtml);

  const outFile = path.join(__dirname, 'verify-point-rewards-retry.json');
  fs.writeFileSync(outFile, JSON.stringify(summary, null, 2));
  console.log('RESULT_FILE=' + outFile);
  console.log('SUMMARY=' + JSON.stringify({
    pass: summary.passCount, total: summary.total, measured: summary.measured,
    failed: results.filter((r) => !r.pass).map((r) => r.action),
    idleWarn: results.filter((r) => r.idleWarn).map((r) => r.action),
    notMeasured: summary.notMeasured,
  }));
  ws.close();
  process.exit(0);
})().catch((e) => {
  console.error('FATAL: ' + e.message);
  process.exit(1);
});
