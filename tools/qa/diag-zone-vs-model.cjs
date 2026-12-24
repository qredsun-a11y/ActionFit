/**
 * diag-zone-vs-model.cjs —— 纯数值诊断：奖励区几何基准 vs 3D 模型屏幕投影
 * 只读分析，不改产品代码；L3 headless（cdp-boot 自启临时 HTTP 服务，用完清理）。
 * 输出：真人骨架基准、模型关节投影、10 点位在 scale=1 / 1.62 下的中心与偏移。
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const fs = require('fs');
const path = require('path');

const W = 540, H = 1080;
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
    pts.push({ id: m[1], anchor: m[3], joint: JIDX[jk] != null ? JIDX[jk] : jk,
      dx: +m[5], dy: +m[6], rx: +m[7], ry: +m[8], side: m[9] || null });
  }

  const out = JSON.parse(await c.ev(`(function(){
    var g=MF.GLBAvatar, rp=MF.RewardPoints, D=${JSON.stringify({ stand, pts, W, H })};
    var lm = D.stand[0];
    g.reset(); g.resize(D.W, D.H);
    for (var i=0;i<20;i++) g.updateFromPose(lm);
    var P = function(v){ return v ? {x:+v.x.toFixed(4), y:+v.y.toFixed(4), px:+(v.x*D.W).toFixed(1), py:+(v.y*D.H).toFixed(1)} : null; };
    var mdl = {
      shoulderMid: P(g.landmarkScreen('shoulderMid')),
      hipMid: P(g.landmarkScreen('hipMid')),
      nose: P(g.landmarkScreen(0)),
      shoulderL: P(g.landmarkScreen(11)), shoulderR: P(g.landmarkScreen(12)),
      handL: P(g.landmarkScreen(15)), handR: P(g.landmarkScreen(16)),
      ankleL: P(g.landmarkScreen(27)), ankleR: P(g.landmarkScreen(28)),
      raisedL: P(g.raisedHandScreen('L')), raisedR: P(g.raisedHandScreen('R')),
    };
    var human = {
      torsoBase: P(rp._torsoBase(lm)), groundBase: P(rp._groundBase(lm)),
      shoulderMid: P(rp._joint('shoulderMid', lm)), hipMid: P(rp._joint('hipMid', lm)),
      nose: P(rp._joint(0, lm)),
      ankleL: P(rp._joint(27, lm)), ankleR: P(rp._joint(28, lm)),
      handL: P(rp._joint(15, lm)), handR: P(rp._joint(16, lm)),
    };
    var torsoH = +(Math.abs(human.hipMid.y - human.shoulderMid.y)).toFixed(4);
    function place(p, scale){
      if (p.anchor === 'model' && p.side) {
        var rh = g.raisedHandScreen(p.side), sp = Math.max(0.7, Math.min(1.4, rh.span/0.104));
        return {x:rh.x+p.dx*sp, y:rh.y+p.dy*sp, s:sp, rx:p.rx*sp, ry:p.ry*sp};
      }
      var base, sp;
      if (p.anchor === 'model') { base = mdl.shoulderMid; sp = 1; }
      else if (p.anchor === 'ground') { base = human.groundBase; sp = 1; }
      else { base = human.torsoBase; sp = scale; }
      return {x:base.x+p.dx*sp, y:base.y+p.dy*sp, s:sp,
        rx:p.rx*(p.anchor==='ground'||p.anchor==='model'?1:scale),
        ry:p.ry*(p.anchor==='ground'||p.anchor==='model'?1:scale)};
    }
    var byScale = {};
    [1, 1.62].forEach(function(sc){
      byScale['s'+sc] = D.pts.map(function(p){
        var q = place(p, sc);
        return {id:p.id, anchor:p.anchor,
          cx:+(q.x*D.W).toFixed(1), cy:+(q.y*D.H).toFixed(1),
          rx:+(q.rx*D.W).toFixed(1), ry:+(q.ry*D.H).toFixed(1), s:+q.s.toFixed(3),
          area:Math.round(Math.PI*q.rx*D.W*q.ry*D.H)};
      });
    });
    return JSON.stringify({torsoH:torsoH, model:mdl, human:human, byScale:byScale});
  })()`));

  console.log('torsoH =', out.torsoH, ' (标称 0.133 → scale=1；真机常见 0.216 → scale=1.62)');
  console.log('\n=== 基准对照（归一化 / 540×1080 像素）===');
  for (const k of Object.keys(out.human)) {
    const h = out.human[k], m = out.model[k];
    console.log(k.padEnd(13), 'human', h ? `${h.x}(${h.px},${h.py})` : '--',
      '| model', m ? `${m.x}(${m.px},${m.py})` : '--',
      '| 模型-真人 dx/dy px', (h && m) ? `${(m.px-h.px).toFixed(1)} / ${(m.py-h.py).toFixed(1)}` : '--');
  }
  console.log('raisedL', out.model.raisedL, 'raisedR', out.model.raisedR);
  for (const sk of Object.keys(out.byScale)) {
    console.log('\n=== ' + sk + ' 点位中心与半径（px）===');
    out.byScale[sk].forEach(p => console.log(
      p.id.padEnd(13), p.anchor.padEnd(7),
      `center(${p.cx},${p.cy}) rx=${p.rx} ry=${p.ry} area=${p.area} s=${p.s}`));
  }
  const fsOut = path.join(__dirname, 'screen-captures', 'diag-zone-vs-model.json');
  fs.mkdirSync(path.dirname(fsOut), { recursive: true });
  fs.writeFileSync(fsOut, JSON.stringify(out, null, 2));
  console.log('\n[ok]', fsOut);
  boot.cleanup();
  process.exit(0);
})().catch(e => { console.error('FATAL', e.message || e); boot.cleanup(); process.exit(2); });
