/**
 * diag-raise-anchor.cjs —— 评估「按模型臂长推算纯上举落点」的锚点方案（L3 headless，零真人）
 * 用法：node tools/qa/diag-raise-anchor.cjs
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
  const sizes = [[540, 1080], [412, 915], [360, 800], [360, 640], [390, 844], [720, 1280], [320, 720]];
  const result = JSON.parse(await ev(`(function(){
    var g=MF.GLBAvatar, D=${JSON.stringify({ stand, sizes })};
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
    function proj(v){ var p=v.project(g._camera); return {x:(p.x+1)/2,y:(1-p.y)/2}; }
    function raisedHand(side){
      var isL=side==='L';
      var arm=g._bones[isL?'mixamorigRightArm':'mixamorigLeftArm'];
      var fore=g._bones[isL?'mixamorigRightForeArm':'mixamorigLeftForeArm'];
      var hand=g._bones[isL?'mixamorigRightHand':'mixamorigLeftHand'];
      g._model.updateMatrixWorld(true);
      var s=arm.getWorldPosition(new THREE.Vector3()), e=fore.getWorldPosition(new THREE.Vector3()), w=hand.getWorldPosition(new THREE.Vector3());
      var len=s.distanceTo(e)+e.distanceTo(w);
      var dir=new THREE.Vector3(isL?-0.20:0.20,0.98,0).normalize();
      var target=s.clone().addScaledVector(dir,len*0.92);
      return { screen:proj(target.clone()), s0:proj(s.clone()), s1:proj(s.clone().addScaledVector(dir,len*0.92)), len:len };
    }
    var out=[];
    D.sizes.forEach(function(sz){
      g.reset(); g.resize(sz[0],sz[1]);
      D.stand.forEach(function(s){ feed(s,1); });
      var base=g.landmarkScreen('shoulderMid'), hip=g.landmarkScreen('hipMid');
      base={x:(base.x+hip.x)/2, y:(base.y+hip.y)/2};
      var rL=raisedHand('L'), rR=raisedHand('R');
      for(var k=0;k<20;k++) feed(pureRaise('L',75),1);
      var wL=g.landmarkScreen(15);
      for(var k=0;k<25;k++) feed(pureRaise('R',75),1);
      var wR=g.landmarkScreen(16);
      out.push({w:sz[0],h:sz[1],aspect:+(sz[0]/sz[1]).toFixed(3),base:base,
        targetL:rL.screen, targetR:rR.screen, wL:wL, wR:wR,
        spanL:Math.hypot(rL.s1.x-rL.s0.x,rL.s1.y-rL.s0.y), lenL:rL.len});
    });
    return JSON.stringify(out);
  })()`));
  console.log('舞台        aspect  当前点L/R(相对base)      推导纯上举点L/R(相对base)     实测纯上举腕L/R(相对base)   臂长投影spanL');
  for (const r of result) {
    const fmt = (x, y, b) => `(${((x - b.x)).toFixed(3)},${((y - b.y)).toFixed(3)})`;
    console.log(`${(r.w+'x'+r.h).padEnd(11)} ${String(r.aspect).padEnd(7)}`,
      fmt(r.base.x - 0.150, r.base.y - 0.140, r.base).padEnd(10), fmt(r.base.x + 0.140, r.base.y - 0.175, r.base).padEnd(10),
      fmt(r.targetL.x, r.targetL.y, r.base).padEnd(10), fmt(r.targetR.x, r.targetR.y, r.base).padEnd(10),
      fmt(r.wL.x, r.wL.y, r.base).padEnd(10), fmt(r.wR.x, r.wR.y, r.base).padEnd(10),
      r.spanL.toFixed(3));
  }
  if (errors.length) console.log('页面异常:', errors);
  boot.cleanup();
})().catch(e => { console.error(e); boot.cleanup(); process.exit(1); });
