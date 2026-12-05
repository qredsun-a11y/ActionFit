/**
 * verify-pose-link.cjs —— 本地「姿态推理链路」自动健康检查（零依赖，不占真人）
 * =============================================================================
 * 用法：
 *   node tools/qa/verify-pose-link.cjs [观察秒数，默认 18]
 *
 * 环境变量：
 *   PAGE_URL    默认 http://127.0.0.1:8765/index.html
 *   CDP_BASE    默认 http://127.0.0.1:9333（已有则复用，没有就自动拉起 Chrome）
 *   CHROME_PATH Chrome 可执行文件路径（默认自动探测 Program Files）
 *
 * 它做什么：
 *   自举 HTTP 服务 → 自举 headless Chrome（带 Chromium 假摄像头）→ 打开页面
 *   → 直接驱动 MF.App.pose.start() → 观察 onResults / send 计数增长。
 *
 * 定位的是「三层定位法」的**第 ①层：链路**。
 *   链路通 ≠ 动作识别对 —— 假摄像头是 Chromium 的测试图案，画面里没有人，
 *   所以 poseLandmarks 必然为空（这是预期，不是缺陷）。
 *   本脚本只回答「推理图是否在跑」，动作判定是否正确请走 verify-*.cjs / replay-*.cjs。
 *
 * 期望结果：SUMMARY pass=6 fail=0
 */
const { spawn, spawnSync } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..', '..');
const OBS_SEC = parseInt(process.argv[2] || '18', 10);
const PAGE_URL = process.env.PAGE_URL || 'http://127.0.0.1:8765/index.html';
const CDP_BASE = process.env.CDP_BASE || 'http://127.0.0.1:9333';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 30000) =>
  Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);

const R = { pass: 0, fail: 0 };
const chk = (name, ok, detail) => {
  ok ? R.pass++ : R.fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
};

const children = [];
function cleanup() {
  for (const c of children) { try { c.kill('SIGKILL'); } catch (e) {} }
}

// ---------- 1. HTTP 服务 ----------
async function httpAlive(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch (e) { return false; }
}

async function ensureHttp() {
  if (await httpAlive(PAGE_URL)) return { spawned: false };
  const m = PAGE_URL.match(/^https?:\/\/(127\.0\.0\.1|localhost):(\d+)/);
  if (!m) return { spawned: false, note: '非本地 URL，跳过自举' };
  const port = m[2];
  const py = ['python', 'python3'].find(p => {
    const r = spawnSync(p, ['--version'], { encoding: 'utf8', shell: true });
    return r.status === 0;
  });
  if (!py) return { spawned: false, note: '未找到 python' };
  const c = spawn(py, ['-m', 'http.server', port, '--bind', '127.0.0.1'],
    { cwd: ROOT, stdio: 'ignore', shell: true });
  children.push(c);
  for (let i = 0; i < 20; i++) {
    await sleep(400);
    if (await httpAlive(PAGE_URL)) return { spawned: true, port };
  }
  return { spawned: false, note: 'HTTP 自举失败' };
}

// ---------- 2. Chrome ----------
function findChrome() {
  const cands = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  for (const p of cands) { try { if (fs.existsSync(p)) return p; } catch (e) {} }
  return null;
}

async function cdpAlive(base) {
  try {
    const r = await fetch(base + '/json/version', { signal: AbortSignal.timeout(1500) });
    return r.ok ? await r.json() : null;
  } catch (e) { return null; }
}

async function ensureChrome() {
  const existing = await cdpAlive(CDP_BASE);
  if (existing) return { spawned: false, browser: existing.Browser };
  const exe = findChrome();
  if (!exe) return { spawned: false, note: '未找到 Chrome/Edge' };
  const profile = path.join(os.tmpdir(), 'mf-verify-pose-' + Date.now());
  fs.mkdirSync(profile, { recursive: true });
  const port = (CDP_BASE.match(/:(\d+)$/) || [, '9333'])[1];
  const args = [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check',
    '--disable-gpu-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--ignore-certificate-errors',
    '--window-size=540,1080',
    'about:blank',
  ];
  const child = spawn(exe, args, { stdio: 'ignore' });
  children.push(child);
  for (let i = 0; i < 50; i++) {
    await sleep(400);
    const v = await cdpAlive(CDP_BASE);
    if (v) return { spawned: true, browser: v.Browser };
    if (child.exitCode !== null) return { spawned: false, note: 'Chrome 提前退出 code=' + child.exitCode };
  }
  return { spawned: false, note: 'Chrome 启动超时' };
}

// ---------- 3. CDP 客户端 ----------
async function connect() {
  const tabs = await (await fetch(CDP_BASE + '/json')).json();
  const p = tabs.find(x => x.type === 'page');
  if (!p) throw new Error('无可用 page target');
  const ws = new WebSocket(p.webSocketDebuggerUrl);
  await wd(new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('WS 连接失败')); }));
  let id = 0; const pend = new Map(); const errors = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails || {};
      errors.push((d.exception && d.exception.description) || d.text || 'unknown');
    }
  };
  const send = (m, pr = {}) => wd(new Promise(r => {
    const n = ++id; pend.set(n, r); ws.send(JSON.stringify({ id: n, method: m, params: pr }));
  }));
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) {
      throw new Error('EVAL: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 400));
    }
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  return { ws, send, ev, errors };
}

// 页面内读取当前计数（用 MF.App.pose 实例，不用模块对象）
const READ_CNT = `(function(){
  var p = window.MF && window.MF.App && window.MF.App.pose;
  if (!p) return { found:false };
  return {
    found: true,
    running: !!p.running,
    ready: !!p._readyToSend,
    tick: p._loopTick || 0,
    res: window.__hcRes || 0,
    send: window.__hcSend || 0,
    lm: p.lastLandmarks ? p.lastLandmarks.length : 0,
    vReady: p.video ? p.video.readyState : -1,
    vSize: p.video ? (p.video.videoWidth + 'x' + p.video.videoHeight) : null
  };
})()`;

(async () => {
  console.log('=== 本地姿态推理链路自检（headless + 假摄像头，不占真人） ===');
  console.log('PAGE_URL =', PAGE_URL, ' CDP_BASE =', CDP_BASE);

  const h = await ensureHttp();
  console.log('[http]', h.spawned ? `已自启本地服务 :${h.port}` : `复用现有服务${h.note ? '（' + h.note + '）' : ''}`);
  chk('页面可访问', await httpAlive(PAGE_URL), PAGE_URL);

  const ch = await ensureChrome();
  console.log('[chrome]', ch.spawned ? '已自启 headless Chrome' : '复用已有 CDP 实例', ch.browser || ch.note || '');
  chk('CDP 可连接', !!(await cdpAlive(CDP_BASE)), CDP_BASE);

  const { ws, send, ev, errors } = await connect();
  await send('Runtime.enable'); await send('Page.enable');

  await send('Page.navigate', { url: PAGE_URL });
  await sleep(4500);

  const title = await ev('document.title');
  const hasApp = await ev('!!(window.MF && window.MF.App && window.MF.App.pose)');
  chk('页面加载完成', !!title, title);
  chk('MF.App.pose 实例存在', !!hasApp);

  // 装计数 hook（onResults）+ 驱动 start()
  const st = await ev(`(function(){
    var p = window.MF.App.pose;
    window.__hcRes = 0; window.__hcSend = 0;
    if (!p.__hcHooked) {
      p.__hcHooked = true;
      var orig = p._onResults.bind(p);
      p._onResults = function(results){
        window.__hcRes++;
        // start 之后 pose.pose 才存在，此时补装 send 计数
        if (p.pose && p.pose.send && !p.pose.__hcHooked) {
          p.pose.__hcHooked = true;
          var os = p.pose.send.bind(p.pose);
          p.pose.send = function(x){ window.__hcSend++; return os(x); };
        }
        return orig(results);
      };
    }
    try {
      window.__hcStart = p.running ? Promise.resolve('already') :
        p.start().then(function(){return 'started';}, function(e){return 'ERR:' + (e && e.message || e);});
      return 'invoked';
    } catch (e) { return 'THROW:' + e; }
  })()`);
  const stRes = await ev('window.__hcStart');
  chk('pose.start() 成功', stRes === 'started' || stRes === 'already', stRes);

  await sleep(3000);
  const s1 = await ev(READ_CNT);
  console.log(`[t=3s] ${JSON.stringify(s1)}`);
  chk('pose.running = true', !!s1.running, s1.running);
  chk('摄像头有帧 (video.readyState >= 2)', s1.vReady >= 2, 'readyState=' + s1.vReady + ' size=' + s1.vSize);

  // 观察窗口
  await sleep(OBS_SEC * 1000);
  const s2 = await ev(READ_CNT);
  console.log(`[t=${3 + OBS_SEC}s] ${JSON.stringify(s2)}`);

  chk('onResults 计数持续增长（推理图在跑）', s2.res > s1.res, `${s1.res} → ${s2.res}（${OBS_SEC}s）`);
  chk('send 计数 > 0（帧确实投喂给 graph）', s2.send > 0, 'send=' + s2.send);
  chk('无未捕获 JS 异常', errors.length === 0, errors.slice(0, 2).join(' | ') || 'none');
  chk('假摄像头画面无人 → landmarks 为空（预期）', s2.lm === 0, 'lm=' + s2.lm);

  try { ws.close(); } catch (e) {}
  cleanup();
  console.log(`\nSUMMARY pass=${R.pass} fail=${R.fail}`);
  process.exit(R.fail ? 1 : 0);
})().catch(e => {
  console.error('[FATAL]', e && e.message || e);
  cleanup();
  process.exit(1);
});
