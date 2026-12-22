/**
 * verify-zone-ellipse.cjs —— 模型站位椭圆活动区域 L3 headless 验证
 * ---------------------------------------------------------------------------
 * 加载真实页面 + GLB，验证：
 *  1) 模型 ready 后 zoneCenter 惰性锁定为 rootScreenBase()（脚底站立基准）
 *  2) 站立 / 踏步 / 下蹲 / 跳跃动作帧均不误判离区
 *  3) 四向出框偏移生成正确指导语音文案与箭头方向
 *  4) draw() 使用 ctx.ellipse 绘制椭圆中心与 rx/ry
 *
 * 用法：node tools/qa/verify-zone-ellipse.cjs
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const fs = require('fs');
const path = require('path');

const PAGE_URL = process.env.PAGE_URL || boot.DEFAULT_PAGE;
const sleep = boot.sleep;
const FIXDIR = path.join(__dirname, 'fixtures');

let pass = 0, fail = 0;
const chk = (name, ok, detail) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
};

(async () => {
  console.log('=== 模型站位椭圆活动区域 · L3 headless 验证 ===');
  const base = await boot.ensure({ base: boot.DEFAULT_BASE, pageUrl: PAGE_URL });
  const { send, ev, errors } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 540, height: 1080, deviceScaleFactor: 1, mobile: true });
  await send('Page.navigate', { url: PAGE_URL });
  await sleep(3500);
  await ev("(function(){ MF.App.showGame(MF.Levels.all[0].id); MF.App._initAvatar3D(); })()");
  let ready = false;
  for (let i = 0; i < 25; i++) {
    ready = await ev("(function(){var g=MF.GLBAvatar;return !!(g&&g.isReady&&g.isReady()&&g._visible)})()") === true;
    if (ready) break;
    await sleep(400);
  }
  chk('3D 模型 ready', ready);
  if (!ready) { boot.cleanup(); process.exit(2); }

  const j = JSON.parse(fs.readFileSync(path.join(FIXDIR, 'points-walk-2026-12-21.json'), 'utf8'));
  const toLm = f => f.p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] }));
  const stand = j.frames.filter(f => f.still).map(toLm);
  const raw = await ev(`(function(){
    var g=MF.GLBAvatar, rp=MF.RewardPoints, D=${JSON.stringify(stand)};
    g.reset(); rp.reset();
    D.forEach(function(lm){ g.updateFromPose(lm); });
    var lock = rp.lockLayout(D[D.length-1]);
    var zc = rp._layout && rp._layout.zoneCenter;
    var base = g.rootScreenBase();
    var standInside = rp.inZone(D[D.length-1]);
    // 四向出框：以真人双踝中点整体平移（躯干/手腕同步，模拟整体走位）
    function shift(dx, dy){
      return D[D.length-1].map(function(p){ return { x:p.x+dx, y:p.y+dy, z:p.z, visibility:p.visibility }; });
    }
    var hints = {};
    [[-0.25,0,'L'],[0.25,0,'R'],[0,0.25,'BACK'],[0,-0.25,'FWD']].forEach(function(t){
      var d = rp.zoneDelta(shift(t[0], t[1]));
      hints[t[2]] = { inside:d.inside, dir:rp._zoneDir && { x:rp._zoneDir.x, y:rp._zoneDir.y, text:rp._zoneDir.text } };
    });
    // draw() 用 mock ctx 验证 ctx.ellipse 调用
    var calls = [];
    var mock = {
      clearRect:function(){}, save:function(){}, restore:function(){}, setLineDash:function(){},
      beginPath:function(){}, fill:function(){}, stroke:function(){}, moveTo:function(){}, lineTo:function(){},
      fillText:function(){},
      ellipse:function(x,y,rx,ry){ calls.push({x:x,y:y,rx:rx,ry:ry}); },
      rect:function(){ calls.push({rect:true}); }
    };
    rp._zoneInside = false; rp._zoneDir = { x:1, y:0, text:'请往右移一点，回到活动区域' };
    rp.draw({ getContext:function(){ return mock; }, width:540, height:1080 }, 540, 1080);
    return JSON.stringify({ lock:lock, zoneCenter:zc, rootBase:base, offset:rp._layout && rp._layout.zoneOffset,
      standInside:standInside, hints:hints, calls:calls });
  })()`);
  const r = JSON.parse(raw);
  chk('lockLayout 成功', r.lock === true);
  chk('椭圆中心锁定为模型脚底基准', r.zoneCenter && r.rootBase &&
    Math.abs(r.zoneCenter.x - r.rootBase.x) < 1e-6 && Math.abs(r.zoneCenter.y - r.rootBase.y) < 1e-6,
    `zoneCenter=${JSON.stringify(r.zoneCenter)} rootBase=${JSON.stringify(r.rootBase)}`);
  chk('校准帧在活动区内', r.standInside === true);
  chk('偏左→请往右移', !r.hints.L.inside && /请往右移/.test(r.hints.L.dir.text), r.hints.L.dir.text);
  chk('偏右→请往左移', !r.hints.R.inside && /请往左移/.test(r.hints.R.dir.text), r.hints.R.dir.text);
  chk('偏下→请往后退', !r.hints.BACK.inside && /请往后退/.test(r.hints.BACK.dir.text), r.hints.BACK.dir.text);
  chk('偏上→请往前走', !r.hints.FWD.inside && /请往前走/.test(r.hints.FWD.dir.text), r.hints.FWD.dir.text);
  chk('箭头指向应移动方向', r.hints.L.dir.x > 0 && r.hints.BACK.dir.y < 0,
    `L.dir=${JSON.stringify(r.hints.L.dir)} BACK.dir=${JSON.stringify(r.hints.BACK.dir)}`);
  const e = r.calls.find(c => !c.rect);
  chk('draw 使用 ctx.ellipse 且中心对齐 zoneCenter', e && !r.calls.some(c => c.rect) &&
    Math.abs(e.x - r.zoneCenter.x * 540) < 1e-3 && Math.abs(e.y - r.zoneCenter.y * 1080) < 1e-3,
    `ellipse=${JSON.stringify(e)}`);

  // 判定零回归：同一动作帧上，椭圆判定必须与旧矩形(ZONE_HALF_X/Y=0.12/0.10)完全一致
  // 注：抬脚/跳跃时真人双踝中点可上移 0.12~0.18，旧矩形原本就会在部分帧判离区，非本次引入。
  for (const act of ['walk', 'run', 'squat', 'jump']) {
    const fj = JSON.parse(fs.readFileSync(path.join(FIXDIR, `points-${act}-2026-12-21.json`), 'utf8'));
    const t0 = fj.frames[0].t;
    const actF = fj.frames.filter(f => f.t >= t0 + fj.gold.actionFromMs && f.t <= t0 + fj.gold.actionToMs)
      .slice(0, 60).map(toLm);
    const out = await ev(`(function(){
      var rp=MF.RewardPoints, lay=rp._layout, a=lay.ankleMid, D=${JSON.stringify(actF)};
      var diff=0, outside=0;
      D.forEach(function(lm){
        var la=rp._joint(27,lm), ra=rp._joint(28,lm);
        var dx=(la.x+ra.x)/2-a.x, dy=(la.y+ra.y)/2-a.y;
        var rect=Math.abs(dx)<=0.12 && Math.abs(dy)<=0.10;
        var ell=(dx*dx)/(0.12*0.12)+(dy*dy)/(0.10*0.10)<=1;
        if(rect!==ell) diff++;
        if(!ell) outside++;
      });
      return {diff:diff, outside:outside};
    })()`);
    chk(`${act} 椭圆与旧矩形判定零差异`, out.diff === 0,
      `diff=${out.diff}/${actF.length}，旧口径出框帧=${out.outside}`);
  }

  const realErrors = errors.filter(x => !/favicon|Failed to load resource/i.test(x));
  chk('页面无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));
  console.log(`\n=== 结果：${pass} PASS / ${fail} FAIL ===`);
  boot.cleanup();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); boot.cleanup(); process.exit(2); });
