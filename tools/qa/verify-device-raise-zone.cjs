/**
 * verify-device-raise-zone.cjs —— 单臂上举奖励区「抬手即命中」Android 真机 L4 验收
 * ---------------------------------------------------------------------------
 * 严格按真机铁律：
 *   - 不屏蔽 _startLevel；严禁在 pose.start() 前调 _initAvatar3D()
 *   - 先点 mc-start-btn 等校准，等 isReady() && _visible 后立刻 game.state='idle' 冻结时间线
 *   - 不设 setDeviceMetricsOverride；reload 后重试至 cssRules.length > 0
 * 若镜头前无人（避免占用真人 90 秒体力），用真机采集的 33 点 fixture 在真机
 * GLB/WebGL 上下文重放，验证产品 raisedHandScreen + RewardPoints 全链路。
 * 输出：tools/qa/screen-captures/device-raise-zone.json / device-raise-zone.png
 * 用法：node tools/qa/verify-device-raise-zone.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const boot = require('./cdp-boot.cjs');

const PORT = 'http://127.0.0.1:19222';
const VER = '20261224k';
const OUT_DIR = path.join(__dirname, 'screen-captures');
const OUT_JSON = path.join(OUT_DIR, 'device-raise-zone.json');
const OUT_PNG = path.join(OUT_DIR, 'device-raise-zone.png');
const FIXDIR = path.join(__dirname, 'fixtures');
const sleep = boot.sleep;

let pass = 0, fail = 0;
const chk = (name, ok, detail) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
};

function loadStand() {
  const j = JSON.parse(fs.readFileSync(path.join(FIXDIR, 'points-leftraise-2026-12-21.json'), 'utf8'));
  const stand = j.frames.filter(f => f.still).slice(0, 20).map(f =>
    f.p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] })));
  return { stand, base: j.frames[0].anchor.torsoBase };
}

function loadRealFrames(act) {
  const j = JSON.parse(fs.readFileSync(path.join(FIXDIR, `points-${act}-2026-12-21.json`), 'utf8'));
  const t0 = j.frames[0].t;
  const own = act === 'leftraise' ? 15 : 16, sh = act === 'leftraise' ? 11 : 12;
  const frames = j.frames
    .filter(f => f.p && f.t >= t0 + j.gold.actionFromMs && f.t <= t0 + j.gold.actionToMs)
    .map(f => {
      const w = f.p[own], s = f.p[sh];
      return {
        lm: f.p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] })),
        raised: w[1] < s[1] - 0.03,
        dy: +(w[1] - s[1]).toFixed(3),
        dz: +(w[2] - s[2]).toFixed(3),
        t: +((f.t - t0) / 1000).toFixed(2),
      };
    });
  return frames;
}

(async () => {
  console.log('=== 单臂上举奖励区「抬手即命中」真机 L4 验收 ===');
  const c = await boot.connect(PORT, { urlMatch: /8443/ });
  await c.send('Runtime.enable');
  await c.send('Page.enable');
  await c.send('Network.enable');
  try { await c.send('Network.setCacheDisabled', { cacheDisabled: false }); } catch (e) {}
  try {
    await c.send('Browser.grantPermissions', {
      permissions: [{ name: 'camera' }], origin: 'https://192.168.101.10:8443',
    });
  } catch (e) {}

  const checkExpr = `(function(){
    var sc=[].filter.call(document.scripts||[],function(s){return /reward-points\\.js/.test(s.src||'');})[0];
    var cssOk=false;
    for(var k=0;k<document.styleSheets.length;k++){try{if(document.styleSheets[k].cssRules.length>0)cssOk=true;}catch(e){}}
    var av=[].filter.call(document.scripts||[],function(s){return /avatar-glb\\.js/.test(s.src||'');})[0];
    return !!(window.MF&&MF.App&&MF.RewardPoints&&MF.GLBAvatar&&sc&&av&&/${VER}/.test(sc.src)&&/${VER}/.test(av.src)&&cssOk);
  })()`;
  let ready = false;
  try { ready = await c.ev(checkExpr); } catch (e) {}
  for (let attempt = 0; attempt < 4 && !ready; attempt++) {
    console.log(`[..] 第 ${attempt + 1} 次 reload（核对 ${VER} / cssRules）…`);
    await c.send('Page.navigate', { url: 'https://192.168.101.10:8443/?v=raisezone' + Date.now() });
    for (let i = 0; i < 24; i++) {
      await sleep(500);
      try { ready = await c.ev(checkExpr); } catch (e) {}
      if (ready) break;
    }
  }
  chk('真机加载产品版本 ' + VER + ' 且样式表有效', ready);
  if (!ready) { c.ws.close(); process.exit(2); }

  // 完整启动流程（不屏蔽 _startLevel，不在 pose.start 前初始化 3D）
  const alreadyRunning = await c.ev("(function(){return !!(window.MF&&MF.App&&MF.App.pose&&MF.App.pose.running);})()");
  if (!alreadyRunning) {
    const cardVisible = await c.ev("(function(){var mc=document.getElementById('mission-card');return !!(mc&&!mc.classList.contains('hidden'));})()");
    if (!cardVisible) {
      await c.ev("(function(){var b=document.getElementById('btn-start');if(b)b.click();return true;})()");
      await sleep(500);
      await c.ev("(function(){var b=document.getElementById('ma-start');if(b)b.click();return true;})()");
      await sleep(600);
    }
    const clicked = await c.ev("(function(){var b=document.getElementById('mc-start-btn');if(b){b.click();return true;}return false;})()");
    console.log(clicked ? '[ok] 已点 mc-start-btn，等待摄像头/模型/校准…' : '[..] 无任务卡，直接等待就绪');
  } else {
    console.log('[ok] 姿态检测已在运行，等待就绪…');
  }

  let poseOk = false;
  for (let i = 0; i < 20; i++) {
    await sleep(500);
    const s = JSON.parse(await c.ev(`(function(){
      var p=window.MF&&MF.App&&MF.App.pose, g=window.MF&&MF.GLBAvatar;
      return JSON.stringify({running:!!(p&&p.running),lm:p&&p.lastLandmarks?p.lastLandmarks.length:0,
        ready:!!(g&&g.isReady&&g.isReady()),vis:!!(g&&g._visible),state:(window.MF&&MF.App&&MF.App.game)?MF.App.game.state:null});
    })()`));
    if (s.state === 'playing') {
      await c.ev("(function(){if(MF.App.game)MF.App.game.state='idle';return true;})()");
      console.log('[ok] 进入游戏并立即冻结时间线');
    }
    if (s.running && s.lm === 33 && s.ready && s.vis) {
      poseOk = true;
      console.log('[ok] 真人骨架/模型/摄像头就绪:', JSON.stringify(s));
      break;
    }
  }
  const mode = poseOk ? 'human' : 'fixture';
  console.log('[i] 测量模式 =', mode, poseOk ? '' : '（镜头前未检出 33 点，改用真机 fixture 在真机 WebGL 上下文重放）');

  if (!poseOk) {
    await c.ev(`(function(){
      MF.App.switchScreen('game');
      var mc=document.getElementById('mission-card'),cc=document.getElementById('calibrate-card');
      var dm=document.getElementById('daily-difficulty-modal');
      if(mc)mc.classList.add('hidden'); if(cc)cc.classList.add('hidden'); if(dm)dm.classList.add('hidden');
      if(MF.App.game){MF.App.game.level=MF.Levels.get('hainan');MF.App.game.state='playing';}
      return true;
    })()`);
    // pose 已 start，此时初始化 3D 角色符合铁律
    await c.ev(`(function(){
      var g=MF.GLBAvatar;
      if(g&&g.isReady&&g.isReady()){
        g.setVisible(true);
        var cv=document.getElementById('three-canvas');
        if(cv){cv.style.display='';cv.classList.add('active');}
      } else if(MF.App._initAvatar3D){MF.App._initAvatar3D();}
      return true;
    })()`);
    let avOk = false;
    for (let i = 0; i < 40; i++) {
      await sleep(500);
      avOk = await c.ev("(function(){var g=MF.GLBAvatar;return !!(g&&g.isReady&&g.isReady()&&g._visible);})()") === true;
      if (avOk) break;
    }
    chk('真机 3D 模型 ready & visible', avOk);
    if (!avOk) { c.ws.close(); process.exit(2); }
    await c.ev("(function(){if(MF.App.game)MF.App.game.state='idle';return true;})()");
  }

  const stand = loadStand().stand;
  const realL = loadRealFrames('leftraise'), realR = loadRealFrames('rightraise');
  const src = fs.readFileSync(path.join(__dirname, '../../js/reward-points.js'), 'utf8');
  const JIDX = { NOSE: 0, LS: 11, RS: 12, LE: 13, RE: 14, LW: 15, RW: 16,
    LH: 23, RH: 24, LK: 25, RK: 26, LA: 27, RA: 28 };
  const pts = [];
  const re = /\{\s*id:\s*'(\w+)'\s*,\s*group:\s*'(\w+)'\s*,\s*anchor:\s*'(\w+)'\s*,\s*joint:\s*(?:J\.)?(\w+|'[^']+')\s*,\s*dx:\s*([+-]?[\d.]+)\s*,\s*dy:\s*([+-]?[\d.]+)\s*,\s*rx:\s*([\d.]+)\s*,\s*ry:\s*([\d.]+)(?:[^}]*?\bside:\s*'([LR])')?/g;
  let m;
  while ((m = re.exec(src))) {
    const jk = m[4].replace(/'/g, '');
    pts.push({ id: m[1], group: m[2], anchor: m[3], joint: JIDX[jk] != null ? JIDX[jk] : jk,
      dx: +m[5], dy: +m[6], rx: +m[7], ry: +m[8], side: m[9] || null });
  }
  chk('从产品源码解析全部 10 个点位', pts.length === 10, 'n=' + pts.length);

  const payload = { stand, realL, realR, pts };
  const result = JSON.parse(await c.ev(`(async function(){
    var g=MF.GLBAvatar, rp=MF.RewardPoints, D=${JSON.stringify(payload)};
    function feed(lm,n){for(var i=0;i<n;i++)g.updateFromPose(lm);}
    function synth(side,elev,fwd){
      var isL=side==='L',si=isL?11:12,ei=isL?13:14,wi=isL?15:16;
      var ref=D.stand[0],sh=ref[si];
      var u=Math.hypot(ref[ei].x-sh.x,ref[ei].y-sh.y),f=Math.hypot(ref[wi].x-ref[ei].x,ref[wi].y-ref[ei].y);
      var a=elev*Math.PI/180,sgn=isL?-1:1;
      var q=ref.map(function(p){return {x:p.x,y:p.y,z:p.z,visibility:p.visibility};});
      q[ei]={x:sh.x+sgn*Math.cos(a)*u,y:sh.y-Math.sin(a)*u,z:sh.z+(fwd||0)*0.5,visibility:1};
      q[wi]={x:sh.x+sgn*Math.cos(a)*(u+f),y:sh.y-Math.sin(a)*(u+f),z:sh.z+(fwd||0),visibility:1};
      return q;
    }
    function ndist(p,lm){
      var pos=rp._pointPos(p,lm),jt=rp._midJoint(lm,p.joint,p);
      if(!pos||!jt)return null;
      var s=pos.s||1;
      return +Math.hypot((jt.x-pos.x)/(p.rx*s),(jt.y-pos.y)/(p.ry*s)).toFixed(3);
    }
    g.reset(); g.resize(window.innerWidth,window.innerHeight);
    D.stand.forEach(function(s){feed(s,1);});
    var rhL=g.raisedHandScreen('L'),rhR=g.raisedHandScreen('R');
    rp.reset(); rp.setBodyScale(); rp.lockLayout(D.stand[D.stand.length-1]);
    rp._layout.scale=rp.setBodyScale();
    var rows=[],rewardLog=[];
    rp.onReward=function(info){rewardLog.push(info.point);};
    ['L','R'].forEach(function(side){
      var isL=side==='L',p=D.pts.find(function(x){return x.side===side;});
      var action=isL?'leftraise':'rightraise';
      var cases=[[90,0,'pure90'],[75,0,'pure75'],[60,0,'pure60'],[90,-0.35,'forward90'],[60,-0.35,'forward60']];
      var out={};
      cases.forEach(function(cs){
        var lm=synth(side,cs[0],cs[1]);
        for(var k=0;k<20;k++)feed(lm,1);
        rp.beginPhase(action,10);
        rewardLog.length=0;
        rp.update(lm,action,1/15);
        out[cs[2]]={n:ndist(p,lm),hits:rp.getPhaseHits()};
      });
      feed(D.stand[0],20);
      rp.beginPhase(action,10);
      rewardLog.length=0;
      rp.update(D.stand[0],action,1/15);
      out.stand={n:ndist(p,D.stand[0]),hits:rp.getPhaseHits()};
      // 真机采集的真实动作帧重放（纯上举 vs 前划分开统计）
      var arr=isL?D.realL:D.realR;
      var pure=[],partial=[],sweep=[];
      arr.forEach(function(fr){
        if(!fr.raised)return;
        feed(fr.lm,6);
        rp.beginPhase(action,10);
        rewardLog.length=0;
        rp.update(fr.lm,action,1/15);
        var rec={n:ndist(p,fr.lm),hits:rp.getPhaseHits(),t:fr.t,dy:fr.dy,dz:fr.dz};
        if(fr.dz<-0.25) sweep.push(rec);
        else if(fr.dy<=-0.15) pure.push(rec);
        else partial.push(rec);
      });
      rows.push({side:side,rh:side==='L'?rhL:rhR,cases:out,
        realPure:{n:pure.length,hit:pure.filter(function(x){return x.hits>0;}).length,
          maxN:pure.length?Math.max.apply(null,pure.map(function(x){return x.n;})):null},
        realPartial:{n:partial.length,hit:partial.filter(function(x){return x.hits>0;}).length},
        realSweep:{n:sweep.length,hit:sweep.filter(function(x){return x.hits>0;}).length}});
    });
    // 停在纯上举 90° 姿态供实拍：刷新背景与高层 reward-canvas
    var showLm=synth('L',90,0); for(var k=0;k<20;k++)feed(showLm,1);
    rp.beginPhase('leftraise',10); rp.update(showLm,'leftraise',1/15);
    var rc=document.getElementById('reward-canvas');
    var gm=MF.App.game;
    if(gm&&gm.level&&MF.Scenes&&MF.Scenes.preloadLevel){try{await MF.Scenes.preloadLevel(gm.level);}catch(e){}}
    rp._bursts=[];
    if(gm&&gm._render){gm.state='playing';gm._render();gm.state='idle';}
    if(rc){rc.classList.add('active');rp.draw(rc,window.innerWidth,window.innerHeight);}
    return JSON.stringify({viewport:[window.innerWidth,window.innerHeight],rows:rows});
  })()`));

  const rows = result.rows;
  console.log('[i] 真机视口', result.viewport.join('x'));
  for (const r of rows) {
    const c = r.cases;
    console.log(`  [${r.side}] rh=(${r.rh.x.toFixed(3)},${r.rh.y.toFixed(3)},span=${r.rh.span.toFixed(3)}) ` +
      `纯上举90/75/60°=${c.pure90.n}/${c.pure75.n}/${c.pure60.n} 前划90/60°=${c.forward90.n}/${c.forward60.n} 站立=${c.stand.n}`);
    console.log(`      真机原始帧: 抬手到位 ${r.realPure.hit}/${r.realPure.n} (maxN=${r.realPure.maxN}) ` +
      `半抬过渡 ${r.realPartial.hit}/${r.realPartial.n} 前划 ${r.realSweep.hit}/${r.realSweep.n}`);
  }
  const pure = rows.flatMap(r => [r.cases.pure90, r.cases.pure75, r.cases.pure60]);
  const fwd = rows.flatMap(r => [r.cases.forward90, r.cases.forward60]);
  const st = rows.map(r => r.cases.stand);
  chk('真机纯上举（无前划）抬手即命中', pure.every(c => c.n <= 1 && c.hits >= 1),
    `maxN=${Math.max(...pure.map(c => c.n)).toFixed(3)} hits=${pure.filter(c => c.hits >= 1).length}/${pure.length}`);
  chk('真机前划兼容命中', fwd.every(c => c.n <= 1),
    `maxN=${Math.max(...fwd.map(c => c.n)).toFixed(3)}`);
  chk('真机站立零误触', st.every(c => c.n > 1.5 && c.hits === 0),
    `minN=${Math.min(...st.map(c => c.n)).toFixed(3)}`);
  chk('真机原始 fixture 抬手到位帧全部命中', rows.every(r => r.realPure.n > 0 && r.realPure.hit === r.realPure.n),
    rows.map(r => `${r.side}:${r.realPure.hit}/${r.realPure.n}`).join(' '));
  chk('真机 raisedHandScreen 臂展在参考区间', rows.every(r => r.rh.span > 0.05 && r.rh.span < 0.25),
    rows.map(r => r.rh.span.toFixed(3)).join(' / '));

  // 实拍真机画面
  try {
    const rect = JSON.parse(await c.ev("(function(){var q=document.querySelector('.stage').getBoundingClientRect();return JSON.stringify({x:q.left,y:q.top,width:q.width,height:q.height});})()"));
    const x = Math.max(0, Math.floor(rect.x)), y = Math.max(0, Math.floor(rect.y));
    const width = Math.max(1, Math.min(Math.ceil(rect.width), result.viewport[0] - x));
    const height = Math.max(1, Math.min(Math.ceil(rect.height), result.viewport[1] - y));
    const shot = await c.send('Page.captureScreenshot', {
      format: 'png', clip: { x, y, width, height, scale: 1 }, captureBeyondViewport: false,
    });
    const data = (shot && shot.result && shot.result.data) || (shot && shot.data);
    if (!data) throw new Error('无 data: ' + JSON.stringify(shot).slice(0, 300));
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(OUT_PNG, Buffer.from(data, 'base64'));
    console.log('[ok] 实拍已保存', OUT_PNG, `${width}x${height}`);
  } catch (e) { console.log('[..] 实拍失败', e.message); }

  const report = {
    at: new Date().toISOString(), version: VER, mode, viewport: result.viewport,
    pass, fail, rows,
  };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2));
  console.log(`\n=== 真机结果：${pass} PASS / ${fail} FAIL (mode=${mode}) ===`);
  c.ws.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL ' + (e && e.stack || e)); process.exit(1); });
