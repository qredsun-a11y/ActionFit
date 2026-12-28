/**
 * verify-multiperson-lock-device.cjs —— 阶段1 L4 真机复测（?multi=1）
 * ============================================================
 * 前置：HTTPS 8443 运行 + adb forward tcp:19222 localabstract:chrome_devtools_remote
 *       + 手机解锁、允许摄像头权限、人站 1.5~2m 全身入镜
 * 流程：
 *   ① 禁用缓存 reload，核对加载版本戳与源码（player-lock.js?v=20261227a、main.js?v=20261228v）
 *   ② 核对 TasksPoseAdapter（numPoses=3）与 _startLevel 脚锚同步
 *   ③ 点 mc-start-btn 等校准锁定；GLB ready && visible 后立刻 game.state='idle' 冻结时间线
 *   ④ 用真机实时骨架 + 注入虚拟路人（旁观 / 双脚贴锚）逐帧验证选人不误切
 *   ⑤ 产物 tools/qa/screen-captures/multiperson-lock-device.json
 * 注意：不设 setDeviceMetricsOverride（Android Chrome CDP 铁律）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const ROOT = path.resolve(__dirname, '../..');
const PORT = 19222;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function tabs() {
  const r = await (await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(4000) })).json();
  return r.filter(x => x.type === 'page');
}

(async () => {
  const list = await tabs();
  const tab = list.find(x => /multi=1/.test(x.url)) || list.find(x => /8443/.test(x.url));
  if (!tab) throw new Error('找不到游戏页 tab');
  console.log('[tab]', tab.url);
  const w = new WebSocket(tab.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 8 * 1024 * 1024 });
  await new Promise((r, j) => { w.once('open', r); w.once('error', j); });
  let id = 0; const pend = new Map(); const errors = []; const scripts = [];
  w.on('message', raw => {
    const m = JSON.parse(raw);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
    if (m.method === 'Debugger.scriptParsed' && m.params.url) scripts.push({ id: m.params.scriptId, url: m.params.url });
    if (m.method === 'Runtime.exceptionThrown') errors.push((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(a => a.value || a.description || '').join(' '));
  });
  const send = (method, params = {}) => new Promise((res, rej) => {
    const n = ++id; pend.set(n, res);
    w.send(JSON.stringify({ id: n, method, params }));
    setTimeout(() => { if (pend.has(n)) { pend.delete(n); rej(new Error('CDP TIMEOUT ' + method)); } }, 15000);
  });
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) throw new Error('EVAL: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 400));
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  // ★ Android Chrome 的 getUserMedia 需要可信用户手势：element.click() 不算，
  //   必须用 Input.dispatchMouseEvent 在按钮中心做真实点击。
  const trustedClick = async sel => {
    const scrolled = await ev(`(function(){var b=document.querySelector(${JSON.stringify(sel)});if(!b)return false;b.scrollIntoView({block:'center',inline:'center'});return true;})()`);
    if (!scrolled) return false;
    await sleep(150);
    const rect = await ev(`(function(){var b=document.querySelector(${JSON.stringify(sel)});var r=b.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,ok:r.width>0&&r.height>0&&r.top>=0&&r.bottom<=innerHeight};})()`);
    if (!rect || !rect.ok) return false;
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
    return true;
  };

  // 站点级相机权限预授权（否则 CDP 非可信手势下 getUserMedia 会永久 pending）
  try {
    const v = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
    const bw = new WebSocket(v.webSocketDebuggerUrl, { perMessageDeflate: false });
    await new Promise(r => bw.once('open', r));
    bw.send(JSON.stringify({ id: 1, method: 'Browser.grantPermissions', params: { origin: new URL(tab.url).origin, permissions: ['videoCapture'] } }));
    await sleep(300);
    bw.close();
  } catch (e) { console.warn('[warn] grantPermissions:', e.message); }

  const NO_RELOAD = process.argv.includes('--no-reload');
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Debugger.enable');
  await send('Network.enable');
  if (!NO_RELOAD) {
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
  }
  // ★ Android Chrome CDP 已知坑：reload 后样式表可能变 opaque（cssRules 抛 SecurityError），
  //   导致 .screen 从 fixed 退化成 static、按钮坐标全错位。必须重试到 cssRules.length>0。
  let cssReady = false;
  const cssExpr = `(function(){
    try {
      var s = document.styleSheets[0];
      if (!s || !s.cssRules || s.cssRules.length < 10) return false;
      return getComputedStyle(document.getElementById('screen-home')).position === 'fixed';
    } catch (e) { return false; }
  })()`;
  for (let attempt = 0; attempt < 6 && !cssReady; attempt++) {
    for (let i = 0; i < 40; i++) {
      await sleep(200);
      if (await ev('(function(){return !!(window.MF && MF.App && MF.PlayerLock && MF.TasksPoseAdapter && MF.RewardPoints);})()')) break;
    }
    cssReady = await ev(cssExpr);
    if (!cssReady) {
      if (NO_RELOAD) break;
      console.log('[warn] 样式表 opaque / 未生效，reload 重试 #' + (attempt + 1));
      await send('Page.reload', { ignoreCache: true });
      await sleep(600);
    }
  }
  await sleep(600);
  if (!NO_RELOAD) await send('Network.setCacheDisabled', { cacheDisabled: false });

  const checks = [];
  const add = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); };

  add('样式表生效（cssRules>0 / .screen fixed）', cssReady);
  const links = await ev('(function(){return Array.prototype.map.call(document.scripts, function(s){return s.getAttribute("src")||"";});})()');
  add('版本戳 player-lock.js?v=20261227a', links.some(u => u.includes('player-lock.js?v=20261227a')));
  add('版本戳 main.js?v=20261228v', links.some(u => u.includes('main.js?v=20261228v')));

  for (const [name, needle] of [['player-lock.js', 'setFootAnchor'], ['main.js', 'setFootAnchor(MF.RewardPoints._zoneLayout.ankleMid)']]) {
    let src = '', url = '';
    const s = scripts.filter(x => x.url.includes(name)).slice(-1)[0];
    if (s) {
      src = (await send('Debugger.getScriptSource', { scriptId: s.id })).result.scriptSource || '';
      url = s.url;
    } else {
      // --no-reload 时没有新的 scriptParsed 事件：从已加载的 script URL 直接 fetch 源码核对
      url = links.find(u => u.includes(name)) || '';
      if (url) src = await ev(`(function(){return fetch(${JSON.stringify(url)}).then(function(r){return r.text();});})()`);
    }
    add(`真机加载源码含 ${name} 阶段1逻辑`, src.includes(needle), url || 'NOT_LOADED');
  }

  const initInfo = await ev(`(function(){
    var p = MF.App.pose;
    return { adapter: p && p.constructor.name, numPoses: p && p.numPoses, fallback: p && p._fallbackReason || null,
             tvReady: !!(MF.TasksVision && MF.TasksVision.ready), tvError: MF.TasksVision && MF.TasksVision.error || null };
  })()`);
  add('Tasks Vision ESM 桥接已就绪', initInfo.tvReady, JSON.stringify({ ready: initInfo.tvReady, error: initInfo.tvError }));
  add('B 通道 TasksPoseAdapter numPoses=3', initInfo.adapter === 'TasksPoseAdapter' && initInfo.numPoses === 3, JSON.stringify(initInfo));

  // 进入校准：若任务卡未可见，走 btn-start -> ma-start -> mc-start-btn（全部 trusted click）
  const running = await ev('(function(){return !!(MF.App.pose && MF.App.pose.running);})()');
  if (!running) {
    const mcVisible = await ev('(function(){var m=document.getElementById("mission-card");return !!(m && !m.classList.contains("hidden"));})()');
    if (!mcVisible) {
      await trustedClick('#btn-start');
      await sleep(600);
      await trustedClick('#ma-start');
      await sleep(700);
    }
    const clicked = await trustedClick('#mc-start-btn');
    if (!clicked) throw new Error('找不到可见的 mc-start-btn');
    console.log('[ok] 已 trusted click mc-start-btn，等待真人校准…');
  }

  // 等校准锁定 + 脚锚同步（★ 不提前冻结时间线：冻结会让 HUD 显示「闯关完成」、
  //   画面失去正常提示；本分支 a30b62e 已移除 GLB/背景，故不等待 GLB ready）
  let state = null;
  for (let i = 0; i < 120; i++) {
    await sleep(500);
    state = await ev(`(function(){
      var p = MF.App.pose, l = p && p._playerLock, g = MF.App.game, gl = MF.GLBAvatar;
      return {
        running: !!(p && p.running), people: p && p.lastPeopleCount,
        mode: p && p._mode, fallback: p && p._fallbackReason || null,
        lm: p && p.lastLandmarks ? p.lastLandmarks.length : 0,
        locked: !!(l && l.locked), footAnchor: l && l.footAnchor,
        zoneAnkle: MF.RewardPoints && MF.RewardPoints._zoneLayout && MF.RewardPoints._zoneLayout.ankleMid,
        ready: !!(gl && gl.isReady && gl.isReady()), vis: !!(gl && gl._visible),
        gameState: g && g.state
      };
    })()`);
    if (i % 8 === 0) console.log('[..]', (i * 0.5).toFixed(1) + 's', JSON.stringify(state));
    if (state.locked && state.footAnchor && state.zoneAnkle && state.people > 0) break;
  }
  add('校准锁定真人并完成开局脚锚同步', !!(state.locked && state.footAnchor && state.zoneAnkle), JSON.stringify({ locked: state.locked, footAnchor: state.footAnchor, zoneAnkle: state.zoneAnkle }));
  add('_startLevel 脚锚与 RewardPoints 一致', !!(state.footAnchor && state.zoneAnkle && Math.abs(state.footAnchor.x - state.zoneAnkle.x) < 1e-6 && Math.abs(state.footAnchor.y - state.zoneAnkle.y) < 1e-6));
  add('真机 33 点骨架稳定', state.lm === 33, `lm=${state.lm} people=${state.people}`);

  // 注入虚拟路人重放（不改产品判定链路以外状态；每帧仅一次 pick）
  const injectReady = await ev(`(function(){
    var lock = MF.App.pose && MF.App.pose._playerLock;
    if (!lock || !lock.pick) return false;
    if (window.__QA_MP_INSTALLED) { window.__QA_MP.mode = 'idle'; return true; }
    var orig = lock.pick;
    var Q = window.__QA_MP = { mode:'idle', frames:0, real:0, nulls:0, by:0, people:{} };
    function mid(a,b){ return {x:(a.x+b.x)/2,y:(a.y+b.y)/2}; }
    function bystander(real, mode, anchor){
      var a = real.map(function(p){ return {x:p.x,y:p.y,z:p.z,visibility:p.visibility}; });
      var h = mid(a[23],a[24]);
      var dx, dy;
      if (mode === 'side') { dx = 0.25; dy = 0; }
      else { var am = mid(a[27],a[28]); dx = anchor.x - am.x; dy = anchor.y - am.y; }
      return a.map(function(p){ return {x:p.x+dx,y:p.y+dy,z:p.z,visibility:p.visibility}; });
    }
    lock.pick = function(people){
      var q = window.__QA_MP;
      if (q.mode === 'idle' || !Array.isArray(people) || !people.length || !this.footAnchor) return orig.apply(this, arguments);
      var injected = people.concat([ bystander(people[0], q.mode, this.footAnchor) ]);
      var r = orig.call(this, injected);
      q.frames++;
      if (!r) q.nulls++;
      else if (people.indexOf(r) >= 0) q.real++;
      else q.by++;
      return r;
    };
    window.__QA_MP_INSTALLED = true;
    return true;
  })()`);
  add('注入探针安装成功', injectReady);

  const phases = [];
  for (const mode of ['side', 'anchor']) {
    await ev(`(function(){window.__QA_MP.mode='${mode}';window.__QA_MP.frames=0;window.__QA_MP.real=0;window.__QA_MP.nulls=0;window.__QA_MP.by=0;return true;})()`);
    // 无人时 _onResults 直接 return、不会调用 pick()，故按实际帧数等待（最多 15s）
    let q;
    for (let i = 0; i < 30; i++) {
      await sleep(500);
      q = await ev('(function(){return JSON.parse(JSON.stringify(window.__QA_MP));})()');
      if (q.frames >= 20) break;
    }
    phases.push({ mode, ...q });
    console.log(`[phase ${mode}]`, JSON.stringify(q));
    add(`真机虚拟路人 ${mode} 不误切`, q.frames >= 10 && q.by === 0 && q.real === q.frames, JSON.stringify(q));
  }
  await ev('(function(){window.__QA_MP.mode="idle";if(MF.App._hudTimer){clearInterval(MF.App._hudTimer);MF.App._hudTimer=null;}if(MF.App.game)MF.App.game.state="idle";return true;})()');
  add('无 console error / 异常', errors.length === 0, errors.slice(0, 3).join(' | '));

  const pass = checks.filter(x => x.ok).length;
  console.log(`\nL4 真机：${pass}/${checks.length} PASS`);
  const out = path.join(ROOT, 'tools/qa/screen-captures/multiperson-lock-device.json');
  try { fs.writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), pass, total: checks.length, checks, phases, state, errors: errors.slice(0, 10) }, null, 2)); } catch (e) {}
  w.close();
  process.exitCode = pass === checks.length ? 0 : 1;
})().catch(e => { console.error('FATAL:', e && e.message || e); process.exitCode = 2; process.exit(2); });
