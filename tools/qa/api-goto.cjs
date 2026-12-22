/**
 * api-goto.cjs —— 用页面内 API 直接推进（绕过不稳定的 DOM 点击）
 * 用法：node tools/qa/api-goto.cjs map|game|mc|cal-skip|state
 */
'use strict';
const WebSocket = require('ws'), http = require('http');
const STEP = process.argv[2] || 'state';
function list() { return new Promise((r, j) => { http.get({ host: '127.0.0.1', port: 19222, path: '/json/list' }, x => { let d = ''; x.on('data', c => d += c); x.on('end', () => r(JSON.parse(d))); }).on('error', j); }); }
function ev(u, e) { return new Promise((r, j) => { const w = new WebSocket(u, { perMessageDeflate: false, maxPayload: 512 * 1024 }); const t = setTimeout(() => { try { w.close(); } catch (x) {} r(null); }, 10000); w.on('open', () => w.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: e, returnByValue: true, awaitPromise: true } }))); w.on('message', m => { let k; try { k = JSON.parse(m); } catch (x) { return; } if (k.id === 1) { clearTimeout(t); try { w.close(); } catch (x) {} if (k.result.exceptionDetails) return { EXC: JSON.stringify(k.result.exceptionDetails).slice(0, 400) }; r(k.result.result.value); } }); w.on('error', () => r(null)); }); }
const EXPRS = {
  map: `(function(){try{MF.App.showMap();return 'showMap ok'}catch(e){return 'ERR '+e.message}})()`,
  game: `(function(){try{MF.App.showGame('hainan');return 'showGame hainan ok'}catch(e){return 'ERR '+e.message}})()`,
  mc: `(function(){var b=document.getElementById('mc-start-btn');if(b){b.click();return 'mc clicked'}return 'no mc'})()`,
  'cal-skip': `(function(){var b=[].slice.call(document.querySelectorAll('button')).find(function(x){return /跳过校准|直接开始|匹配成功/.test(x.textContent)});if(b){b.disabled=false;b.click();return 'cal clicked'}return 'no cal'})()`,
  state: `(function(){var s=[];document.querySelectorAll('.screen').forEach(function(x){if(x.classList.contains('active'))s.push(x.id)});var v=document.querySelector('video'),p=MF&&MF.App&&MF.App.pose,g=MF&&MF.App&&MF.App.game,rp=MF&&MF.RewardPoints,L=p&&p.lastLandmarks;var mid=L&&L[27]&&L[28]?{x:+((L[27].x+L[28].x)/2).toFixed(3),y:+((L[27].y+L[28].y)/2).toFixed(3)}:null;return {screen:s,video:v?[v.videoWidth,v.videoHeight]:null,running:p&&p.running,lm:L?L.length:0,mid:mid,game:g?{state:g.state,score:g.score,seg:g.segmentIndex}:null,layout:rp&&rp._layout?{anchor:rp._layout.ankleMid,scale:+rp._layout.scale.toFixed(3)}:null}})()`,
};
(async () => {
  const ts = await list();
  const p = ts.find(t => t.type === 'page' && /神州行|8443/.test((t.url || '') + (t.title || '')));
  if (!p) { console.log('NO_GAME_PAGE'); process.exit(1); }
  console.log(STEP, '=>', JSON.stringify(await ev(p.webSocketDebuggerUrl, EXPRS[STEP])));
})();
