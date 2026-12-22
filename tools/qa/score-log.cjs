/**
 * score-log.cjs —— 真机分段得分日志（页面内 rAF 逐帧捕获）
 * 安装一个只读 rAF 循环，每帧比较 game.score，跳变时记录 {t,score,delta,seg,action,group}。
 * 这样能精确把每次得分归属到 walk/run 段，不漏瞬间。
 * 用法：
 *   node tools/qa/score-log.cjs install   # 安装记录器
 *   node tools/qa/score-log.cjs read      # 读回日志
 *   node tools/qa/score-log.cjs clear     # 清空
 */
'use strict';
const WebSocket = require('ws'), http = require('http');
const CMD = process.argv[2] || 'read';
function list() { return new Promise((r, j) => { http.get({ host: '127.0.0.1', port: 19222, path: '/json/list' }, x => { let d = ''; x.on('data', c => d += c); x.on('end', () => r(JSON.parse(d))); }).on('error', j); }); }
function ev(u, e) { return new Promise((r, j) => { const w = new WebSocket(u, { perMessageDeflate: false, maxPayload: 512 * 1024 }); const t = setTimeout(() => { try { w.close(); } catch (x) {} r(null); }, 12000); w.on('open', () => w.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: e, returnByValue: true, awaitPromise: true } }))); w.on('message', m => { let k; try { k = JSON.parse(m); } catch (x) { return; } if (k.id === 1) { clearTimeout(t); try { w.close(); } catch (x) {} if (k.result.exceptionDetails) return { EXC: JSON.stringify(k.result.exceptionDetails).slice(0, 400) }; r(k.result.result.value); } }); w.on('error', () => r(null)); }); }

const INSTALL = `(function(){
  if (window.__scoreLog && window.__scoreLog.alive) return 'already installed';
  var log = { alive: true, events: [], lastScore: null };
  window.__scoreLog = log;
  function tick(){
    try {
      var g = window.MF && MF.App && MF.App.game;
      var rp = window.MF && MF.RewardPoints;
      if (g && typeof g.score === 'number') {
        if (log.lastScore === null) log.lastScore = g.score;
        else if (g.score !== log.lastScore) {
          var delta = g.score - log.lastScore;
          log.events.push({
            t: +performance.now().toFixed(0),
            from: log.lastScore, to: g.score, delta: delta,
            seg: g.segmentIndex,
            segAction: g.level && g.level.sequence && g.level.sequence[g.segmentIndex] ? g.level.sequence[g.segmentIndex].action : null,
            state: g.state,
            rpGroup: rp ? rp._activeGroup : null,
            rpAction: rp ? rp._activeAction : null,
            elapsed: g.elapsed ? +g.elapsed.toFixed(1) : null
          });
          log.lastScore = g.score;
        }
      }
    } catch(e) { log.err = e.message; }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  return 'installed';
})()`;
const READ = `(function(){
  var log = window.__scoreLog;
  if (!log) return { err: 'not installed' };
  var g = window.MF && MF.App && MF.App.game;
  var rp = window.MF && MF.RewardPoints;
  return {
    alive: log.alive, events: log.events,
    currentScore: g ? g.score : null,
    currentState: g ? g.state : null,
    currentSeg: g ? g.segmentIndex : null,
    rpGroup: rp ? rp._activeGroup : null,
    rpAction: rp ? rp._activeAction : null,
    err: log.err || null
  };
})()`;
const CLEAR = `(function(){ if(window.__scoreLog){window.__scoreLog.events=[];window.__scoreLog.lastScore=window.MF&&MF.App&&MF.App.game?window.MF.App.game.score:null;return 'cleared'} return 'not installed'})()`;

(async () => {
  const ts = await list();
  const p = ts.find(t => t.type === 'page' && /神州行|8443/.test((t.url || '') + (t.title || '')));
  if (!p) { console.error('no page'); process.exit(1); }
  const expr = CMD === 'install' ? INSTALL : (CMD === 'clear' ? CLEAR : READ);
  const val = await ev(p.webSocketDebuggerUrl, expr);
  console.log(JSON.stringify(val, null, 2));
})();
