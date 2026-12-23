/**
 * measure-device-fps.cjs —— Android 真机帧率 + 观感实测（L4）
 * ---------------------------------------------------------------------------
 * 严格按真机铁律：
 *   - 不屏蔽 _startLevel；严禁在 pose.start() 前调 _initAvatar3D()
 *   - 先点 mc-start-btn 等校准，等 isReady() && _visible 后立刻 game.state='idle' 冻结时间线
 *   - 不设 setDeviceMetricsOverride；reload 后重试至 cssRules.length > 0
 * 测量：rAF 帧间隔 + rp.draw 自身耗时（新晶体 vs 旧亮青单层，A/B 同机同场景）
 * 输出：tools/qa/screen-captures/device-crystal-fps.json / device-crystal-look.png
 * 用法：node tools/qa/measure-device-fps.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const WebSocket = require('ws');

const PORT = 19222;
const OUT_DIR = path.join(__dirname, 'screen-captures');
const OUT_JSON = path.join(OUT_DIR, 'device-crystal-fps.json');
const OUT_PNG = path.join(OUT_DIR, 'device-crystal-look.png');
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
    const t = setTimeout(() => { pend.delete(n); rej(new Error('CDP timeout: ' + method)); }, 15000);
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

  const checkExpr = `(function(){
    var sc = [].filter.call(document.scripts||[], function(s){return /reward-points\\.js/.test(s.src||'');})[0];
    var cssOk = false;
    for (var k=0;k<document.styleSheets.length;k++) {
      try { if (document.styleSheets[k].cssRules.length > 0) cssOk = true; } catch(e){}
    }
    return !!(window.MF && MF.App && MF.RewardPoints && sc && /20261223c/.test(sc.src) && cssOk);
  })()`;
  let ready = false;
  try { ready = await c.ev(checkExpr); } catch (e) {}

  // 1. 仅当当前页面不是新版本时才 reload（清缓存会触发真机长卡顿，避免重复）
  if (!ready) {
    console.log('[..] 当前页面非新版本，reload 中…');
    try { await c.send('Network.setCacheDisabled', { cacheDisabled: true }); } catch (e) {}
    try { await c.send('Network.clearBrowserCache'); } catch (e) {}
    try { await c.send('Browser.grantPermissions', { permissions: [{ name: 'camera' }], origin: 'https://192.168.101.10:8443' }); } catch (e) {}
    await c.send('Page.navigate', { url: 'https://192.168.101.10:8443/?v=crystal' + Date.now() });
    for (let i = 0; i < 40; i++) {
      await sleep(500);
      try { ready = await c.ev(checkExpr); } catch (e) {}
      if (ready) break;
    }
  }
  if (!ready) throw new Error('新版本或样式表未就绪（cssRules.length>0 / 20261223c）');
  console.log('[ok] 版本 20261223c + 样式表已就绪');

  // 2. 进游戏态：若任务卡已可见直接点 mc-start-btn，否则走 btn-start -> ma-start -> mc-start-btn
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
    if (!clicked) throw new Error('找不到 mc-start-btn');
    console.log('[ok] 已点 mc-start-btn，等待摄像头/模型/校准…');
  }

  let poseOk = false;
  for (let i = 0; i < 120; i++) {
    await sleep(500);
    const s = JSON.parse(await c.ev(`(function(){
      var p = window.MF && MF.App && MF.App.pose;
      var g = window.MF && MF.GLBAvatar;
      return JSON.stringify({running:!!(p&&p.running), lm:p&&p.lastLandmarks?p.lastLandmarks.length:0,
        ready:!!(g&&g.isReady&&g.isReady()), vis:!!(g&&g._visible), state:(window.MF&&MF.App&&MF.App.game)?MF.App.game.state:null});
    })()`));
    if (i % 10 === 0) console.log('[..]', i * 0.5 + 's', JSON.stringify(s));
    // 铁律：等 isReady() && _visible 后立刻 game.state='idle' 冻结时间线
    if (s.state === 'playing') {
      await c.ev("(function(){ if(MF.App.game) MF.App.game.state='idle'; return true; })()");
      console.log('[ok] 已进入游戏并立即冻结时间线:', JSON.stringify(s));
    }
    if (s.running && s.lm === 33 && s.ready && s.vis) { poseOk = true; console.log('[ok] 骨架/模型/摄像头就绪:', JSON.stringify(s)); break; }
  }
  if (!poseOk) throw new Error('摄像头/模型未就绪（请确认手机解锁、人站 1.5~2m 全身入镜、权限已允许）');

  // 3. 注入采样器 + 从产品源码解析 POINTS（命中态摆拍用）
  const rpSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'reward-points.js'), 'utf8');
  const pm = rpSrc.match(/const POINTS = \[[\s\S]*?\n  \];/);
  if (!pm) throw new Error('未能解析 POINTS 数组');
  const pointsLiteral = pm[0].replace(/const POINTS = /, '').replace(/;$/, '');
  await c.ev(`(function(){
    var JMAP = { NOSE:0, LS:11, RS:12, LE:13, RE:14, LW:15, RW:16, LH:23, RH:24, LK:25, RK:26, LA:27, RA:28 };
    var src = ${JSON.stringify(pointsLiteral)};
    window.__QA_POINTS = eval('(' + src.replace(/J\\.(\\w+)/g, function(_, k){ return String(JMAP[k]); }) + ')');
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
    // 旧亮青单层绘制（等价改造前 rp.draw 的 active 分支），用于 A/B
    window.__OLD_CRYSTAL = function(ctx, x, y, rx, ry, t, opt){
      ctx.save(); ctx.translate(x,y);
      ctx.globalAlpha = opt && opt.dim ? 0.36 : 1;
      ctx.strokeStyle='rgba(34,211,238,0.95)'; ctx.lineWidth=3;
      ctx.fillStyle='rgba(34,211,238,0.18)';
      ctx.beginPath(); ctx.ellipse(0,0,rx,ry,0,0,Math.PI*2); ctx.fill(); ctx.stroke();
      ctx.restore();
    };
    return true;
  })()`);

  // 4. A/B 帧率采样（playing 态才每帧调 rp.draw）
  const shotsOnly = process.argv.includes('--shots-only');
  let crystal = null, oldStyle = null, crystal2 = null;
  if (!shotsOnly) {
    await c.ev("(function(){ MF.App.game.state='playing'; return true; })()");
    await sleep(600);
    crystal = await c.ev('window.__FPS_SAMPLE(150)');
    console.log('[fps] 新晶体:', JSON.stringify(crystal));

    await c.ev("(function(){ window.__ORIG_CRYSTAL = MF.RewardPoints._drawEnergyCrystal; MF.RewardPoints._drawEnergyCrystal = window.__OLD_CRYSTAL; return true; })()");
    await sleep(400);
    oldStyle = await c.ev('window.__FPS_SAMPLE(150)');
    console.log('[fps] 旧亮青:', JSON.stringify(oldStyle));
    await c.ev("(function(){ MF.RewardPoints._drawEnergyCrystal = window.__ORIG_CRYSTAL; return true; })()");
    await sleep(300);
    crystal2 = await c.ev('window.__FPS_SAMPLE(100)');
    console.log('[fps] 新晶体复测:', JSON.stringify(crystal2));
  }

  // 5. 观感实拍（脚下 / 空中 / 命中充能）
  //    playing 态下 _render 每帧才保留 reward-canvas.active 并调用 rp.draw；
  //    临时屏蔽 rp.update 防止它覆盖我们摆好的动作阶段，并切到海南位图背景。
  await c.ev(`(function(){
    window.__RP_UPDATE = MF.RewardPoints.update;
    MF.RewardPoints.update = function(){};
    MF.App.switchScreen('game');
    var mc=document.getElementById('mission-card'), cc=document.getElementById('calibrate-card');
    if(mc) mc.classList.add('hidden');
    if(cc) cc.classList.add('hidden');
    if (MF.App.game) {
      MF.App.game.level = MF.Levels.get('hainan');
      MF.App.game.state = 'playing';
    }
    return true;
  })()`);
  const shots = [];
  const poses = [
    { action: 'walk', hot: false, tag: '脚下待命中' },
    { action: 'bothraise', hot: false, tag: '空中待命中' },
    { action: 'bothraise', hot: true, tag: '命中充能' },
  ];
  for (const p of poses) {
    await c.ev(`(function(){
      var rp = MF.RewardPoints;
      rp.beginPhase(${JSON.stringify(p.action)}, 20, 0.133);
      ${p.hot ? `(window.__QA_POINTS||[]).forEach(function(q){ if(q.group===rp._activeGroup && rp._state[q.id]) { rp._state[q.id].armed=false; rp._state[q.id].inside=true; rp._state[q.id].cooldownUntil=rp._now+5; } });` : ''}
      var rc = document.getElementById('reward-canvas');
      rc.classList.add('active'); rc.style.display='';
      return true;
    })()`);
    await sleep(250);
    shots.push({ png: await c.shot(), tag: p.tag });
    console.log('[shot]', p.tag);
  }
  await c.ev("(function(){ if(window.__RP_UPDATE) MF.RewardPoints.update=window.__RP_UPDATE; if(MF.App.game) MF.App.game.state='idle'; return true; })()");

  // 6. 拼图
  const mont = await c.ev(`(async function(){
    var URLS = ${JSON.stringify(shots.map(s => 'data:image/png;base64,' + s.png))};
    var TAGS = ${JSON.stringify(shots.map(s => s.tag))};
    var IMGS=[]; for(var i=0;i<URLS.length;i++) IMGS.push(await createImageBitmap(await (await fetch(URLS[i])).blob()));
    var TW=300, TH=Math.round(IMGS[0].height*TW/IMGS[0].width), PAD=10, LBL=34, HDR=52;
    var c=document.createElement('canvas'); c.width=PAD+3*(TW+PAD); c.height=HDR+TH+LBL+PAD;
    var g=c.getContext('2d'); g.fillStyle='#0f172a'; g.fillRect(0,0,c.width,c.height);
    g.fillStyle='#f8fafc'; g.font='bold 18px system-ui'; g.textAlign='left';
    g.fillText('Android 真机 · 浮空暖金能量晶体观感实拍', PAD, 34);
    for(var k=0;k<IMGS.length;k++){
      var x=PAD+k*(TW+PAD);
      g.drawImage(IMGS[k], x, HDR, TW, TH);
      g.fillStyle='#fde68a'; g.font='bold 14px system-ui'; g.fillText(TAGS[k], x+4, HDR+TH+22);
    }
    return c.toDataURL('image/png');
  })()`);
  fs.writeFileSync(OUT_PNG, Buffer.from(mont.split(',')[1], 'base64'));
  let fpsData = { crystal, oldStyle, crystal2 };
  if (shotsOnly && fs.existsSync(OUT_JSON)) {
    const prev = JSON.parse(fs.readFileSync(OUT_JSON, 'utf8'));
    fpsData = { crystal: prev.crystal, oldStyle: prev.oldStyle, crystal2: prev.crystal2 };
  }
  fs.writeFileSync(OUT_JSON, JSON.stringify(Object.assign(fpsData, { shots: shots.map(s => s.tag) }), null, 2), 'utf8');
  console.log('[png]', OUT_PNG);
  console.log('[json]', OUT_JSON);
  c.ws.close();
  process.exit(0);
})().catch(e => { console.error('FATAL', e.message || e); process.exit(2); });
