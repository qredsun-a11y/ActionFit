/**
 * live-monitor.js —— 真人摄像头联调实时观测台
 * -----------------------------------------------------------
 * 用 Chrome DevTools Protocol 连接到跑游戏的页面，
 * 每秒采样一次「摄像头 → 骨架 → 动作 → 3D兔子 → 命中」全链路状态，
 * 让真人在摄像头前做动作时，能直观看到每一环是否真的通了。
 *
 * 用法：
 *   1) 手机真机：手机 Chrome 开远程调试，adb forward tcp:19222 localabstract:chrome_devtools_remote
 *      node tools/live-monitor.js 19222
 *   2) 本机浏览器：Chrome 带 --remote-debugging-port=9333 启动
 *      node tools/live-monitor.js 9333
 *   3) 默认端口 9333；可用 --seconds=N 控制采样时长（默认 30 秒）
 *
 * 读数说明：
 *   cam    摄像头流 readyState（4=有画面）
 *   lm     骨架关键点数量 + 平均可见度（33/0.9+ 为佳）
 *   action ActionDetector 当前识别动作
 *   3D     Three.js 兔子层 enabled/visible
 *   game   游戏状态 + 当前段目标动作
 *   score  得分 / 连击（命中会增长）
 */
const HOST = process.env.CDP_HOST || 'http://127.0.0.1';
const args = process.argv.slice(2);
const PORT = args.find(a => /^\d+$/.test(a)) || '9333';
const secArg = args.find(a => a.startsWith('--seconds='));
const SECONDS = secArg ? parseInt(secArg.split('=')[1], 10) : 30;
const INTERVAL = 500;

const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws, id = 0;
const pend = new Map();

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const n = ++id;
    pend.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params }));
    setTimeout(() => {
      if (pend.has(n)) { pend.delete(n); reject(new Error('timeout ' + method)); }
    }, 10000);
  });
}

async function findTarget() {
  const tabs = await (await fetch(`${HOST}:${PORT}/json`)).json();
  const pages = tabs.filter(t => t.type === 'page' &&
    (t.url.includes('8443') || t.url.includes('8765') || t.title.includes('神州行')));
  if (!pages.length) throw new Error('未找到游戏页标签，当前标签: ' + tabs.map(t => t.title + '|' + t.url).join(', '));
  return pages[pages.length - 1];
}

const SAMPLE_EXPR = `(() => {
  const out = {};
  try {
    const MF = window.MF || {};
    const app = MF.App || {};
    const p = app.pose || {};
    const g = app.game || {};
    let v = p.video;
    // 兜底：pose.video 引用可能在换屏后被替换，从 DOM 找真实 video 元素
    if (!v || v.readyState < 2) {
      const domV = document.getElementById('video') || document.querySelector('video');
      if (domV && domV.readyState >= (v ? v.readyState : 0)) v = domV;
    }

    // 设备层
    out.cam = v ? v.readyState : -1;
    out.camWH = v ? (v.videoWidth + 'x' + v.videoHeight) : '-';

    // 骨架层
    const lm = p.lastLandmarks;
    if (lm && lm.length) {
      const vis = lm.reduce((s, q) => s + (q.visibility || 0), 0) / lm.length;
      out.lm = lm.length;
      out.vis = +vis.toFixed(2);
      const idx = { nose:0, lsh:11, rsh:12, lw:15, rw:16, lhip:23, rhip:24, lk:25, rk:26, la:27, ra:28 };
      out.key = {};
      for (const k in idx) {
        const q = lm[idx[k]];
        out.key[k] = q ? [+q.x.toFixed(2), +q.y.toFixed(2)] : null;
      }
    } else { out.lm = 0; out.vis = 0; out.key = {}; }

    // 动作层
    const d = p.detector || {};
    out.action = d.currentAction || 'none';
    out.baseline = !!d.baseline;

    // 3D 层
    const a3 = MF.Avatar3D || {};
    out.a3 = (typeof a3.isEnabled === 'function' ? a3.isEnabled() : false) && !!a3._visible;

    // 游戏层
    out.state = g.state || '-';
    out.score = g.score != null ? g.score : '-';
    out.combo = g.combo != null ? g.combo : '-';
    const seg = (typeof g._currentSegment === 'function') ? g._currentSegment() : null;
    out.target = seg ? seg.action : '-';
    out.segIndex = g.segmentIndex != null ? g.segmentIndex : '-';
    out.screen = app.currentScreen || '-';
    // 最后一条「有效命中」动作：hits 同时记录 ok:false 的不匹配动作，
    // 必须过滤 ok 才能拿到真正触发得分增长的动作，否则命中提示会误显示为 none
    const okHits = (g.hits || []).filter(h => h.ok);
    out.lastHit = okHits.length ? (okHits[okHits.length - 1].action || '-') : '-';
  } catch (e) { out.error = String(e); }
  return out;
})()`;

const pad = (s, n) => String(s).padEnd(n).slice(0, n);

async function main() {
  const target = await findTarget();
  console.error('[target] ' + target.title + ' @ ' + target.url);
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) {
      const { resolve, reject } = pend.get(m.id);
      pend.delete(m.id);
      m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
    }
  };
  await send('Runtime.enable');
  try { await send('Page.enable'); await send('Page.bringToFront'); } catch (e) {}

  console.log('');
  console.log('真人联调观测台  |  端口 ' + PORT + '  |  采样 ' + SECONDS + ' 秒');
  console.log('动作映射: run=原地跑 walk=原地走 jump=跳跃 squat=蹲 armstretch=手臂伸展 leftrase=左臂上举 rightraise=右臂上举 bothraise=双臂上举');
  console.log('─'.repeat(96));
  console.log(pad('时间', 8) + pad('画面', 6) + pad('骨架', 16) + pad('识别动作', 14) +
              pad('3D兔', 7) + pad('游戏/目标', 20) + pad('得分', 8) + '连击');
  console.log('─'.repeat(96));

  const start = Date.now();
  let lastHit = null;
  while (Date.now() - start < SECONDS * 1000) {
    let s;
    try {
      const r = await send('Runtime.evaluate', { expression: SAMPLE_EXPR, returnByValue: true });
      s = r.result.value;
    } catch (e) {
      console.log(pad('ERR', 8) + e.message);
      await sleep(INTERVAL);
      continue;
    }
    if (s.error) { console.log(pad('ERR', 8) + s.error); await sleep(INTERVAL); continue; }

    const t = ((Date.now() - start) / 1000).toFixed(1) + 's';
    const cam = s.cam >= 2 ? 'OK(' + s.camWH + ')' : '未就绪(' + s.cam + ')';
    const lm = s.lm ? (s.lm + '点/可见' + s.vis) : '无骨架';
    const a3 = s.a3 ? '显示' : '隐藏';

    // 命中提示：得分或连击变化
    let hit = '';
    if (lastHit && (s.score !== lastHit.score || s.combo !== lastHit.combo)) {
      // 打印触发命中的真实动作（采样间隔内 s.action 可能已切换到 none）
      hit = '  ← 命中!(' + s.lastHit + ')';
    }
    lastHit = { score: s.score, combo: s.combo };

    const gameInfo = s.state + '/' + s.target;
    console.log(pad(t, 8) + pad(cam, 14) + pad(lm, 16) + pad(s.action, 14) +
                pad(a3, 7) + pad(gameInfo, 20) + pad(s.score, 8) + s.combo + hit);
    await sleep(INTERVAL);
  }
  console.log('─'.repeat(96));
  console.log('观测结束。判读：骨架持续 33点/可见0.9+ 且识别动作随你动作变化 = 链路正常。');
  ws.close();
  process.exit(0);
}

main().catch(e => { console.error('ERR:', e.message); process.exit(1); });
