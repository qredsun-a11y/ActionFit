/**
 * verify-device-8actions.cjs —— Android 真机 · 八个动作奖励区域真人验证（L4）
 * ---------------------------------------------------------------------------
 * 遵守真机铁律：
 *   - 不屏蔽 _startLevel；严禁在 pose.start() 前调 _initAvatar3D()
 *   - 复用已校准的 running 会话，等 isReady() && _visible 后立刻 game.state='idle' 冻结时间线
 *   - 不设 setDeviceMetricsOverride；禁用 Network.setCacheDisabled 防 CSS opaque
 *   - 只认真人 33 点骨架，不用 fixture 冒充
 *
 * 开启底部窄条调试浮层：实时显示当前动作 / 骨架 / 命中 / 最小归一距离 / 绘制调用数 /
 * 活动区域状态 / 下一动作提示，不遮挡上半身与上举奖励点。
 *
 * 输出：
 *   tools/qa/screen-captures/device-8actions-rewards.png
 *   tools/qa/screen-captures/device-8actions-rewards.json
 * 用法：node tools/qa/verify-device-8actions.cjs [--sec=8]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const WebSocket = require('ws');

const PORT = 19222;
const VER = '20261228v';
const OUT_DIR = path.join(__dirname, 'screen-captures');
const OUT_PNG = path.join(OUT_DIR, 'device-8actions-rewards.png');
const OUT_JSON = path.join(OUT_DIR, 'device-8actions-rewards.json');
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** 真实用户手势：CDP Runtime.evaluate 里的 .click() 是 untrusted，Chrome 会拒绝 speechSynthesis。
 *  用 adb shell input tap 注入可信点击，才可能真正解锁 Android Chrome 的 TTS。 */
function adbTap() {
  try {
    const sz = execFileSync('adb', ['shell', 'wm', 'size'], { encoding: 'utf8', timeout: 5000 }).trim();
    const m = sz.match(/(\d+)x(\d+)/);
    if (!m) return null;
    const x = Math.round(Number(m[1]) * 0.5), y = Math.round(Number(m[2]) * 0.22);
    execFileSync('adb', ['shell', 'input', 'tap', String(x), String(y)], { stdio: 'ignore', timeout: 5000 });
    return { x, y };
  } catch (e) { return null; }
}
const SEC = (() => {
  const m = process.argv.find(a => /^--sec=/.test(a));
  return m ? Math.max(4, parseFloat(m.split('=')[1])) : 8;
})();
const ONLY = (() => {
  const m = process.argv.find(a => /^--only=/.test(a));
  return m ? m.split('=')[1].split(',').map(s => s.trim()).filter(Boolean) : null;
})();

const ACTIONS = [
  { id: 'walk',       tip: '1/8 原地走：左右脚交替抬起，踩脚下两个罗盘' },
  { id: 'run',        tip: '2/8 原地跑：左右脚快速交替抬脚，踩脚下罗盘' },
  { id: 'jump',       tip: '3/8 向上跳：双脚离地向上跳，让鼻尖碰高处罗盘' },
  { id: 'squat',      tip: '4/8 深蹲：下蹲让髋部碰低处罗盘，再站起重复' },
  { id: 'armstretch', tip: '5/8 双臂平举：两臂向两侧水平打开，双手同时碰左右罗盘' },
  { id: 'leftraise',  tip: '6/8 左臂竖直上举过头顶（不要前划、不要侧平举），碰左上罗盘并保持 2 秒' },
  { id: 'rightraise', tip: '7/8 右臂竖直上举过头顶（不要前划、不要侧平举），碰右上罗盘并保持 2 秒' },
  { id: 'bothraise',  tip: '8/8 双臂同时竖直上举过头顶，双手碰上方两个罗盘' },
];
if (ONLY) {
  const picked = ACTIONS.filter(a => ONLY.includes(a.id));
  if (!picked.length) throw new Error('--only 无匹配动作: ' + ONLY.join(','));
  ACTIONS.splice(0, ACTIONS.length, ...picked);
}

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
    pend.set(n, m => { clearTimeout(t); if (m.error) rej(new Error(JSON.stringify(m.error))); else res(m.result); });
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
  return { ws, send, ev, shot, url: page.url };
}

(async () => {
  const c = await connect();
  await c.send('Runtime.enable');
  await c.send('Page.enable');
  await c.send('Network.enable');
  try { await c.send('Network.setCacheDisabled', { cacheDisabled: false }); } catch (e) {}
  try { await c.send('Browser.grantPermissions', { permissions: [{ name: 'camera' }, { name: 'videoCapture' }], origin: new URL(c.url).origin }); } catch (e) {}

  const origin = new URL(c.url).origin;
  const checkExpr = `(function(){
    var sc = [].filter.call(document.scripts||[], function(s){return /reward-points\\.js/.test(s.src||'');})[0];
    var vc = [].filter.call(document.scripts||[], function(s){return /voice\\.js/.test(s.src||'');})[0];
    var gc = [].filter.call(document.scripts||[], function(s){return /game\\.js/.test(s.src||'');})[0];
    var cssOk = false;
    for (var k=0;k<document.styleSheets.length;k++) { try { if (document.styleSheets[k].cssRules.length>0) cssOk=true; } catch(e){} }
    return !!(window.MF && MF.App && MF.RewardPoints && sc && vc && gc
      && /${VER}/.test(sc.src) && /${VER}/.test(vc.src) && /${VER}/.test(gc.src) && cssOk);
  })()`;
  let ready = false;
  try { ready = await c.ev(checkExpr); } catch (e) {}
  if (!ready) {
    console.log('[..] 页面版本或 CSS 未就绪，reload 一次…');
    await c.send('Page.navigate', { url: origin + '/?v=' + VER + '&v8=' + Date.now() });
    for (let i = 0; i < 24; i++) {
      await sleep(500);
      try { ready = await c.ev(checkExpr); } catch (e) {}
      if (ready) break;
    }
    if (!ready) throw new Error('版本 ' + VER + ' 或 cssRules.length>0 未就绪');
  }
  console.log('[ok] 版本 ' + VER + ' + 样式表就绪');

  // 确认已校准且奖励画布就绪；冻结时间线，不碰 _startLevel
  // 注：当前产品版本已移除 3D 角色（GLBAvatar），仅当模块存在时才校验其就绪状态
  let st = null;
  for (let i = 0; i < 40; i++) {
    st = JSON.parse(await c.ev(`(function(){
      var a=window.MF&&MF.App, p=a&&a.pose, g=window.MF&&MF.GLBAvatar;
      var rc=document.getElementById('reward-canvas');
      return JSON.stringify({running:!!(p&&p.running), lm:p&&p.lastLandmarks?p.lastLandmarks.length:0,
        glb:!!g, ready:!!(g&&g.isReady&&g.isReady()), vis:!!(g&&g._visible),
        rcActive:!!(rc&&rc.classList.contains('active')), state:a&&a.game?a.game.state:null});
    })()`));
    const poseOk = st.running && st.lm === 33;
    const avatarOk = !st.glb || (st.ready && st.vis);
    const rcOk = st.rcActive;
    if (st.state === 'playing') {
      await c.ev("(function(){ if(MF.App.game) MF.App.game.state='idle'; return true; })()");
      st.state = 'idle';
      console.log('[ok] 已冻结关卡时间线');
    }
    if (poseOk && avatarOk && rcOk) break;
    // 若前序 QA 脚本把时间线冻结在 idle 并移除了 active，这里在真人骨架就绪后
    // 主动恢复调试画布常显（__V8_SET 本来也会强制 active），避免误判「画布未就绪」
    if (poseOk && avatarOk && !rcOk) {
      await c.ev("(function(){var rc=document.getElementById('reward-canvas');if(rc){rc.classList.add('active');rc.style.display='block';}return true;})()");
      st.rcActive = true;
      break;
    }
    if (i % 4 === 0) console.log('[..] 等待真人 33 点骨架 / 奖励画布:', JSON.stringify(st));
    await sleep(500);
  }
  if (!(st.running && st.lm === 33 && (!st.glb || (st.ready && st.vis)) && st.rcActive)) {
    throw new Error('真人骨架或奖励画布未就绪：' + JSON.stringify(st) + '（本脚本拒绝使用 fixture 冒充）');
  }
  console.log('[ok] 真人骨架 33 点 + 奖励画布已就绪:', JSON.stringify(st));

  // 解析产品 POINTS / GROUPS，QA 侧不维护副本
  const rpSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'reward-points.js'), 'utf8');
  const pm = rpSrc.match(/const POINTS = \[[\s\S]*?\n  \];/);
  const gm = rpSrc.match(/const GROUPS = \{([\s\S]*?)\n  \};/);
  if (!pm || !gm) throw new Error('未能解析 POINTS / GROUPS');
  const pointsLiteral = pm[0].replace(/const POINTS = /, '').replace(/;$/, '');
  const groupMap = {};
  const re = /(\w+):\s*\{[^}]*?required:\s*\[([^\]]*)\]/g;
  let m;
  while ((m = re.exec(gm[1]))) {
    groupMap[m[1]] = (m[2].match(/'([^']+)'/g) || []).map(s => s.slice(1, -1));
  }

  // 注入调试浮层 + 驱动循环（底部窄条，不遮上半身与上举点）
  await c.ev(`(function(){
    var JMAP = { NOSE:0, LS:11, RS:12, LE:13, RE:14, LW:15, RW:16, LH:23, RH:24, LK:25, RK:26, LA:27, RA:28 };
    var src = ${JSON.stringify(pointsLiteral)};
    window.__QA_POINTS = eval('(' + src.replace(/J\\.(\\w+)/g, function(_,k){return String(JMAP[k]);}) + ')');
    window.__QA_GROUPS = ${JSON.stringify(groupMap)};
    if (window.__v8HudTimer) { clearInterval(window.__v8HudTimer); window.__v8HudTimer = null; }
    var rp = MF.RewardPoints;
    var V = window.__V8 = {
      action: null, running: false, t0: 0, samples: 0, lmOk: 0, drawCalls: 0,
      mismatch: 0, extra: 0, expected: 0, inDraw: false, frameDraw: 0,
      hits: [], minDist: 99, bestDist: 99, insideZone: 0, log: [], snap: null, frames: [],
      voiceLog: [], ttsLog: [], ttsStarted: 0, ttsErrors: 0, segTtsStart: 0, segTtsErr: 0,
    };
    // 记录语音播报【调用】与【实际发声】两条口径：调用数 ≠ 发声数，
    //   Android Chrome 自动播放策略会直接 onerror('not-allowed') 拒绝朗读。
    if (MF.Voice && typeof MF.Voice.speak === 'function') {
      var origSpeak = MF.Voice.speak;
      window.__V8_ORIG_SPEAK = origSpeak;
      MF.Voice.speak = function(txt, opts){
        V.voiceLog.push({ t:+((performance.now()-V.t0)/1000).toFixed(2), text:String(txt) });
        return origSpeak.apply(this, arguments);
      };
    }
    var origSynthSpeak = window.speechSynthesis && window.speechSynthesis.speak;
    if (origSynthSpeak) {
      window.__V8_ORIG_SYNTH_SPEAK = origSynthSpeak;
      window.speechSynthesis.speak = function(u){
        var rec = { text:String(u && u.text || ''), started:false, error:null, ended:false,
          callAt:performance.now(), latencyMs:null };
        V.ttsLog.push(rec);
        var pStart = u.onstart, pErr = u.onerror, pEnd = u.onend;
        u.onstart = function(e){ rec.started=true; rec.latencyMs=+(performance.now()-rec.callAt).toFixed(0); V.ttsStarted++; if(pStart)pStart.call(this,e); };
        u.onerror = function(e){ rec.error=(e&&e.error)||'unknown'; V.ttsErrors++; if(pErr)pErr.call(this,e); };
        u.onend = function(e){ rec.ended=true; if(pEnd)pEnd.call(this,e); };
        return origSynthSpeak.call(this, u);
      };
    }
    window.__V8_ORIG_REWARD = rp.onReward;
    rp.onReward = function(info){
      V.hits.push({ t:+((performance.now()-V.t0)/1000).toFixed(2), point:info.point, label:info.label });
      if (window.__V8_ORIG_REWARD) window.__V8_ORIG_REWARD(info);
    };
    rp.onMiss = function(){}; rp.onWrongPoint = function(){};
    // 只统计本驱动循环 rp.draw 内的 _drawCompassArray 调用，排除产品 paused 自带绘制
    var origDraw = rp._drawCompassArray, origRPDraw = rp.draw;
    rp._drawCompassArray = function(){ if (V.inDraw) V.frameDraw++; return origDraw.apply(this, arguments); };
    rp.draw = function(){
      V.inDraw = true; V.frameDraw = 0;
      try { return origRPDraw.apply(this, arguments); }
      finally {
        V.inDraw = false; V.drawCalls += V.frameDraw;
        // 散花状态机：命中后 fading→hidden 阶段会少画/不画，属产品预期；
        // 仅在 shown 阶段核对「恰好绘制当前动作所需点位」，任何时候多画都算异常。
        var cyc0 = this._cycle;
        var shown0 = !cyc0 || cyc0.phase === 'shown';
        if (shown0 && V.frameDraw !== V.expected) V.mismatch++;
        if (V.frameDraw > V.expected) V.extra++;
      }
    };
    window.__V8_ORIG_DRAW = origDraw;
    window.__V8_ORIG_RPDRAW = origRPDraw;

    // ★ 调试期 reward-canvas 必须常显：产品 game._render() 在 state!=='playing' 时
    //   每帧 remove('active') → display:none，且 display:none 时 rc.clientWidth=0，
    //   会使活动区椭圆与罗盘奖励点全部不可见。hook _render 尾后强制保持 active。
    var game = MF.App && MF.App.game;
    if (game && game._render) {
      window.__V8_ORIG_RENDER = game._render;
      game._render = function(){
        var r = window.__V8_ORIG_RENDER.apply(this, arguments);
        var rc0 = document.getElementById('reward-canvas');
        if (rc0) { rc0.classList.add('active'); rc0.style.display = 'block'; }
        return r;
      };
    }

    var box = document.getElementById('v8-debug-bar'); if (box) box.remove();
    box = document.createElement('div'); box.id = 'v8-debug-bar';
    box.style.cssText = 'position:fixed;left:0;right:0;bottom:0;top:auto;width:auto;z-index:99999;background:rgba(3,7,18,.88);color:#fff;font-family:monospace;padding:5px 10px;pointer-events:none;border-radius:0;line-height:1.35;';
    box.innerHTML = '<div style="display:flex;flex-wrap:wrap;gap:2px 12px;align-items:baseline;">'+
      '<span id="v8-a" style="font-size:20px;font-weight:bold;color:#fbbf24;"></span>'+
      '<span id="v8-s" style="font-size:13px;color:#7CFC00;"></span>'+
      '<span id="v8-h" style="font-size:13px;color:#FEF08A;"></span>'+
      '<span id="v8-d" style="font-size:12px;color:#9FE8FF;"></span>'+
      '</div><div id="v8-tip" style="font-size:16px;font-weight:bold;color:#FDE68A;line-height:1.45;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"></div>';
    (document.body||document.documentElement).appendChild(box);

    window.__V8_SET = function(action, tip, next){
      V.action = action; V.t0 = performance.now(); V.samples = 0; V.lmOk = 0;
      V.drawCalls = 0; V.mismatch = 0; V.extra = 0; V.hits = []; V.minDist = 99; V.insideZone = 0; V.running = true;
      V.frames = []; V.voiceLog = [];
      V.segTtsStart = V.ttsStarted; V.segTtsErr = V.ttsErrors;
      if (MF.App.game) MF.App.game.state = 'idle';   // 冻结时间线，避免看门进入 paused 自带绘制
      var lm0 = MF.App && MF.App.pose && MF.App.pose.lastLandmarks;
      var torsoH = 0.133;
      if (lm0 && lm0.length === 33) {
        var sm = { x:(lm0[11].x+lm0[12].x)/2, y:(lm0[11].y+lm0[12].y)/2 };
        var hm = { x:(lm0[23].x+lm0[24].x)/2, y:(lm0[23].y+lm0[24].y)/2 };
        var th0 = Math.hypot(sm.x-hm.x, sm.y-hm.y);
        if (th0 > 0.05) torsoH = th0;
      } else if (rp._bodyH) torsoH = rp._bodyH;
      rp.beginPhase(action, 60, torsoH);
      V.expected = (window.__QA_GROUPS[rp._activeGroup]||[]).length;
      var rc = document.getElementById('reward-canvas');
      if (rc) { rc.classList.add('active'); rc.style.display = 'block'; }
      var a = document.getElementById('v8-a'), t = document.getElementById('v8-tip');
      var name = (MF.Actions && MF.Actions.label(action)) || action;
      var say = (MF.Actions && MF.Actions.say(action)) || name;
      var guide = String(tip || '').replace(/^\\d\\/8\\s*/, '');
      var voiceText = say;
      if (a) a.textContent = '调试 · ' + name + '（' + action + '）';
      if (t) t.textContent = '请做：' + name + ' — ' + guide
        + (next ? '   ｜ 下一：' + ((MF.Actions && MF.Actions.full(next)) || next) : '');
      // ★ 语音提示：短句口令抢占（与产品 voice.js 优化一致），要领留在屏幕大字，
      //   避免长句排队造成「奖励区域出来了语音还没响」。
      if (MF.Voice && MF.Voice.speak) {
        MF.Voice.speak(voiceText, { priority: 'high', rate: 1.0 });
      } else if (window.speechSynthesis) {
        try {
          var u = new SpeechSynthesisUtterance(voiceText);
          u.lang = 'zh-CN'; u.rate = 1.0;
          window.speechSynthesis.speak(u);
          V.voiceLog.push({ t:0, text:voiceText });
        } catch (e) {}
      }
      return true;
    };
    window.__V8_SNAP = function(){
      return JSON.stringify({ samples:V.samples, lmOk:V.lmOk, drawCalls:V.drawCalls,
        mismatch:V.mismatch, extra:V.extra, expected:V.expected,
        hits:V.hits.length, minDist:+V.minDist.toFixed(3), insideZone:V.insideZone,
        required:(window.__QA_GROUPS[rp._activeGroup]||[]).length,
        activeGroup:rp._activeGroup });
    };
    window.__V8_STOP = function(){
      V.running = false;
      if (window.__v8Timer) { clearInterval(window.__v8Timer); window.__v8Timer = null; }
      var box = document.getElementById('v8-debug-bar'); if (box) box.remove();
      rp._drawCompassArray = window.__V8_ORIG_DRAW;
      rp.draw = window.__V8_ORIG_RPDRAW;
      rp.onReward = window.__V8_ORIG_REWARD;
      if (MF.Voice && window.__V8_ORIG_SPEAK) MF.Voice.speak = window.__V8_ORIG_SPEAK;
      if (window.speechSynthesis && window.__V8_ORIG_SYNTH_SPEAK) window.speechSynthesis.speak = window.__V8_ORIG_SYNTH_SPEAK;
      var game = MF.App && MF.App.game;
      if (game && window.__V8_ORIG_RENDER) game._render = window.__V8_ORIG_RENDER;
      if (game) game.state = 'idle';
      var rc = document.getElementById('reward-canvas');
      if (rc) { rc.classList.remove('active'); rc.style.display = ''; }
      if (MF.Voice && MF.Voice.cancel) MF.Voice.cancel();
      return true;
    };
    if (window.__v8Timer) clearInterval(window.__v8Timer);
    window.__v8Timer = setInterval(function(){
      if (!V.running || !V.action) return;
      var p = MF.App && MF.App.pose, lm = p && p.lastLandmarks;
      var rc = document.getElementById('reward-canvas');
      if (!lm || lm.length !== 33) return;
      V.samples++; V.lmOk++;
      if (!rp._activeGroup) {
        var sm0 = { x:(lm[11].x+lm[12].x)/2, y:(lm[11].y+lm[12].y)/2 };
        var hm0 = { x:(lm[23].x+lm[24].x)/2, y:(lm[23].y+lm[24].y)/2 };
        var th0 = Math.hypot(sm0.x-hm0.x, sm0.y-hm0.y);
        rp.beginPhase(V.action, 60, th0 > 0.05 ? th0 : (rp._bodyH || 0.133));
        V.expected = (window.__QA_GROUPS[rp._activeGroup]||[]).length;
      }
      rp.update(lm, V.action, 0.05);
      var stage = document.querySelector('.stage');
      var dw = rc ? (stage ? stage.clientWidth : rc.clientWidth) : 0;
      var dh = rc ? (stage ? stage.clientHeight : rc.clientHeight) : 0;
      if (rc && dw > 0 && dh > 0) {
        rc.classList.add('active');
        rc.style.display = 'block';
        rp.draw(rc, dw, dh);
      }
      // 计算当前动作所需点位的最小归一化距离（≤1 即命中椭圆内）
      var group = (window.__QA_GROUPS||{})[rp._activeGroup] || [];
      var best = 99;
      (window.__QA_POINTS||[]).forEach(function(pt){
        if (group.indexOf(pt.id) < 0) return;
        var pos = rp._pointPos(pt, lm), j = rp._joint(pt.joint, lm);
        if (!pos || !j) return;
        // 与产品 rp._inside 完全同源：判定命中记 0，否则按椭圆归一距度量接近程度
        var d = rp._inside(pt, lm) ? 0 : Math.hypot((j.x-pos.x)/pos.rx, (j.y-pos.y)/pos.ry);
        if (d < best) best = d;
      });
      if (best < V.minDist) V.minDist = best;
      V.frames.push({ t: +((performance.now() - V.t0) / 1000).toFixed(2),
        n: best < 99 ? +best.toFixed(3) : null, h: V.hits.length });
      if (rp._zoneInside) V.insideZone++;
      var sEl = document.getElementById('v8-s'), hEl = document.getElementById('v8-h'), dEl = document.getElementById('v8-d');
      if (sEl) sEl.textContent = '骨架33 ✓ 活动区' + (rp._zoneInside ? '内' : '外!');
      if (hEl) hEl.textContent = '命中 ' + V.hits.length + '  绘制 ' + V.drawCalls + '/' + (group.length * V.samples);
      if (dEl) dEl.textContent = '最近距离 ' + (best < 99 ? best.toFixed(2) : '--') + '  峰值 ' + (V.minDist < 99 ? V.minDist.toFixed(2) : '--');
    }, 50);
    return true;
  })()`);
  console.log('[ok] 底部窄条调试浮层已开启');

  // ★ 真实手势解锁 TTS：CDP Runtime.evaluate 的 .click() 不可信，Android Chrome 会以
  //   onerror('not-allowed') 拒绝所有 speechSynthesis.speak。用 adb input tap 产生可信点击。
  let unlock = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const pt = adbTap();
    await sleep(1100);
    unlock = JSON.parse(await c.ev(`(function(){var v=window.__V8;return JSON.stringify({
      started:v.ttsStarted, errors:v.ttsErrors, unlocked:!!(MF.Voice&&MF.Voice._ttsUnlocked),
      err:MF.Voice&&MF.Voice._ttsError, log:v.ttsLog});})()`));
    console.log('[voice] 真实手势解锁', attempt + 1, JSON.stringify(pt), '→', JSON.stringify(unlock));
    if (unlock.started > 0 || unlock.unlocked) break;
  }

  // 逐动作真人验证
  const results = [];
  for (let i = 0; i < ACTIONS.length; i++) {
    const a = ACTIONS[i];
    const next = i + 1 < ACTIONS.length ? ACTIONS[i + 1].id : null;
    console.log(`\n[${i + 1}/8] ${a.id} —— ${a.tip}（${SEC}s）`);
    await c.ev(`window.__V8_SET(${JSON.stringify(a.id)}, ${JSON.stringify(a.tip)}, ${JSON.stringify(next)})`);
    const shots = [];
    const nShots = 4;
    for (let k = 0; k < nShots; k++) {
      if (k === nShots - 1 && i + 1 < ACTIONS.length) {
        // 提前 ~1 秒语音预告下一动作，减少反应时间吃掉采样窗口
        await sleep(Math.round(SEC * 1000 / nShots / 2));
        await c.ev(`(function(){var s=(MF.Actions&&MF.Actions.say(${JSON.stringify(ACTIONS[i + 1].id)}))||${JSON.stringify(ACTIONS[i + 1].id)};if(MF.Voice&&MF.Voice.speak)MF.Voice.speak('下一个动作：'+s,{priority:'high',rate:1.0});return true;})()`);
        await sleep(Math.round(SEC * 1000 / nShots / 2));
      } else {
        await sleep(Math.round(SEC * 1000 / nShots));
      }
      const snap = JSON.parse(await c.ev('window.__V8_SNAP()'));
      shots.push({ png: await c.shot(), snap, at: +(((k + 1) * SEC) / nShots).toFixed(1) });
    }
    const final = JSON.parse(await c.ev('window.__V8_SNAP()'));
    const hits = JSON.parse(await c.ev('JSON.stringify(window.__V8.hits)'));
    const frames = JSON.parse(await c.ev('JSON.stringify(window.__V8.frames)'));
    const voiceLog = JSON.parse(await c.ev('JSON.stringify(window.__V8.voiceLog)'));
    const segTts = JSON.parse(await c.ev('JSON.stringify({started:window.__V8.ttsStarted,errors:window.__V8.ttsErrors,segStart:window.__V8.segTtsStart,segErr:window.__V8.segTtsErr,log:window.__V8.ttsLog})'));
    // 选最佳帧：命中数多优先，其次最小归一距离
    const best = shots.slice().sort((x, y) => {
      if (y.snap.hits !== x.snap.hits) return y.snap.hits - x.snap.hits;
      return x.snap.minDist - y.snap.minDist;
    })[0];
    const onlyActive = final.expected > 0 && final.mismatch === 0 && final.extra === 0;
    const humanOk = final.lmOk / Math.max(final.samples, 1) >= 0.8;
    const rec = {
      action: a.id, tip: a.tip, activeGroup: final.activeGroup, required: final.expected,
      samples: final.samples, lmOk: final.lmOk, humanOk,
      hitCount: hits.length, hits, minDist: final.minDist,
      insideZoneRatio: +(final.insideZone / Math.max(final.samples, 1)).toFixed(2),
      drawCalls: final.drawCalls, mismatch: final.mismatch, extra: final.extra, onlyActive,
      bestShot: best, allShots: shots.map(s => s.snap), frames,
      voiceLog, voiceCalls: voiceLog.length,
      ttsStarted: segTts.started - segTts.segStart,
      ttsErrors: segTts.errors - segTts.segErr,
      inEllipseFrames: frames.filter(f => f.n != null && f.n <= 1).length,
    };
    results.push(rec);
    console.log(`  骨架 ${final.lmOk}/${final.samples} · 命中 ${hits.length} · 归一距离 ${final.minDist} · 进圈帧 ${rec.inEllipseFrames}/${frames.length} · onlyActive=${onlyActive} (${final.drawCalls}/${final.required * final.samples}) · 活动区 ${rec.insideZoneRatio} · 语音调用 ${voiceLog.length} / 实发 ${rec.ttsStarted} / 拒绝 ${rec.ttsErrors}`);
  }
  const voiceMeta = JSON.parse(await c.ev(`(function(){
    var vs = window.speechSynthesis ? window.speechSynthesis.getVoices() : [];
    return JSON.stringify({
      supported: !!(MF.Voice && MF.Voice.isSupported && MF.Voice.isSupported()),
      enabled: !!(MF.Voice && MF.Voice._enabled),
      zhVoices: vs.filter(function(v){return /zh/i.test(v.lang||'');}).map(function(v){return v.name+'('+v.lang+')';}),
      gender: MF.App && MF.App.gender, glbGender: MF.GLBAvatar && MF.GLBAvatar._gender,
      ttsUnlocked: !!(MF.Voice && MF.Voice._ttsUnlocked), ttsError: MF.Voice && MF.Voice._ttsError,
      ttsStarted: window.__V8 ? window.__V8.ttsStarted : 0,
      ttsErrors: window.__V8 ? window.__V8.ttsErrors : 0,
      ttsLatencies: window.__V8 ? window.__V8.ttsLog.filter(function(x){return x.latencyMs!=null;}).map(function(x){return x.latencyMs;}) : [],
      ttsLog: window.__V8 ? window.__V8.ttsLog : []
    });
  })()`));
  await c.ev('window.__V8_STOP()');
  console.log('\n[ok] 调试浮层已关闭，产品回调与画布状态已恢复');
  console.log('[voice]', JSON.stringify(voiceMeta));

  // 生成 8 格拼图
  const montTitle = 'Android 真机 · 真人骨架 · 语音+文字提示 · 八动作真人验证';
  const mont = await c.ev(`(async function(){
    var DATA = ${JSON.stringify(results.map(r => ({ png: 'data:image/png;base64,' + r.bestShot.png,
      label: r.action + ' · 命中 ' + r.hitCount + ' · 距离 ' + r.minDist + (r.humanOk ? '' : ' · 骨架不足') })))};
    var IMGS=[]; for(var i=0;i<DATA.length;i++) IMGS.push(await createImageBitmap(await (await fetch(DATA[i].png)).blob()));
    var TW=235, TH=Math.round(IMGS[0].height*TW/IMGS[0].width), PAD=10, LBL=34, HDR=54,
        COLS=Math.min(4, IMGS.length), ROWS=Math.ceil(IMGS.length/COLS);
    var c=document.createElement('canvas'); c.width=PAD+COLS*(TW+PAD); c.height=HDR+ROWS*(TH+LBL+PAD);
    var g=c.getContext('2d'); g.fillStyle='#0f172a'; g.fillRect(0,0,c.width,c.height);
    g.fillStyle='#f8fafc'; g.font='bold 20px system-ui'; g.textAlign='left';
    g.fillText(${JSON.stringify(montTitle)}, PAD, 34);
    for(var k=0;k<IMGS.length;k++){
      var col=k%COLS, row=Math.floor(k/COLS);
      var x=PAD+col*(TW+PAD), y=HDR+row*(TH+LBL+PAD);
      g.drawImage(IMGS[k], x, y, TW, TH);
      g.fillStyle=(DATA[k].label.indexOf('骨架不足')>=0)?'#fca5a5':(DATA[k].label.indexOf('命中 0')>=0?'#fde68a':'#86efac');
      g.font='bold 13px system-ui'; g.fillText(DATA[k].label, x+2, y+TH+20);
    }
    return c.toDataURL('image/png');
  })()`);
  fs.writeFileSync(OUT_PNG, Buffer.from(mont.split(',')[1], 'base64'));

  const summary = {
    version: VER, mode: 'human', secPerAction: SEC,
    gender: voiceMeta.glbGender, voice: voiceMeta,
    voiceTotalCalls: results.reduce((s, r) => s + r.voiceCalls, 0),
    voiceRealSpoken: results.reduce((s, r) => s + r.ttsStarted, 0),
    voiceErrors: results.reduce((s, r) => s + r.ttsErrors, 0),
    voiceUnexpectedErrors: voiceMeta.ttsLog.filter(x => x.error && x.error !== 'interrupted').length,
    voiceOk: results.every(r => r.ttsStarted > 0)
      && voiceMeta.ttsLog.every(x => !x.error || x.error === 'interrupted'),
    voiceAvgLatencyMs: voiceMeta.ttsLatencies.length
      ? Math.round(voiceMeta.ttsLatencies.reduce((a, b) => a + b, 0) / voiceMeta.ttsLatencies.length) : null,
    human: results.every(r => r.humanOk),
    onlyActive: results.every(r => r.onlyActive),
    allHit: results.every(r => r.hitCount > 0),
    hitActions: results.filter(r => r.hitCount > 0).map(r => r.action),
    zeroHitActions: results.filter(r => r.hitCount === 0).map(r => r.action),
    allGreen: results.every(r => r.humanOk && r.onlyActive && r.hitCount > 0),
    results: results.map(r => ({ ...r, bestShot: undefined, allShots: undefined })),
  };
  fs.writeFileSync(OUT_JSON, JSON.stringify(summary, null, 2), 'utf8');

  console.log('\n══ 八动作真人验证汇总 ══');
  results.forEach(r => console.log(
    r.action.padEnd(11), '骨架', String(r.lmOk + '/' + r.samples).padEnd(8),
    '命中', String(r.hitCount).padStart(2), '最近距离', String(r.minDist).padStart(6),
    'onlyActive', r.onlyActive ? 'OK' : 'FAIL'));
  console.log('真人:', summary.human, '仅当前动作点位:', summary.onlyActive, '全动作命中:', summary.allHit);
  console.log('零命中动作:', summary.zeroHitActions.length ? summary.zeroHitActions.join(', ') : '无');
  const interrupted = voiceMeta.ttsLog.filter(x => x.error === 'interrupted').length;
  console.log('语音调用:', summary.voiceTotalCalls, '次 · 实际发声:', summary.voiceRealSpoken,
    '次 · 预期抢占 interrupted:', interrupted, '次 · 异常 onerror:', summary.voiceUnexpectedErrors,
    '次 / 中文语音', voiceMeta.zhVoices.length, '个 · 语音OK:', summary.voiceOk,
    '· 平均发声延迟:', summary.voiceAvgLatencyMs == null ? 'N/A' : summary.voiceAvgLatencyMs + 'ms');
  if (summary.voiceUnexpectedErrors > 0) {
    console.log('[voice-errors]', JSON.stringify(voiceMeta.ttsLog.filter(x => x.error && x.error !== 'interrupted')));
  }
  console.log(summary.allGreen ? '✅ 8/8 ALL GREEN' : '⚠️ 存在未通过项（详见 JSON）');
  console.log('[png]', OUT_PNG);
  console.log('[json]', OUT_JSON);
  c.ws.close();
  process.exit(0);
})().catch(e => { console.error('FATAL', e.message || e); process.exit(2); });
