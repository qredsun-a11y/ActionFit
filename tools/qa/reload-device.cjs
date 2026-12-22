/**
 * reload-device.cjs —— 只读+导航：对当前游戏页做 Page.reload {ignoreCache:true}
 * 保持当前 URL 不变（不像 probe-health 会改 ?v= 参数）。
 */
'use strict';
const WebSocket = require('ws'), http = require('http');
function list() { return new Promise((r, j) => { http.get({ host: '127.0.0.1', port: 19222, path: '/json/list' }, x => { let d = ''; x.on('data', c => d += c); x.on('end', () => r(JSON.parse(d))); }).on('error', j); }); }
function cdp(u, method, params, timeout = 15000) {
  return new Promise((res, rej) => {
    const w = new WebSocket(u, { perMessageDeflate: false, maxPayload: 512 * 1024 });
    const t = setTimeout(() => { try { w.close(); } catch (x) {} res({ timeout: true }); }, timeout);
    w.on('open', () => w.send(JSON.stringify({ id: 1, method, params: params || {} })));
    w.on('message', m => { let k; try { k = JSON.parse(m); } catch (x) { return; } if (k.id === 1) { clearTimeout(t); try { w.close(); } catch (x) {} res(k.result || k.error); } });
    w.on('error', e => { clearTimeout(t); rej(e); });
  });
}
(async () => {
  const ts = await list();
  const p = ts.find(t => t.type === 'page' && /神州行|8443/.test((t.url || '') + (t.title || '')));
  if (!p) { console.error('no page'); process.exit(1); }
  console.log('reload:', JSON.stringify(await cdp(p.webSocketDebuggerUrl, 'Page.reload', { ignoreCache: true })));
})();
