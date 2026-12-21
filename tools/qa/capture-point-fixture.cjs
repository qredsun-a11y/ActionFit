/**
 * capture-point-fixture.cjs —— 阶段1：points-v1 采集（真人33点 + 模型投影 + 锚点）
 * =============================================================================
 * 目的：在采集真人骨架的同时，同步记录 landmarkScreen() 的模型关节投影与锚点，
 *       产出可离线回放的 points-v1 fixture，供阶段2~3 反推奖励点标定。
 *
 * 用法：
 *   node tools/qa/capture-point-fixture.cjs <动作> [秒数]
 *   动作：armstretch | leftraise | rightraise | bothraise | walk | run | jump | squat
 *   秒数：默认 10
 *
 * 前置：
 *   · 手机解锁、Chrome 前台、真人站到摄像头前 1.5~2m 全身入镜
 *   · adb forward tcp:19222 localabstract:chrome_devtools_remote
 *   · HTTPS 8443 在跑：python tools/https-server.py 8443 .certs/cert.pem .certs/key.pem .
 *
 * 产出：tools/qa/fixtures/points-<action>-<日期>.json
 *   {
 *     format: "points-v1",
 *     frames: [{
 *       t, still,
 *       p: [[x,y,z,vis] × 33],            // 真人镜像骨架（运行时坐标）
 *       proj: { NOSE,LW,RW,LA,RA,hipMid,shoulderMid: {x,y} },  // 模型关节投影
 *       anchor: { torsoBase, groundBase, ankleMid: {x,y} }     // 投影锚点
 *     }],
 *     gold: { action, flipHz, avgLiftNorm, frameHz, spanS, ... },
 *     baseline: { ... }
 *   }
 *
 * 验收：node tools/qa/verify-points-fixture-schema.cjs --fixture=<本文件>
 */
'use strict';
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 15000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);

const ROOT = path.resolve(__dirname, '..', '..');
const FIXDIR = path.join(__dirname, 'fixtures');

const ACTION_PROMPTS = {
  armstretch: { label: '展臂（双手平举到体侧）', voice: '请把两只手向两侧平举，碰到两边的点' },
  leftraise:  { label: '左臂上举', voice: '请把左手举到上方的点' },
  rightraise: { label: '右臂上举', voice: '请把右手举到上方的点' },
  bothraise:  { label: '双手上举', voice: '请把两只手都举到上方的点' },
  walk:       { label: '原地走（中等抬腿，节奏平稳）', voice: '请原地踏步走动，抬腿到中等高度' },
  run:        { label: '原地跑（高抬腿，快节奏）', voice: '请原地跑步，抬腿要高，节奏要快' },
  jump:       { label: '跳跃（原地跳起来）', voice: '请跳起来' },
  squat:      { label: '下蹲（蹲低）', voice: '请蹲低一点' },
};

(async () => {
  const action = (process.argv[2] || '').toLowerCase();
  const seconds = parseInt(process.argv[3] || '10', 10);
  if (!ACTION_PROMPTS[action]) {
    console.error('用法: node tools/qa/capture-point-fixture.cjs <' + Object.keys(ACTION_PROMPTS).join('|') + '> [秒数]');
    process.exit(2);
  }
  const prompt = ACTION_PROMPTS[action];

  const base = 'http://127.0.0.1:19222';
  let tabs;
  try { tabs = (await (await fetch(base + '/json')).json()).filter(x => x.type === 'page' && x.url.includes('8443')); }
  catch (e) { console.error('NO_TAB: 连不上真机 CDP（' + base + '）—— adb forward 掉了吗？'); process.exit(2); }
  if (!tabs.length) { console.error('NO_TAB: 真机没有打开 8443 页面的标签'); process.exit(2); }

  const ws = new WebSocket(tabs[0].webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  let id = 0; const pend = new Map();
  ws.on('message', raw => { let m; try { m = JSON.parse(raw.toString()); } catch { return; } if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (method, params = {}) => wd(new Promise(res => { const n = ++id; pend.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); }));
  const ev = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return 'ERR:' + (r.result.exceptionDetails.text || '?');
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  await send('Runtime.enable'); await send('Page.enable');
  try { await send('Browser.grantPermissions', { permissions: [{ name: 'camera' }], origin: 'https://192.168.101.10:8443' }); } catch (e) {}

  // 0) 重载页面（保证 hook 从干净函数起装，防止双重记录）
  await send('Page.reload', { ignoreCache: true });
  await sleep(5000);
  // 轮询等 MF.App 就绪（连续 reload 偶发脚本尚未加载完 → PREP/MODEL_INIT 报 undefined）
  let mfReady = false;
  for (let i = 0; i < 20; i++) {
    mfReady = await ev("!!(window.MF && MF.App && MF.App.showGame && MF.GLBAvatar)") === true;
    if (mfReady) break;
    await sleep(500);
  }
  console.log('RELOAD=OK MF_READY=' + mfReady);
  if (!mfReady) { console.error('ABORT: reload 后 MF 未就绪'); ws.close(); process.exit(3); }

  // 1) 屏蔽 alert + 屏蔽 _startLevel（关卡不启动，摄像头留在校准页）
  console.log('PREP=' + await ev(`(function(){
    window.__alerts=[];
    window.alert=function(m){window.__alerts.push(String(m));};
    if(!window.__origStartLevel) window.__origStartLevel=MF.App._startLevel;
    MF.App._startLevel=function(){};
    return 'OK';})()`));

  // 2) 进校准页 + 初始化 3D 模型（投影需要）
  await ev('MF.App.showGame(MF.Levels.all[0].id)');
  await sleep(900);
  const modelInit = await ev(`(function(){
    try { MF.App._initAvatar3D(); return 'OK'; } catch(e) { return 'ERR:' + e.message; }
  })()`);
  console.log('MODEL_INIT=' + modelInit);
  let modelReady = false;
  for (let i = 0; i < 40; i++) {
    modelReady = await ev("(function(){var g=MF.GLBAvatar;return !!(g&&g.isReady&&g.isReady()&&g._visible)})()") === true;
    if (modelReady) break;
    // 前半段仍未 ready 时重试初始化一次（连续 reload 偶发 GLB 加载竞态）
    if (i === 20) { try { await ev('MF.App._initAvatar3D()'); } catch (e) {} }
    await sleep(500);
  }
  console.log('MODEL_READY=' + modelReady);
  if (!modelReady) { console.error('ABORT: 3D 模型未 ready，无法记录投影坐标'); ws.close(); process.exit(3); }

  // 3) 点开始校准 + 等基线
  await ev(`(function(){var b=document.getElementById('mc-start-btn');if(b)b.click();return true;})()`);
  let st = null, retried = false;
  for (let i = 0; i < 90; i++) {
    st = await ev(`(function(){var p=MF.App.pose||{},d=p.detector||{};
      return JSON.stringify({running:p.running,lm:(p.lastLandmarks||[]).length,
        th:d.baseline?+d.baseline.torsoHeight.toFixed(4):null});})()`);
    if (st && /"th":[0-9.]/.test(st)) break;
    if (i % 8 === 0) console.log('  ' + st);
    if (i === 6 && !/"running":true/.test(st)) {
      console.log('  [兜底] pose 未启动，重试 pose.start()');
      await ev(`(function(){try{MF.App.pose.start();}catch(e){}return true;})()`);
      retried = true;
    }
    await sleep(1000);
  }
  console.log('CALIB=' + st);
  if (!st || !/"th":[0-9.]/.test(st)) {
    console.log('ABORT: 基线未校准' + (retried ? '（可能锁屏/Chrome后台/人不在画面）' : ''));
    ws.close(); process.exit(2);
  }

  // 4) 全身入镜硬校验
  const frame = JSON.parse(await ev(`(function(){
    var p=MF.App.pose||{},d=p.detector||{},lm=p.lastLandmarks||[];
    function vis(i){return lm[i]?+((lm[i].visibility==null?1:lm[i].visibility)).toFixed(2):null;}
    function y(i){return lm[i]?+lm[i].y.toFixed(3):null;}
    var b=d.baseline||{};
    var ay=(y(27)!=null&&y(28)!=null)?(y(27)+y(28))/2:(y(27)!=null?y(27):y(28));
    var th=b.torsoHeight||0;
    var liftNorm=(th>0&&ay!=null&&b.ankleY!=null)?+((b.ankleY-ay)/th).toFixed(3):null;
    return JSON.stringify({lhip:vis(23),rhip:vis(24),lknee:vis(25),rknee:vis(26),lank:vis(27),rank:vis(28),
      ankleY:[y(27),y(28)],th:th?+th.toFixed(4):null,liftNorm:liftNorm});})()`) || '{}');
  const legVis = [frame.lhip, frame.rhip, frame.lknee, frame.rknee, frame.lank, frame.rank].filter(v => v != null);
  const visMin = legVis.length ? Math.min(...legVis) : 0;
  const ankleMaxY = Math.max(...(frame.ankleY || [0]).map(v => v == null ? 0 : v));
  const inFrame = ankleMaxY <= 0.98;
  const thOK = frame.th != null && frame.th >= 0.10 && frame.th <= 0.45;
  const visOK = visMin >= 0.25;
  const frameOK = inFrame && thOK && visOK;
  console.log('FRAME_CHECK=' + JSON.stringify({ frameOK, inFrame, thOK, visOK, visMin, ankleMaxY, th: frame.th }));
  if (!frameOK) { console.error('ABORT: 未满足全身入镜条件'); ws.close(); process.exit(3); }

  // 5) 装采集 hook：逐帧记录 真人33点 + 模型投影 + 锚点 + 步态
  console.log('HOOK=' + await ev(`(function(){
    var p=MF.App.pose, d=p.detector||{};
    window.__cap={frames:[],gait:[],acts:[],on:false,stillUntil:0,t0:performance.now()};
    var IDX={NOSE:0,LW:15,RW:16,LA:27,RA:28,hipMid:'hipMid',shoulderMid:'shoulderMid'};
    if(!p.__capRaw) p.__capRaw=p._onResults;
    var orig=p.__capRaw;
    p._onResults=function(results){
      var r=orig.apply(p,arguments);
      var c=window.__cap;
      if(c&&c.on){
        var lm=p.lastLandmarks;
        if(lm&&lm.length===33){
          var now=performance.now();
          var still=now<c.stillUntil;
          // 同步喂模型 → 读同一帧投影（与真实游戏判定链路一致）
          var g=MF.GLBAvatar, proj=null, anchor=null;
          if(g&&g.isReady&&g.isReady()&&g._visible){
            try{ g.updateFromPose(lm); }catch(e){}
            proj={};
            Object.keys(IDX).forEach(function(k){
              var s=g.landmarkScreen(IDX[k]);
              proj[k]=s?{x:+s.x.toFixed(4),y:+s.y.toFixed(4)}:null;
            });
            var sh=g.landmarkScreen('shoulderMid'), hp=g.landmarkScreen('hipMid');
            var rb=g.rootScreenBase();
            anchor={
              torsoBase:(sh&&hp)?{x:+((sh.x+hp.x)/2).toFixed(4),y:+((sh.y+hp.y)/2).toFixed(4)}:(sh||hp),
              groundBase:rb?{x:+rb.x.toFixed(4),y:+rb.y.toFixed(4)}:null,
              ankleMid:(proj.LA&&proj.RA)?{x:+((proj.LA.x+proj.RA.x)/2).toFixed(4),y:+((proj.LA.y+proj.RA.y)/2).toFixed(4)}:(proj.LA||proj.RA)
            };
          }
          c.frames.push({t:Math.round(now),still:still,p:lm.map(function(q){
            return [+q.x.toFixed(4),+q.y.toFixed(4),+q.z.toFixed(3),+(q.visibility==null?1:q.visibility).toFixed(3)];
          }),proj:proj,anchor:anchor});
          var gg=d._lastGait||{};
          c.gait.push({t:Math.round(now),still:still,
            flipHz:+(gg.flipHz||0).toFixed(4),avgLiftNorm:+(gg.avgLiftNorm||0).toFixed(4),
            avgLift:+(gg.avgLift||0).toFixed(4),frames:gg.frames||0,spanS:+(gg.spanS||0).toFixed(3)});
        }
      }
      return r;
    };
    var o=document.getElementById('verify-overlay');if(o)o.remove();
    var box=document.createElement('div');box.id='verify-overlay';
    box.style.cssText='position:fixed;top:0;left:0;right:0;z-index:99999;background:rgba(0,0,0,.92);color:#fff;font-family:monospace;padding:14px 16px;pointer-events:none;border-bottom:4px solid #7CFC00;';
    box.innerHTML='<div id="vo-title" style="font-size:26px;font-weight:bold;color:#7CFC00;line-height:1.3;"></div>'+
      '<div id="vo-sub" style="font-size:17px;color:#FFD700;margin-top:6px;"></div>'+
      '<div id="vo-status" style="font-size:20px;color:#9FE8FF;margin-top:8px;"></div>';
    (document.body||document.documentElement).appendChild(box);
    return 'OK';})()`));

  // 6) 接管 onAction
  await ev(`(function(){
    var d=MF.App.pose.detector;
    if(!d.__capRawAct) d.__capRawAct=d.onAction;
    var orig=d.__capRawAct;
    d.onAction=function(a,c,du){ if(a!=='none'){ window.__cap.acts.push({a:a,d:Math.round(du),still:performance.now()<window.__cap.stillUntil}); } return orig&&orig.apply(d,arguments); };
    return true;})()`);

  const say = async (text, opts) => {
    try { await ev(`MF.Voice.speak(${JSON.stringify(text)}, ${JSON.stringify(opts || {})})`); } catch (e) { return 'ERR'; }
    for (let i = 0; i < 40; i++) {
      const busy = await ev(`(window.speechSynthesis && (speechSynthesis.speaking || speechSynthesis.pending)) ? 1 : 0`);
      if (!busy) return 'done';
      await sleep(200);
    }
    return 'timeout';
  };
  const showOverlay = (title, sub, status) => ev(`(function(){
    var t=document.getElementById('vo-title'),s=document.getElementById('vo-sub'),st=document.getElementById('vo-status');
    if(t)t.textContent=${JSON.stringify(title)}; if(s)s.textContent=${JSON.stringify(sub)}; if(st)st.textContent=${JSON.stringify(status)};
    return true;})()`);

  // 7) 静止段 → 动作段
  const STILL_SEC = 3.0;
  await ev(`(function(){
    try { MF.App.pose.detector.reset(); } catch(e) {}
    window.__cap.stillUntil = performance.now() + ${STILL_SEC} * 1000;
    window.__cap.on = true; window.__cap.t0 = performance.now();
    return true;})()`);
  await showOverlay('保持站立不动', '先站定 ' + STILL_SEC + ' 秒', '准备中…');
  await say('请站好不动，保持站立姿态', { rate: 1.0 });
  const tStill0 = Date.now();
  while (Date.now() - tStill0 < STILL_SEC * 1000) {
    await showOverlay('保持站立不动', '', '静止 ' + Math.max(0, STILL_SEC - Math.floor((Date.now() - tStill0) / 1000)) + 's');
    await sleep(400);
  }
  await ev(`window.__cap.stillUntil = 0;`);

  const stillCap = JSON.parse(await ev(`JSON.stringify({
    gait: window.__cap.gait.filter(function(g){return g.still;}),
    acts: window.__cap.acts.filter(function(a){return a.still;})
  })`) || '{}');
  const stillGait = stillCap.gait || [], stillActs = stillCap.acts || [];
  const medOf = (arr, key) => { if (!arr.length) return null; const s = arr.map(x => x[key]).slice().sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const stillLift = medOf(stillGait, 'avgLiftNorm');
  const stillBadActs = [...new Set(stillActs.map(a => a.a))];
  // ★ 核心判据是「脚部静止」（真人是否站定）。动作检测器在站立时可能把自然手臂姿态
  //   误报成 armstretch/rightraise 等，这类误报不影响站立锚点/关节投影，降级为警告，不再硬失败。
  const stillOK = stillGait.length >= 10 && Math.abs(stillLift === null ? 9 : stillLift) < 0.05;
  console.log('STILL_CHECK=' + JSON.stringify({ samples: stillGait.length, avgLiftNorm: stillLift, badActions: stillBadActs,
    warnedActions: stillBadActs.length ? stillBadActs : undefined, ok: stillOK }));
  if (!stillOK) { console.error('ABORT: 静止段校验未通过 —— 脚部未站定（avgLiftNorm=' + stillLift + '）'); ws.close(); process.exit(3); }

  await ev(`window.__cap.actFrom = performance.now();`);
  await say('开始采集，' + prompt.voice, { rate: 1.0, priority: 'high' });
  for (let c = 3; c >= 1; c--) { await showOverlay('准备：' + prompt.label, '即将开始采集 ' + seconds + ' 秒', '倒数 ' + c); await sleep(1000); }
  const t0 = Date.now();
  while (Date.now() - t0 < seconds * 1000) {
    await showOverlay('采集中：' + prompt.label, '', '剩余 ' + Math.max(0, seconds - Math.floor((Date.now() - t0) / 1000)) + 's');
    await sleep(500);
  }
  await ev(`window.__cap.actTo = performance.now(); window.__cap.on=false;`);
  await say('采集结束', { rate: 1.0, priority: 'high' });

  // 8) 取数据 + 算金标准
  const cap = JSON.parse(await ev(`JSON.stringify({
    frames: window.__cap.frames, gait: window.__cap.gait, acts: window.__cap.acts,
    actFrom: window.__cap.actFrom, actTo: window.__cap.actTo, t0: window.__cap.t0,
    baseline: (function(){var b=MF.App.pose.detector.baseline; return b?{shoulderY:b.shoulderY,hipY:b.hipY,ankleY:b.ankleY,torsoHeight:b.torsoHeight,bodyHeight:b.bodyHeight}:null;})()
  })`) || '{}');
  const frames = cap.frames || [], gait = cap.gait || [];
  if (frames.length < 30) { console.error('ABORT: 只采到 ' + frames.length + ' 帧'); ws.close(); process.exit(2); }
  const projOK = frames.filter(f => f.proj && f.anchor).length;
  console.log('PROJ_COVERAGE=' + projOK + '/' + frames.length + ' (' + (100 * projOK / frames.length).toFixed(1) + '%)');
  if (projOK < frames.length * 0.9) { console.error('ABORT: 投影覆盖率 <90%，fixture 不可用'); ws.close(); process.exit(3); }

  const actFromMs = (cap.actFrom != null && cap.t0 != null) ? Math.round(cap.actFrom - cap.t0) : 0;
  const actToMs = (cap.actTo != null && cap.t0 != null) ? Math.round(cap.actTo - cap.t0) : null;
  const stable = gait.filter(g => g.frames >= 12 && g.spanS >= 1.5 && g.flipHz > 0
    && cap.t0 != null && cap.actFrom != null
    && (g.t - cap.t0) >= actFromMs - 1 && (cap.actTo == null || (g.t - cap.t0) <= actToMs + 1));
  const med = (arr, key) => { if (!arr.length) return null; const s = arr.map(x => x[key]).slice().sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const actCounts = {};
  for (const a of (cap.acts || [])) actCounts[a.a] = (actCounts[a.a] || 0) + 1;
  const gold = { action, flipHz: med(stable, 'flipHz'), avgLiftNorm: med(stable, 'avgLiftNorm'), frames: frames.length,
    spanS: +((frames[frames.length - 1].t - frames[0].t) / 1000).toFixed(2),
    frameHz: +((frames.length - 1) / ((frames[frames.length - 1].t - frames[0].t) / 1000)).toFixed(2),
    actCounts, stableSamples: stable.length, stillSeconds: STILL_SEC, actionFromMs: actFromMs, actionToMs: actToMs, baseline: cap.baseline || null };

  const stamp = new Date().toISOString().slice(0, 10);
  const fixture = {
    name: `points-${action}-${stamp}`, format: 'points-v1',
    pointFormat: ['x', 'y', 'z', 'visibility'], pointCount: 33,
    projectionKeys: ['NOSE', 'LW', 'RW', 'LA', 'RA', 'hipMid', 'shoulderMid'],
    anchorKeys: ['torsoBase', 'groundBase', 'ankleMid'],
    action, src: '真机 CDP 19222 / https://192.168.101.10:8443', capturedAt: new Date().toISOString(),
    gold, frames,
    note: 'frames[].p=真人镜像33点; proj=landmarkScreen模型关节投影; anchor=投影锚点; t=performance.now()ms',
  };
  fs.mkdirSync(FIXDIR, { recursive: true });
  const fp = path.join(FIXDIR, fixture.name + '.json');
  fs.writeFileSync(fp, JSON.stringify(fixture), 'utf8');
  console.log('\n=== 采集结果 ===');
  console.log('  帧数 ' + frames.length + '  投影覆盖 ' + projOK + '  实际帧率 ' + gold.frameHz + 'fps');
  console.log('  金标准 flipHz=' + gold.flipHz + '  avgLiftNorm=' + gold.avgLiftNorm);
  console.log('  落盘 ' + path.relative(ROOT, fp));
  ws.close();
  process.exit(0);
})().catch(e => { console.error('FATAL', e && e.message || e); process.exit(1); });
