/**
 * probe-coverage-emit.cjs —— 真机 T1：查 RewardPoints._emit 调用计数与通关覆盖状态
 * ===========================================================================
 * 只读挂探针，不改产品代码、不触发任何动作、不屏蔽 _startLevel：
 *   emit       MF.RewardPoints._emit 调用次数（真实奖励触发的唯一源头）
 *   rewardCb   Game.prototype.onPointReward 调用次数（两者应相等）
 *   byAction   按 info.action 统计的命中分布
 *   completed  game.completedActions（通关条件达成集合）
 *   ver        设备实际加载的 game.js / main.js / style.css 版本戳
 *
 * 用法：
 *   node tools/qa/probe-coverage-emit.cjs                 # 挂探针并读一次当前状态
 *   node tools/qa/probe-coverage-emit.cjs --reload        # 清缓存重载后再挂探针
 *   node tools/qa/probe-coverage-emit.cjs --watch 45      # 挂探针后每秒采样 45s
 */
'use strict';

const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const LOCAL_HTML = fs.readFileSync(path.resolve(__dirname, '../../index.html'), 'utf8');
const localVer = file => {
  const m = new RegExp(file.replace('.', '\\.') + '\\?v=([0-9a-z]+)').exec(LOCAL_HTML);
  return m ? m[1] : '?';
};
const EXPECT = {
  'game.js': localVer('js/game.js'),
  'main.js': localVer('js/main.js'),
  'style.css': localVer('css/style.css'),
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 20000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);

const ARGS = process.argv.slice(2);
const RELOAD = ARGS.includes('--reload');
const START = ARGS.includes('--start');
const WATCH = (() => { const i = ARGS.indexOf('--watch'); return i >= 0 ? parseInt(ARGS[i + 1] || '30', 10) : 0; })();

const HOOK = `(function(){
  if (!window.MF || !MF.RewardPoints) return 'NO_MF';
  if (!window.__covHook) {
    window.__covHook = true;
    window.__cov = { emit: 0, rewardCb: 0, byAction: {}, errors: 0, lastErr: '' };
    var rp = MF.RewardPoints;
    var origEmit = rp._emit.bind(rp);
    rp._emit = function(info){
      window.__cov.emit++;
      var act = info && info.action || '?';
      window.__cov.byAction[act] = (window.__cov.byAction[act] || 0) + 1;
      try { return origEmit(info); }
      catch(e){ window.__cov.errors++; window.__cov.lastErr = String(e && e.message || e); throw e; }
    };
    if (MF.Game && MF.Game.Game && MF.Game.Game.prototype) {
      var gp = MF.Game.Game.prototype;
      var origReward = gp.onPointReward;
      if (typeof origReward === 'function') {
        gp.onPointReward = function(info){
          window.__cov.rewardCb++;
          return origReward.apply(this, arguments);
        };
      }
    }
  }
  return 'OK';
})()`;

const SNAP = `(function(){
  var c = window.__cov || { emit:0, rewardCb:0, byAction:{}, errors:0, lastErr:'' };
  var g = window.MF && MF.App && MF.App.game;
  var p = window.MF && MF.App && MF.App.pose;
  var d = p && p.detector;
  var rp = window.MF && MF.RewardPoints;
  var scripts = Array.prototype.slice.call(document.querySelectorAll('script[src]'))
    .map(function(s){return s.getAttribute('src');}).filter(function(s){return /game\\.js|main\\.js/.test(s);});
  var css = Array.prototype.slice.call(document.querySelectorAll('link[rel=stylesheet]'))
    .map(function(s){return s.getAttribute('href');}).filter(function(s){return /style\\.css/.test(s);});
  return JSON.stringify({
    url: location.href,
    ver: { js: scripts, css: css },
    emit: c.emit, rewardCb: c.rewardCb, byAction: c.byAction, errors: c.errors, lastErr: c.lastErr,
    screen: window.MF && MF.App && MF.App.currentScreen,
    state: g ? g.getState() : null,
    seg: g ? g.segmentIndex : null,
    segTotal: g && g._segments ? g._segments.length : null,
    activeAction: g && g._currentSegment ? (g._currentSegment() || {}).action : null,
    required: g && g.requiredActions ? g.requiredActions() : [],
    completed: g && g.completedActions ? Array.from(g.completedActions) : [],
    missing: g && g.missingActions ? g.missingActions() : [],
    makeupCount: g ? g._makeupCount : null,
    rpTotalHits: rp ? rp.getTotalHits() : null,
    lm: d && d.smoothLm ? d.smoothLm.length : 0,
    poseReady: p ? !!p.isReady && p.isReady() : null,
    cam: !!(window.MF && MF.Platform && MF.Platform.camera && MF.Platform.camera._stream)
  });
})()`;

(async () => {
  const tabs = (await (await fetch('http://127.0.0.1:19222/json')).json())
    .filter(x => x.type === 'page' && x.url.includes('8443'));
  if (!tabs.length) { console.log('NO_TAB'); process.exit(2); }
  const ws = new WebSocket(tabs[0].webSocketDebuggerUrl, { perMessageDeflate: false });
  await wd(new Promise(r => (ws.onopen = r)));
  let id = 0; const pend = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (m, p = {}) => wd(new Promise(r => { const n = ++id; pend.set(n, r); ws.send(JSON.stringify({ id: n, method: m, params: p })); }));
  const ev = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) {
      return 'EXC:' + String((r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description) || r.result.exceptionDetails.text);
    }
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  await send('Runtime.enable');
  await send('Page.enable');
  try { await send('Security.setIgnoreCertificateErrors', { ignore: true }); } catch (e) {}
  try { await send('Network.setCacheDisabled', { cacheDisabled: true }); } catch (e) {}
  const origin = (tabs[0].url.match(/^https?:\/\/[^/]+/) || ['https://192.168.101.15:8443'])[0];
  try { await send('Browser.setPermission', { permission: { name: 'camera' }, setting: 'granted', origin }); } catch (e) {}

  if (RELOAD) {
    const url = origin + '/?v=cov' + Date.now();
    console.log('NAV=' + url);
    await send('Page.navigate', { url });
    for (let i = 0; i < 30; i++) {
      await sleep(500);
      if (await ev('!!(window.MF && MF.RewardPoints && MF.App && MF.App.game)') === true) break;
    }
  }

  if (START) {
    const clicked = await ev(`(function(){
      var app = window.MF && MF.App;
      if (!app) return 'NO_APP';
      if (app.currentScreen !== 'game') app.showGame('hainan');
      return true;
    })()`);
    console.log('SHOW_GAME=' + clicked);
    await sleep(800);
    const btn = await ev(`(function(){var b=document.getElementById('mc-start-btn');if(b){b.click();return true;}return false;})()`);
    console.log('CALIBRATE_CLICK=' + btn);
    let ready = false;
    for (let i = 0; i < 50; i++) {
      await sleep(500);
      if (await ev(`(function(){var p=window.MF&&MF.App&&MF.App.pose;return !!(p&&p.running&&p.detector&&p.detector.smoothLm&&p.detector.smoothLm.length===33);})()`) === true) {
        ready = true; break;
      }
    }
    console.log('SKELETON=' + (ready ? 'READY_33' : 'NOT_READY'));
  }

  let hooked = false;
  for (let i = 0; i < 10; i++) {
    if (await ev(HOOK) === 'OK') { hooked = true; break; }
    await sleep(500);
  }
  console.log('HOOK=' + (hooked ? 'OK' : 'FAIL'));
  if (!hooked) { ws.close(); process.exit(1); }

  const show = raw => {
    let o; try { o = JSON.parse(raw); } catch (e) { console.log('RAW=' + raw); return; }
    const all = o.ver.js.concat(o.ver.css);
    const verOk = Object.keys(EXPECT).every(k => all.some(s => s.includes(k + '?v=' + EXPECT[k])));
    console.log(JSON.stringify({
      ver: verOk ? 'OK ' + JSON.stringify(EXPECT) : 'MISMATCH local=' + JSON.stringify(EXPECT) + ' device=' + JSON.stringify(o.ver),
      emit: o.emit, rewardCb: o.rewardCb, byAction: o.byAction,
      errors: o.errors, lastErr: o.lastErr,
      state: o.state, screen: o.screen, seg: o.seg + '/' + o.segTotal,
      activeAction: o.activeAction,
      required: o.required.length, completed: o.completed, missing: o.missing,
      makeupCount: o.makeupCount, rpTotalHits: o.rpTotalHits,
      lm: o.lm, poseReady: o.poseReady, cam: o.cam,
    }));
  };

  show(await ev(SNAP));
  if (WATCH > 0) {
    const t0 = Date.now();
    while ((Date.now() - t0) / 1000 < WATCH) {
      await sleep(1000);
      show(await ev(SNAP));
    }
  }
  ws.close();
  process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
