/**
 * probe-arm-kinematics.cjs —— 对比真人左/右臂上举时 3D 模型的手臂呈现
 * L3 headless：用昨天真机 fixture 喂 GLBAvatar.updateFromPose，读骨骼世界方向/高度/投影。
 * 用法：node tools/qa/probe-arm-kinematics.cjs
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const fs = require('fs');
const path = require('path');
const FIXDIR = path.join(__dirname, 'fixtures');
const sleep = boot.sleep;

(async () => {
  const base = await boot.ensure({ base: boot.DEFAULT_BASE, pageUrl: boot.DEFAULT_PAGE });
  const { send, ev } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 540, height: 1080, deviceScaleFactor: 1, mobile: true });
  await send('Page.navigate', { url: boot.DEFAULT_PAGE });
  await sleep(3500);
  await ev("(function(){ MF.App.showGame(MF.Levels.all[0].id); MF.App._initAvatar3D(); })()");
  for (let i = 0; i < 25; i++) {
    if (await ev("(function(){var g=MF.GLBAvatar;return !!(g&&g.isReady&&g.isReady()&&g._visible)})()") === true) break;
    await sleep(400);
  }

  // 可选 A/B 参数覆盖（不影响产品代码），格式：LM_SMOOTH,DIR_DEADZONE_DEG,BONE_SMOOTH
  if (process.env.TUNE) {
    const [lm, dd, bs] = process.env.TUNE.split(',').map(Number);
    await ev(`(function(){var g=MF.GLBAvatar;
      g.LM_SMOOTH=${lm}; g.DIR_DEADZONE_DEG=${dd}; g.BONE_SMOOTH=${bs};
      return true;})()`);
  }

  for (const act of ['leftraise', 'rightraise', 'bothraise']) {
    const j = JSON.parse(fs.readFileSync(path.join(FIXDIR, `points-${act}-2026-12-21.json`), 'utf8'));
    const t0 = j.frames[0].t;
    const af = j.frames.filter(f => f.t >= t0 + j.gold.actionFromMs && f.t <= t0 + j.gold.actionToMs);
    const sf = j.frames.filter(f => f.still).slice(0, 30);
    const toLm = f => f.p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] }));
    const payload = { stand: sf.map(toLm), action: af.map(toLm) };
    const r = JSON.parse(await ev(`(function(){
      var g=MF.GLBAvatar, D=${JSON.stringify(payload)};
      function feed(lm,n){ for(var i=0;i<n;i++) g.updateFromPose(lm); }
      function pos(name){ var b=g._bones[name]; if(!b)return null; var v=b.getWorldPosition(new THREE.Vector3()); return {x:v.x,y:v.y,z:v.z}; }
      function proj(i){ var s=g.landmarkScreen(i); return s?{x:s.x,y:s.y}:null; }
      function snap(){
        var ls=pos('mixamorigLeftArm'), rs=pos('mixamorigRightArm');
        var le=pos('mixamorigLeftForeArm'), re=pos('mixamorigRightForeArm');
        var lh=pos('mixamorigLeftHand'), rh=pos('mixamorigRightHand');
        var sh={x:(ls.x+rs.x)/2,y:(ls.y+rs.y)/2,z:(ls.z+rs.z)/2};
        // 上臂仰角：世界 Y 分量 / 肩→肘长度；前臂仰角：肘→腕
        function elev(a,b){ var dx=b.x-a.x,dy=b.y-a.y,dz=b.z-a.z,len=Math.sqrt(dx*dx+dy*dy+dz*dz)||1; return Math.asin(dy/len)*180/Math.PI; }
        return {
          L_up:elev(ls,le), L_fore:elev(le,lh), R_up:elev(rs,re), R_fore:elev(re,rh),
          L_handY:lh.y-sh.y, R_handY:rh.y-sh.y,
          scr15:proj(15), scr16:proj(16), base:g._modelTorsoBase?null:null
        };
      }
      g.reset();
      for(var k=0;k<3;k++) D.stand.forEach(function(s){ feed(s,1); });
      var st=snap();
      var aList=[];
      D.action.forEach(function(lm){ feed(lm,2); aList.push(snap()); });
      function stat(arr,key){ var v=arr.map(function(o){return o[key];}).sort(function(a,b){return a-b;});
        return {min:+v[0].toFixed(1),p25:+v[Math.floor(v.length*.25)].toFixed(1),med:+v[Math.floor(v.length*.5)].toFixed(1),p75:+v[Math.floor(v.length*.75)].toFixed(1),max:+v[v.length-1].toFixed(1)}; }
      function jitter(arr,key){ var s=0,m=0,n=0;
        for(var i=1;i<arr.length;i++){ var d=Math.abs(arr[i][key]-arr[i-1][key]); if(isFinite(d)){s+=d;m=Math.max(m,d);n++;} }
        return {avg:+(s/(n||1)).toFixed(2),max:+m.toFixed(2)}; }
      var keys=['L_up','L_fore','R_up','R_fore','L_handY','R_handY'];
      var out={stand:{},action:{},jitter:{},scr15_minY:1,scr16_minY:1};
      keys.forEach(function(k){ out.stand[k]=stat([st],k); out.action[k]=stat(aList,k); out.jitter[k]=jitter(aList,k); });
      aList.forEach(function(o){ if(o.scr15&&o.scr15.y<out.scr15_minY)out.scr15_minY=+o.scr15.y.toFixed(4);
        if(o.scr16&&o.scr16.y<out.scr16_minY)out.scr16_minY=+o.scr16.y.toFixed(4); });
      return JSON.stringify(out);
    })()`));
    console.log('=== ' + act + ' ===');
    console.log(' STAND  ', JSON.stringify(r.stand));
    console.log(' ACTION ', JSON.stringify(r.action));
    console.log(' JITTER ', JSON.stringify(r.jitter));
    console.log(' projMinY 15(真人左腕→模型右臂)=' + r.scr15_minY + '  16(真人右腕→模型左臂)=' + r.scr16_minY);
  }
  boot.cleanup();
})().catch(e => { console.error('FATAL', e); boot.cleanup(); process.exit(1); });
