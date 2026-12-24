/**
 * verify-raise-zone.cjs —— 单臂上举「抬手即命中、无需前划」产品链路验收（L3 headless，零真人）
 * ---------------------------------------------------------------------------
 * 用真机 fixture 的站立姿态作基准，合成「纯上举」（z 中性、无向前划）骨架，
 * 经产品 GLBAvatar.updateFromPose() + RewardPoints.update() 全链路验证：
 *   1. 多档舞台宽高比下，左/右纯上举（90°/75°/60°）均命中对应奖励区；
 *   2. 站立时零误触；
 *   3. 点位与半径随模型投影臂展自适应（跨宽高比归一距离稳定）；
 *   4. 上举后再向前划仍兼容命中（不引入回归）。
 *
 * 用法：node tools/qa/verify-raise-zone.cjs
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const fs = require('fs');
const path = require('path');

const PAGE_URL = process.env.PAGE_URL || boot.DEFAULT_PAGE;
const sleep = boot.sleep;
const FIXDIR = path.join(__dirname, 'fixtures');
const SIZES = [[540, 1080], [412, 915], [360, 640], [390, 844], [720, 1280]];

let pass = 0, fail = 0;
const chk = (name, ok, detail) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
};

(async () => {
  console.log('=== 单臂上举奖励区「抬手即命中」验收（L3 headless，零真人）===');
  const base = await boot.ensure({ base: boot.DEFAULT_BASE, pageUrl: PAGE_URL });
  const { send, ev, errors } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 540, height: 1080, deviceScaleFactor: 1, mobile: true });
  await send('Page.navigate', { url: PAGE_URL });
  await sleep(3500);
  await ev("(function(){ MF.App.showGame(MF.Levels.all[0].id); MF.App._initAvatar3D(); })()");
  let ready = false;
  for (let i = 0; i < 30; i++) {
    ready = await ev("(function(){var g=MF.GLBAvatar;return !!(g&&g.isReady&&g.isReady()&&g._visible)})()") === true;
    if (ready) break;
    await sleep(400);
  }
  chk('3D 模型 ready', ready);
  if (!ready) { boot.cleanup(); process.exit(2); }

  const j = JSON.parse(fs.readFileSync(path.join(FIXDIR, 'points-leftraise-2026-12-21.json'), 'utf8'));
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
  chk('从产品源码解析全部 10 个点位', pts.length === 10, 'n=' + pts.length);

  const payload = { stand, sizes: SIZES, pts };
  const result = JSON.parse(await ev(`(function(){
    var g=MF.GLBAvatar, rp=MF.RewardPoints, D=${JSON.stringify(payload)};
    function feed(lm,n){ for(var i=0;i<n;i++) g.updateFromPose(lm); }
    function synth(side, elev, fwd){
      var isL=side==='L', si=isL?11:12, ei=isL?13:14, wi=isL?15:16;
      var ref=D.stand[0], sh=ref[si];
      var u=Math.hypot(ref[ei].x-sh.x,ref[ei].y-sh.y), f=Math.hypot(ref[wi].x-ref[ei].x,ref[wi].y-ref[ei].y);
      var a=elev*Math.PI/180, sgn=isL?-1:1;
      var q=ref.map(function(p){return {x:p.x,y:p.y,z:p.z,visibility:p.visibility};});
      q[ei]={x:sh.x+sgn*Math.cos(a)*u, y:sh.y-Math.sin(a)*u, z:sh.z+(fwd||0)*0.5, visibility:1};
      q[wi]={x:sh.x+sgn*Math.cos(a)*(u+f), y:sh.y-Math.sin(a)*(u+f), z:sh.z+(fwd||0), visibility:1};
      return q;
    }
    function ndist(p, lm){
      var pos=rp._pointPos(p,lm), jt=rp._midJoint(lm,p.joint,p);
      if(!pos||!jt) return null;
      var s=pos.s||1;
      return +Math.hypot((jt.x-pos.x)/(p.rx*s),(jt.y-pos.y)/(p.ry*s)).toFixed(3);
    }
    var rows=[];
    D.sizes.forEach(function(sz){
      g.reset(); g.resize(sz[0],sz[1]);
      D.stand.forEach(function(s){ feed(s,1); });
      var rhL=g.raisedHandScreen('L'), rhR=g.raisedHandScreen('R');
      rp.reset(); rp.setBodyScale(); rp.lockLayout(D.stand[D.stand.length-1]);
      rp._layout.scale=rp.setBodyScale();
      ['L','R'].forEach(function(side){
        var p=D.pts.find(function(x){return x.side===side;});
        var action=side==='L'?'leftraise':'rightraise';
        var cases=[[90,0,'pure90'],[75,0,'pure75'],[60,0,'pure60'],[90,-0.35,'forward90'],[60,-0.35,'forward60']];
        var out={};
        cases.forEach(function(c){
          var lm=synth(side,c[0],c[1]);
          for(var k=0;k<20;k++) feed(lm,1);
          rp.beginPhase(action,10);
          rp.update(lm,action,1/15);
          out[c[2]]={n:ndist(p,lm), hits:rp.getPhaseHits()};
        });
        feed(D.stand[0],20);
        rp.beginPhase(action,10);
        rp.update(D.stand[0],action,1/15);
        out.stand={n:ndist(p,D.stand[0]), hits:rp.getPhaseHits()};
        rows.push({size:sz[0]+'x'+sz[1], side:side, rh:side==='L'?rhL:rhR, cases:out});
      });
    });
    return JSON.stringify(rows);
  })()`));

  console.log('\n舞台         侧  锚点(x,y,span)              纯上举90/75/60° 归一距        前划90/60°      站立');
  for (const r of result) {
    const c = r.cases;
    console.log(`${r.size.padEnd(12)} ${r.side}  (${r.rh.x.toFixed(3)},${r.rh.y.toFixed(3)},${r.rh.span.toFixed(3)})`.padEnd(44),
      `${c.pure90.n} / ${c.pure75.n} / ${c.pure60.n}`.padEnd(24),
      `${c.forward90.n} / ${c.forward60.n}`.padEnd(16),
      `${c.stand.n}`);
  }
  const pure = result.flatMap(r => [r.cases.pure90, r.cases.pure75, r.cases.pure60]);
  const fwd = result.flatMap(r => [r.cases.forward90, r.cases.forward60]);
  const st = result.map(r => r.cases.stand);
  chk('纯上举（无前划）各档均命中', pure.every(c => c.n <= 1 && c.hits >= 1),
    `maxN=${Math.max(...pure.map(c => c.n)).toFixed(3)} hits=${pure.filter(c => c.hits >= 1).length}/${pure.length}`);
  chk('上举后前划兼容命中', fwd.every(c => c.n <= 1),
    `maxN=${Math.max(...fwd.map(c => c.n)).toFixed(3)}`);
  chk('站立零误触', st.every(c => c.n > 1.5 && c.hits === 0),
    `minN=${Math.min(...st.map(c => c.n)).toFixed(3)}`);
  const spans = result.map(r => r.rh.span);
  chk('点位半径随臂展自适应', Math.max(...spans) / Math.min(...spans) > 1.05,
    `span=${Math.min(...spans).toFixed(3)}~${Math.max(...spans).toFixed(3)}`);
  const realErrors = errors.filter(e => !/favicon|Failed to load resource/i.test(e));
  chk('页面无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

  console.log(`\n=== 结果：${pass} PASS / ${fail} FAIL ===`);
  boot.cleanup();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); boot.cleanup(); process.exit(1); });
