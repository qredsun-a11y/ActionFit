/**
 * probe-stage-geometry.cjs —— 只读探针：核实「landmark 坐标」↔「舞台 canvas 坐标」换算
 * ---------------------------------------------------------------------------
 * 关注点：真人骨架坐标是【摄像头原始帧归一化坐标】(0~1)，
 *         而奖励点画在【舞台 canvas】上；两者之间隔着 video 的 object-fit:cover 裁切。
 * 若未补偿，奖励点在水平方向会整体偏移并被拉伸 —— 直接决定「真人骨架系」方案能否落地。
 *
 * 只读：只临时把 #screen-game 设为可见以取得布局尺寸，随后恢复；不启动摄像头、不需要真人。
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

function cdpEval(wsUrl, expr) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { perMessageDeflate: false, maxPayload: 256 * 1024 });
    const timer = setTimeout(() => { try { ws.close(); } catch (e) {} reject(new Error('timeout')); }, 20000);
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
  if (!page) { console.error('找不到游戏页面（adb forward 可能掉了）'); process.exit(1); }
  console.log('页面:', page.url);

  const expr = `(async () => {
    const out = { steps: [] };
    const q = (s) => document.querySelector(s);
    const rect = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { w: +b.width.toFixed(2), h: +b.height.toFixed(2) }; };
    // 1) 临时显示游戏页以取得真实布局尺寸
    const game = q('#screen-game'), home = q('#screen-home');
    const prevGame = game && game.className, prevHome = home && home.className;
    if (game) game.classList.add('active');
    if (home) home.classList.remove('active');
    await new Promise(r => setTimeout(r, 400));
    const stage = q('.stage'), video = q('#video'), rc = q('#reward-canvas'), pc = q('#pose-canvas');
    out.stageRect = rect(stage);
    out.videoRect = rect(video);
    out.rewardCanvasRect = rect(rc);
    out.poseCanvasRect = rect(pc);
    out.videoStyle = video ? { objectFit: getComputedStyle(video).objectFit, transform: getComputedStyle(video).transform } : null;
    out.poseStyle = pc ? { objectFit: getComputedStyle(pc).objectFit, transform: getComputedStyle(pc).transform } : null;
    out.rewardStyle = rc ? { objectFit: getComputedStyle(rc).objectFit, transform: getComputedStyle(rc).transform } : null;
    out.dpr = window.devicePixelRatio;
    out.innerWH = { w: window.innerWidth, h: window.innerHeight };

    // 2) cover 裁切换算
    const sw = out.stageRect.w, sh = out.stageRect.h;
    const vw = 480, vh = 640;                      // 本项目真机摄像头输入分辨率（历史实测）
    out.videoAssumed = { w: vw, h: vh };
    if (sw > 0) {
      const cover = Math.max(sw / vw, sh / vh);
      const renderedW = vw * cover, renderedH = vh * cover;
      out.cover = {
        coverScale: +cover.toFixed(5),
        renderedW: +renderedW.toFixed(2), renderedH: +renderedH.toFixed(2),
        cropX: +((renderedW - sw) / 2).toFixed(2), cropY: +((renderedH - sh) / 2).toFixed(2),
        mapX: { a: +(renderedW / sw).toFixed(5), b: +(-((renderedW - sw) / 2) / sw).toFixed(5) },
        mapY: { a: +(renderedH / sh).toFixed(5), b: +(-((renderedH - sh) / 2) / sh).toFixed(5) },
      };
      // 3) 水平错位量（landmark 归一化 → canvas 像素）
      out.horizErrorPx = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1].map((u) => ({
        u,
        naive: +(u * sw).toFixed(1),
        covered: +(u * renderedW - (renderedW - sw) / 2).toFixed(1),
      }));
      out.maxHorizErrorPx = +Math.max(...out.horizErrorPx.map(h => Math.abs(h.naive - h.covered))).toFixed(1);
      out.horizStretch = +(renderedW / sw).toFixed(4);
    }
    // 4) 还原
    if (game) game.className = prevGame;
    if (home) home.className = prevHome;
    await new Promise(r => setTimeout(r, 200));
    out.restored = { game: game && game.className, home: home && home.className };
    return out;
  })()`;

  const v = await cdpEval(page.webSocketDebuggerUrl, expr);
  console.log(JSON.stringify(v, null, 2));
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
