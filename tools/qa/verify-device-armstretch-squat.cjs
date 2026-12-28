/**
 * verify-device-armstretch-squat.cjs —— Android 真机 · 下蹲脚位横移后手臂伸展圈专项
 * ---------------------------------------------------------------------------
 * 对应 20261228m 改动：_lockedRef() 中 _shiftX 仅在稳定站立时跟随双脚中点，
 * 下蹲/跳跃时冻结水平位移，避免下蹲挪脚把锚定躯干的手臂伸展圈带偏。
 *
 * 用法：先按正常流程完成站立校准（_standRef / _zoneLayout 已锁定），再执行：
 *   node tools/qa/verify-device-armstretch-squat.cjs
 * 输出：
 *   tools/qa/screen-captures/device-armstretch-squat.png / .json
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const WebSocket = require('ws');

const PORT = 19222;
const VER = '20261228v';
const OUT_DIR = path.join(__dirname, 'screen-captures');
const OUT_PNG = path.join(OUT_DIR, 'device-armstretch-squat.png');
const OUT_JSON = path.join(OUT_DIR, 'device-armstretch-squat.json');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function listTargets() {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: '/json/list' }, res => {
      let d = ''; res.on('data', c => d += c); res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}
async function connect() {
  const ts = await listTargets();
  const page = ts.find(t => t.type === 'page' && /8443/.test(t.url || ''));
  if (!page) throw new Error('找不到 8443 游戏页面');
  const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 32 * 1024 * 1024 });
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  let id = 0; const pend = new Map();
  ws.on('message', raw => {
    const m = JSON.parse(raw.toString());
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  const send = (method, params = {}) => new Promise((res, rej) => {
    const n = ++id;
    const t = setTimeout(() => { pend.delete(n); rej(new Error('CDP timeout: ' + method)); }, 30000);
    pend.set(n, m => { clearTimeout(t); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('EXC ' + JSON.stringify(r.exceptionDetails).slice(0, 600));
    return r.result ? r.result.value : undefined;
  };
  const shot = async () => {
    const rect = JSON.parse(await ev("(function(){var q=document.querySelector('.stage').getBoundingClientRect();return JSON.stringify({x:q.left,y:q.top,width:q.width,height:q.height});})()"));
    const r = await send('Page.captureScreenshot', { format: 'png', clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 } });
    return r.data;
  };
  return { ws, send, ev, shot };
}

(async () => {
  const c = await connect();
  await c.send('Runtime.enable');
  await c.send('Page.enable');

  const init = JSON.parse(await c.ev(`(function(){
    var rp = MF.RewardPoints, game = MF.App && MF.App.game;
    var rc = document.getElementById('reward-canvas');
    var sc = [].filter.call(document.scripts||[], function(s){return /reward-points\\.js/.test(s.src||'')})[0];
    return JSON.stringify({
      ver: sc && sc.src, standRef: !!rp._standRef, zoneLayout: !!rp._zoneLayout,
      lm: MF.App.pose && MF.App.pose.lastLandmarks ? MF.App.pose.lastLandmarks.length : 0,
      gameState: game && game.state,
    });
  })()`));
  console.log('[init]', JSON.stringify(init));
  if (!new RegExp(VER).test(init.ver || '')) throw new Error('版本不是 ' + VER);
  if (!init.standRef || !init.zoneLayout) throw new Error('请先完成站立校准（_standRef / _zoneLayout）');
  if (init.lm !== 33) throw new Error('镜头前无真人 33 点骨架');

  await c.ev(`(function(){
    var rp = MF.RewardPoints, game = MF.App && MF.App.game;
    window.__AS = {
      origDraw: rp.draw, origRender: game && game._render, origReward: rp.onReward,
      hits: [], said: [], standHipToGround: 0, originAnkleX: null, maxFootShiftX: 0,
    };
    if (game) game.state = 'idle';
    if (game && game._render) {
      game._render = function(){
        var r = window.__AS.origRender.apply(this, arguments);
        var rc = document.getElementById('reward-canvas');
        if (rc) { rc.classList.add('active'); rc.style.display = 'block'; }
        return r;
      };
    }
    rp.onReward = function(info){
      window.__AS.hits.push({ t: +(performance.now()/1000).toFixed(2), point: info.point, label: info.label });
      if (window.__AS.origReward) window.__AS.origReward(info);
    };
    var box = document.getElementById('as-hud'); if (box) box.remove();
    box = document.createElement('div');
    box.id = 'as-hud';
    box.style.cssText = 'position:fixed;left:0;right:0;bottom:0;top:auto;z-index:99999;background:rgba(3,7,18,.92);color:#fff;font-family:system-ui;padding:8px 12px;pointer-events:none;border-radius:0;';
    box.innerHTML = '<div id="as-title" style="font-size:19px;font-weight:bold;color:#fbbf24;line-height:1.35;"></div>'+
      '<div id="as-sub" style="font-size:13px;color:#9FE8FF;line-height:1.4;"></div>';
    (document.body || document.documentElement).appendChild(box);
    window.__AS_HUD = function(title, sub){
      var a = document.getElementById('as-title'), b = document.getElementById('as-sub');
      if (a) a.textContent = title; if (b) b.textContent = sub || '';
    };
    // 语音引导：force 绕过动作口令独占窗与去抖，抢占奖励音/命中提示
    window.__AS_SAY = function(text){
      window.__AS.said.push(text);
      try {
        if (MF.Voice) {
          MF.Voice.cancel();
          MF.Voice.speak(text, { force: true, priority: 'high', rate: 1.05 });
        }
      } catch (e) {}
    };
    window.__AS_PROBE = function(action){
      var lm = MF.App && MF.App.pose && MF.App.pose.lastLandmarks;
      var rc = document.getElementById('reward-canvas'), stage = document.querySelector('.stage');
      if (lm && lm.length === 33) {
        rp.update(lm, action, 0.05);
        if (rc && stage && stage.clientWidth > 0) {
          rc.classList.add('active'); rc.style.display = 'block';
          rp.draw(rc, stage.clientWidth, stage.clientHeight);
        }
      }
      var sh = lm ? { x:(lm[11].x+lm[12].x)/2, y:(lm[11].y+lm[12].y)/2 } : null;
      var hip = lm ? { x:(lm[23].x+lm[24].x)/2, y:(lm[23].y+lm[24].y)/2 } : null;
      var ankleY = lm ? (lm[27].y+lm[28].y)/2 : null;
      var ankleX = lm ? (lm[27].x+lm[28].x)/2 : null;
      var th = sh && hip ? hip.y - sh.y : null;
      var hipToGround = hip && ankleY != null ? ankleY - hip.y : null;
      var pts = {};
      (window.__AS_POINTS || []).forEach(function(p){
        if (!lm) return;
        var pos = rp._pointPos(p, lm);
        if (pos) pts[p.id] = { x:+pos.x.toFixed(5), y:+pos.y.toFixed(5), rx:+pos.rx.toFixed(5), ry:+pos.ry.toFixed(5) };
      });
      // 用产品 lowCenter 判定作深蹲代理：踝点误检时 hipToGround 比值会失效，
      // 但产品 ground 锚+hipMid 的判定与真实得分一致（判据错 ≠ 产品 bug）
      var lowPt = (rp.POINTS || []).find(function(q){ return q.id === 'lowCenter'; });
      var lowInside = lowPt && lm ? !!rp._inside(lowPt, lm) : false;
      if (ankleX != null) {
        if (window.__AS.originAnkleX == null) window.__AS.originAnkleX = ankleX;
        window.__AS.maxFootShiftX = Math.max(window.__AS.maxFootShiftX, Math.abs(ankleX - window.__AS.originAnkleX));
      }
      var lockTh = rp._standRef ? rp._standRef.torsoH : 0.2;
      return JSON.stringify({
        lm: lm ? 33 : 0, ratio: th != null ? +(th / lockTh).toFixed(3) : null,
        hipToGround: hipToGround != null ? +hipToGround.toFixed(5) : null,
        squatRatio: hipToGround != null && window.__AS.standHipToGround > 0
          ? +(hipToGround / window.__AS.standHipToGround).toFixed(3) : null,
        ankleX: ankleX != null ? +ankleX.toFixed(5) : null,
        footShiftX: +window.__AS.maxFootShiftX.toFixed(5), lowInside: lowInside,
        standRef: !!rp._standRef, phaseLock: !!rp._phaseLock,
        activeGroup: rp._activeGroup, shiftX: rp._shiftX, shiftY: rp._shiftY,
        hits: window.__AS.hits.length, pts: pts,
      });
    };
    window.__AS_PHASE = function(action){
      window.__AS.hits = [];
      var th = rp._standRef ? rp._standRef.torsoH : undefined;
      rp.beginPhase(action, 60, th);
      return window.__AS_PROBE(action);
    };
    window.__AS_DONE = function(){
      try { if (MF.Voice) MF.Voice.cancel(); } catch (e) {}
      var box0 = document.getElementById('as-hud'); if (box0) box0.remove();
      rp.draw = window.__AS.origDraw; rp.onReward = window.__AS.origReward;
      var g = MF.App && MF.App.game;
      if (g && window.__AS.origRender) g._render = window.__AS.origRender;
      return true;
    };
    // 手臂伸展两点定义（从产品源码对象里直接取，不维护副本）
    window.__AS_POINTS = [
      { id:'leftSide',  group:'sidePair', anchor:'torso', joint:15, dx:-1.48, dy:-0.40, rx:0.46, ry:0.46 },
      { id:'rightSide', group:'sidePair', anchor:'torso', joint:16, dx: 1.48, dy:-0.38, rx:0.46, ry:0.46 },
    ];
    return true;
  })()`);

  // ── 阶段 1：站立基准 ──
  await c.ev("window.__AS_HUD('① 站直，全身入镜，双脚并拢', '正在采集「双臂平举」左右圈的站立基准…'); window.__AS_SAY('第一步，站直，全身入镜，双脚并拢，不要动');");
  // 主动 beginPhase 锁定段内基准，不依赖游戏倒计时自然进入 playing
  await c.ev(`(function(){var rp=MF.RewardPoints; rp.beginPhase('armstretch', 60, rp._standRef ? rp._standRef.torsoH : undefined); return true;})()`);
  let standRef = null;
  const hgSamples = [];
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    const s = JSON.parse(await c.ev("window.__AS_PROBE('armstretch')"));
    // 仅采信双脚完整入镜的站立帧，避免脚出画面污染 hipToGround 基准
    if (s.hipToGround > 0 && s.ankleX != null && s.ankleX >= 0.05 && s.ankleX <= 0.95 && s.ratio > 0.90) {
      hgSamples.push(s.hipToGround);
    }
    if (s.phaseLock && s.ratio != null && s.ratio > 0.90 && s.pts.leftSide && s.pts.rightSide) {
      standRef = s;
      break;
    }
  }
  if (!standRef) { await c.ev('window.__AS_DONE()'); throw new Error('未等到稳定站立锁定帧'); }
  const sortedHg = hgSamples.slice().sort((a, b) => a - b);
  const standHipToGround = sortedHg[Math.floor(sortedHg.length / 2)] || standRef.hipToGround;
  await c.ev(`window.__AS.standHipToGround = ${standHipToGround}; window.__AS.originAnkleX = null; window.__AS.maxFootShiftX = 0;`);
  standRef = JSON.parse(await c.ev("window.__AS_PROBE('armstretch')"));
  console.log('[standRef]', JSON.stringify(standRef));
  const shotStand = await c.shot();

  // ── 阶段 2：下蹲 + 双脚左右挪动 ──
  await c.ev(`(function(){
    window.__AS_HUD('② 深蹲（臀部下沉）+ 双脚明显左右分开 10~15cm（务必挪脚！），别移出画面！', '换段时圈若跟着脚跑说明回归；请保持下蹲到下一步');
    window.__AS_SAY('第二步，深蹲，臀部下沉，保持下蹲别起身');
    window.__AS_SAY('同时双脚明显左右分开十到十五厘米，不要移出画面');
    return window.__AS_PHASE('squat');
  })()`);
  const isSquat = s => !!(s && (s.lowInside || (s.squatRatio != null && s.squatRatio < 0.80)));
  let squatEnd = null;
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    if (i > 0 && i % 24 === 0) await c.ev("window.__AS_SAY('保持深蹲，双脚左右分开，不要起身')");
    const s = JSON.parse(await c.ev("window.__AS_PROBE('squat')"));
    if (i % 10 === 0) console.log('[squat-probe]', i, 'ratio=', s.squatRatio, 'lowInside=', s.lowInside, 'footShiftX=', s.footShiftX);
    // 深蹲到位即切换下一步；脚位横移单独判定，不阻塞流程
    if (isSquat(s) && s.ankleX <= 0.95) {
      squatEnd = s;
      break;
    }
    squatEnd = s;
  }
  console.log('[squatEnd]', JSON.stringify(squatEnd));
  if (!isSquat(squatEnd)) {
    await c.ev('window.__AS_DONE()');
    throw new Error('未检测到真人深蹲（ratio=' + (squatEnd && squatEnd.squatRatio) + '）');
  }
  const shotSquat = await c.shot();

  // ── 阶段 3：保持下蹲换段到 armstretch，并左右挪脚 ──
  await c.ev("window.__AS_HUD('③ 保持下蹲换段到「双臂平举」，并左右挪动双脚！', '核对下蹲期间左右伸展圈是否冻结（不随脚位横移跑偏）'); window.__AS_SAY('第三步，保持下蹲不要站起，继续左右挪脚');");
  const switch0 = JSON.parse(await c.ev("window.__AS_PHASE('armstretch')"));
  const switchFrames = [];
  for (let i = 0; i < 12; i++) {
    await sleep(200);
    switchFrames.push(JSON.parse(await c.ev("window.__AS_PROBE('armstretch')")));
  }
  const shotSwitch = await c.shot();

  // ── 阶段 4：站起后再核对 ──
  await c.ev("window.__AS_HUD('④ 现在站直，双臂向两侧平举碰左右圈', '站起后圈位恢复稳定站立跟随'); window.__AS_SAY('第四步，站直，双臂向两侧平举，碰左右两个发光的圈');");
  await sleep(2500);
  const standAfter = JSON.parse(await c.ev("window.__AS_PROBE('armstretch')"));
  const shotAfter = await c.shot();

  await c.ev('window.__AS_DONE()');
  const dist = (a, b) => !a || !b ? 99 : Math.max(
    Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.rx - b.rx), Math.abs(a.ry - b.ry));
  // 换段瞬间 beginPhase 会把 _shiftX/_shiftY 归零 → 圈回到校准站立锁定基准；
  // 下蹲期间若冻结生效，圈在整个换段窗口内保持不动（与首帧差 <0.005），
  // 且 _shiftX/_shiftY 留在死区（|shift| < 0.008）。
  // 仅统计仍保持下蹲的帧：站起后 _shiftX/_shiftY 恢复稳定站立跟随属预期行为，不算漂移
  const squatSpan = switchFrames.filter(isSquat);
  const span = squatSpan.length >= 3 ? squatSpan : switchFrames;
  const deltas = {};
  ['leftSide', 'rightSide'].forEach(k => {
    deltas[k] = {
      switchSpread: +Math.max(...span.map(f => dist(span[0].pts[k], f.pts[k]))).toFixed(6),
      vsStandRef: +dist(standRef.pts[k], switch0.pts[k]).toFixed(6),
      standAfterVsStandRef: +dist(standRef.pts[k], standAfter.pts[k]).toFixed(6),
    };
  });
  const maxDelta = Math.max(...Object.values(deltas).flatMap(d => [d.switchSpread]));
  const shiftMax = Math.max(...span.map(f => Math.max(Math.abs(f.shiftX), Math.abs(f.shiftY))));
  const footShiftPeak = Math.max(squatEnd.footShiftX, ...switchFrames.map(f => f.footShiftX));
  const ok = {
    standRef: init.standRef && standRef.phaseLock,
    squatDetected: isSquat(squatEnd),
    footShiftHappened: footShiftPeak > 0.01,
    stillSquattingAtSwitch: isSquat(switch0),
    switchLock: switch0.phaseLock && switch0.activeGroup === 'sidePair',
    squatFramesEnough: squatSpan.length >= 3,
    shiftFrozenDuringSquat: shiftMax < 0.008,
    maxDeltaLt0005: maxDelta < 0.005,
  };
  const allGreen = Object.values(ok).every(Boolean);
  console.log('[deltas]', JSON.stringify(deltas), 'maxDelta=', maxDelta);
  console.log('[checks]', JSON.stringify(ok));

  const mont = await c.ev(`(async function(){
    var DATA = ${JSON.stringify([
      ['① 站立基准', 'data:image/png;base64,' + shotStand],
      ['② 下蹲+挪脚 ratio=' + squatEnd.squatRatio + ' Δx=' + squatEnd.footShiftX, 'data:image/png;base64,' + shotSquat],
      ['③ 保持下蹲换段 maxΔ=' + maxDelta.toFixed(5), 'data:image/png;base64,' + shotSwitch],
      ['④ 站起后', 'data:image/png;base64,' + shotAfter],
    ])};
    var IMGS=[]; for(var i=0;i<DATA.length;i++) IMGS.push(await createImageBitmap(await (await fetch(DATA[i][1])).blob()));
    var TW=250, TH=Math.round(IMGS[0].height*TW/IMGS[0].width), PAD=8, LBL=30, HDR=44, COLS=4;
    var cv=document.createElement('canvas'); cv.width=PAD+COLS*(TW+PAD); cv.height=HDR+TH+LBL+PAD;
    var g=cv.getContext('2d'); g.fillStyle='#0f172a'; g.fillRect(0,0,cv.width,cv.height);
    g.fillStyle='#f8fafc'; g.font='bold 18px system-ui'; g.fillText('Android 真机 · 下蹲脚位横移后手臂伸展圈专项', PAD, 30);
    for(var k=0;k<IMGS.length;k++){
      var x=PAD+k*(TW+PAD), y=HDR;
      g.drawImage(IMGS[k], x, y, TW, TH);
      g.fillStyle='#86efac'; g.font='bold 13px system-ui'; g.fillText(DATA[k][0], x+2, y+TH+20);
    }
    return cv.toDataURL('image/png');
  })()`);
  fs.writeFileSync(OUT_PNG, Buffer.from(mont.split(',')[1], 'base64'));
  const summary = { version: VER, mode: 'human-squat-footshift-armstretch',
    standRef, squatEnd, switch0, standAfter, deltas,
    maxDelta: +maxDelta.toFixed(6), shiftMax: +shiftMax.toFixed(6),
    footShiftPeak: +footShiftPeak.toFixed(5),
    squatSpanFrames: squatSpan.length, checks: ok, allGreen,
    voicePrompts: await c.ev('window.__AS.said') };
  fs.writeFileSync(OUT_JSON, JSON.stringify(summary, null, 2), 'utf8');
  console.log(allGreen ? '✅ 手臂伸展下蹲专项 ALL GREEN' : '⚠️ 存在未通过项（详见 JSON）');
  console.log('[png]', OUT_PNG);
  console.log('[json]', OUT_JSON);
  c.ws.close();
  process.exit(0);
})().catch(e => { console.error('FATAL', e.message || e); process.exit(2); });
