/**
 * verify-device-compass.cjs —— 新中式流光罗盘能量阵 Android 真机 L4 验收
 * ---------------------------------------------------------------------------
 * 严格按真机铁律：
 *   - 不屏蔽 _startLevel；严禁在 pose.start() 前调 _initAvatar3D()
 *   - 先点 mc-start-btn 等校准，等 isReady() && _visible 后立刻 game.state='idle' 冻结时间线
 *   - 不设 setDeviceMetricsOverride；reload 后重试至 cssRules.length > 0
 * 测量：rAF 帧间隔 + rp.draw 自身耗时（罗盘 vs 旧亮青单层，A/B 同机同场景）
 *       + 观感实拍（脚下待命中 / 空中待命中 / 命中充能）+ 只画当前动作点位调用数断言
 * 输出：tools/qa/screen-captures/device-compass-fps.json / device-compass-look.png
 * 用法：node tools/qa/verify-device-compass.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const WebSocket = require('ws');

const PORT = 19222;
const VER = '20261223e';
const OUT_DIR = path.join(__dirname, 'screen-captures');
const OUT_JSON = path.join(OUT_DIR, 'device-compass-fps.json');
const OUT_PNG = path.join(OUT_DIR, 'device-compass-look.png');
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
  await sleep(200);
  const c = await connect();
  await c.send('Runtime.enable');
  await c.send('Page.enable');
  await c.send('Network.enable');
  const checks = {};

  const checkExpr = `(function(){
    var sc = [].filter.call(document.scripts||[], function(s){return /reward-points\\.js/.test(s.src||'');})[0];
    var cssOk = false;
    for (var k=0;k<document.styleSheets.length;k++) {
      try { if (document.styleSheets[k].cssRules.length > 0) cssOk = true; } catch(e){}
    }
    return !!(window.MF && MF.App && MF.RewardPoints && sc && /${VER}/.test(sc.src) && cssOk);
  })()`;
  let ready = false;
  try { ready = await c.ev(checkExpr); } catch (e) {}

  // ★ Network.setCacheDisabled / clearBrowserCache 会让 Android Chrome 的样式表变 opaque
  //   （cssRules 抛 ERR 且计算样式不生效），只用 URL 带新参数绕缓存，显式关闭 cacheDisabled。
  try { await c.send('Network.setCacheDisabled', { cacheDisabled: false }); } catch (e) {}
  try { await c.send('Browser.grantPermissions', { permissions: [{ name: 'camera' }], origin: 'https://192.168.101.10:8443' }); } catch (e) {}

  for (let attempt = 0; attempt < 4 && !ready; attempt++) {
    console.log('[..] 第 ' + (attempt + 1) + ' 次 reload（版本/cssRules）…');
    await c.send('Page.navigate', { url: 'https://192.168.101.10:8443/?v=compass' + Date.now() });
    for (let i = 0; i < 24; i++) {
      await sleep(500);
      try { ready = await c.ev(checkExpr); } catch (e) {}
      if (ready) break;
    }
    if (!ready) console.log('[..] 样式表仍 opaque，重试 reload');
  }
  if (!ready) throw new Error('新版本或样式表未就绪（cssRules.length>0 / ' + VER + '）');
  checks.version = VER;
  checks.css = true;
  console.log('[ok] 版本 ' + VER + ' + 样式表已就绪');

  // 2. 进游戏态
  const alreadyRunning = await c.ev("(function(){return !!(window.MF&&MF.App&&MF.App.pose&&MF.App.pose.running);})()");
  if (alreadyRunning) {
    console.log('[ok] 校准/摄像头已在运行，直接等待就绪…');
  } else {
    const cardVisible = await c.ev("(function(){var mc=document.getElementById('mission-card');return !!(mc && !mc.classList.contains('hidden'));})()");
    if (!cardVisible) {
      await c.ev("(function(){var b=document.getElementById('btn-start');if(b)b.click();return true;})()");
      await sleep(500);
      await c.ev("(function(){var b=document.getElementById('ma-start');if(b)b.click();return true;})()");
      await sleep(600);
    }
    const clicked = await c.ev("(function(){var b=document.getElementById('mc-start-btn');if(b){b.click();return true;}return false;})()");
    console.log(clicked ? '[ok] 已点 mc-start-btn，等待摄像头/模型/校准…' : '[..] 当前无任务卡，直接等待就绪或降级 fixture');
  }

  let poseOk = false;
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    const s = JSON.parse(await c.ev(`(function(){
      var p = window.MF && MF.App && MF.App.pose;
      var g = window.MF && MF.GLBAvatar;
      return JSON.stringify({running:!!(p&&p.running), lm:p&&p.lastLandmarks?p.lastLandmarks.length:0,
        ready:!!(g&&g.isReady&&g.isReady()), vis:!!(g&&g._visible), state:(window.MF&&MF.App&&MF.App.game)?MF.App.game.state:null});
    })()`));
    if (i % 6 === 0) console.log('[..]', i * 0.5 + 's', JSON.stringify(s));
    // 铁律：等 isReady() && _visible 后立刻 game.state='idle' 冻结时间线
    if (s.state === 'playing') {
      await c.ev("(function(){ if(MF.App.game) MF.App.game.state='idle'; return true; })()");
      console.log('[ok] 已进入游戏并立即冻结时间线');
    }
    if (s.running && s.lm === 33 && s.ready && s.vis) {
      poseOk = true;
      checks.pose = s;
      console.log('[ok] 骨架/模型/摄像头就绪:', JSON.stringify(s));
      break;
    }
  }
  checks.mode = poseOk ? 'human' : 'fixture';
  if (!poseOk) {
    // 镜头前无人 → 不占用真人，改用真机采集的离线 33 点骨架 fixture 驱动
    checks.humanPose = 'NOT_RUN（镜头前无人，MediaPipe 无法检出 33 点）';
    console.log('[..] 真人骨架未检出，切换离线真机 fixture 重放模式（不占真人）');
    await c.ev(`(function(){
      MF.App.switchScreen('game');
      var mc=document.getElementById('mission-card'), cc=document.getElementById('calibrate-card');
      if(mc) mc.classList.add('hidden'); if(cc) cc.classList.add('hidden');
      if(MF.App.game){ MF.App.game.level = MF.Levels.get('hainan'); MF.App.game.state='playing'; }
      return true;
    })()`);
    // pose 已 start，此时初始化 3D 角色符合铁律；若模型已 ready 仅 setVisible 即可
    await c.ev(`(function(){
      var g = MF.GLBAvatar;
      if (g && g.isReady && g.isReady()) {
        g.setVisible(true);
        var cv = document.getElementById('three-canvas');
        if (cv) { cv.style.display=''; cv.classList.add('active'); }
      } else if (MF.App._initAvatar3D) {
        MF.App._initAvatar3D();
      }
      return true;
    })()`);
    let avOk = false;
    for (let i = 0; i < 40; i++) {
      await sleep(500);
      avOk = await c.ev("(function(){var g=MF.GLBAvatar;return !!(g&&g.isReady&&g.isReady()&&g._visible);})()");
      if (avOk) break;
    }
    if (!avOk) throw new Error('3D 角色未就绪');
    checks.avatar = 'ready & visible';
    console.log('[ok] 3D 角色就绪，fixture 重放模式');

    // 注入真机采集 fixture（walk 帧序列），产品 rp.update 每帧改用 fixture 驱动
    const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'points-walk-2026-12-21.json'), 'utf8'));
    const fx2 = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'points-bothraise-2026-12-21.json'), 'utf8'));
    await c.ev(`(function(){
      window.__QA_FX = { walk: ${JSON.stringify(fx.frames.map(f => f.p))},
                         bothraise: ${JSON.stringify(fx2.frames.map(f => f.p))},
                         cur: 'walk', idx: 0 };
      var orig = MF.RewardPoints.update;
      MF.RewardPoints.update = function(lm, action, dt){
        var arr = window.__QA_FX[window.__QA_FX.cur] || window.__QA_FX.walk;
        var pl = arr[window.__QA_FX.idx % arr.length];
        if (MF.App && MF.App.pose) MF.App.pose.lastLandmarks = pl;
        if (MF.Game) MF.Game._skeleton = pl;
        return orig.call(this, pl, action || window.__QA_FX.cur, dt || 0.016);
      };
      setInterval(function(){ window.__QA_FX.idx++; }, 50);
      return true;
    })()`);
    console.log('[ok] 离线真机 fixture 已注入');
  }

  // 3. 注入采样器 + 从产品源码解析 POINTS / GROUPS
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
  await c.ev(`(function(){
    var JMAP = { NOSE:0, LS:11, RS:12, LE:13, RE:14, LW:15, RW:16, LH:23, RH:24, LK:25, RK:26, LA:27, RA:28 };
    var src = ${JSON.stringify(pointsLiteral)};
    window.__QA_POINTS = eval('(' + src.replace(/J\\.(\\w+)/g, function(_, k){ return String(JMAP[k]); }) + ')');
    window.__QA_GROUPS = ${JSON.stringify(groupMap)};
    return true;
  })()`);
  await c.ev(`(function(){
    window.__FPS_SAMPLE = function(n){
      return new Promise(function(res){
        var times=[], draws=[], last=performance.now();
        var orig = MF.RewardPoints.draw;
        MF.RewardPoints.draw = function(){
          var t0=performance.now();
          var r = orig.apply(this, arguments);
          draws.push(performance.now()-t0);
          return r;
        };
        function step(now){
          var g = MF.App.game;
          if (g) {
            if (g.state!=='playing') g.state='playing';
            if (!g._rafId) { g._lastTick = now; g._rafId = requestAnimationFrame(g._tick); }
          }
          times.push(now-last); last=now;
          if(times.length>=n){
            MF.RewardPoints.draw = orig;
            var a = times.slice(1).sort(function(x,y){return x-y;});
            var d = draws.slice().sort(function(x,y){return x-y;});
            var mean = times.slice(1).reduce(function(x,y){return x+y;},0)/(times.length-1);
            res({ fps:+(1000/mean).toFixed(1), frameMean:+mean.toFixed(2),
              frameP50:+a[Math.floor(a.length*0.5)].toFixed(2), frameP95:+a[Math.floor(a.length*0.95)].toFixed(2),
              frameMax:+a[a.length-1].toFixed(2), drawN:draws.length,
              drawMean:+(draws.reduce(function(x,y){return x+y;},0)/Math.max(draws.length,1)).toFixed(3),
              drawP95:+(d[Math.floor(d.length*0.95)]||0).toFixed(3), drawMax:+(d[d.length-1]||0).toFixed(3) });
            return;
          }
          requestAnimationFrame(step);
        }
        requestAnimationFrame(step);
      });
    };
    // 旧亮青单层绘制（等价改造前 rp.draw 的 active 分支），A/B 基线
    window.__OLD_CYAN = function(ctx, x, y, rx, ry, t, opt){
      ctx.save(); ctx.translate(x,y);
      ctx.strokeStyle='rgba(34,211,238,0.95)'; ctx.lineWidth=3;
      ctx.fillStyle='rgba(34,211,238,0.18)';
      ctx.beginPath(); ctx.ellipse(0,0,rx,ry,0,0,Math.PI*2); ctx.fill(); ctx.stroke();
      ctx.restore();
    };
    return true;
  })()`);

  // 4. A/B 帧率采样（确保 game 画面可见且 playing，rp.draw 每帧执行）
  //    必须在此之前屏蔽 onResult：续帧期间关卡会自然结束 → _onGameResult →
  //    _stopHudTimer()（停 HUD/骨架循环）+ _hideAvatar3D()（隐藏 3D 层）→ 降级画 2D 立绘。
  await c.ev(`(function(){
    window.__QA_ONRESULT = MF.App.game && MF.App.game.onResult;
    window.__QA_FINISH = MF.App.game && MF.App.game._finish;
    if (MF.App.game) {
      MF.App.game.onResult = null;
      MF.App.game._finish = function(){};   // 防止关卡自然结束设 RESULT / 停 rAF / 隐藏 reward-canvas
    }
    MF.App.switchScreen('game');
    var mc=document.getElementById('mission-card'), cc=document.getElementById('calibrate-card');
    if(mc) mc.classList.add('hidden'); if(cc) cc.classList.add('hidden');
    if(MF.App.game){
      var g = MF.App.game;
      g.level = MF.Levels.get('hainan');
      g.state = 'playing';
      if (!g._rafId) { g._lastTick = performance.now(); g._rafId = requestAnimationFrame(g._tick); }
    }
    return true;
  })()`);
  await sleep(600);
  const compass = await c.ev('window.__FPS_SAMPLE(150)');
  console.log('[fps] 流光罗盘:', JSON.stringify(compass));

  await c.ev("(function(){ window.__ORIG_COMPASS = MF.RewardPoints._drawCompassArray; MF.RewardPoints._drawCompassArray = window.__OLD_CYAN; return true; })()");
  await sleep(400);
  const cyan = await c.ev('window.__FPS_SAMPLE(150)');
  console.log('[fps] 旧亮青:', JSON.stringify(cyan));
  await c.ev("(function(){ MF.RewardPoints._drawCompassArray = window.__ORIG_COMPASS; return true; })()");
  await sleep(300);
  const compass2 = await c.ev('window.__FPS_SAMPLE(100)');
  console.log('[fps] 流光罗盘复测:', JSON.stringify(compass2));

  // 5. 观感实拍（脚下 / 空中 / 命中充能）+ only-active 调用数断言
  await c.ev(`(function(){
    window.__RP_UPDATE = MF.RewardPoints.update;
    MF.RewardPoints.update = function(){};
    if (MF.App.game) {
      var g = MF.App.game;
      g.level = MF.Levels.get('hainan');
      g.state = 'playing';
      g.onResult = null;
      if (!g._rafId) { g._lastTick = performance.now(); g._rafId = requestAnimationFrame(g._tick); }
    }
    // 兜底恢复可能被前一次运行停掉的 HUD / 骨架循环与 3D 层（仅 QA 侧）
    if (!MF.App._hudTimer) MF.App._hudTimer = setInterval(function(){ MF.App._updateHud(); }, 150);
    if (!MF.App._skeletonLoopId) MF.App._skeletonLoop();
    window.__QA_SHOW3D = function(){
      var g3 = MF.GLBAvatar, cv3 = document.getElementById('three-canvas');
      if (g3 && g3.isReady && g3.isReady()) {
        g3.setVisible(true);
        if (cv3) { cv3.classList.add('active'); cv3.style.display = 'block'; }
      }
    };
    window.__QA_SHOW3D();
    MF.App.switchScreen('game');
    var mc=document.getElementById('mission-card'), cc=document.getElementById('calibrate-card');
    if(mc) mc.classList.add('hidden');
    if(cc) cc.classList.add('hidden');
    if(MF.App._closeDailyDifficulty) MF.App._closeDailyDifficulty();
    return true;
  })()`);
  const shots = [];
  const callChecks = [];
  const poses = [
    { action: 'walk', hot: false, tag: '脚下待命中' },
    { action: 'bothraise', hot: false, tag: '空中待命中' },
    { action: 'bothraise', hot: true, tag: '命中充能' },
  ];
  for (const p of poses) {
    await c.ev("(function(){ if(window.__QA_SHOW3D) window.__QA_SHOW3D(); if(MF.App.game){MF.App.game.state='playing'; if(!MF.App.game._rafId){MF.App.game._lastTick=performance.now();MF.App.game._rafId=requestAnimationFrame(MF.App.game._tick);}} MF.App.switchScreen('game'); if(MF.App._closeDailyDifficulty) MF.App._closeDailyDifficulty(); return true; })()");
    await sleep(350);
    const callN = await c.ev(`(function(){
      var rp = MF.RewardPoints;
      if(MF.App._closeDailyDifficulty) MF.App._closeDailyDifficulty();
      rp.beginPhase(${JSON.stringify(p.action)}, 20, 0.133);
      ${p.hot ? `(window.__QA_POINTS||[]).forEach(function(q){ if(rp._activeGroup && (window.__QA_GROUPS[rp._activeGroup]||[]).indexOf(q.id)>=0 && rp._state[q.id]) { rp._state[q.id].armed=false; rp._state[q.id].inside=true; rp._state[q.id].cooldownUntil=rp._now+5; } });` : ''}
      var n = 0, orig = rp._drawCompassArray;
      rp._drawCompassArray = function(){ n++; return orig.apply(this, arguments); };
      var rc = document.getElementById('reward-canvas');
      rc.classList.add('active'); rc.style.display='';
      rp.draw(rc, rc.clientWidth, rc.clientHeight);
      rp._drawCompassArray = orig;
      if(MF.App.game && MF.App.game._render) MF.App.game._render();
      return n;
    })()`);
    const req = await c.ev("(function(){var rp=MF.RewardPoints;return (window.__QA_GROUPS[rp._activeGroup]||[]).length;})()");
    callChecks.push({ tag: p.tag, drawn: callN, required: req, ok: callN === req });
    await sleep(200);
    const diag = await c.ev("(function(){var rc=document.getElementById('reward-canvas');return JSON.stringify({st:MF.App.game&&MF.App.game.state,rcCls:rc&&rc.className,rcDisp:rc&&getComputedStyle(rc).display,hud:!!MF.App._hudTimer,sk:!!MF.App._skeletonLoopId,g3:!!(MF.GLBAvatar&&MF.GLBAvatar._visible),ag:MF.RewardPoints._activeGroup});})()");
    console.log('  [diag]', p.tag, diag);
    shots.push({ png: await c.shot(), tag: p.tag });
    console.log('[shot]', p.tag, 'drawn=', callN, 'required=', req, callN === req ? 'OK' : 'MISMATCH');
  }
  await c.ev("(function(){ if(window.__RP_UPDATE) MF.RewardPoints.update=window.__RP_UPDATE; if(MF.App.game){ if(window.__QA_ONRESULT) MF.App.game.onResult=window.__QA_ONRESULT; if(window.__QA_FINISH) MF.App.game._finish=window.__QA_FINISH; MF.App.game.state='idle'; } return true; })()");
  checks.onlyActive = callChecks.every(x => x.ok);
  checks.callChecks = callChecks;

  // 6. 拼图
  const mont = await c.ev(`(async function(){
    var URLS = ${JSON.stringify(shots.map(s => 'data:image/png;base64,' + s.png))};
    var TAGS = ${JSON.stringify(shots.map(s => s.tag))};
    var IMGS=[]; for(var i=0;i<URLS.length;i++) IMGS.push(await createImageBitmap(await (await fetch(URLS[i])).blob()));
    var TW=300, TH=Math.round(IMGS[0].height*TW/IMGS[0].width), PAD=10, LBL=34, HDR=52;
    var c=document.createElement('canvas'); c.width=PAD+3*(TW+PAD); c.height=HDR+TH+LBL+PAD;
    var g=c.getContext('2d'); g.fillStyle='#0f172a'; g.fillRect(0,0,c.width,c.height);
    g.fillStyle='#f8fafc'; g.font='bold 18px system-ui'; g.textAlign='left';
    g.fillText('Android 真机 · 新中式流光罗盘能量阵观感实拍', PAD, 34);
    for(var k=0;k<IMGS.length;k++){
      var x=PAD+k*(TW+PAD);
      g.drawImage(IMGS[k], x, HDR, TW, TH);
      g.fillStyle='#fde68a'; g.font='bold 14px system-ui'; g.fillText(TAGS[k], x+4, HDR+TH+22);
    }
    return c.toDataURL('image/png');
  })()`);
  fs.writeFileSync(OUT_PNG, Buffer.from(mont.split(',')[1], 'base64'));

  // 7. 全绿判定
  checks.fps = compass.fps;
  checks.fpsCyan = cyan.fps;
  checks.fpsRe = compass2.fps;
  checks.drawMean = compass.drawMean;
  checks.drawP95 = compass.drawP95;
  // 帧率判定：与旧亮青基线同机对比，不劣化超过 10% 且单次 draw 均值 ≤ 5ms
  checks.fpsOk = compass.drawN > 0 && cyan.drawN > 0 && compass2.drawN > 0 &&
    compass.fps >= cyan.fps * 0.9 && compass2.fps >= cyan.fps * 0.9 && compass.drawMean <= 5;
  checks.runtimeOk = !!(checks.pose || checks.avatar);
  checks.allGreen = !!(checks.version && checks.css && checks.runtimeOk && checks.onlyActive && checks.fpsOk);
  fs.writeFileSync(OUT_JSON, JSON.stringify({ checks, compass, cyan, compass2, shots: shots.map(s => s.tag) }, null, 2), 'utf8');

  console.log('\n══ L4 真机全绿判定（' + checks.mode + ' 模式）══');
  console.log('版本 ' + checks.version + ' / CSS ' + checks.css + ' / 骨架+3D ' + checks.runtimeOk +
    ' / 仅当前动作点位 ' + checks.onlyActive + ' / 帧率 ' + checks.fps + 'fps(draw ' + checks.drawMean + 'ms) ' + checks.fpsOk);
  if (checks.humanPose) console.log('真人骨架检出: ' + checks.humanPose);
  console.log(checks.allGreen ? '✅ L4 ALL GREEN' : '❌ L4 有未通过项');
  console.log('[png]', OUT_PNG);
  console.log('[json]', OUT_JSON);
  c.ws.close();
  process.exit(checks.allGreen ? 0 : 1);
})().catch(e => { console.error('FATAL', e.message || e); process.exit(2); });
