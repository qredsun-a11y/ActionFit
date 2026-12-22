/**
 * verify-zone-live-synth.cjs —— 真机页面注入合成骨架验证椭圆活动区域 + 方向语音
 * ---------------------------------------------------------------------------
 * 适用：真机在线但真人暂时不在摄像头前。不占真人体力，验证真机 Chrome 上的
 *       产品代码 g 版渲染（椭圆位置/红框/箭头）、pause/resume、真实 speechSynthesis 调用。
 * 流程：reload 禁缓存 → 启动 pose → hook lastLandmarks 注入站立 fixture →
 *       _startLevel() → 四向出框 + 回框 → 截图与语音日志。
 *
 * 用法：node tools/qa/verify-zone-live-synth.cjs
 */
'use strict';
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const OUTDIR = path.join(__dirname, 'screen-captures');

(async () => {
  console.log('=== 真机页面（合成骨架）椭圆 + 方向语音验证 ===');
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'points-walk-2026-12-21.json'), 'utf8'));
  const stand = fixture.frames.find(f => f.still).p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] }));

  const tabs = await (await fetch('http://127.0.0.1:19222/json/list')).json();
  const t = tabs.find(x => x.type === 'page' && x.url.includes('8443'));
  if (!t) { console.log('FAIL 未找到 8443 页面'); process.exit(2); }
  const w = new WebSocket(t.webSocketDebuggerUrl, { perMessageDeflate: false });
  let id = 0;
  const pend = {};
  w.on('message', d => { const m = JSON.parse(d); if (m.id && pend[m.id]) { pend[m.id](m); delete pend[m.id]; } });
  await new Promise(r => w.on('open', r));
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    pend[i] = m => m.error ? rej(new Error(method + ': ' + JSON.stringify(m.error))) : res(m.result);
    w.send(JSON.stringify({ id: i, method, params }));
  });
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('EVAL: ' + JSON.stringify(r.exceptionDetails.exception));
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
  // ★ Android Chrome 勿设 setDeviceMetricsOverride（会使 CSS 规则失效、截图陈旧）
  let loaded = false;
  // Android Chrome 偶发 reload 后样式表被标为 opaque（cssRules 不可读、CSS 不生效），重试直到样式生效
  for (let k = 1; k <= 5; k++) {
    await send('Emulation.clearDeviceMetricsOverride');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    await sleep(2500);
    try {
      loaded = await ev("!!(window.MF && MF.App && MF.App._startLevel && MF.RewardPoints && MF.RewardPoints.zoneDelta) && document.styleSheets[0].cssRules.length > 0");
    } catch (e) { loaded = false; }
    if (loaded) { console.log(`[css] 第 ${k} 次加载生效`); break; }
  }
  const src = await ev("(function(){var s=document.querySelector('script[src*=\"reward-points\"]');return s&&s.src;})()");
  chk('h 版产品代码已加载', loaded && /20261222h/.test(src || ''), src);

  // hook 语音（记录 + 保留真实发声）
  await ev(`(function(){
    var V=MF.Voice; window.__zoneVoiceLog=[];
    if(V){ var orig=V.speak.bind(V); V.speak=function(text,opts){ window.__zoneVoiceLog.push({t:Math.round(performance.now()),text:text}); return orig(text,opts); }; }
  })()`);

  // 启动 pose（若未运行）
  await ev("(async function(){ var p=MF.App.pose; if(!p.running) await p.start(); })()");
  for (let i = 0; i < 30; i++) {
    const run = await ev("!!(MF.App.pose && MF.App.pose.running && MF.App.pose.video)");
    if (run) break;
    await sleep(500);
  }
  // 注入站立骨架：覆盖 getter，MediaPipe 的真实空结果写回闭包 real
  await ev(`(function(){
    var p=MF.App.pose, D=${JSON.stringify(stand)};
    window.__zoneInject={dx:0,dy:0};
    Object.defineProperty(p,'lastLandmarks',{
      configurable:true,
      get:function(){
        var dx=window.__zoneInject.dx, dy=window.__zoneInject.dy;
        return D.map(function(q){return {x:q.x+dx,y:q.y+dy,z:q.z,visibility:q.visibility};});
      },
      set:function(v){}
    });
  })()`);

  await ev("(function(){ MF.App.showGame('jiangnan'); MF.App._startLevel(); })()");
  let ready = false, state = null;
  for (let i = 0; i < 60; i++) {
    state = await ev("(function(){var g=MF.App.game,gl=MF.GLBAvatar,rp=MF.RewardPoints;return {gs:g&&g.state,gl:!!(gl&&gl.isReady&&gl.isReady()&&gl._visible),lay:!!(rp&&rp._layout),zc:rp&&rp._layout&&rp._layout.zoneCenter};})()");
    if (state.gs === 'playing' && state.gl && state.lay && state.zc) { ready = true; break; }
    await sleep(500);
  }
  chk('关卡 playing + 模型 ready + 椭圆中心锁定', ready, JSON.stringify(state));
  if (!ready) { await shot('zone-live-synth-diag.png'); w.close(); process.exit(2); }
  const rootBase = await ev("(function(){var g=MF.GLBAvatar;return g.rootScreenBase();})()");
  chk('椭圆中心 = 模型脚底基准', state.zc && rootBase &&
    Math.abs(state.zc.x - rootBase.x) < 1e-4 && Math.abs(state.zc.y - rootBase.y) < 1e-4,
    `zoneCenter=${JSON.stringify(state.zc)} rootBase=${JSON.stringify(rootBase)}`);
  await sleep(300);
  await shot('zone-live-normal.png');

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
      chk('回框恢复 + 欢迎语音', r.gs === 'playing' && r.inside === true &&
        r.voices.some(v => /欢迎回来/.test(v.text)), JSON.stringify(r));
      await shot('zone-live-return.png');
    } else {
      const expect = { left: /请往右移/, right: /请往左移/, back: /请往后退/, front: /请往前走/ }[name];
      chk(`${name} 出框暂停 + 方向语音`, r.gs === 'paused' && r.inside === false &&
        r.voices.some(v => expect.test(v.text)), JSON.stringify(r));
      if (name === 'left') await shot('zone-live-out.png');
    }
  }
  console.log('\n--- 真机语音记录 ---');
  (await ev('window.__zoneVoiceLog')).forEach(v => console.log(`  ${v.t}ms: ${v.text}`));
  console.log(`\n=== 结果：${pass} PASS / ${fail} FAIL ===`);
  w.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e.message || e); process.exit(2); });
