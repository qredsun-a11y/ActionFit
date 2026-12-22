/**
 * probe-video-intrinsic.cjs —— 只读探针：读真机摄像头的真实分辨率与舞台换算
 * 只启动摄像头取尺寸，不做任何产品改动；不依赖真人入镜。
 */
'use strict';
const WebSocket = require('ws');
const http = require('http');

const HOST = '127.0.0.1', PORT = 19222;
const listTargets = () => new Promise((res, rej) => {
  http.get({ host: HOST, port: PORT, path: '/json/list' }, (r) => {
    let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } });
  }).on('error', rej);
});

function cdpEval(wsUrl, expr, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { perMessageDeflate: false, maxPayload: 256 * 1024 });
    const timer = setTimeout(() => { try { ws.close(); } catch (e) {} reject(new Error('timeout')); }, timeoutMs);
    ws.on('open', () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } })));
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch (e) { return; }
      if (m.id === 1) {
        clearTimeout(timer); try { ws.close(); } catch (e) {}
        if (m.error) return reject(new Error(JSON.stringify(m.error)));
        if (m.result && m.result.exceptionDetails) return reject(new Error('EXC: ' + JSON.stringify(m.result.exceptionDetails).slice(0, 600)));
        resolve(m.result && m.result.result ? m.result.result.value : null);
      }
    });
    ws.on('error', (e) => reject(e));
  });
}

(async () => {
  const targets = await listTargets();
  const page = targets.find((t) => t.type === 'page' && /神州行|192\.168\.101\.10:8443/.test((t.url || '') + (t.title || '')));
  if (!page) { console.error('找不到游戏页面'); process.exit(1); }
  console.log('页面:', page.url);

  // 1) 启动摄像头（只取分辨率，随后停掉）
  const startExpr = `(async () => {
    try {
      const p = MF.App.pose;
      await p.start();
      return 'started';
    } catch (e) { return 'ERR ' + e.message; }
  })()`;
  console.log('启动摄像头:', await cdpEval(page.webSocketDebuggerUrl, startExpr, 30000));

  await new Promise((r) => setTimeout(r, 2500));

  const expr = `(() => {
    const out = {};
    const vids = Array.from(document.querySelectorAll('video'));
    out.videos = vids.map(v => ({ id: v.id, w: v.videoWidth, h: v.videoHeight, ready: v.readyState, paused: v.paused }));
    const stage = document.querySelector('#screen-game .stage');
    if (stage) {
      const b = stage.getBoundingClientRect();
      out.stage = { w: +b.width.toFixed(2), h: +b.height.toFixed(2) };
      const v = vids.find(x => x.videoWidth > 0);
      if (v) {
        const cover = Math.max(b.width / v.videoWidth, b.height / v.videoHeight);
        const rw = v.videoWidth * cover, rh = v.videoHeight * cover;
        out.cover = {
          video: { w: v.videoWidth, h: v.videoHeight },
          coverScale: +cover.toFixed(5),
          renderedW: +rw.toFixed(2), renderedH: +rh.toFixed(2),
          cropX: +((rw - b.width) / 2).toFixed(2), cropY: +((rh - b.height) / 2).toFixed(2),
          mapX: { a: +(rw / b.width).toFixed(5), b: +(-((rw - b.width) / 2) / b.width).toFixed(5) },
          mapY: { a: +(rh / b.height).toFixed(5), b: +(-((rh - b.height) / 2) / b.height).toFixed(5) },
          maxHorizErrorPx: +Math.max(...[0, .25, .5, .75, 1].map(u => Math.abs(u * b.width - (u * rw - (rw - b.width) / 2)))).toFixed(1),
        };
      }
    }
    const MF = window.MF;
    const lm = MF && MF.App && MF.App.pose ? MF.App.pose.lastLandmarks : null;
    out.hasLandmarks = !!(lm && lm.length === 33);
    return out;
  })()`;
  console.log(JSON.stringify(await cdpEval(page.webSocketDebuggerUrl, expr), null, 2));

  // 2) 停掉摄像头
  const stopExpr = `(async () => { try { await MF.App.pose.stop(); return 'stopped'; } catch(e){ return 'ERR '+e.message; } })()`;
  console.log('停止摄像头:', await cdpEval(page.webSocketDebuggerUrl, stopExpr));
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
