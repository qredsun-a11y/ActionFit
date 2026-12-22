/**
 * verify-zone-live.cjs —— 真机验证模型站位椭圆活动区域 + 方向语音
 * ---------------------------------------------------------------------------
 * 前置：adb forward tcp:19222 localabstract:chrome_devtools_remote，
 *       HTTPS 8443 在跑，手机 Chrome 前台且真人站到摄像头前 1.5~2m。
 * 流程：
 *   1) 禁缓存 reload 到 ?v=20261222g，核对 zoneDelta/_ensureZoneCenter 已加载
 *   2) hook MF.Voice.speak 记录播报文案（不拦截真实发声）
 *   3) showGame('jiangnan') → 点 mc-start-btn → 等校准完成与模型 ready
 *   4) 注入四向偏移骨架（左/右/前/后出框 + 回框），检查 pause/resume、
 *      椭圆中心、红框箭头、方向语音，并截图留证
 *   5) 恢复真机骨架注入
 *
 * 用法：node tools/qa/verify-zone-live.cjs
 */
'use strict';
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const OUTDIR = path.join(__dirname, 'screen-captures');

(async () => {
  console.log('=== 真机椭圆活动区域 + 方向语音验证 ===');
  const tabs = await (await fetch('http://127.0.0.1:19222/json/list')).json();
  const t = tabs.find(x => x.type === 'page' && x.url.includes('8443'));
  if (!t) { console.log('FAIL 未找到 8443 页面'); process.exit(2); }
  const w = new WebSocket(t.webSocketDebuggerUrl, { perMessageDeflate: false });
  let id = 0;
  const pend = {};
  w.on('message', d => {
    const m = JSON.parse(d);
    if (m.id && pend[m.id]) { pend[m.id](m); delete pend[m.id]; }
  });
  await new Promise(r => w.on('open', r));
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    pend[i] = m => m.error ? rej(new Error(method + ': ' + JSON.stringify(m.error))) : res(m.result);
    w.send(JSON.stringify({ id: i, method, params }));
  });
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('EVAL: ' + JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  const shot = async name => {
    const s = await send('Page.captureScreenshot', { format: 'png' });
    if (s && s.data) {
      const p = path.join(OUTDIR, name);
      fs.writeFileSync(p, Buffer.from(s.data, 'base64'));
      console.log('[shot]', p);
    }
  };

  let pass = 0, fail = 0;
  const chk = (name, ok, detail) => {
    ok ? pass++ : fail++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
  };

  await send('Page.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  let loaded = false;
  // ★ Android Chrome 勿设 setDeviceMetricsOverride；且偶发 reload 后样式表不生效，重试直到 cssRules 可读
  for (let k = 1; k <= 5; k++) {
    await send('Emulation.clearDeviceMetricsOverride');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    await sleep(2500);
    try {
      loaded = await ev("!!(window.MF && MF.App && MF.App.showGame && MF.RewardPoints && MF.RewardPoints.zoneDelta && MF.RewardPoints._ensureZoneCenter) && document.styleSheets[0].cssRules.length > 0");
    } catch (e) { loaded = false; }
    if (loaded) { console.log(`[css] 第 ${k} 次加载生效`); break; }
  }
  const src = await ev("(function(){var s=document.querySelector('script[src*=\"reward-points\"]');return s&&s.src;})()");
  chk('h 版产品代码已加载', loaded && /20261222h/.test(src || ''), src);

  // hook 语音（记录+保留真实发声）
  await ev(`(function(){
    var V=MF.Voice; if(!V) return;
    window.__zoneVoiceLog=[];
    var orig=V.speak.bind(V);
    V.speak=function(text,opts){ window.__zoneVoiceLog.push({t:Math.round(performance.now()),text:text,opts:opts||{}}); return orig(text,opts); };
  })()`);

  // 进入关卡（复用真机流程：任务卡 → 校准）
  await ev("(function(){ MF.App.showGame('jiangnan'); })()");
  await sleep(500);
  await ev("(function(){ var b=document.getElementById('mc-start-btn'); if(b) b.click(); })()");
  let ready = false, state = null;
  for (let i = 0; i < 90; i++) {
    const r = await ev("(function(){var p=MF.App.pose,g=MF.App.game,gl=MF.GLBAvatar,rp=MF.RewardPoints;return {run:!!(p&&p.running),lm:p&&p.lastLandmarks&&p.lastLandmarks.length,gl:!!(gl&&gl.isReady&&gl.isReady()&&gl._visible),gs:g&&g.state,lay:!!(rp&&rp._layout),zc:rp&&rp._layout&&rp._layout.zoneCenter};})()");
    state = r;
    if (r.run && r.lm === 33 && r.gl && (r.gs === 'playing' || r.gs === 'countdown') && r.lay) { ready = true; break; }
    await sleep(500);
  }
  chk('校准 + 模型 ready + lockLayout', ready, JSON.stringify(state));
  if (!ready) {
    const diag = await ev(`(function(){var a=MF.App,p=a.pose;return {
      calText:(document.getElementById('cal-text')||{}).textContent,
      calStatus:(document.getElementById('cal-status')||{}).textContent,
      poseVideo:p&&p.video&&{id:p.video.id,w:p.video.videoWidth,h:p.video.videoHeight,rs:p.video.readyState},
      videos:[].slice.call(document.querySelectorAll('video')).map(v=>({id:v.id,w:v.videoWidth,h:v.videoHeight,rs:v.readyState})),
      gs:a.game&&a.game.state, run:p&&p.running, lm:p&&p.lastLandmarks&&p.lastLandmarks.length
    };})()`);
    console.log('DIAG', JSON.stringify(diag));
    await shot('zone-live-diag.png');
    console.log('真机链路未就绪（请确认手机亮度/真人站到摄像头前 1.5~2m）');
    w.close(); process.exit(2);
  }

  // 等模型 ready 后 zoneCenter 惰性锁定
  let zoneCenter = null;
  for (let i = 0; i < 10; i++) {
    zoneCenter = await ev("(function(){var rp=MF.RewardPoints;rp._ensureZoneCenter();return rp._layout&&rp._layout.zoneCenter;})()");
    if (zoneCenter) break;
    await sleep(300);
  }
  const rootBase = await ev("(function(){var g=MF.GLBAvatar;return g&&g.rootScreenBase&&g.rootScreenBase();})()");
  chk('椭圆中心锁定为模型脚底基准', zoneCenter && rootBase &&
    Math.abs(zoneCenter.x - rootBase.x) < 1e-4 && Math.abs(zoneCenter.y - rootBase.y) < 1e-4,
    `zoneCenter=${JSON.stringify(zoneCenter)} rootBase=${JSON.stringify(rootBase)}`);

  // 不干预游戏时间线，直接拍正常态椭圆
  await sleep(300);
  await shot('zone-live-normal.png');

  // 注入骨架平移：hook pose.lastLandmarks getter/setter
  await ev(`(function(){
    var p=MF.App.pose;
    window.__zoneInject=null;
    var desc=Object.getOwnPropertyDescriptor(p,'lastLandmarks');
    var real=desc && desc.value;
    Object.defineProperty(p,'lastLandmarks',{
      configurable:true,
      get:function(){ if(window.__zoneInject && real && real.length===33){
        var dx=window.__zoneInject.dx, dy=window.__zoneInject.dy;
        return real.map(function(q){ return {x:q.x+dx,y:q.y+dy,z:q.z,visibility:q.visibility}; });
      } return real; },
      set:function(v){ real=v; }
    });
  })()`);

  const cases = [
    ['left', -0.25, 0], ['right', 0.25, 0], ['back', 0, 0.25], ['front', 0, -0.25], ['return', 0, 0]
  ];
  for (const [name, dx, dy] of cases) {
    await ev(`(function(){ window.__zoneInject={dx:${dx},dy:${dy}}; })()`);
    await sleep(2700);   // > 2.5s 方向语音节流
    const r = await ev(`(function(){var rp=MF.RewardPoints,g=MF.App.game;
      return {gs:g&&g.state,inside:rp._zoneInside,dir:rp._zoneDir&&rp._zoneDir.text,
        voices:window.__zoneVoiceLog.slice(-3)};})()`);
    if (name === 'return') {
      chk('回框自动恢复 + 欢迎语音', r.gs === 'playing' && r.inside === true &&
        r.voices.some(v => /欢迎回来/.test(v.text)), JSON.stringify(r));
    } else {
      const expect = { left: /请往右移/, right: /请往左移/, back: /请往后退/, front: /请往前走/ }[name];
      chk(`${name} 出框暂停 + 方向语音`, r.gs === 'paused' && r.inside === false &&
        r.voices.some(v => expect.test(v.text)), JSON.stringify(r));
      if (name === 'left') await shot('zone-live-out.png');
    }
  }
  const allVoices = await ev('window.__zoneVoiceLog');
  console.log('\n--- 语音记录 ---');
  allVoices.forEach(v => console.log(`  ${v.t}ms: ${v.text}`));
  await ev("(function(){ window.__zoneInject=null; })()");
  console.log(`\n=== 结果：${pass} PASS / ${fail} FAIL ===`);
  w.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e.message || e); process.exit(2); });
