/**
 * verify-retry-flow-e2e.cjs —— "再试一次"失效修复的端到端验证（真机 CDP）
 * ---------------------------------------------------------------------------
 * 复现用户场景：进关卡 → 任务卡 → 校准 → 退出 → （结果页）再试一次 → 再次校准。
 * 关键判据：第二轮 _enterCalibrate 不再抛 TypeError（旧代码 cal-video 占位消失导致），
 *           校准预览容器里恰好一个 video，骨架 canvas 已绑定，pose.onPose 已设置。
 * 不要求真人做动作：只验证初始化链路与视频搬移，摄像头启动即可。
 *
 * 前置：adb forward tcp:19222 + HTTPS 8443 + 手机 Chrome 前台
 * 用法：node tools/qa/verify-retry-flow-e2e.cjs
 */
'use strict';
const WebSocket = require('ws');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const tabs = (await (await fetch('http://127.0.0.1:19222/json')).json())
    .filter((x) => x.type === 'page' && x.url.includes('8443'));
  if (!tabs.length) { console.log('NO_TAB'); process.exit(2); }
  const ws = new WebSocket(tabs[0].webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  let id = 0; const pend = new Map(); const pageErrors = [];
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params && m.params.exceptionDetails;
      pageErrors.push((d && d.exception && d.exception.description) || (d && d.text) || 'unknown');
    }
    if (m.method === 'Log.entryAdded') {
      const e = m.params && m.params.entry;
      if (e && e.level === 'error') pageErrors.push('[console] ' + (e.text || ''));
    }
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  const send = (method, params = {}) => new Promise((res) => {
    const n = ++id; pend.set(n, res); ws.send(JSON.stringify({ id: n, method, params }));
  });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return 'ERR:' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return r.result && r.result.result ? r.result.result.value : undefined;
  };

  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  try { await send('Page.bringToFront'); } catch {}
  try {
    await send('Browser.grantPermissions', { permissions: [{ name: 'camera' }], origin: 'https://192.168.101.10:8443' });
  } catch {}

  let pass = 0, fail = 0;
  const check = (name, ok, info) => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? ' :: ' + info : ''}`);
    ok ? pass++ : fail++;
  };

  const enterCalibrate = async (round) => {
    await ev(`(function(){MF.App.showGame(MF.Levels.all[0].id);return true;})()`);
    await sleep(250);
    await ev(`(function(){var b=document.getElementById('mc-start-btn');if(b)b.click();return true;})()`);
    // 轮询窗口内记录"是否曾出现"，而非单点快照（假摄像头可能很快触发自动开始）。
    let st = null;
    const seen = { calVisible: false, videoCount1: false, videoOk: false, skSized: false, onPose: false, last: null };
    for (let i = 0; i < 20; i++) {
      await sleep(400);
      const raw = await ev(`(function(){
        var cc=document.getElementById('calibrate-card');
        var prev=document.querySelector('#calibrate-card .cal-preview');
        var vids=prev?prev.querySelectorAll('video'):[];
        var sk=document.getElementById('cal-skeleton-canvas');
        return JSON.stringify({
          calVisible: !!(cc && !cc.classList.contains('hidden')),
          videoCount: vids.length,
          videoId: vids[0]?vids[0].id:null,
          skW: sk?sk.width:0, skH: sk?sk.height:0,
          onPose: !!(MF.App.pose&&MF.App.pose.onPose),
          screen: MF.App.currentScreen,
        });
      })()`);
      try { st = JSON.parse(raw); } catch { st = null; }
      if (!st) continue;
      seen.last = st;
      if (st.calVisible) seen.calVisible = true;
      if (st.videoCount === 1) seen.videoCount1 = true;
      if (st.videoCount === 1 && st.videoId === 'cal-video') seen.videoOk = true;
      if (st.skW > 0 && st.skH > 0 && !(st.skW === 300 && st.skH === 150)) seen.skSized = true;
      if (st.onPose) seen.onPose = true;
      // 视频挂好且 onPose 已绑定 → 初始化走完，可提前结束
      if (seen.videoOk && seen.onPose) break;
    }
    console.log(`ROUND${round} SEEN=` + JSON.stringify(seen));
    return seen;
  };

  // ── 第 1 轮：进关卡 → 校准 ──────────────────────────────────────────
  pageErrors.length = 0;
  const r1 = await enterCalibrate(1);
  check('第1轮校准页可见', r1 && r1.calVisible);
  check('第1轮预览恰好一个 video', r1 && r1.videoCount1);
  check('第1轮骨架 canvas 已按容器设尺寸', r1 && r1.skSized);
  check('第1轮 onPose 已绑定', r1 && r1.onPose);
  check('第1轮无页面异常', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));

  // ── 退出（模拟退出到地图） ──────────────────────────────────────────
  await ev(`(function(){MF.App._stopPoseIfRunning();MF.App.showMap();return true;})()`);
  await sleep(400);
  check('退出后回到地图', (await ev('MF.App.currentScreen')) === 'map');

  // ── 第 2 轮：再试一次（showGame 重试） → 校准 ────────────────────────
  pageErrors.length = 0;
  const r2 = await enterCalibrate(2);
  check('第2轮校准页可见（重试）', r2 && r2.calVisible);
  check('第2轮预览恰好一个 video（重试）', r2 && r2.videoCount1);
  check('第2轮视频 id=cal-video', r2 && r2.videoOk);
  check('第2轮骨架 canvas 已按容器设尺寸（重试）', r2 && r2.skSized);
  check('第2轮 onPose 已绑定（重试）', r2 && r2.onPose);
  check('★ 第2轮无页面异常（核心判据：旧代码此处抛 TypeError）', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

  // ── 清理：复位到首页 ────────────────────────────────────────────────
  await ev(`(function(){MF.App._stopPoseIfRunning();MF.App.showHome();return true;})()`);
  await sleep(200);

  console.log('SUMMARY=' + JSON.stringify({ pass, fail, pageErrors }));
  ws.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('FATAL: ' + e.message); process.exit(1); });
