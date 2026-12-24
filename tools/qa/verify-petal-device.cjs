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
  const page = ts.find(t => t.type === 'page' && /8443/.test(t.url || ''));
  if (!page) throw new Error('找不到 8443 游戏页面，请先在手机 Chrome 打开游戏');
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
  return { ws, send, ev };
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
    console.log(' 真机 L4 验收 · 纯真人骨架 + 散花奖励');
    console.log('='.repeat(72));
    if (!info.has['video'] || !info.has['pose-canvas'] || !info.has['reward-canvas'] || !info.reward) {
      throw new Error('页面未加载新版本：' + pre);
    }
    if (info.has['game-canvas'] || info.has['three-canvas'] || info.has['gender-picker'] || info.has['result-geo-card']) {
      throw new Error('页面仍存在已移除元素：' + pre);
    }
    console.log('[OK] 页面结构符合新分支，无背景/模型/性别选择/地理卡片');

    const results = [];
    for (const act of ACTIONS) {
      console.log('\n▶ ' + act.tip + '  （' + SEC + ' 秒）');
      // 强制进入当前动作阶段（不绕过真人骨架采集，只切换任务提示）
      await cdp.ev(`(function(){
        var g=window.MF&&MF.Game, rp=window.MF&&MF.RewardPoints;
        if(!g||!rp) return;
        if(g.state!=='playing'){ g.state='playing'; }
        var det=MF.App&&MF.App.pose&&MF.App.pose.detector;
        rp.beginPhase('${act.id}', ${SEC + 4}, det&&det.baseline?det.baseline.torsoHeight:null);
        var goal=document.getElementById('goal-bubble'); if(goal) goal.textContent='${act.tip}';
      })()`);
      const t0 = Date.now();
      let hits = 0, sawFading = 0, sawHidden = 0, sawShown = 0, maxPetals = 0, lmFrames = 33, moveSpan = 0;
      let firstX = null, lastX = null;
      while (Date.now() - t0 < SEC * 1000) {
        const snap = await cdp.ev(`(function(){
          var rp=window.MF&&MF.RewardPoints, p=window.MF&&MF.App&&MF.App.pose;
          var lm=p&&p.lastLandmarks;
          return JSON.stringify({n:lm?lm.length:0, x:lm&&lm[15]?lm[15].x:null,
            hits:rp?rp.getTotalHits():0, ph:rp&&rp._cycle?rp._cycle.phase:null,
            petals:rp?rp._petals.length:0, th:rp&&rp._ref?rp._ref.torsoH:null});
        })()`);
        const s = JSON.parse(snap);
        if (s.n === 33) {
          lmFrames++;
          if (s.x != null) {
            if (firstX == null) firstX = s.x;
            lastX = s.x;
            moveSpan = Math.max(moveSpan, Math.abs(s.x - firstX));
          }
        }
        hits = s.hits;
        maxPetals = Math.max(maxPetals, s.petals);
        if (s.ph === 'fading') sawFading++;
        if (s.ph === 'hidden') sawHidden++;
        if (s.ph === 'shown') sawShown++;
        await sleep(100);
      }
      const ok = lmFrames > 10 && maxPetals > 0 && sawFading > 0 && sawHidden > 0 && sawShown > 0;
      results.push({ action: act.id, hits, maxPetals, sawFading, sawHidden, sawShown,
        lmFrames, moveSpan: +moveSpan.toFixed(3), ok });
      console.log(`  ${ok ? '✓' : '✗'} ${act.id.padEnd(11)} 散花触发=${hits} 峰值光点=${maxPetals} ` +
        `淡出/隐藏/重现帧=${sawFading}/${sawHidden}/${sawShown} 骨架帧=${lmFrames}`);
    }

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
