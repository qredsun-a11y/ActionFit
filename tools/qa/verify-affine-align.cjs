/**
 * verify-affine-align.cjs —— 方案 B「校准时建立真人→模型仿射映射」验收（L3 headless，零真人）
 * 断言：
 *  1. 校准后 _layout.affine 冻结且非恒等、全有限
 *  2. 判定等价：8 组 fixture 全帧 × 6 个非 model 锚点，新旧归一距差 < 1e-6
 *  3. 绘制同源：draw 传给 _drawCompassArray 的 (x,y,rx,ry) 与 _pointPos/_affine 一致
 *  4. 视觉对齐：走/跳/平举/下蹲相对 3D 模型的系统性偏移显著下降
 * 输出：tools/qa/screen-captures/affine-align.json
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const fs = require('fs');
const path = require('path');

const W = 540, H = 1080;
const sleep = boot.sleep;
const ACTS = ['leftraise', 'rightraise', 'bothraise', 'armstretch', 'walk', 'run', 'jump', 'squat'];
const OUT = path.join(__dirname, 'screen-captures', 'affine-align.json');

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

  const fixtures = {};
  for (const a of ACTS) {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', `points-${a}-2026-12-21.json`), 'utf8'));
    fixtures[a] = j.frames.filter(f => f.p && f.p.length === 33)
      .map(f => ({ t: f.t, still: !!f.still,
        p: f.p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] })) }));
  }

  const result = JSON.parse(await c.ev(`(function(){
    var g = MF.GLBAvatar, rp = MF.RewardPoints, D = ${JSON.stringify({ fixtures, W, H })};
    var stand = D.fixtures.walk.filter(function(f){return f.still;})[0].p;
    var sh = {x:(stand[11].x+stand[12].x)/2, y:(stand[11].y+stand[12].y)/2};
    var hp = {x:(stand[23].x+stand[24].x)/2, y:(stand[23].y+stand[24].y)/2};
    var torsoH = Math.abs(hp.y - sh.y);
    g.reset(); g.resize(D.W, D.H);
    for (var i=0;i<25;i++) g.updateFromPose(stand);
    // QA 铁律：setBodyScale(torsoH) 必须在 lockLayout(lm) 之前
    if (!MF.App.pose.detector) MF.App.pose.detector = {};
    MF.App.pose.detector.baseline = { torsoHeight: torsoH };
    rp.setBodyScale(torsoH);
    var locked = rp.lockLayout(stand);
    rp._ensureAffine();
    var T = rp._layout && rp._layout.affine;
    var root = g._rootRef ? g.rootScreenBase() : null;
    var P = function(v){ return v ? {x:+v.x.toFixed(4), y:+v.y.toFixed(4)} : null; };
    var model = {
      shoulderMid: P(g.landmarkScreen('shoulderMid')),
      hipMid: P(g.landmarkScreen('hipMid')),
      nose: P(g.landmarkScreen(0)),
      shoulderL: P(g.landmarkScreen(11)), shoulderR: P(g.landmarkScreen(12)),
      handL: P(g.landmarkScreen(15)), handR: P(g.landmarkScreen(16)),
      ankleL: P(g.landmarkScreen(27)), ankleR: P(g.landmarkScreen(28)),
      root: P(root),
    };
    // 判定等价：逐帧逐点比较【产品仿射归一距】与【旧真人系归一距】
    var errs = [], insideMismatch = 0, nCmp = 0;
    var pts = [];
    Object.keys(rp._state).forEach(function(id){ pts.push(id); });
    var byId = {};
    // 从产品源码解析 POINTS（与 draw 同源）
    var src = ${JSON.stringify(fs.readFileSync(path.join(__dirname, '../../js/reward-points.js'), 'utf8'))};
    var re = /\\{\\s*id:\\s*'(\\w+)'\\s*,\\s*group:\\s*'(\\w+)'\\s*,\\s*anchor:\\s*'(\\w+)'\\s*,\\s*joint:\\s*(?:J\\.)?(\\w+|'[^']+')\\s*,\\s*dx:\\s*([+-]?[\\d.]+)\\s*,\\s*dy:\\s*([+-]?[\\d.]+)\\s*,\\s*rx:\\s*([\\d.]+)\\s*,\\s*ry:\\s*([\\d.]+)(?:[^}]*?\\bside:\\s*'([LR])')?/g;
    var JIDX = { NOSE:0, LS:11, RS:12, LW:15, RW:16, LH:23, RH:24, LA:27, RA:28 };
    var mm;
    while ((mm = re.exec(src))) {
      var jk = mm[4].replace(/'/g, '');
      byId[mm[1]] = { id:mm[1], group:mm[2], anchor:mm[3], joint:JIDX[jk]!=null?JIDX[jk]:jk,
        dx:+mm[5], dy:+mm[6], rx:+mm[7], ry:+mm[8], side:mm[9]||null };
    }
    var nonModel = Object.keys(byId).filter(function(k){return byId[k].anchor!=='model';});
    // 脚点新增水平居中补偿（判定微调），等价性对其余 4 个非 model 点严格成立
    var equivIds = nonModel.filter(function(k){return byId[k].group!=='foot';});
    Object.keys(D.fixtures).forEach(function(act){
      D.fixtures[act].forEach(function(f){
        var lm = f.p;
        equivIds.forEach(function(id){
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
          var inNew = nNew <= 1, inOld = nOld <= 1;
          if (inNew !== inOld) insideMismatch++;
          nCmp++;
        });
      });
    });
    // 绘制同源：hook _drawCompassArray 捕获 draw 传入的半径
    var drawn = [], origDraw = rp._drawCompassArray;
    rp._drawCompassArray = function(ctx, x, y, rx, ry){
      drawn.push({x:x, y:y, rx:rx, ry:ry});
      return origDraw.apply(this, arguments);
    };
    rp.beginPhase('walk', 60, torsoH);
    rp._lastLm = stand;
    rp.draw(document.getElementById('reward-canvas'), D.W, D.H);
    rp._drawCompassArray = origDraw;
    var expected = ['leftFoot','rightFoot'].map(function(id){
      var p = byId[id], pos = rp._pointPos(p, stand), sc = pos.s || 1;
      return { id:id, x:pos.x*D.W, y:pos.y*D.H, rx:p.rx*D.W*sc*T.ax, ry:p.ry*D.H*sc*T.ay };
    });
    var drawErr = 0;
    for (var i=0;i<expected.length;i++){
      var d = drawn[i], e = expected[i];
      if (!d) { drawErr = 999; break; }
      drawErr = Math.max(drawErr, Math.abs(d.x-e.x), Math.abs(d.y-e.y), Math.abs(d.rx-e.rx), Math.abs(d.ry-e.ry));
    }
    // 视觉对齐量化：站立帧各点相对模型对应基准的水平/垂直偏移（映射前 vs 映射后）
    var lay = rp._layout;
    var align = {};
    function cmp(id, ref, axis){
      var p = byId[id];
      var base = p.anchor==='ground' ? lay.groundBase : lay.torsoBase;
      var sp = rp._pointScale(p, base, lay.scale);
      var old = (axis==='x' ? (base.x + p.dx*sp - ref.x) : (base.y + p.dy*sp - ref.y)) * (axis==='x'?D.W:D.H);
      var pos = rp._pointPos(p, stand);
      var now = (axis==='x' ? (pos.x - ref.x) : (pos.y - ref.y)) * (axis==='x'?D.W:D.H);
      return { old:+old.toFixed(1), now:+now.toFixed(1), improve:+(Math.abs(old)-Math.abs(now)).toFixed(1) };
    }
    var mAnkleMid = { x:(model.ankleL.x+model.ankleR.x)/2, y:(model.ankleL.y+model.ankleR.y)/2 };
    function cmpCenter(ids, ref, axis){
      var p0 = byId[ids[0]], base = p0.anchor==='ground'?lay.groundBase:lay.torsoBase;
      var sp = rp._pointScale(p0, base, lay.scale);
      var oldC = ids.reduce(function(s,id){return s+base.x+byId[id].dx*sp;},0)/ids.length;
      var newC = ids.reduce(function(s,id){return s+rp._pointPos(byId[id],stand).x;},0)/ids.length;
      var f = axis==='x'?D.W:D.H;
      return { old:+((oldC-(axis==='x'?ref.x:ref.y))*f).toFixed(1),
               now:+((newC-(axis==='x'?ref.x:ref.y))*f).toFixed(1) };
    }
    align.footX = [cmp('leftFoot', model.ankleL, 'x'), cmp('rightFoot', model.ankleR, 'x')];
    align.footMidX = cmpCenter(['leftFoot','rightFoot'], mAnkleMid, 'x');
    align.jumpX = cmp('highCenter', model.nose, 'x');
    align.sideY = [cmp('leftSide', model.shoulderL, 'y'), cmp('rightSide', model.shoulderR, 'y')];
    align.squatY = cmp('lowCenter', model.root, 'y');
    // 脚点补偿判定：walk/run 动作帧命中不降、站立零误触
    var footOldHit=0, footNewHit=0, footStillHit=0;
    ['walk','run'].forEach(function(act){
      D.fixtures[act].forEach(function(f){
        ['leftFoot','rightFoot'].forEach(function(id){
          var p=byId[id], lay=rp._layout;
          var pos=rp._pointPos(p,f.p), joint=rp._midJoint(f.p,p.joint,p);
          var sc=pos.s||1, T2=rp._affine();
          var nNew=Math.hypot((joint.x-pos.x)/(p.rx*sc*T2.ax),(joint.y-pos.y)/(p.ry*sc*T2.ay));
          if(f.still){ if(nNew<=1)footStillHit++; }
          else {
            var base=lay.torsoBase, sp=rp._pointScale(p,base,lay.scale);
            var op={x:base.x+p.dx*sp,y:base.y+p.dy*sp}, oj=rp._joint(p.joint,f.p);
            if(oj && Math.hypot((oj.x-op.x)/(p.rx*sp),(oj.y-op.y)/(p.ry*sp))<=1)footOldHit++;
            if(nNew<=1)footNewHit++;
          }
        });
      });
    });
    return JSON.stringify({ locked:locked, T:T, root:root, model:model,
      torsoH:+torsoH.toFixed(4), maxDistErr:Math.max.apply(null,errs),
      insideMismatch:insideMismatch, nCmp:nCmp, drawErr:+drawErr.toFixed(4),
      drawCount:drawn.length, align:align,
      foot:{oldHit:footOldHit,newHit:footNewHit,stillHit:footStillHit} });
  })()`));

  const chk = (name, ok, detail) => {
    console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}  → ${detail}`);
    if (!ok) process.exitCode = 2;
  };
  console.log('T =', JSON.stringify(result.T), ' torsoH =', result.torsoH);
  console.log('model =', JSON.stringify(result.model));
  chk('校准锁定仿射映射且非恒等', result.locked && result.T &&
    result.T.ax > 0.5 && result.T.ax < 1.5 && result.T.ay > 0.5 && result.T.ay < 1.5 &&
    (Math.abs(result.T.ax - 1) > 1e-3 || Math.abs(result.T.ay - 1) > 1e-3),
    `ax=${result.T.ax.toFixed(4)} ay=${result.T.ay.toFixed(4)} tx=${result.T.tx.toFixed(4)} ty=${result.T.ty.toFixed(4)}`);
  chk('判定等价：非脚点 4 点全帧归一距一致', result.maxDistErr < 1e-6 && result.insideMismatch === 0,
    `n=${result.nCmp} maxErr=${result.maxDistErr.toExponential(2)} insideMismatch=${result.insideMismatch}`);
  chk('脚点补偿：走/跑命中不低于基线 98% 且站立零误触',
    result.foot.newHit >= result.foot.oldHit * 0.98 && result.foot.stillHit === 0,
    `hit ${result.foot.oldHit}→${result.foot.newHit} stillHit=${result.foot.stillHit}`);
  chk('绘制与判定同源', result.drawCount === 2 && result.drawErr < 0.01,
    `drawn=${result.drawCount} maxErr=${result.drawErr}`);
  const a = result.align;
  const impFoot = Math.abs(a.footMidX.now) < 3;
  const impJump = Math.abs(a.jumpX.now) < Math.abs(a.jumpX.old);
  const impSide = a.sideY.every(x => Math.abs(x.now) < Math.abs(x.old));
  // 下蹲低点应抬到模型脚底上方（小腿/膝区），不再贴着/落在脚下面
  const impSquat = a.squatY.now < -50 && Math.abs(a.squatY.now) > Math.abs(a.squatY.old);
  chk('走/跳偏右消除（脚点水平残留 <3px）', impFoot && impJump,
    `footMid=${a.footMidX.old}→${a.footMidX.now} jump=${a.jumpX.old}→${a.jumpX.now}`);
  chk('平举偏上/下蹲偏下改善', impSide && impSquat,
    `side=${a.sideY.map(x => `${x.old}→${x.now}`).join(',')} squat=${a.squatY.old}→${a.squatY.now}`);

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  console.log('[ok]', OUT);
  boot.cleanup();
  process.exit(process.exitCode || 0);
})().catch(e => { console.error('FATAL', e.message || e); boot.cleanup(); process.exit(2); });
