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

const ACTIONS = [
  { key: 'armstretch', label: '展臂平举（双臂水平打开）', voice: '请把双臂水平打开，碰到两边的点' },
  { key: 'leftraise', label: '左臂上举（举你的左手，过肩）', voice: '请举起你的左手，碰到左上方的点' },
  { key: 'rightraise', label: '右臂上举（举你的右手，过肩）', voice: '请举起你的右手，碰到右上方的点' },
  { key: 'bothraise', label: '双臂上举（双手都过肩）', voice: '请把双手都举到上方的点' },
  { key: 'walk', label: '原地走（原地踏步，中等抬腿）', voice: '请原地踏步，脚踩到发光的点' },
  { key: 'run', label: '原地跑（高抬腿，快节奏）', voice: '请原地跑步，脚踩到发光的点' },
  { key: 'jump', label: '跳跃（跳起来）', voice: '请跳起来，碰到头顶上方的点' },
  { key: 'squat', label: '下蹲（蹲下去）', voice: '请蹲下去，碰到下方的点' },
];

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

  // 任何中止路径都必须还原页面，否则下一次测试会被残留的 interval / 屏蔽函数污染
  const cleanup = async () => {
    try {
      await ev(`(function(){
        if(window.__rpDrive){clearInterval(window.__rpDrive);window.__rpDrive=null;}
        var rp=MF.RewardPoints;
        if(rp){
          if(window.__origOnReward) rp.onReward=window.__origOnReward;
          if(window.__origOnMiss) rp.onMiss=window.__origOnMiss;
          if(window.__origOnWrong) rp.onWrongPoint=window.__origOnWrong;
          rp.reset();
        }
        if(window.__origStartLevel) MF.App._startLevel=window.__origStartLevel;
        var rc=document.getElementById('reward-canvas'); if(rc) rc.classList.remove('active');
        var o=document.getElementById('rp-verify-overlay'); if(o) o.remove();
        return true;})()`);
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
    window.__rpPoints=${JSON.stringify(POINTS)};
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
    var box=document.getElementById('rp-verify-overlay'); if(box) box.remove();
    box=document.createElement('div'); box.id='rp-verify-overlay';
    box.style.cssText='position:fixed;top:0;left:0;right:0;z-index:99999;background:rgba(0,0,0,.92);color:#fff;font-family:monospace;padding:14px 16px;pointer-events:none;border-bottom:4px solid #22d3ee;';
    box.innerHTML='<div id="rvo-title" style="font-size:24px;font-weight:bold;color:#22d3ee;"></div>'+
      '<div id="rvo-sub" style="font-size:17px;color:#FFD700;margin-top:6px;"></div>'+
      '<div id="rvo-status" style="font-size:19px;color:#9FE8FF;margin-top:8px;"></div>';
    (document.body||document.documentElement).appendChild(box);
    return 'OK';})()`);
  console.log('PREP=' + prep);
  if (prep !== 'OK') { await cleanup(); ws.close(); process.exit(2); }

  const setPrompt = (a, b, c) => ev(`(function(){
    var t=document.getElementById('rvo-title'),s=document.getElementById('rvo-sub'),st=document.getElementById('rvo-status');
    if(t)t.textContent=${JSON.stringify(a)};
    if(s)s.textContent=${JSON.stringify(b)};
    if(st)st.textContent=${JSON.stringify(c)};
    return true;})()`);

  // ── 2) 进校准页，等待基线 ────────────────────────────────────────────
  await ev('MF.App.showGame(MF.Levels.all[0].id)');
  await sleep(900);
  await ev("(function(){var b=document.getElementById('mc-start-btn');if(b)b.click();return true;})()");

  let st = null;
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
  let frame;
  try { frame = JSON.parse(frameRaw || '{}'); } catch { frame = {}; }
  const legVis = [frame.lhip, frame.rhip, frame.lknee, frame.rknee, frame.lank, frame.rank];
  const visMin = legVis.filter((v) => v != null).length ? Math.min(...legVis.filter((v) => v != null)) : 0;
  const ankleMaxY = Math.max(...(frame.ankleY || [0]).map((v) => (v == null ? 0 : v)));
  const inFrame = ankleMaxY <= 0.98;
  const thOK = frame.th != null && frame.th >= 0.10 && frame.th <= 0.45;
  const visOK = visMin >= 0.25;
  const frameOK = inFrame && thOK && visOK;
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

  await ev("(function(){MF.App.game.state='idle';return true;})()");

  // ── 4) 逐动作检查 ────────────────────────────────────────────────────
  const results = [];
  for (let i = 0; i < ACTIONS.length; i++) {
    const ac = ACTIONS[i];
    const ids = REQUIRED[ac.key];

    const begin = await ev(`(function(){var rp=MF.RewardPoints;
      rp.beginPhase(${JSON.stringify(ac.key)}, ${windowSec});
      window.__rpIds=${JSON.stringify(ids)};
      window.__rpAction=${JSON.stringify(ac.key)};
      window.__rpLog=[];
      return JSON.stringify({expected:rp._phaseExpected,group:rp._activeGroup,
        scale:+(rp._scale||1).toFixed(3),bodyH:rp._bodyH?+rp._bodyH.toFixed(4):null});})()`);
    let meta = {};
    try { meta = JSON.parse(begin || '{}'); } catch { meta = {}; }

    await setPrompt(`[${i + 1}/8] 请做：${ac.label}`, '先站好不动 1.5 秒，然后开始', '准备…');
    await sleep(1500);

    const idleRaw = await ev(`(function(){
      var rp=MF.RewardPoints,lm=MF.App.pose&&MF.App.pose.lastLandmarks;
      if(!lm||!lm.length) return JSON.stringify({});
      var out={};
      window.__rpIds.forEach(function(id){
        var p=window.__rpPoints.filter(function(x){return x.id===id;})[0];
        var pos=rp._pointPos(p,lm), j=rp._joint(p.joint,lm);
        if(pos&&j) out[id]=+Math.hypot((j.x-pos.x)/p.rx,(j.y-pos.y)/p.ry).toFixed(3);
      });
      return JSON.stringify(out);})()`);
    let idleDist = {};
    try { idleDist = JSON.parse(idleRaw || '{}'); } catch { idleDist = {}; }
    const idleVals = ids.map((k) => idleDist[k]).filter((v) => v != null && Number.isFinite(v));
    const idleDistMin = idleVals.length ? Math.min(...idleVals) : null;

    const sp = await ev(`(function(){try{
      var V=MF.Voice; if(V&&V.speak){V.cancel();V.speak(${JSON.stringify(ac.voice)},{priority:'high',rate:1.0,pitch:1.05});return 'SPOKE';}
      return 'NO_VOICE';}catch(e){return 'ERR:'+e.message;}})()`);
    console.log(`  🔊 ${i + 1}/8 ${ac.key}: ${ac.voice} (${sp})`);
    await setPrompt(`[${i + 1}/8] 请做：${ac.label}`, '现在开始做动作，直到看到命中', '识别中…');

    const minDist = {};
    ids.forEach((k) => { minDist[k] = Infinity; });
    const start = Date.now();
    let samples = 0, alive = true, maxHits = 0;
    while ((Date.now() - start) / 1000 < windowSec) {
      const snap = await ev(`(function(){
        var p=(MF.App&&MF.App.pose)||{}, rp=MF.RewardPoints, lm=p.lastLandmarks||[];
        var out={alive:!!(p.running&&lm.length),lm:lm.length,hits:rp?rp.getPhaseHits():0,
          scale:rp?+(rp._scale||1).toFixed(3):null,dist:{}};
        if(lm.length&&rp){
          window.__rpIds.forEach(function(id){
            var pt=window.__rpPoints.filter(function(x){return x.id===id;})[0];
            var pos=rp._pointPos(pt,lm), j=rp._midJoint(lm,pt.joint,pt);
            if(pos&&j) out.dist[id]=+Math.hypot((j.x-pos.x)/pt.rx,(j.y-pos.y)/pt.ry).toFixed(3);
          });
        }
        return JSON.stringify(out);})()`);
      if (snap && snap.indexOf('ERR:') !== 0) {
        let s;
        try { s = JSON.parse(snap); } catch { s = null; }
        if (s) {
          samples++;
          if (!s.alive) { alive = false; break; }
          if (s.hits > maxHits) maxHits = s.hits;
          Object.keys(s.dist || {}).forEach((k) => {
            const v = s.dist[k];
            if (Number.isFinite(v) && v < minDist[k]) minDist[k] = v;
          });
          await setPrompt(
            `[${i + 1}/8] 请做：${ac.label}`,
            '现在开始做动作，直到看到命中',
            `命中 ${s.hits} 次  |  骨架 ${s.lm} 点`,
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
      idleDist, idleDistMin, idleWarn, samples, alive, pass,
      hitLog: pv.log || [],
    };
    results.push(r);
    console.log(`RESULT ${ac.key}: hits=${hits}/${meta.expected || 0} minDist=${JSON.stringify(minDist)} ` +
      `idleDist=${JSON.stringify(idleDist)} samples=${samples} alive=${alive} ` +
      `status=${pass ? 'PASS' : 'FAIL'}${idleWarn ? ' WARN(站立已在点内)' : ''}`);
    if (!alive) { console.log('ABORT: 姿态链路掉线，后续动作未测'); break; }
  }

  // ── 5) 清理 ──────────────────────────────────────────────────────────
  await cleanup();

  const summary = {
    ts: new Date().toISOString(), windowSec, frame, frameCheck: { frameOK, inFrame, thOK, visOK },
    results, measured: results.length, total: ACTIONS.length,
    passCount: results.filter((r) => r.pass).length,
    notMeasured: ACTIONS.slice(results.length).map((a) => a.key),
  };
  const outFile = path.join(__dirname, 'verify-point-rewards-live.json');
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
