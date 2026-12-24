/**
 * diag-arm-raise-aspect.cjs —— 不同舞台宽高比下「纯上举」模型手腕落点漂移（L3 headless，零真人）
 * 用法：node tools/qa/diag-arm-raise-aspect.cjs
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const fs = require('fs');
const path = require('path');

const PAGE_URL = process.env.PAGE_URL || boot.DEFAULT_PAGE;
const sleep = boot.sleep;
const FIXDIR = path.join(__dirname, 'fixtures');

(async () => {
  const base = await boot.ensure({ base: boot.DEFAULT_BASE, pageUrl: PAGE_URL });
  const { send, ev, errors } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 540, height: 1080, deviceScaleFactor: 1, mobile: true });
  await send('Page.navigate', { url: PAGE_URL });
  await sleep(3500);
  await ev("(function(){ MF.App.showGame(MF.Levels.all[0].id); MF.App._initAvatar3D(); })()");
  for (let i = 0; i < 30; i++) {
    if (await ev("(function(){var g=MF.GLBAvatar;return !!(g&&g.isReady&&g.isReady()&&g._visible)})()") === true) break;
    await sleep(400);
  }

  const j = JSON.parse(fs.readFileSync(path.join(FIXDIR, 'points-leftraise-2026-12-21.json'), 'utf8'));
  const stand = j.frames.filter(f => f.still).slice(0, 20).map(f =>
    f.p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] })));
  const sizes = [[540, 1080], [412, 915], [360, 800], [360, 640], [390, 844], [720, 1280], [480, 960], [320, 720]];
  const payload = { stand, sizes };
  const result = JSON.parse(await ev(`(function(){
    var g=MF.GLBAvatar, D=${JSON.stringify(payload)};
    function feed(lm,n){ for(var i=0;i<n;i++) g.updateFromPose(lm); }
    function pureRaise(side, elev){
      var isL=side==='L', si=isL?11:12, ei=isL?13:14, wi=isL?15:16;
      var ref=D.stand[0], sh=ref[si];
      var u=Math.hypot(ref[ei].x-sh.x,ref[ei].y-sh.y), f=Math.hypot(ref[wi].x-ref[ei].x,ref[wi].y-ref[ei].y);
      var a=elev*Math.PI/180, sgn=isL?-1:1;
      var q=ref.map(function(p){return {x:p.x,y:p.y,z:p.z,visibility:p.visibility};});
      q[ei]={x:sh.x+sgn*Math.cos(a)*u, y:sh.y-Math.sin(a)*u, z:sh.z, visibility:1};
      q[wi]={x:sh.x+sgn*Math.cos(a)*(u+f), y:sh.y-Math.sin(a)*(u+f), z:sh.z, visibility:1};
      return q;
    }
    var out=[];
    D.sizes.forEach(function(sz){
      g.reset();
      g.resize(sz[0],sz[1]);
      D.stand.forEach(function(s){ feed(s,1); });
      var lmStand=D.stand[0], lmRaiseL=pureRaise('L',75), lmRaiseR=pureRaise('R',75);
      for(var k=0;k<20;k++) feed(lmRaiseL,1);
      var base=g.landmarkScreen('shoulderMid'), hip=g.landmarkScreen('hipMid');
      base={x:(base.x+hip.x)/2, y:(base.y+hip.y)/2};
      var lw=g.landmarkScreen(15), rw=g.landmarkScreen(16);
      out.push({w:sz[0],h:sz[1],aspect:+(sz[0]/sz[1]).toFixed(3),base:base,
        L:{dx:lw.x-base.x,dy:lw.y-base.y}, R:{dx:rw.x-base.x,dy:rw.y-base.y},
        torsoH:hip.y-base.y});
    });
    return JSON.stringify(out);
  })()`));
  console.log('舞台尺寸       aspect  模型躯干中心        左举腕 dx,dy      右举腕 dx,dy     (相对躯干中心)');
  for (const r of result) {
    console.log(`${(r.w+'x'+r.h).padEnd(13)} ${String(r.aspect).padEnd(7)} (${r.base.x.toFixed(3)},${r.base.y.toFixed(3)})`.padEnd(42),
      `(${r.L.dx.toFixed(3)},${r.L.dy.toFixed(3)})`.padEnd(17), `(${r.R.dx.toFixed(3)},${r.R.dy.toFixed(3)})`);
  }
  const dys = result.map(r => r.L.dy);
  console.log('\n左举腕 dy 范围', Math.min(...dys).toFixed(3), '~', Math.max(...dys).toFixed(3),
    '比值', (Math.max(...dys)/Math.min(...dys)).toFixed(2));
  if (errors.length) console.log('页面异常:', errors);
  boot.cleanup();
})().catch(e => { console.error(e); boot.cleanup(); process.exit(1); });
