/**
 * verify-petal-device.cjs —— Android 真机 · 散花奖励玩法真人验收（L4）
 * ===========================================================================
 * 前置条件（见 tools/qa/README.md）：
 *   - 手机与电脑同 WiFi，运行 `powershell -ExecutionPolicy Bypass -File run-https.ps1`
 *   - 手机 Chrome 打开 https://<本机IP>:8443 并信任自签证书
 *   - adb devices 有设备，且已建立转发：
 *       adb forward --remove-all && adb forward tcp:19222 localabstract:chrome_devtools_remote
 *   - 手机 Chrome 在前台，真人站 1.5~2m 全身入镜
 *
 * 用法：node tools/qa/verify-petal-device.cjs [--sec=8]
 * 输出：tools/qa/screen-captures/petal-device-report.json
 *       tools/qa/screen-captures/petal-device-shot.png
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');

const PORT = 19222;
const SEC = (() => {
  const m = process.argv.find(a => /^--sec=/.test(a));
  return m ? Math.max(4, parseFloat(m.split('=')[1])) : 8;
})();
const OUT_DIR = path.join(__dirname, 'screen-captures');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const ACTIONS = [
  { id: 'walk',       tip: '1/8 原地走：左右脚交替抬高，踩进脚下发光区域' },
  { id: 'run',        tip: '2/8 原地跑：左右脚快速交替抬高' },
  { id: 'jump',       tip: '3/8 向上跳：让鼻尖碰到头顶上方区域' },
  { id: 'squat',      tip: '4/8 深蹲：髋部下沉碰到下方区域' },
  { id: 'armstretch', tip: '5/8 双臂水平展开：双手同时进入左右两侧区域' },
  { id: 'leftraise',  tip: '6/8 左臂竖直上举过头顶，保持 1 秒以上' },
  { id: 'rightraise', tip: '7/8 右臂竖直上举过头顶，保持 1 秒以上' },
  { id: 'bothraise',  tip: '8/8 双臂同时竖直上举过头顶，保持 1 秒以上' },
];

function listTargets() {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: '/json/list' }, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

async function connect() {
  const ts = await listTargets();
  const cands = ts.filter(t => t.type === 'page' && /8443/.test(t.url || ''));
  if (!cands.length) throw new Error('找不到 8443 游戏页面，请先在手机 Chrome 打开游戏');
  // 手机 Chrome 可能同时开多个同地址标签页；后台 tab 的 rAF 会被冻结，
  // 必须选 document.visibilityState === 'visible' 的前台 tab。
  let fallback = null;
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
    let vis = 'hidden';
    try { vis = await Promise.race([ev('document.visibilityState'), sleep(3000).then(() => 'hidden')]); } catch (e) {}
    if (vis === 'visible') {
      console.log('[INFO] 已连接前台标签页:', page.url.slice(0, 80));
      return { ws, send, ev };
    }
    fallback = { ws, send, ev };
  }
  if (fallback) return fallback;
  throw new Error('无可连接的 8443 标签页');
}

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const cdp = await connect();
  try {
    const pre = await cdp.ev(`(function(){
      var ids=['video','pose-canvas','reward-canvas','game-canvas','three-canvas','gender-picker','result-geo-card'];
      var has={}; ids.forEach(function(i){has[i]=!!document.getElementById(i)});
      return JSON.stringify({has:has, reward:!!(window.MF&&MF.RewardPoints),
        scripts:Array.from(document.scripts).map(function(s){return s.src||''}).filter(Boolean)});
    })()`);
    const info = JSON.parse(pre);
    console.log('='.repeat(72));
    console.log(' 真机 L4 验收 · 八动作逐个验证（纯真人骨架 + 散花奖励）');
    console.log('='.repeat(72));
    if (!info.has['video'] || !info.has['pose-canvas'] || !info.has['reward-canvas'] || !info.reward) {
      throw new Error('页面未加载新版本：' + pre);
    }
    if (info.has['game-canvas'] || info.has['three-canvas'] || info.has['gender-picker'] || info.has['result-geo-card']) {
      throw new Error('页面仍存在已移除元素：' + pre);
    }
    console.log('[OK] 页面结构符合新分支，无背景/模型/性别选择/地理卡片');

    // 确保 rAF 主循环活着（result 状态下仅改 state 不会复活循环）
    const st = JSON.parse(await cdp.ev(`(function(){
      var a=MF.App,g=a&&a.game,p=a&&a.pose;
      return JSON.stringify({gs:g&&g.state,screen:a&&a.currentScreen,lm:p&&p.lastLandmarks?p.lastLandmarks.length:0,
        zone:MF.RewardPoints&&MF.RewardPoints._zoneInside,base:p&&p.detector&&p.detector.baseline?p.detector.baseline.torsoHeight:null});
    })()`));
    console.log('[INFO] 初始状态:', JSON.stringify(st));
    if (st.gs !== 'playing') {
      console.log('[INFO] 干净重开首关...');
      await cdp.ev(`MF.App.showGame('hainan')`);
      await sleep(400);
      await cdp.ev(`(function(){var b=document.getElementById('mc-start-btn');if(b)b.click();return 1})()`);
      // 真机 MediaPipe 首次初始化需 15s+，cal-start-btn.onclick 在 pose.start() 完成后才绑定
      let clicked = false;
      for (let i = 0; i < 60; i++) {
        await sleep(500);
        clicked = await cdp.ev(`(function(){var b=document.getElementById('cal-start-btn');if(b&&b.onclick&&!b.disabled){b.click();return true}return false})()`);
        if (clicked) break;
      }
      console.log('[INFO] 跳过校准按钮已点击=' + clicked);
      for (let i = 0; i < 24; i++) {
        await sleep(500);
        const gs = await cdp.ev(`MF.App.game.state`);
        if (gs === 'playing') break;
      }
    }
    const gs0 = await cdp.ev(`MF.App.game.state`);
    if (gs0 !== 'playing') throw new Error('主循环未进入 playing，当前=' + gs0);
    console.log('[OK] 主循环 playing，真人骨架=' + st.lm + ' 点');

    // 注入大号动作提示条，便于真机按节奏配合（仅测试期显示，结束后移除）
    await cdp.ev(`(function(){
      var el=document.getElementById('qa-action-tip');
      if(!el){el=document.createElement('div');el.id='qa-action-tip';
        el.style.cssText='position:fixed;top:96px;left:50%;transform:translateX(-50%);z-index:99999;'+
          'background:rgba(255,138,40,0.96);color:#fff;font:700 18px/1.4 sans-serif;'+
          'padding:10px 18px;border-radius:12px;box-shadow:0 4px 16px rgba(0,0,0,.4);'+
          'max-width:90vw;text-align:center;pointer-events:none';document.body.appendChild(el);}
      return 1})()`);

    const results = [];
    for (const act of ACTIONS) {
      console.log('\n▶ ' + act.tip + '  （' + SEC + ' 秒）');
      // 把当前段锁定为该动作，保证 game._tick 与 main._skeletonLoop 的 action 一致
      await cdp.ev(`(function(){
        var a=window.MF&&MF.App, g=a&&a.game, rp=window.MF&&MF.RewardPoints, p=a&&a.pose;
        if(!g||!rp) return;
        var det=p&&p.detector, lm=p&&p.lastLandmarks;
        g._segments=[{action:'${act.id}',duration:9999}];
        g.segmentIndex=0; g.elapsed=0;
        // 以当前真人站位锚定活动区，防止校准位置偏差导致验证中途出框暂停
        if(lm&&lm.length===33&&rp.lockLayout)rp.lockLayout(lm);
        if(a._zonePaused&&g.resume)g.resume();
        rp.beginPhase('${act.id}',9999,det&&det.baseline?det.baseline.torsoHeight:null);
        if(p&&p.setTargetAction)p.setTargetAction('${act.id}');
        var tip=document.getElementById('qa-action-tip'); if(tip)tip.textContent='${act.tip}';
      })()`);
      const t0 = Date.now();
      let hits0 = await cdp.ev(`MF.RewardPoints.getTotalHits()`);
      let hits = 0, sawFading = 0, sawHidden = 0, sawShown = 0, maxPetals = 0, lmFrames = 0;
      let moveSpan = 0, first = null, zoneFrames = 0, zonePausedFrames = 0;
      while (Date.now() - t0 < SEC * 1000) {
        const snap = await cdp.ev(`(function(){
          var rp=window.MF&&MF.RewardPoints, p=window.MF&&MF.App&&MF.App.pose, a=MF.App;
          var lm=p&&p.lastLandmarks;
          return JSON.stringify({n:lm?lm.length:0,
            pts:lm?[15,16,27,28,0].map(function(k){return lm[k]?[lm[k].x,lm[k].y]:null}):null,
            hits:rp?rp.getTotalHits():0, ph:rp&&rp._cycle?rp._cycle.phase:null,
            petals:rp?rp._petals.length:0, zone:rp?rp._zoneInside:false,
            zp:!!a._zonePaused, gs:a.game&&a.game.state});
        })()`);
        const s = JSON.parse(snap);
        if (s.n === 33) {
          lmFrames++;
          if (s.pts && s.pts.every(Boolean)) {
            if (!first) first = s.pts;
            for (let k = 0; k < s.pts.length; k++) {
              moveSpan = Math.max(moveSpan, Math.abs(s.pts[k][0] - first[k][0]), Math.abs(s.pts[k][1] - first[k][1]));
            }
          }
        }
        if (s.zone) zoneFrames++;
        if (s.zp) zonePausedFrames++;
        hits = s.hits - hits0;
        maxPetals = Math.max(maxPetals, s.petals);
        if (s.ph === 'fading') sawFading++;
        if (s.ph === 'hidden') sawHidden++;
        if (s.ph === 'shown') sawShown++;
        await sleep(100);
      }
      const ok = lmFrames > 10 && hits > 0 && maxPetals > 0 && sawFading > 0;
      results.push({ action: act.id, hits, maxPetals, sawFading, sawHidden, sawShown,
        lmFrames, moveSpan: +moveSpan.toFixed(3), zoneFrames, zonePausedFrames, ok });
      console.log(`  ${ok ? '✓' : '✗'} ${act.id.padEnd(11)} 散花触发=${hits} 峰值光点=${maxPetals} ` +
        `淡出/隐藏/重现帧=${sawFading}/${sawHidden}/${sawShown} 骨架帧=${lmFrames} 位移=${moveSpan.toFixed(3)}`);
    }

    await cdp.ev(`(function(){var el=document.getElementById('qa-action-tip');if(el)el.remove();return 1})()`);
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT_DIR, 'petal-device-shot.png'), Buffer.from(shot.data, 'base64'));
    const report = { ts: new Date().toISOString(), sec: SEC, results,
      pass: results.filter(r => r.ok).length, total: results.length };
    fs.writeFileSync(path.join(OUT_DIR, 'petal-device-report.json'), JSON.stringify(report, null, 2));
    console.log('\n' + '='.repeat(72));
    console.log(` 真机结果：${report.pass} / ${report.total} 动作通过`);
    console.log(' 报告：tools/qa/screen-captures/petal-device-report.json');
    console.log('='.repeat(72));
  } finally {
    cdp.ws.close();
  }
})().catch(err => {
  console.error('[FATAL]', err.message);
  process.exit(1);
});
