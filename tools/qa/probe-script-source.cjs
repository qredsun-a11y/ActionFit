/**
 * probe-script-source.cjs —— 只读：取浏览器【实际解析执行】的 reward-points.js 源码
 * 目的：验证设备上跑的是不是缓存旧版（dx=±0.021）而不是磁盘新版（dx=±0.100）。
 */
'use strict';
const WebSocket = require('ws');
const http = require('http');

const HOST = '127.0.0.1', PORT = 19222;
function listTargets() {
  return new Promise((res, rej) => {
    http.get({ host: HOST, port: PORT, path: '/json/list' }, (r) => {
      let d = ''; r.on('data', (c) => (d += c));
      r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } });
    }).on('error', rej);
  });
}
function cdp(wsUrl, method, params, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { perMessageDeflate: false, maxPayload: 100 * 1024 * 1024 });
    const timer = setTimeout(() => { try { ws.close(); } catch (e) {} reject(new Error(method + ' timeout')); }, timeoutMs);
    let scriptId = null;
    ws.on('open', () => {
      if (method === 'Debugger.getScriptSource') ws.send(JSON.stringify({ id: 1, method: 'Debugger.enable' }));
      else ws.send(JSON.stringify({ id: 1, method, params: params || {} }));
    });
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch (e) { return; }
      if (m.method === 'Debugger.scriptParsed') {
        if (/reward-points\.js/.test(m.params.url)) {
          scriptId = m.params.scriptId;
          ws.send(JSON.stringify({ id: 2, method: 'Debugger.getScriptSource', params: { scriptId } }));
        }
        return;
      }
      if (m.id === 1 && method === 'Debugger.getScriptSource') {
        // enable 完成
        if (!scriptId) { clearTimeout(timer); try { ws.close(); } catch (e) {} return resolve({ notFound: true }); }
        return;
      }
      if (m.id === 2) {
        clearTimeout(timer); try { ws.close(); } catch (e) {}
        if (m.error) return reject(new Error(JSON.stringify(m.error)));
        const src = m.result && m.result.scriptSource ? m.result.scriptSource : '';
        const lines = src.split('\n').filter((l) => /leftFoot|rightFoot/.test(l) && /id:/.test(l));
        resolve({ lines, has021: /leftFoot[^}]*dx:\s*0\.021/.test(src), has100: /leftFoot[^}]*dx:\s*0\.100/.test(src), len: src.length });
      }
    });
    ws.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

(async () => {
  const targets = await listTargets();
  const page = targets.find((t) => t.type === 'page' && /192\.168\.101\.10:8443/.test(t.url || ''));
  if (!page) { console.error('找不到游戏页面'); process.exit(1); }
  const r = await cdp(page.webSocketDebuggerUrl, 'Debugger.getScriptSource', {});
  console.log('=== 浏览器实际执行的 reward-points.js 脚点定义 ===');
  console.log(JSON.stringify(r, null, 2));
  process.exit(0);
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
