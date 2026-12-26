/**
 * verify-petal-3fix-device.cjs —— 三项修复的真机复测（L4）
 *   1. 下蹲圈下移（深蹲到位）
 *   2. 双手上举改按双肘判定
 *   3. 竖屏奖励圈宽高比补偿
 * 同时确认站立 0 误触、出框暂停帧为 0。
 *
 * 用法：node tools/qa/verify-petal-3fix-device.cjs
 * 输出：tools/qa/screen-captures/petal-3fix-*.png / petal-3fix-report.json
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const OUT_DIR = path.join(__dirname, 'screen-captures');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function listTargets() {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: 19222, path: '/json/list' }, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

async function connect() {
  const ts = await listTargets();
  const cands = ts.filter(t => t.type === 'page' && /8443/.test(t.url || ''));
  if (!cands.length) throw new Error('找不到 8443 游戏页面');
  for (const page of cands) {
    const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false });
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let id = 0; const pend = new Map();
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
    };
    const send = (method, params = {}) => new Promise((res, rej) => {
      const n = ++id;
      const t = setTimeout(() => { pend.delete(n); rej(new Error('CDP timeout: ' + method)); }, 30000);
      pend.set(n, m => { clearTimeout(t); if (m.error) rej(new Error(JSON.stringify(m.error))); else res(m.result); });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
    const ev = async expr => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error('EXC ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
      return r.result ? r.result.value : undefined;
    };
    const vis = await Promise.race([ev('document.visibilityState'), sleep(2500).then(() => 'hidden')]);
    if (vis === 'visible') return { ws, send, ev };
    ws.close();
  }
  throw new Error('无可连接的前台 8443 标签页');
}

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const cdp = await connect();
  try {
    const ver = await cdp.ev(`(function(){return JSON.stringify({
      scripts:Array.from(document.scripts).map(function(s){return s.getAttribute('src')||''}).filter(function(s){return s.indexOf('reward-points')>=0}),
      gs:MF.App.game.state,lm:MF.App.pose.lastLandmarks?MF.App.pose.lastLandmarks.length:0
    })})()`);
    console.log('[INFO] 页面:', ver);
    if (!/20261226d/.test(ver)) throw new Error('页面未加载 v=20261226d，请先刷新');

    if (JSON.parse(ver).gs !== 'playing') {
      await cdp.ev(`MF.App.showGame('hainan')`);
      await sleep(400);
      await cdp.ev(`(function(){var b=document.getElementById('mc-start-btn');if(b)b.click();return 1})()`);
      let clicked = false;
      for (let i = 0; i < 60; i++) {
        await sleep(500);
        clicked = await cdp.ev(`(function(){var b=document.getElementById('cal-start-btn');if(b&&b.onclick&&!b.disabled){b.click();return true}return false})()`);
        if (clicked) break;
      }
      for (let i = 0; i < 24; i++) {
        await sleep(500);
        if ((await cdp.ev(`MF.App.game.state`)) === 'playing') break;
      }
    }
    if ((await cdp.ev(`MF.App.game.state`)) !== 'playing') throw new Error('未进入 playing');
    console.log('[OK] 主循环 playing');

    // 冻结关卡时间线，避免等待真人期间自然走完进 result
    await cdp.ev(`(function(){var g=MF.App.game;g._segments=[{action:'squat',duration:99999}];g.segmentIndex=0;g.elapsed=0;return 1})()`);

    // 等待真人全身入镜（33 点 + 鼻尖/双踝在画面内），避免空房间误跑
    let ready = false;
    for (let i = 0; i < 300; i++) {
      const s = JSON.parse(await cdp.ev(`(function(){var lm=MF.App.pose.lastLandmarks;
        if(!lm||lm.length!==33)return JSON.stringify({ok:false});
        var nose=lm[0],al=lm[27],ar=lm[28];
        return JSON.stringify({ok:nose.y>0.10&&nose.y<0.55&&al.y>0.55&&ar.y>0.55&&al.y<0.96&&ar.y<0.96});
      })()`));
      if (s.ok) { ready = true; console.log('[OK] 真人全身入镜，33 点骨架就绪'); break; }
      await sleep(1000);
    }
    if (!ready) throw new Error('等待 300s 仍无真人全身入镜，请站到摄像头前重试');
    await sleep(2000); // 给用户 2 秒稳定站位

    await cdp.ev(`(function(){
      var el=document.getElementById('qa-action-tip');
      if(!el){el=document.createElement('div');el.id='qa-action-tip';
        el.style.cssText='position:fixed;bottom:118px;left:50%;transform:translateX(-50%);z-index:99999;'+
          'background:rgba(255,138,40,0.94);color:#fff;font:700 15px/1.35 sans-serif;'+
          'padding:8px 14px;border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,.4);'+
          'max-width:88vw;text-align:center;pointer-events:none';document.body.appendChild(el);}
      return 1})()`);

    async function runPhase(action, tip, stillSec, actSec, shotName) {
      await cdp.ev(`(function(){
        var a=MF.App,g=a.game,rp=MF.RewardPoints,p=a.pose;
        g._segments=[{action:'${action}',duration:9999}];g.segmentIndex=0;g.elapsed=0;
        if(p.lastLandmarks&&p.lastLandmarks.length===33)rp.lockLayout(p.lastLandmarks);
        a._zonePaused=false;if(g.state==='paused')g.resume();
        rp.beginPhase('${action}',9999,p.detector&&p.detector.baseline?p.detector.baseline.torsoHeight:null);
        if(p.setTargetAction)p.setTargetAction('${action}');
        document.getElementById('qa-action-tip').textContent='${tip}';return 1})()`);
      const h0 = await cdp.ev(`MF.RewardPoints.getTotalHits()`);
      let stillHits = 0, actHits = 0, maxPetals = 0, zpFrames = 0, lmFrames = 0;
      let metricMin = 9, shotTaken = false;
      const t0 = Date.now();
      while (Date.now() - t0 < (stillSec + actSec) * 1000) {
        const el = (Date.now() - t0) / 1000;
        const s = JSON.parse(await cdp.ev(`(function(){
          var rp=MF.RewardPoints,p=MF.App.pose,a=MF.App,lm=p.lastLandmarks,ref=rp._ref;
          if(!lm||lm.length!==33||!ref)return JSON.stringify({n:0});
          var th=ref.torsoH;
          var m = '${action}'==='squat'
            ? (ref.groundY-(lm[23].y+lm[24].y)/2)/th
            : Math.min((lm[13].y-ref.shoulderL.y)/th,(lm[14].y-ref.shoulderR.y)/th);
          return JSON.stringify({n:33,hits:rp.getTotalHits(),petals:rp._petals.length,zp:!!a._zonePaused,m:+m.toFixed(3),
            phase:rp._cycle&&rp._cycle.phase});})()`));
        if (s.n === 33) {
          lmFrames++;
          if (el >= stillSec) metricMin = Math.min(metricMin, s.m);
          const delta = s.hits - h0;
          if (el < stillSec) stillHits = Math.max(stillHits, delta);
          else actHits = Math.max(actHits, delta);
          maxPetals = Math.max(maxPetals, s.petals);
          if (s.zp) zpFrames++;
          if (el >= stillSec && !shotTaken && delta > 0) {
            shotTaken = true;
            await sleep(120);
            const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
            fs.writeFileSync(path.join(OUT_DIR, shotName), Buffer.from(shot.data, 'base64'));
          }
        }
        await sleep(100);
      }
      if (!shotTaken) {
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(OUT_DIR, shotName), Buffer.from(shot.data, 'base64'));
      }
      const res = { action, stillHits, actHits, maxPetals, zpFrames, lmFrames,
        metric: action === 'squat' ? 'hipHeightAboveGround(th)' : 'elbowAboveShoulder(th,min)',
        metricMin: +metricMin.toFixed(3), shot: shotName };
      console.log(`  ${action.padEnd(10)} 站立误触=${stillHits} 动作命中=${actHits} 峰值光点=${maxPetals} ` +
        `暂停帧=${zpFrames} 骨架帧=${lmFrames} ${res.metric}=${res.metricMin}`);
      return res;
    }

    console.log('\n▶ 1/3 下蹲（前 3 秒站立不动，后 10 秒深蹲到底并保持 1 秒）');
    const squat = await runPhase('squat', '深蹲：蹲到最底，让髋部进入下方圆圈，保持 1 秒', 3, 10, 'petal-3fix-squat.png');

    console.log('\n▶ 2/3 双手上举按肘判定（前 3 秒站立不动，后 10 秒双臂举过头顶并保持 1 秒）');
    const both = await runPhase('bothraise', '双臂举过头顶：让双肘进入上方两个圆圈，保持 1 秒', 3, 10, 'petal-3fix-bothraise.png');

    console.log('\n▶ 3/3 宽高比补偿测量');
    await cdp.ev(`(function(){
      var a=MF.App,g=a.game,rp=MF.RewardPoints,p=a.pose;
      g._segments=[{action:'bothraise',duration:9999}];g.segmentIndex=0;g.elapsed=0;
      rp.lockLayout(p.lastLandmarks);a._zonePaused=false;if(g.state==='paused')g.resume();
      rp.beginPhase('bothraise',9999,p.detector&&p.detector.baseline?p.detector.baseline.torsoHeight:null);
      document.getElementById('qa-action-tip').textContent='站立不动：测量奖励圈宽高比';return 1})()`);
    await sleep(700);
    const aspect = JSON.parse(await cdp.ev(`(function(){
      var rp=MF.RewardPoints,lm=MF.App.pose.lastLandmarks,rc=document.getElementById('reward-canvas');
      var w=rc.clientWidth,h=rc.clientHeight;
      var pts=['bothLeftUp','bothRightUp'].map(function(id){
        var p=rp._pointPos({id:id,anchor:id==='bothLeftUp'?'shoulderL':'shoulderR',joint:id==='bothLeftUp'?13:14,
          dx:id==='bothLeftUp'?-0.22:0.22,dy:id==='bothLeftUp'?-0.42:-0.40,rx:0.36,ry:0.36},lm);
        return p?{pxW:+(2*p.rx*w).toFixed(1),pxH:+(2*p.ry*h).toFixed(1),ratio:+((p.rx*w)/(p.ry*h)).toFixed(2)}:null;
      });
      return JSON.stringify({canvasW:w,canvasH:h,aspect:+(rp._aspect||1).toFixed(3),circles:pts});
    })()`));
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT_DIR, 'petal-3fix-aspect.png'), Buffer.from(shot.data, 'base64'));
    console.log('  画布=', aspect.canvasW + 'x' + aspect.canvasH, 'aspect=', aspect.aspect,
      '圈像素宽/高=', aspect.circles.map(c => c.pxW + 'x' + c.pxH + ' (w/h=' + c.ratio + ')').join(', '));

    await cdp.ev(`(function(){var el=document.getElementById('qa-action-tip');if(el)el.remove();return 1})()`);
    const standClean = squat.stillHits === 0 && both.stillHits === 0;
    const ratioOk = aspect.circles.every(c => c && c.ratio >= 0.75 && c.ratio <= 1.15);
    const report = {
      ts: new Date().toISOString(),
      fix: ['lowCenter dy=-0.40 rx/ry=0.30', 'bothUpper joint=elbow(13/14)', 'rx aspect compensation'],
      squat, bothraise: both, aspect,
      standNoFalseTrigger: standClean,
      aspectFixed: ratioOk,
      pass: squat.actHits > 0 && both.actHits > 0 && standClean && ratioOk && squat.zpFrames === 0 && both.zpFrames === 0,
    };
    fs.writeFileSync(path.join(OUT_DIR, 'petal-3fix-report.json'), JSON.stringify(report, null, 2));
    console.log('\n' + '='.repeat(72));
    console.log(' 三项复测结果：' + (report.pass ? '全部通过' : '存在未通过项') +
      ` | 站立零误触=${standClean} 宽高比达标=${ratioOk}`);
    console.log(' 报告：tools/qa/screen-captures/petal-3fix-report.json');
    console.log('='.repeat(72));
  } finally {
    cdp.ws.close();
  }
})().catch(err => { console.error('[FATAL]', err.message); process.exit(1); });
