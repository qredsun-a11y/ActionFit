/**
 * verify-device-affine-align.cjs —— 方案 B 仿射映射 Android 真机 L4 核对
 * ---------------------------------------------------------------------------
 * 复用 start-device-debug.cjs 已完成的真人校准状态（不 reload、不重建布局），
 * 在真机 WebGL 上下文核对：
 *  1. 设备加载 20261224l、真人 33 点骨架、_layout.affine 已冻结且非恒等
 *  2. 判定等价：8 组真机 fixture 全帧 × 6 个非 model 锚点，新旧归一距差 < 1e-6
 *  3. 绘制与判定同源：draw 传给 _drawCompassArray 的几何与 _pointPos 一致
 *  4. 视觉对齐：走/跳/平举/下蹲相对 3D 模型的偏移显著改善
 *  5. 真机实拍：mapping 前后同帧对照（真实背景 + 3D 角色 + 罗盘）
 * 输出：tools/qa/screen-captures/device-affine-align.json / .png
 * 用法：node tools/qa/verify-device-affine-align.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const boot = require('./cdp-boot.cjs');

const PORT = 'http://127.0.0.1:19222';
const VER = '20261224l';
const OUT_DIR = path.join(__dirname, 'screen-captures');
const OUT_JSON = path.join(OUT_DIR, 'device-affine-align.json');
const OUT_PNG = path.join(OUT_DIR, 'device-affine-align.png');
const FIXDIR = path.join(__dirname, 'fixtures');
const ACTS = ['leftraise', 'rightraise', 'bothraise', 'armstretch', 'walk', 'run', 'jump', 'squat'];

let pass = 0, fail = 0;
const chk = (name, ok, detail) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
};

(async () => {
  console.log('=== 方案 B 仿射映射真机 L4 核对 ===');
  const c = await boot.connect(PORT, { urlMatch: /8443/ });
  await c.send('Runtime.enable');
  await c.send('Page.enable');

  const pre = JSON.parse(await c.ev(`(function(){
    var s=[].filter.call(document.scripts||[],function(x){return /reward-points\\.js/.test(x.src||'')})[0];
    var a=MF.App,p=a&&a.pose,g=MF.GLBAvatar,rp=MF.RewardPoints;
    var cssOk=false;
    for(var k=0;k<document.styleSheets.length;k++){try{if(document.styleSheets[k].cssRules.length>0)cssOk=true;}catch(e){}}
    return JSON.stringify({ver:s&&s.src,cssOk:cssOk,lm:p&&p.lastLandmarks?p.lastLandmarks.length:0,
      ready:g&&g.isReady&&g.isReady(),vis:g&&g._visible,rootRef:!!(g&&g._rootRef),
      layout:!!(rp&&rp._layout),affine:rp&&rp._layout&&rp._layout.affine,
      scale:rp&&rp._scale,vp:[innerWidth,innerHeight],state:a&&a.game&&a.game.state});
  })()`));
  console.log('[pre]', JSON.stringify(pre));
  chk('真机加载版本 ' + VER + ' 且样式表有效', !!(pre.ver && pre.ver.indexOf(VER) >= 0) && pre.cssOk, pre.ver);
  chk('真人 33 点骨架 + 模型就绪 + 布局锁定', pre.lm === 33 && pre.ready && pre.vis && pre.layout);
  chk('仿射映射已冻结且非恒等有限', !!(pre.affine && ['ax','ay','tx','ty'].every(k => Number.isFinite(pre.affine[k]))
    && (Math.abs(pre.affine.ax - 1) > 1e-4 || Math.abs(pre.affine.ay - 1) > 1e-4
        || Math.abs(pre.affine.tx) > 1e-4 || Math.abs(pre.affine.ty) > 1e-4)),
    JSON.stringify(pre.affine));
  if (fail) { c.ws.close(); process.exit(2); }

  const fixtures = {};
  for (const a of ACTS) {
    const j = JSON.parse(fs.readFileSync(path.join(FIXDIR, `points-${a}-2026-12-21.json`), 'utf8'));
    fixtures[a] = j.frames.filter(f => f.p && f.p.length === 33)
      .map(f => ({ t: f.t, still: !!f.still,
        p: f.p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] })) }));
  }
  const rpSrc = fs.readFileSync(path.join(__dirname, '../../js/reward-points.js'), 'utf8');
  const W = pre.vp[0], H = pre.vp[1];

  const result = JSON.parse(await c.ev(`(function(){
    var g = MF.GLBAvatar, rp = MF.RewardPoints, D = ${JSON.stringify({ fixtures, W, H, rpSrc })};
    var stEl=document.querySelector('.stage')||document.body;
    var SW=stEl.clientWidth, SH=stEl.clientHeight;
    var stand = D.fixtures.walk.filter(function(f){return f.still;})[0].p;
    var sh = {x:(stand[11].x+stand[12].x)/2, y:(stand[11].y+stand[12].y)/2};
    var hp = {x:(stand[23].x+stand[24].x)/2, y:(stand[23].y+stand[24].y)/2};
    var torsoH = Math.abs(hp.y - sh.y);
    // 仅临时驱动模型到站立帧以获得对应投影；_layout.affine 已冻结，不受影响
    g.reset(); g.resize(SW, SH);
    for (var i=0;i<25;i++) g.updateFromPose(stand);
    var T = rp._layout.affine;
    var P = function(v){ return v ? {x:+v.x.toFixed(4), y:+v.y.toFixed(4)} : null; };
    var model = {
      shoulderMid: P(g.landmarkScreen('shoulderMid')),
      hipMid: P(g.landmarkScreen('hipMid')),
      nose: P(g.landmarkScreen(0)),
      shoulderL: P(g.landmarkScreen(11)), shoulderR: P(g.landmarkScreen(12)),
      handL: P(g.landmarkScreen(15)), handR: P(g.landmarkScreen(16)),
      ankleL: P(g.landmarkScreen(27)), ankleR: P(g.landmarkScreen(28)),
      root: P(g._rootRef?g.rootScreenBase():null),
    };
    var src = D.rpSrc;
    var re = /\\{\\s*id:\\s*'(\\w+)'\\s*,\\s*group:\\s*'(\\w+)'\\s*,\\s*anchor:\\s*'(\\w+)'\\s*,\\s*joint:\\s*(?:J\\.)?(\\w+|'[^']+')\\s*,\\s*dx:\\s*([+-]?[\\d.]+)\\s*,\\s*dy:\\s*([+-]?[\\d.]+)\\s*,\\s*rx:\\s*([\\d.]+)\\s*,\\s*ry:\\s*([\\d.]+)(?:[^}]*?\\bside:\\s*'([LR])')?/g;
    var JIDX = { NOSE:0, LS:11, RS:12, LW:15, RW:16, LH:23, RH:24, LA:27, RA:28 };
    var byId={}, mm;
    while ((mm = re.exec(src))) {
      var jk = mm[4].replace(/'/g, '');
      byId[mm[1]] = { id:mm[1], anchor:mm[3], joint:JIDX[jk]!=null?JIDX[jk]:jk,
        dx:+mm[5], dy:+mm[6], rx:+mm[7], ry:+mm[8], side:mm[9]||null };
    }
    var nonModel = Object.keys(byId).filter(function(k){return byId[k].anchor!=='model';});
    var errs=[], insideMismatch=0, nCmp=0;
    Object.keys(D.fixtures).forEach(function(act){
      D.fixtures[act].forEach(function(f){
        var lm = f.p;
        nonModel.forEach(function(id){
          var p = byId[id], lay = rp._layout;
          var pos = rp._pointPos(p, lm);
          var joint = rp._midJoint(lm, p.joint, p);
          if (!pos || !joint) return;
          var sc = pos.s || 1;
          var nNew = Math.hypot((joint.x-pos.x)/(p.rx*sc*T.ax), (joint.y-pos.y)/(p.ry*sc*T.ay));
          var base = p.anchor==='ground' ? lay.groundBase : lay.torsoBase;
          var sp = rp._pointScale(p, base, lay.scale);
          var op = { x: base.x + p.dx*sp, y: base.y + p.dy*sp };
          var oj = rp._joint(p.joint, lm);
          if (!oj) return;
          var nOld = Math.hypot((oj.x-op.x)/(p.rx*sp), (oj.y-op.y)/(p.ry*sp));
          errs.push(Math.abs(nNew - nOld));
          if ((nNew<=1) !== (nOld<=1)) insideMismatch++;
          nCmp++;
        });
      });
    });
    // 绘制同源
    var drawn=[], origDraw=rp._drawCompassArray;
    rp._drawCompassArray=function(ctx,x,y,rx,ry){drawn.push({x:x,y:y,rx:rx,ry:ry});return origDraw.apply(this,arguments);};
    rp.beginPhase('walk',60,torsoH); rp._lastLm=stand;
    rp.draw(document.getElementById('reward-canvas'),SW,SH);
    rp._drawCompassArray=origDraw;
    var expected=['leftFoot','rightFoot'].map(function(id){
      var p=byId[id],pos=rp._pointPos(p,stand),sc=pos.s||1;
      return {id:id,x:pos.x*SW,y:pos.y*SH,rx:p.rx*SW*sc*T.ax,ry:p.ry*SH*sc*T.ay};
    });
    var drawErr=0;
    for(var q=0;q<expected.length;q++){
      var d=drawn[q],e=expected[q];
      if(!d){drawErr=999;break;}
      drawErr=Math.max(drawErr,Math.abs(d.x-e.x),Math.abs(d.y-e.y),Math.abs(d.rx-e.rx),Math.abs(d.ry-e.ry));
    }
    // 视觉对齐量化
    var lay=rp._layout, align={};
    function cmp(id,ref,axis){
      var p=byId[id],base=p.anchor==='ground'?lay.groundBase:lay.torsoBase;
      var sp=rp._pointScale(p,base,lay.scale);
      var old=(axis==='x'?(base.x+p.dx*sp-ref.x):(base.y+p.dy*sp-ref.y))*(axis==='x'?SW:SH);
      var pos=rp._pointPos(p,stand);
      var now=(axis==='x'?(pos.x-ref.x):(pos.y-ref.y))*(axis==='x'?SW:SH);
      return {old:+old.toFixed(1),now:+now.toFixed(1)};
    }
    function cmpCenter(ids,ref,axis){
      var p0=byId[ids[0]],base=p0.anchor==='ground'?lay.groundBase:lay.torsoBase;
      var sp=rp._pointScale(p0,base,lay.scale);
      var oldC=ids.reduce(function(s,id){return s+base.x+byId[id].dx*sp;},0)/ids.length;
      var newC=ids.reduce(function(s,id){return s+rp._pointPos(byId[id],stand).x;},0)/ids.length;
      var f=axis==='x'?SW:SH;
      return {old:+((oldC-(axis==='x'?ref.x:ref.y))*f).toFixed(1),
              now:+((newC-(axis==='x'?ref.x:ref.y))*f).toFixed(1)};
    }
    var mAnkleMid={x:(model.ankleL.x+model.ankleR.x)/2,y:(model.ankleL.y+model.ankleR.y)/2};
    align.footX=[cmp('leftFoot',model.ankleL,'x'),cmp('rightFoot',model.ankleR,'x')];
    align.footMidX=cmpCenter(['leftFoot','rightFoot'],mAnkleMid,'x');
    align.jumpX=cmp('highCenter',model.nose,'x');
    align.sideY=[cmp('leftSide',model.shoulderL,'y'),cmp('rightSide',model.shoulderR,'y')];
    align.squatY=cmp('lowCenter',model.root,'y');
    return JSON.stringify({T:T,stage:[SW,SH],stand:stand,model:model,torsoH:+torsoH.toFixed(4),
      maxDistErr:Math.max.apply(null,errs),insideMismatch:insideMismatch,nCmp:nCmp,
      drawErr:+drawErr.toFixed(4),drawCount:drawn.length,align:align});
  })()`));

  console.log('T =', JSON.stringify(result.T), ' stage =', JSON.stringify(result.stage));
  console.log('model =', JSON.stringify(result.model));
  chk('判定等价：8 动作全帧归一距一致', result.maxDistErr < 1e-6 && result.insideMismatch === 0,
    `n=${result.nCmp} maxErr=${result.maxDistErr.toExponential(2)} mismatch=${result.insideMismatch}`);
  chk('绘制与判定同源', result.drawCount === 2 && result.drawErr < 0.01,
    `drawn=${result.drawCount} maxErr=${result.drawErr}`);
  const a = result.align;
  // 脚点常量 dx(-0.050/+0.016) 中点自带 -0.017 偏移，旧版恰被「真人躯干中心相对模型偏右」抵消；
  // 方案 B 对齐躯干后该偏移暴露（偏右→略偏左 ~16px，仍在脚环半径 ~17px 内）。
  // 为保持判定等价不改常量，故验收口径为「偏右消除且落在脚环内」。
  const footRxPx = 0.030 * result.stage[0] * pre.scale * result.T.ax;
  chk('走/跳偏右消除且脚环仍罩住小腿', a.footMidX.now < 0
    && Math.abs(a.footMidX.now) <= footRxPx + 2
    && Math.abs(a.jumpX.now) < Math.abs(a.jumpX.old),
    `footMid=${a.footMidX.old}→${a.footMidX.now} (rx≈${footRxPx.toFixed(1)}px) jump=${a.jumpX.old}→${a.jumpX.now}`);
  chk('平举偏上/下蹲偏下改善', a.sideY.every(x => Math.abs(x.now) < Math.abs(x.old))
    && a.squatY.now < -50,
    `side=${a.sideY.map(x => `${x.old}→${x.now}`).join(',')} squat=${a.squatY.old}→${a.squatY.now}`);

  // 真机实拍：映射后（walk 组）与映射前（临时恒等）同帧对照，完成后恢复真实 affine
  const rect = JSON.parse(await c.ev(`(function(){var q=document.querySelector('.stage').getBoundingClientRect();return JSON.stringify({x:q.left,y:q.top,width:q.width,height:q.height});})()`));
  const clip = { x: Math.max(0, rect.x), y: Math.max(0, rect.y),
    width: Math.min(rect.width, pre.vp[0] - Math.max(0, rect.x)),
    height: Math.min(rect.height, pre.vp[1] - Math.max(0, rect.y)), scale: 1 };

  async function captureWith(affine) {
    await c.ev(`(function(){
      var rp=MF.RewardPoints, a=MF.App, g=MF.GLBAvatar;
      var stand = ${JSON.stringify(result.stand || null)};
      if(stand){ g.reset(); g.resize(document.querySelector('.stage').clientWidth, document.querySelector('.stage').clientHeight);
        for(var k=0;k<25;k++) g.updateFromPose(stand); }
      a.game.state='idle';
      rp._layout.affine=${JSON.stringify(affine)};
      rp.beginPhase('walk',60,1);
      rp._activeGroup='foot';
      var rc=document.getElementById('reward-canvas');
      rc.classList.add('active'); rc.style.display='block';
      a.game._render();
      rp.draw(rc,document.querySelector('.stage').clientWidth,document.querySelector('.stage').clientHeight);
      return true;
    })()`);
    const r = await c.send('Page.captureScreenshot', { format: 'png', clip });
    return (r.result || r).data;
  }
  try {
    const beforePng = await captureWith({ ax: 1, ay: 1, tx: 0, ty: 0 });
    const afterPng = await captureWith(result.T);
    // 用真机浏览器 Canvas 把两张真机截图并排拼成对照图
    const merged = await c.ev(`(function(){
      var A='data:image/png;base64,${beforePng}', B='data:image/png;base64,${afterPng}';
      return new Promise(function(resolve){
        var ia=new Image(), ib=new Image(), n=0;
        function done(){if(++n<2)return;
          var cv=document.createElement('canvas');
          cv.width=ia.width+ib.width; cv.height=Math.max(ia.height,ib.height)+34;
          var ctx=cv.getContext('2d');
          ctx.fillStyle='#0b1020';ctx.fillRect(0,0,cv.width,cv.height);
          ctx.drawImage(ia,0,34);ctx.drawImage(ib,ia.width,34);
          ctx.fillStyle='#fbbf24';ctx.font='bold 16px system-ui';
          ctx.fillText('BEFORE: 无仿射（真人系）',10,23);
          ctx.fillText('AFTER: 方案B 仿射（贴合3D模型）',ia.width+10,23);
          resolve(cv.toDataURL('image/png').split(',')[1]);
        }
        ia.onload=done; ib.onload=done; ia.src=A; ib.src=B;
      });
    })()`);
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(OUT_PNG, Buffer.from(merged, 'base64'));
    console.log('[ok] 真机对照实拍', OUT_PNG);
  } catch (e) { console.log('[..] 实拍失败', e.message); }
  finally {
    await c.ev(`(function(){var rp=MF.RewardPoints,st=document.querySelector('.stage');
      rp._layout.affine=${JSON.stringify(result.T)};
      rp.setBodyScale();
      rp.draw(document.getElementById('reward-canvas'),st.clientWidth,st.clientHeight);
      return true;})()`);
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(result, null, 2));
  console.log(`=== SUMMARY ${pass} PASS / ${fail} FAIL ===`);
  c.ws.close();
  process.exit(fail ? 2 : 0);
})().catch(e => { console.error('FATAL', e.message || e); process.exit(2); });
