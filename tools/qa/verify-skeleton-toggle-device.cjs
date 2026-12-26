/**
 * verify-skeleton-toggle-device.cjs —— 真人骨架显示开关真机复验（L4）
 *   1. 默认关闭：#btn-skeleton-toggle 显示「骨架：关」、pose-canvas 无骨架像素、33 点识别照常
 *   2. 点击开启：显示「骨架：开」、pose-canvas 出现骨架像素
 *   3. 再次关闭：骨架像素清空
 *   4. 关闭状态下做深蹲，奖励区域与散花仍正常触发
 *
 * 用法：adb forward tcp:19222 localabstract:chrome_devtools_remote
 *       node tools/qa/verify-skeleton-toggle-device.cjs
 * 输出：tools/qa/screen-captures/skeleton-toggle-*.png / skeleton-toggle-report.json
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

const SNAPSHOT = `(function(){
  var c=document.getElementById('pose-canvas'), rc=document.getElementById('reward-canvas');
  var b=document.getElementById('btn-skeleton-toggle'), lm=MF.App.pose.lastLandmarks;
  function px(cv){ if(!cv||!cv.width||!cv.height)return 0;
    var d=cv.getContext('2d').getImageData(0,0,cv.width,cv.height).data, n=0;
    for(var i=3;i<d.length;i+=4) if(d[i]>8) n++;
    return n; }
  return JSON.stringify({
    visible:MF.App.skeletonVisible,
    btnText:b?b.textContent:'',
    pressed:b?b.getAttribute('aria-pressed'):'',
    posePixels:px(c),
    rewardPixels:px(rc),
    lm:lm?lm.length:0,
    state:MF.App.game.state,
    hits:MF.RewardPoints.getTotalHits(),
    petals:MF.RewardPoints._petals.length,
    zonePaused:!!MF.App._zonePaused
  });
})()`;

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const cdp = await connect();
  const report = { ts: new Date().toISOString(), checks: [], shots: [] };
  const check = (name, ok, detail) => {
    report.checks.push({ name, ok: !!ok, detail });
    console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail === undefined ? '' : '  ' + detail));
  };
  const shot = async name => {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT_DIR, name), Buffer.from(r.data, 'base64'));
    report.shots.push(name);
  };
  const snap = async () => JSON.parse(await cdp.ev(SNAPSHOT));

  try {
    const ver = await cdp.ev(`(function(){return JSON.stringify({
      main:Array.from(document.scripts).map(function(s){return s.getAttribute('src')||''}).filter(function(s){return s.indexOf('main.js')>=0})[0],
      css:Array.from(document.styleSheets).map(function(s){return s.href}).filter(Boolean)[0]
    })})()`);
    const v = JSON.parse(ver);
    console.log('[INFO] 版本:', ver);
    check('加载新版 main.js?v=20261226b', /20261226b/.test(v.main || ''), v.main);
    check('加载新版 style.css?v=20261226b', /20261226b/.test(v.css || ''), v.css);

    const init = await snap();
    check('默认关闭 skeletonVisible=false', init.visible === false, 'visible=' + init.visible);
    check('默认按钮文案「骨架：关」', init.btnText === '骨架：关', init.btnText);
    check('默认 aria-pressed=false', init.pressed === 'false', init.pressed);

    if (init.state !== 'playing') {
      await cdp.ev(`MF.App.showGame('hainan')`);
      await sleep(400);
      await cdp.ev(`(function(){var b=document.getElementById('mc-start-btn');if(b)b.click();return 1})()`);
      for (let i = 0; i < 60; i++) {
        await sleep(500);
        const clicked = await cdp.ev(`(function(){var b=document.getElementById('cal-start-btn');if(b&&b.onclick&&!b.disabled){b.click();return true}return false})()`);
        if (clicked) break;
      }
      for (let i = 0; i < 24; i++) {
        await sleep(500);
        if ((await cdp.ev(`MF.App.game.state`)) === 'playing') break;
      }
    }
    if ((await cdp.ev(`MF.App.game.state`)) !== 'playing') throw new Error('未进入 playing');
    console.log('[OK] 主循环 playing');

    // 冻结关卡时间线，避免等待真人期间自然走完进结果页
    await cdp.ev(`(function(){var g=MF.App.game;g._segments=[{action:'squat',duration:99999}];g.segmentIndex=0;g.elapsed=0;return 1})()`);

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
    await sleep(1500);

    // 1. 默认关闭：无骨架像素，但识别正常
    const off1 = await snap();
    check('默认关闭：pose-canvas 无骨架像素', off1.posePixels === 0, 'px=' + off1.posePixels);
    check('默认关闭：33 点识别仍正常', off1.lm === 33, 'lm=' + off1.lm);
    check('默认关闭：奖励区域层仍绘制', off1.rewardPixels > 0, 'px=' + off1.rewardPixels);
    await shot('skeleton-toggle-off.png');

    // 2. 开启：骨架像素出现
    await cdp.ev(`document.getElementById('btn-skeleton-toggle').click()`);
    await sleep(500);
    const on = await snap();
    check('开启：visible=true / 文案「骨架：开」', on.visible === true && on.btnText === '骨架：开', on.btnText);
    check('开启：aria-pressed=true', on.pressed === 'true', on.pressed);
    check('开启：pose-canvas 出现骨架像素', on.posePixels > 0, 'px=' + on.posePixels);
    await shot('skeleton-toggle-on.png');

    // 3. 再关闭：骨架像素清空
    await cdp.ev(`document.getElementById('btn-skeleton-toggle').click()`);
    await sleep(500);
    const off2 = await snap();
    check('再关闭：visible=false / 文案「骨架：关」', off2.visible === false && off2.btnText === '骨架：关', off2.btnText);
    check('再关闭：pose-canvas 骨架像素清空', off2.posePixels === 0, 'px=' + off2.posePixels);
    await shot('skeleton-toggle-off-again.png');

    // 4. 关闭状态下做深蹲，确认散花不受开关影响
    await cdp.ev(`(function(){
      var a=MF.App,g=a.game,rp=MF.RewardPoints,p=a.pose;
      g._segments=[{action:'squat',duration:9999}];g.segmentIndex=0;g.elapsed=0;
      rp.lockLayout(p.lastLandmarks);a._zonePaused=false;if(g.state==='paused')g.resume();
      rp.beginPhase('squat',9999,p.detector&&p.detector.baseline?p.detector.baseline.torsoHeight:null);
      if(p.setTargetAction)p.setTargetAction('squat');
      var el=document.getElementById('qa-action-tip');
      if(!el){el=document.createElement('div');el.id='qa-action-tip';
        el.style.cssText='position:fixed;bottom:118px;left:50%;transform:translateX(-50%);z-index:99999;'+
          'background:rgba(255,138,40,0.94);color:#fff;font:700 15px/1.35 sans-serif;'+
          'padding:8px 14px;border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,.4);'+
          'max-width:88vw;text-align:center;pointer-events:none';document.body.appendChild(el);}
      el.textContent='骨架已关闭：请深蹲到底并保持 1 秒，验证散花仍正常';
      return 1})()`);
    const h0 = await cdp.ev(`MF.RewardPoints.getTotalHits()`);
    let maxPetals = 0, zpFrames = 0;
    for (let i = 0; i < 80; i++) {
      const s = await snap();
      maxPetals = Math.max(maxPetals, s.petals);
      if (s.zonePaused) zpFrames++;
      await sleep(100);
    }
    const hits = (await cdp.ev(`MF.RewardPoints.getTotalHits()`)) - h0;
    const stillOff = await snap();
    check('关闭状态下深蹲仍触发散花', hits > 0 && maxPetals > 0, 'hits=' + hits + ' maxPetals=' + maxPetals);
    check('关闭状态下出框暂停帧为 0', zpFrames === 0, 'zp=' + zpFrames);
    check('复测过程中骨架开关保持关闭', stillOff.visible === false && stillOff.posePixels === 0, 'px=' + stillOff.posePixels);
    await shot('skeleton-toggle-squat.png');
    await cdp.ev(`(function(){var el=document.getElementById('qa-action-tip');if(el)el.remove();return 1})()`);

    report.pass = report.checks.filter(c => c.ok).length;
    report.fail = report.checks.filter(c => !c.ok).length;
    console.log(`\n结果：${report.pass} 通过 / ${report.fail} 失败`);
  } catch (e) {
    report.error = String(e && e.message || e);
    console.error('[ERROR]', report.error);
    report.pass = report.checks.filter(c => c.ok).length;
    report.fail = report.checks.filter(c => !c.ok).length + 1;
  } finally {
    fs.writeFileSync(path.join(OUT_DIR, 'skeleton-toggle-report.json'), JSON.stringify(report, null, 2));
    await cdp.send('Page.reload', { ignoreCache: true }).catch(() => {});
    cdp.ws.close();
  }
  process.exit(report.fail ? 1 : 0);
})();
