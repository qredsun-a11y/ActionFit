/**
 * render-all-reward-zones.cjs —— 生成「全部 8 个动作奖励区域」对照图（L3 headless，零真人）
 * ---------------------------------------------------------------------------
 * 4×2 拼图：每格只亮起该动作在游戏中的真实 required 点位，产品同源坐标、
 * 同源罗盘绘制（_pointPos + _drawCompassArray），标称体型 torsoH=0.133 → scale=1。
 * 输出：tools/qa/screen-captures/all-reward-zones.png
 * 用法：node tools/qa/render-all-reward-zones.cjs
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const fs = require('fs');
const path = require('path');

const PAGE_URL = process.env.PAGE_URL || boot.DEFAULT_PAGE;
const sleep = boot.sleep;
const OUT = path.join(__dirname, 'screen-captures', 'all-reward-zones.png');
const W = 540, H = 1080;

const ACTIONS = [
  { action: 'walk',       name: '原地走' },
  { action: 'run',        name: '原地跑' },
  { action: 'jump',       name: '向上跳' },
  { action: 'squat',      name: '深蹲' },
  { action: 'armstretch', name: '双臂平举' },
  { action: 'leftraise',  name: '左臂上举' },
  { action: 'rightraise', name: '右臂上举' },
  { action: 'bothraise',  name: '双臂上举' },
];

(async () => {
  const base = await boot.ensure({ base: boot.DEFAULT_BASE, pageUrl: PAGE_URL });
  const c = await boot.connect(base, { urlMatch: /8765|8443/ });
  await c.send('Runtime.enable'); await c.send('Page.enable');
  await c.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: true });
  await c.send('Page.navigate', { url: PAGE_URL });
  await sleep(3500);
  await c.ev(`(function(){ MF.App.showGame(MF.Levels.all[0].id); MF.App._initAvatar3D(); })()`);
  let ready = false;
  for (let i = 0; i < 35; i++) {
    ready = await c.ev(`(function(){var g=MF.GLBAvatar;return !!(g&&g.isReady&&g.isReady()&&g._visible)})()`) === true;
    if (ready) break;
    await sleep(400);
  }
  if (!ready) { boot.cleanup(); throw new Error('3D 模型未就绪'); }

  const j = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'points-leftraise-2026-12-21.json'), 'utf8'));
  const stand = j.frames.filter(f => f.still).slice(0, 20).map(f =>
    f.p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] })));
  const src = fs.readFileSync(path.join(__dirname, '../../js/reward-points.js'), 'utf8');
  const pts = [];
  const re = /\{\s*id:\s*'(\w+)'\s*,\s*group:\s*'(\w+)'\s*,\s*anchor:\s*'(\w+)'\s*,\s*joint:\s*(?:J\.)?(\w+|'[^']+')\s*,\s*dx:\s*([+-]?[\d.]+)\s*,\s*dy:\s*([+-]?[\d.]+)\s*,\s*rx:\s*([\d.]+)\s*,\s*ry:\s*([\d.]+)(?:[^}]*?\bside:\s*'([LR])')?/g;
  const JIDX = { NOSE: 0, LS: 11, RS: 12, LE: 13, RE: 14, LW: 15, RW: 16,
    LH: 23, RH: 24, LK: 25, RK: 26, LA: 27, RA: 28 };
  let m;
  while ((m = re.exec(src))) {
    const jk = m[4].replace(/'/g, '');
    pts.push({ id: m[1], group: m[2], anchor: m[3], joint: JIDX[jk] != null ? JIDX[jk] : jk,
      dx: +m[5], dy: +m[6], rx: +m[7], ry: +m[8], side: m[9] || null });
  }
  if (pts.length !== 10) throw new Error('期望 10 个点位，实际 ' + pts.length);

  // 从产品 GROUPS 解析每个动作的 required，不在脚本里维护副本
  const gm = src.match(/const GROUPS = \{([\s\S]*?)\n  \};/);
  if (!gm) throw new Error('未能解析 GROUPS');
  const am = src.match(/const A = \(MF\.Actions && MF\.Actions\.ACTION\) \|\| \{([\s\S]*?)\};/);
  const A_MAP = {};
  if (am) (am[1].match(/(\w+):\s*'([^']+)'/g) || []).forEach(pair => {
    const mm = pair.match(/(\w+):\s*'([^']+)'/);
    A_MAP[mm[1]] = mm[2];
  });
  const actionToRequired = {};
  const gre = /(\w+):\s*\{[^}]*?actions:\s*\[([^\]]*)\][^}]*?required:\s*\[([^\]]*)\]/g;
  let gm2;
  while ((gm2 = gre.exec(gm[1]))) {
    const req = (gm2[3].match(/'([^']+)'/g) || []).map(s => s.slice(1, -1));
    (gm2[2].match(/A\.(\w+)|'([^']+)'/g) || []).forEach(a => {
      const key = a.startsWith('A.') ? A_MAP[a.slice(2)] : a.replace(/'/g, '');
      if (key) actionToRequired[key] = req;
    });
  }
  ACTIONS.forEach(a => { if (!actionToRequired[a.action]) throw new Error('缺少动作分组: ' + a.action); });

  const payload = { stand, pts, W, H, torsoH: 0.133 };
  const info = JSON.parse(await c.ev(`(function(){
    var g=MF.GLBAvatar, rp=MF.RewardPoints, D=${JSON.stringify(payload)};
    ['result-card','mission-card','calibrate-card','daily-difficulty-modal'].forEach(function(id){
      var e=document.getElementById(id); if(e){e.classList.add('hidden'); e.style.display='none';}
    });
    MF.App.switchScreen('game');
    var lm = D.stand[0];
    var stEl = document.querySelector('#screen-game .stage') || document.querySelector('.stage');
    var w = stEl.clientWidth, h = stEl.clientHeight;
    var rect = stEl.getBoundingClientRect();
    g.reset(); g.resize(w, h);
    for (var i=0;i<20;i++) g.updateFromPose(lm);
    // ★ QA 铁律：setBodyScale(torsoH) 必须在 lockLayout(lm) 之前
    if (!MF.App.pose.detector) MF.App.pose.detector = {};
    MF.App.pose.detector.baseline = { torsoHeight: D.torsoH };
    rp.setBodyScale(D.torsoH);
    var locked = rp.lockLayout(lm);
    var game = MF.App.game, lv = MF.Levels.all[0];
    game.level = lv; game.state = 'idle';
    MF.Scenes.preloadLevel(lv);
    game._render();
    var rc = document.getElementById('reward-canvas');
    rc.classList.add('active'); rc.style.display='block';
    rc.width = w; rc.height = h;
    // 每格绘制：产品 beginPhase 选组 + 产品 _pointPos / _drawCompassArray
    window.__RENDER_ACTION = function(action, required, pts, lm, w, h){
      var rp = MF.RewardPoints;
      rp.beginPhase(action, 60, D.torsoH);
      var rc = document.getElementById('reward-canvas'), ctx = rc.getContext('2d');
      ctx.clearRect(0,0,w,h);
      var zlay = rp._layout;
      if (zlay && zlay.ankleMid) {
        var zc = zlay.zoneCenter || zlay.ankleMid;
        ctx.save();
        ctx.strokeStyle='rgba(34,211,238,0.85)'; ctx.fillStyle='rgba(34,211,238,0.06)';
        ctx.lineWidth=2; ctx.setLineDash([10,8]);
        ctx.beginPath(); ctx.ellipse(zc.x*w, zc.y*h, 0.12*w, 0.10*h, 0, 0, Math.PI*2);
        ctx.fill(); ctx.stroke(); ctx.restore();
      }
      var placed = [];
      required.forEach(function(id){
        var p = pts.filter(function(x){return x.id===id;})[0];
        if (!p) return;
        var pos = rp._pointPos(p, lm);
        if (!pos) return;
        var sc = pos.s || 1;
        placed.push({ id:p.id, x:pos.x*w, y:pos.y*h, rx:p.rx*w*sc, ry:p.ry*h*sc, s:sc });
      });
      placed.forEach(function(q, idx){
        var compact = placed.some(function(o, k){
          return k !== idx && Math.hypot(o.x-q.x, o.y-q.y) < q.rx + o.rx + 14;
        });
        rp._drawCompassArray(ctx, q.x, q.y, q.rx, q.ry, 0.7, { hot:false, compact:compact });
      });
      return JSON.stringify(placed.map(function(q){
        return { id:q.id, x:+q.x.toFixed(1), y:+q.y.toFixed(1),
          rx:+q.rx.toFixed(1), ry:+q.ry.toFixed(1), s:+q.s.toFixed(3) };
      }));
    };
    return JSON.stringify({torsoH:D.torsoH, locked:locked, scale:rp._scale,
      rect:{x:rect.left,y:rect.top,width:rect.width,height:rect.height}, w:w, h:h});
  })()`));

  const r = info.rect;
  const shots = [];
  for (const a of ACTIONS) {
    const req = actionToRequired[a.action];
    const placed = JSON.parse(await c.ev(`window.__RENDER_ACTION(${JSON.stringify(a.action)}, ${JSON.stringify(req)}, ${JSON.stringify(pts)}, ${JSON.stringify(payload.stand[0])}, ${info.w}, ${info.h})`));
    const shot = await c.send('Page.captureScreenshot', {
      format: 'png', clip: { x: r.x, y: r.y, width: r.width, height: r.height, scale: 1 },
    });
    shots.push({ action: a.action, name: a.name, required: req, placed,
      png: 'data:image/png;base64,' + shot.result.data });
  }

  const outUrl = await c.ev(`(async function(){
    var DATA = ${JSON.stringify({ shots: shots, torsoH: info.torsoH, scale: info.scale })};
    var IMGS = [];
    for (var i=0;i<DATA.shots.length;i++)
      IMGS.push(await createImageBitmap(await (await fetch(DATA.shots[i].png)).blob()));
    var TW = 300, TH = Math.round(IMGS[0].height * TW / IMGS[0].width);
    var PAD = 12, TITLE = 48, INFO = 44, HDR = 62, COLS = 4, ROWS = 2;
    var CW = PAD + COLS*(TW+PAD), CH = HDR + ROWS*(TITLE+TH+INFO+PAD);
    var cv = document.createElement('canvas'); cv.width = CW; cv.height = CH;
    var g = cv.getContext('2d');
    g.fillStyle = '#0b1220'; g.fillRect(0,0,CW,CH);
    g.fillStyle = '#f8fafc'; g.font = 'bold 22px system-ui';
    g.fillText('全部 8 个动作 · 奖励区域对照图', PAD, 32);
    g.fillStyle = '#94a3b8'; g.font = '12px system-ui';
    g.fillText('产品同源坐标与罗盘样式 · 标称体型 torsoH=' + DATA.torsoH + ' · 每格仅亮起该动作所需点位', PAD, 51);
    for (var k=0;k<IMGS.length;k++){
      var col = k%COLS, row = Math.floor(k/COLS);
      var x = PAD + col*(TW+PAD), y = HDR + row*(TITLE+TH+INFO+PAD);
      g.fillStyle = '#16233d'; g.fillRect(x, y, TW, TITLE);
      g.fillStyle = '#fbbf24'; g.font = 'bold 15px system-ui';
      g.fillText((k+1) + '. ' + DATA.shots[k].name + '  (' + DATA.shots[k].action + ')', x+8, y+20);
      g.fillStyle = '#94a3b8'; g.font = '11px monospace';
      g.fillText('点位: ' + DATA.shots[k].required.join(' + '), x+8, y+39);
      g.drawImage(IMGS[k], x, y+TITLE, TW, TH);
      g.fillStyle = '#0f172a'; g.fillRect(x, y+TITLE+TH, TW, INFO);
      g.fillStyle = '#cbd5e1'; g.font = '10px monospace';
      DATA.shots[k].placed.forEach(function(p, j){
        g.fillText(p.id + ' (' + p.x + ',' + p.y + ') ' + p.rx + '×' + p.ry + ' s=' + p.s,
          x+6, y+TITLE+TH+14+j*14);
      });
    }
    return cv.toDataURL('image/png');
  })()`);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, Buffer.from(outUrl.split(',')[1], 'base64'));
  console.log('[ok] 8 动作 / 10 点位奖励区对照图已生成:', OUT);
  console.log('[info] torsoH=' + info.torsoH + ' locked=' + info.locked + ' scale=' + info.scale);
  shots.forEach(s => console.log('  ' + s.action.padEnd(11) + ' → ' + s.placed.map(p => `${p.id}(${p.x},${p.y}) ${p.rx}x${p.ry}`).join(' | ')));
  boot.cleanup();
  process.exit(0);
})().catch(e => { console.error('FATAL', e.message || e); boot.cleanup(); process.exit(2); });
