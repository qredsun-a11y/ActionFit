/**
 * probe-camera.cjs —— 只读诊断：页面上下文里直接调 getUserMedia，判断摄像头是否可用
 * 用法：node tools/qa/probe-camera.cjs
 * 输出：{ok:true, tracks:[...]} 或 {ok:false,name,msg}
 */
'use strict';
const WebSocket = require('ws'), http = require('http');

const EXPR = `(function(){
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia)
    return Promise.resolve({ok:false, name:'NoAPI', msg:'no mediaDevices'});
  return navigator.mediaDevices.getUserMedia({video:true, audio:false})
    .then(function(s){
      var tracks = s.getTracks().map(function(t){
        return {kind:t.kind, ready:t.readyState, enabled:t.enabled, label:t.label};
      });
      return {ok:true, tracks:tracks};
    })
    .catch(function(e){ return {ok:false, name:e.name, msg:e.message}; });
})()`;

function list() {
  return new Promise((res, rej) => {
    http.get({ host: '127.0.0.1', port: 19222, path: '/json/list' }, x => {
      let d = ''; x.on('data', c => d += c); x.on('end', () => res(JSON.parse(d)));
    }).on('error', rej);
  });
}
function ev(u, e) {
  return new Promise((res, rej) => {
    const w = new WebSocket(u, { perMessageDeflate: false, maxPayload: 512 * 1024 });
    const t = setTimeout(() => { try { w.close(); } catch (e) {} rej(new Error('timeout')); }, 20000);
    w.on('open', () => w.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: e, returnByValue: true, awaitPromise: true } })));
    w.on('message', raw => {
      let m; try { m = JSON.parse(raw); } catch (e) { return; }
      if (m.id === 1) {
        clearTimeout(t); try { w.close(); } catch (e) {}
        const r = m.result && m.result.result;
        res(r && r.value !== undefined ? r.value : (m.result || null));
      }
    });
    w.on('error', e => { clearTimeout(t); rej(e); });
  });
}
(async () => {
  const ts = await list();
  const p = ts.find(t => t.type === 'page' && /神州行|8443/.test((t.url || '') + (t.title || '')));
  if (!p) { console.error('NO_GAME_PAGE'); process.exit(1); }
  console.log(JSON.stringify(await ev(p.webSocketDebuggerUrl, EXPR), null, 2));
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
