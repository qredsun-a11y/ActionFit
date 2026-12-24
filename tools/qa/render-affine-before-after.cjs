/**
 * render-affine-before-after.cjs —— 方案 B 仿射映射前后视觉对照图（L3 headless，零真人）
 * 同帧 3D 模型 + 全部 10 个奖励区，左=旧真人系，右=方案 B 映射后。
 * 输出：tools/qa/screen-captures/affine-before-after.png
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const fs = require('fs');
const path = require('path');
const W = 540, H = 1080;
const OUT = path.join(__dirname, 'screen-captures', 'affine-before-after.png');
const sleep = boot.sleep;

(async () => {
  const base = await boot.ensure({ base: boot.DEFAULT_BASE, pageUrl: boot.DEFAULT_PAGE });
  const c = await boot.connect(base, { urlMatch: /8765|8443/ });
  await c.send('Runtime.enable'); await c.send('Page.enable');
  await c.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: true });
  await c.send('Page.navigate', { url: boot.DEFAULT_PAGE });
  await sleep(3500);
  await c.ev(`(function(){ MF.App.showGame(MF.Levels.all[0].id); MF.App._initAvatar3D(); })()`);
  let ready = false;
  for (let i = 0; i < 35; i++) {
    ready = await c.ev(`(function(){var g=MF.GLBAvatar;return !!(g&&g.isReady&&g.isReady()&&g._visible)})()`) === true;
    if (ready) break;
    await sleep(400);
  }
  if (!ready) throw new Error('3D 模型未就绪');

  const j = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'points-walk-2026-12-21.json'), 'utf8'));
  const stand = j.frames.filter(f => f.still).slice(0, 20).map(f =>
    f.p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] })))[0];
  const src = fs.readFileSync(path.join(__dirname, '../../js/reward-points.js'), 'utf8');
  const pts = [];
  const re = /\{\s*id:\s*'(\w+)'\s*,\s*group:\s*'(\w+)'\s*,\s*anchor:\s*'(\w+)'\s*,\s*joint:\s*(?:J\.)?(\w+|'[^']+')\s*,\s*dx:\s*([+-]?[\d.]+)\s*,\s*dy:\s*([+-]?[\d.]+)\s*,\s*rx:\s*([\d.]+)\s*,\s*ry:\s*([\d.]+)(?:[^}]*?\bside:\s*'([LR])')?/g;
  const JIDX = { NOSE: 0, LS: 11, RS: 12, LE: 13, RE: 14, LW: 15, RW: 16,
    LH: 23, RH: 24, LK: 25, RK: 26, LA: 27, RA: 28 };
  let m;
  while ((m = re.exec(src))) {
    const jk = m[4].replace(/'/g, '');
    pts.push({ id: m[1], anchor: m[3], joint: JIDX[jk] != null ? JIDX[jk] : jk,
      dx: +m[5], dy: +m[6], rx: +m[7], ry: +m[8], side: m[9] || null });
  }

  const info = JSON.parse(await c.ev(`(function(){
    var g=MF.GLBAvatar, rp=MF.RewardPoints, D=${JSON.stringify({ stand, pts, W, H })};
    ['result-card','mission-card','calibrate-card','daily-difficulty-modal'].forEach(function(id){
      var e=document.getElementById(id); if(e){e.classList.add('hidden'); e.style.display='none';}
    });
    MF.App.switchScreen('game');
    var stEl = document.querySelector('#screen-game .stage') || document.querySelector('.stage');
    var w = stEl.clientWidth, h = stEl.clientHeight, rect = stEl.getBoundingClientRect();
    g.reset(); g.resize(w, h);
    for (var i=0;i<25;i++) g.updateFromPose(D.stand);
    var sh = {x:(D.stand[11].x+D.stand[12].x)/2, y:(D.stand[11].y+D.stand[12].y)/2};
    var hp = {x:(D.stand[23].x+D.stand[24].x)/2, y:(D.stand[23].y+D.stand[24].y)/2};
    var torsoH = Math.abs(hp.y - sh.y);
    if (!MF.App.pose.detector) MF.App.pose.detector = {};
    MF.App.pose.detector.baseline = { torsoHeight: torsoH };
    rp.setBodyScale(torsoH);
    rp.lockLayout(D.stand);
    rp._ensureAffine();
    var lv = MF.Levels.all[0], game = MF.App.game;
    game.level = lv; game.state = 'idle';
    MF.Scenes.preloadLevel(lv);
    game._render();
    var T = rp._layout.affine;
    window.__DRAW_BA = function(useAffine){
      var rc = document.getElementById('reward-canvas');
      rc.classList.add('active'); rc.style.display='block';
      rc.width = w; rc.height = h;
      var ctx = rc.getContext('2d'); ctx.clearRect(0,0,w,h);
      var lay = rp._layout;
      var placed = D.pts.map(function(p){
        var pos, rx, ry;
        if (useAffine) {
          pos = rp._pointPos(p, D.stand);
          var sc2 = pos.s || 1;
          var ax = p.anchor==='model'?1:T.ax, ay = p.anchor==='model'?1:T.ay;
          rx = p.rx*w*sc2*ax; ry = p.ry*h*sc2*ay;
        } else {
          var bx = p.anchor==='model' ? (rp._modelTorsoBase()||lay.torsoBase)
                 : p.anchor==='ground' ? lay.groundBase : lay.torsoBase;
          var sp = p.anchor==='model' ? 1 : rp._pointScale(p, bx, lay.scale);
          if (p.anchor==='model' && p.side) {
            var rh = MF.GLBAvatar.raisedHandScreen(p.side);
            pos = {x:rh.x+p.dx*(rh.span/0.104), y:rh.y+p.dy*(rh.span/0.104), s:rh.span/0.104};
            sp = pos.s;
          } else pos = {x:bx.x+p.dx*sp, y:bx.y+p.dy*sp, s:sp};
          rx = p.rx*w*sp; ry = p.ry*h*sp;
        }
        return {id:p.id, x:pos.x*w, y:pos.y*h, rx:rx, ry:ry};
      });
      placed.forEach(function(q, idx){
        var compact = placed.some(function(o, k){
          return k !== idx && Math.hypot(o.x-q.x, o.y-q.y) < q.rx + o.rx + 14;
        });
        rp._drawCompassArray(ctx, q.x, q.y, q.rx, q.ry, 0.7, {hot:false, compact:compact});
      });
      return JSON.stringify(placed);
    };
    return JSON.stringify({rect:{x:rect.left,y:rect.top,width:rect.width,height:rect.height}, T:T});
  })()`));

  const shots = [];
  for (const aff of [false, true]) {
    await c.ev(`window.__DRAW_BA(${aff})`);
    const shot = await c.send('Page.captureScreenshot', {
      format: 'png', clip: { x: info.rect.x, y: info.rect.y, width: info.rect.width, height: info.rect.height, scale: 1 },
    });
    shots.push('data:image/png;base64,' + shot.result.data);
  }
  const outUrl = await c.ev(`(async function(){
    var A = ${JSON.stringify({ shots, T: info.T })};
    var IMGS = [];
    for (var i=0;i<A.shots.length;i++)
      IMGS.push(await createImageBitmap(await (await fetch(A.shots[i])).blob()));
    var TW = 360, TH = Math.round(IMGS[0].height * TW / IMGS[0].width);
    var PAD = 14, HDR = 56;
    var cv = document.createElement('canvas'); cv.width = PAD*3 + TW*2; cv.height = HDR + TH + PAD;
    var g = cv.getContext('2d');
    g.fillStyle = '#0b1220'; g.fillRect(0,0,cv.width,cv.height);
    g.fillStyle = '#f8fafc'; g.font = 'bold 20px system-ui';
    g.fillText('方案 B：校准期「真人骨架 → 3D 模型」仿射映射', PAD, 28);
    g.fillStyle = '#94a3b8'; g.font = '12px monospace';
    g.fillText('ax=' + A.T.ax.toFixed(3) + ' ay=' + A.T.ay.toFixed(3) + ' tx=' + A.T.tx.toFixed(3) + ' ty=' + A.T.ty.toFixed(3) + '   ·   判定严格等价（归一距不变）', PAD, 47);
    g.drawImage(IMGS[0], PAD, HDR, TW, TH);
    g.drawImage(IMGS[1], PAD*2+TW, HDR, TW, TH);
    g.fillStyle = '#f87171'; g.font = 'bold 15px system-ui';
    g.fillText('左：映射前（旧真人系）', PAD+8, HDR+22);
    g.fillStyle = '#4ade80';
    g.fillText('右：映射后（方案 B）', PAD*2+TW+8, HDR+22);
    return cv.toDataURL('image/png');
  })()`);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, Buffer.from(outUrl.split(',')[1], 'base64'));
  console.log('[ok]', OUT);
  boot.cleanup();
  process.exit(0);
})().catch(e => { console.error('FATAL', e.message || e); boot.cleanup(); process.exit(2); });
