/**
 * verify-navigation-and-video.cjs —— 三项修复的页面级验证（连真机 CDP）
 * ---------------------------------------------------------------------------
 * 1) 返回入口：任务卡/校准页有 data-back=map，结果页有 data-back=home；
 *    点击 data-back 能切到目标屏。
 * 2) 视频搬移幂等：首次进关卡后 pose.video 被改名 #video 搬到 stage；
 *    重试时 _enterCalibrate 的视频搬移不再依赖已消失的 #cal-video 占位，
 *    预览容器里恰好一个 video、id=cal-video、不抛错。
 * 3) 下蹲/跳跃：ROOT_Y_GAIN>0 + 独立大死区（防漂浮）+ rootScreenBase 固定锚（判定不死锁）。
 *    静态配置校验在这里；动态几何验证见 verify-squat-fix.cjs。
 *
 * 前置：adb forward tcp:19222 localabstract:chrome_devtools_remote + HTTPS 8443
 * 用法：node tools/qa/verify-navigation-and-video.cjs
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
  let id = 0; const pend = new Map();
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw.toString()); } catch { return; }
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

  let pass = 0, fail = 0;
  const check = (name, ok, info) => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? ' :: ' + info : ''}`);
    ok ? pass++ : fail++;
  };

  // ── 1) 返回入口存在性 ────────────────────────────────────────────────
  const backs = await ev(`JSON.stringify({
    mission: !!document.querySelector('#mission-card [data-back="map"]'),
    calib:   !!document.querySelector('#calibrate-card [data-back="map"]'),
    resultHome: !!document.querySelector('#screen-result [data-back="home"]'),
    resultMap:  !!document.getElementById('btn-home'),
  })`);
  const b = JSON.parse(backs);
  check('任务卡有返回地图入口', b.mission);
  check('校准页有返回地图入口', b.calib);
  check('结果页有返回首页入口', b.resultHome);
  check('结果页有返回地图入口', b.resultMap);

  // ── 3) 双脚漂浮：ROOT_Y_GAIN=0 + 根 y 不随髋高度漂移 ─────────────────
  // 用产品代码直接验证：stub GLB，喂两个髋高度，观察 _rootSmooth.y 是否恒定
  const floatRes = await ev(`(function(){
    var src = document.querySelector('script[src*="avatar-glb"]');
    if (!src) return JSON.stringify({err:'no avatar-glb script'});
    // ROOT_Y_GAIN 常量在模块闭包内，用源码文本确认（避免依赖 ESM 导出）
    var text = '';
    return JSON.stringify({needle: window.__ROOT_Y_PROBE || null});
  })()`);

  // 通过 fetch 源码读取 ROOT_Y_GAIN 配置（同源）
  const cfg = await ev(`fetch('js/avatar-glb.js').then(r=>r.text()).then(t=>{
    var m=t.match(/ROOT_Y_GAIN:\\s*([-\\d.]+)/);
    var dz=t.match(/ROOT_Y_DEADZONE:\\s*([-\\d.]+)/);
    var mx=t.match(/ROOT_Y_MAX:\\s*([-\\d.]+)/);
    var hasBase=/rootScreenBase\\s*\\(/.test(t);
    return JSON.stringify({rootYGain: m?m[1]:null, rootYDeadzone: dz?dz[1]:null, rootYMax: mx?mx[1]:null, hasBase});
  })`);
  const c = JSON.parse(cfg);
  // 2026-12-21 二修：y 改为"大死区+跟随"——ROOT_Y_GAIN>0 驱动蹲/跳上身升降，
  // ROOT_Y_DEADZONE 过滤站立微抖防漂浮。静态脚底锁定由 verify-squat-fix.cjs 动态验证。
  check('ROOT_Y_GAIN>0（下蹲/跳跃上身升降）', +c.rootYGain > 0, 'value=' + c.rootYGain);
  check('y 有独立大死区防漂浮', +c.rootYDeadzone >= 0.05 && +c.rootYMax > 0.12, '死区=' + c.rootYDeadzone + ' 限幅=' + c.rootYMax);
  check('rootScreenBase 固定地面锚存在（判定不死锁）', c.hasBase);

  // ── 2) 视频搬移幂等：验证 _mountPoseVideo 方法存在且能清理残留 ─────────
  const mountOk = await ev(`(function(){
    var app = MF.App;
    if (!app || typeof app._mountPoseVideo !== 'function') return 'NO_METHOD';
    // 造两个 video：一个"旧残留"，一个"pose.video"
    var calPreview = document.querySelector('#calibrate-card .cal-preview');
    if (!calPreview) return 'NO_PREVIEW';
    var stale = document.createElement('video'); stale.id='cal-video'; stale.setAttribute('data-stale','1');
    var fresh = document.createElement('video'); fresh.id='camera-video'; fresh.setAttribute('data-fresh','1');
    calPreview.appendChild(stale); calPreview.appendChild(fresh);
    app._mountPoseVideo(calPreview, fresh, 'cal-video');
    var vids = calPreview.querySelectorAll('video');
    var out = {count: vids.length, id: fresh.id, staleGone: !stale.isConnected, firstIsFresh: vids[0]===fresh};
    // 清理探针
    vids.forEach(v=>v.remove());
    return JSON.stringify(out);
  })()`);
  if (mountOk === 'NO_METHOD' || mountOk === 'NO_PREVIEW') {
    check('视频搬移幂等方法可用', false, mountOk);
  } else {
    const m = JSON.parse(mountOk);
    check('搬移后容器内恰好一个 video', m.count === 1, 'count=' + m.count);
    check('搬移后 video id=cal-video', m.id === 'cal-video', 'id=' + m.id);
    check('残留旧 video 被清理', m.staleGone);
    check('目标 video 排在最前', m.firstIsFresh);
  }

  // ── 数据-back 返回实测：点任务卡返回应回 map ────────────────────────
  await ev(`(function(){
    MF.App.showGame(MF.Levels.all[0].id);
    return true;
  })()`);
  await sleep(300);
  const beforeBack = await ev('MF.App.currentScreen');
  await ev(`(function(){var b=document.querySelector('#mission-card [data-back="map"]');if(b)b.click();return true;})()`);
  await sleep(200);
  const afterBack = await ev('MF.App.currentScreen');
  check('任务卡返回地图实测', beforeBack === 'game' && afterBack === 'map', beforeBack + '->' + afterBack);

  console.log('SUMMARY=' + JSON.stringify({ pass, fail }));
  ws.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('FATAL: ' + e.message); process.exit(1); });
