/**
 * verify-cache-rootcause.cjs —— 决定性验证：真机执行的是不是缓存里的旧版脚本
 * ---------------------------------------------------------------------------
 * 步骤：
 *   1. 用 Debugger.getScriptSource 取【浏览器实际解析执行】的 reward-points.js
 *   2. 强制绕过缓存重载页面（Page.reload ignoreCache=true）
 *   3. 再取一次脚本源码，比对两次的脚点参数
 *   若两次不同 → 证明「真机跑的是缓存旧版，磁盘改动从未生效」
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

function cdp(wsUrl, method, params, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { perMessageDeflate: false, maxPayload: 100 * 1024 * 1024 });
    const timer = setTimeout(() => { try { ws.close(); } catch (e) {} reject(new Error(method + ' timeout')); }, timeoutMs);
    let scriptId = null, phase = 0;
    ws.on('open', () => {
      if (method === 'Debugger.getScriptSource') ws.send(JSON.stringify({ id: 1, method: 'Debugger.enable' }));
      else ws.send(JSON.stringify({ id: 1, method, params: params || {} }));
    });
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch (e) { return; }
      if (m.method === 'Debugger.scriptParsed') {
        if (/reward-points\.js/.test(m.params.url) && !scriptId) {
          scriptId = m.params.scriptId;
          ws.send(JSON.stringify({ id: 2, method: 'Debugger.getScriptSource', params: { scriptId } }));
        }
        return;
      }
      if (m.id === 1 && method === 'Debugger.getScriptSource') {
        if (!scriptId) { clearTimeout(timer); try { ws.close(); } catch (e) {} return resolve({ notFound: true }); }
        return;
      }
      if (m.id === 2) {
        clearTimeout(timer); try { ws.close(); } catch (e) {}
        if (m.error) return reject(new Error(JSON.stringify(m.error)));
        const src = (m.result && m.result.scriptSource) || '';
        resolve({
          footLines: src.split('\n').filter((l) => /id: '(left|right)Foot'/.test(l)).map((l) => l.trim()),
          len: src.length,
        });
      }
    });
    ws.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

(async () => {
  const targets = await listTargets();
  const page = targets.find((t) => t.type === 'page' && /192\.168\.101\.10:8443/.test(t.url || ''));
  if (!page) { console.error('找不到游戏页面'); process.exit(1); }

  console.log('=== [1] 重载前：浏览器实际执行的脚点参数 ===');
  const before = await cdp(page.webSocketDebuggerUrl, 'Debugger.getScriptSource', {});
  console.log(JSON.stringify(before, null, 2));

  console.log('\n=== [2] 强制绕过缓存重载页面 ===');
  try {
    await cdp(page.webSocketDebuggerUrl, 'Page.reload', { ignoreCache: true });
    console.log('Page.reload(ignoreCache=true) 已发出');
  } catch (e) {
    console.log('reload 调用:', e.message);
  }

  await new Promise((r) => setTimeout(r, 9000));

  // 重载后需重新取 target（页面可能换 targetId）
  const targets2 = await listTargets();
  const page2 = targets2.find((t) => t.type === 'page' && /192\.168\.101\.10:8443/.test(t.url || ''));
  if (!page2) { console.error('重载后找不到游戏页面'); process.exit(1); }

  console.log('\n=== [3] 重载后：浏览器实际执行的脚点参数 ===');
  const after = await cdp(page2.webSocketDebuggerUrl, 'Debugger.getScriptSource', {});
  console.log(JSON.stringify(after, null, 2));

  const b = (before.footLines || []).join('|');
  const a = (after.footLines || []).join('|');
  console.log('\n=== 结论 ===');
  if (b && a && b !== a) {
    console.log('★ 两次执行代码不同 → 证明真机此前跑的是【缓存旧版】，磁盘上的新参数从未在设备生效。');
    console.log('  重载前:', b);
    console.log('  重载后:', a);
  } else {
    console.log('两次一致（可能未触发重载或脚本本就一致）:', a || b);
  }
  process.exit(0);
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
