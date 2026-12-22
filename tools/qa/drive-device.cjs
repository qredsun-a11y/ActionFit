/**
 * drive-device.cjs —— 真机联调驱动：通过 CDP 点击按钮把页面推进到游戏态
 * 用法：node tools/qa/drive-device.cjs home|map|state|cal-skip
 * 只做 DOM 点击，不改产品代码。
 */
'use strict';
const WebSocket = require('ws');
const http = require('http');
const PORT = 19222;
function list() { return new Promise((res, rej) => { http.get({ host: '127.0.0.1', port: PORT, path: '/json/list' }, r => { let d = ''; r.on('data', c => d += c); r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } }); }).on('error', rej); }); }
function ev(wsUrl, expr) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(wsUrl, { perMessageDeflate: false, maxPayload: 512 * 1024 });
    const t = setTimeout(() => { try { ws.close(); } catch (e) {} rej(new Error('timeout')); }, 20000);
    ws.on('open', () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } })));
    ws.on('message', raw => {
      let m; try { m = JSON.parse(raw); } catch (e) { return; }
      if (m.id === 1) {
        clearTimeout(t); try { ws.close(); } catch (e) {}
        if (m.result && m.result.exceptionDetails) return rej(new Error('EXC ' + JSON.stringify(m.result.exceptionDetails).slice(0, 400)));
        res(m.result && m.result.result ? m.result.result.value : null);
      }
    });
    ws.on('error', e => { clearTimeout(t); rej(e); });
  });
}
(async () => {
  const ts = await list();
  const p = ts.find(t => t.type === 'page' && /神州行|8443/.test((t.url || '') + (t.title || '')));
  if (!p) { console.error('找不到游戏页面'); process.exit(1); }
  const step = process.argv[2] || 'state';
  let expr;
  if (step === 'home') expr = `(function(){var b=document.getElementById('btn-start');if(b){b.click();return 'clicked btn-start'}return 'no btn'})()`;
  else if (step === 'map') expr = `(function(){var b=document.getElementById('ma-start');if(b){b.click();return 'clicked ma-start'}return 'no ma-start'})()`;
  else if (step === 'cal-skip') expr = `(function(){var b=[].slice.call(document.querySelectorAll('button')).find(x=>/跳过校准|直接开始|匹配成功/.test(x.textContent));if(b){b.disabled=false;b.click();return 'clicked cal button'}return 'no cal button'})()`;
  else expr = `(function(){var s=[];document.querySelectorAll('.screen').forEach(function(x){if(x.classList.contains('active'))s.push(x.id)});var v=document.querySelector('video');var pose=window.MF&&MF.App&&MF.App.pose;var g=window.MF&&MF.App&&MF.App.game;var rc=document.getElementById('reward-canvas');return {screen:s,video:v?{w:v.videoWidth,h:v.videoHeight,ready:v.readyState,paused:v.paused}:null,pose:pose?{running:pose.running,hasLm:!!pose.lastLandmarks,lmCount:pose.lastLandmarks?pose.lastLandmarks.length:0}:null,game:g?{state:g.state,score:g.score,seg:g.segmentIndex}:null,reward:rc?{w:rc.width,h:rc.height}:null}})()`;
  console.log(step, '=>', JSON.stringify(await ev(p.webSocketDebuggerUrl, expr)));
})();
