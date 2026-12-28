/**
 * cdp-boot.cjs —— QA 脚本共享的「浏览器自举 + CDP 连接」工具（零依赖）
 * =============================================================================
 * 用法：
 *   const boot = require('./cdp-boot.cjs');
 *   const base = await boot.ensure();     // 自举 HTTP 服务 + headless Chrome
 *   const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765|8443/ });
 *   ...
 *   boot.cleanup();                      // 退出前清理自举的临时进程
 *
 * 为什么要它：
 *   ① 以前 headless 脚本都假设「外面已经开好 Chrome 9222」，没开就直接
 *      `FATAL fetch failed` —— 验证链条断在准备环节，而不是被测逻辑。
 *   ② 后台任务起的长驻 Chrome **会被会话回收**（exit 127 是被回收，不是启动失败），
 *      所以不能依赖外部常驻，必须脚本自举 + 自清理。
 *
 * 自举的 Chrome 参数：
 *   --headless=new                      无界面
 *   --use-fake-device-for-media-stream   Chromium 假摄像头（喂测试图案）
 *   --use-angle=swiftshader             软件渲染 WebGL（本机无 GPU 上下文）
 *   临时 user-data-dir，用完即弃
 */
const { spawn, spawnSync } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_BASE = process.env.CDP_BASE || 'http://127.0.0.1:9333';
const DEFAULT_PAGE = process.env.PAGE_URL || 'http://127.0.0.1:8765/index.html';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 30000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);

const children = [];

/** 清理所有自举的子进程 */
function cleanup() {
  for (const c of children) { try { c.kill('SIGKILL'); } catch (e) {} }
  children.length = 0;
}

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

async function httpAlive(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(2000) });
    await r.arrayBuffer();   // Node 22 undici：未消费的响应体会在 Parser.finish 触发断言崩溃
    return r.ok;
  } catch (e) { return false; }
}

/** 确保页面可访问；不可达则用 python -m http.server 自启 */
async function ensureHttp(pageUrl = DEFAULT_PAGE) {
  if (await httpAlive(pageUrl)) return { spawned: false };
  const m = pageUrl.match(/^https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)/);
  if (!m) return { spawned: false, note: '非本地 URL，跳过自举' };
  const py = ['python', 'python3'].find(p => {
    const r = spawnSync(p, ['--version'], { encoding: 'utf8', shell: true });
    return r.status === 0;
  });
  if (!py) return { spawned: false, note: '未找到 python' };
  const c = spawn(py, ['-m', 'http.server', m[1], '--bind', '127.0.0.1'],
    { cwd: ROOT, stdio: 'ignore', shell: true });
  children.push(c);
  for (let i = 0; i < 20; i++) {
    await sleep(400);
    if (await httpAlive(pageUrl)) return { spawned: true, port: m[1] };
  }
  return { spawned: false, note: 'HTTP 自举失败' };
}

async function cdpAlive(base) {
  try {
    const r = await fetch(base + '/json/version', { signal: AbortSignal.timeout(1500) });
    return r.ok ? await r.json() : null;
  } catch (e) { return null; }
}

/** 确保 CDP 可连；不可连则拉起临时 headless Chrome */
async function ensureChrome(base = DEFAULT_BASE, pageUrl = DEFAULT_PAGE) {
  const existing = await cdpAlive(base);
  if (existing) return { spawned: false, browser: existing.Browser };
  const exe = findChrome();
  if (!exe) return { spawned: false, note: '未找到 Chrome/Edge' };
  const profile = path.join(os.tmpdir(), 'mf-cdp-' + Date.now());
  fs.mkdirSync(profile, { recursive: true });
  const port = (base.match(/:(\d+)$/) || [, '9333'])[1];
  const child = spawn(exe, [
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
    pageUrl,
  ], { stdio: 'ignore' });
  children.push(child);
  for (let i = 0; i < 50; i++) {
    await sleep(400);
    const v = await cdpAlive(base);
    if (v) return { spawned: true, browser: v.Browser };
    if (child.exitCode !== null) return { spawned: false, note: 'Chrome 提前退出 code=' + child.exitCode };
  }
  return { spawned: false, note: 'Chrome 启动超时' };
}

/**
 * 一站式自举：HTTP 服务 + Chrome，返回 CDP base
 * @param {object} opt {base, pageUrl, quiet}
 */
async function ensure(opt = {}) {
  const base = opt.base || DEFAULT_BASE;
  const pageUrl = opt.pageUrl || DEFAULT_PAGE;
  const h = await ensureHttp(pageUrl);
  if (!opt.quiet) console.log('[boot http]', h.spawned ? `已自启 :${h.port}` : `复用现有${h.note ? '（' + h.note + '）' : ''}`);
  const c = await ensureChrome(base, pageUrl);
  if (!opt.quiet) console.log('[boot chrome]', c.spawned ? '已自启 headless Chrome' : '复用已有 CDP 实例', c.browser || c.note || '');
  return base;
}

/** 连接 CDP 并返回最小客户端 */
async function connect(base = DEFAULT_BASE, opt = {}) {
  // ⚠️ 手机 CDP 在屏幕熄灭 / Dozing 时 HTTP 端点会挂起不给响应。
  //    fetch 默认无超时 → 验证脚本永久卡死（表现为 0 输出直到被 kill）。
  //    这里加硬超时，让连接失败快速抛错而不是无限等待。
  const ctl = AbortSignal.timeout(4000);
  let tabs;
  try {
    tabs = await (await fetch(base + '/json', { signal: ctl })).json();
  } catch (e) {
    throw new Error('CDP /json 不可达（设备可能已息屏/离线）: ' + (e && e.message));
  }
  const re = opt.urlMatch;
  let p = tabs.find(x => x.type === 'page' && (!re || re.test(x.url)));
  if (!p) p = tabs.find(x => x.type === 'page');
  if (!p) throw new Error('无可用 page target');

  const ws = new WebSocket(p.webSocketDebuggerUrl);
  await wd(new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('WS 连接失败')); }));
  let id = 0; const pend = new Map(); const errors = []; const failedReqs = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails || {};
      errors.push((d.exception && d.exception.description) || d.text || 'unknown');
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      errors.push((m.params.args || []).map(a => a.value ?? a.description ?? '').join(' '));
    }
    if (m.method === 'Network.loadingFailed') {
      // ⚠️ `net::ERR_ABORTED` 是 Chrome 对「请求被取消」的通用标记 ——
      //   脚本开头 `Page.reload({ignoreCache:true})` 会打断首屏尚未完成的请求，
      //   这属于正常噪声，不是资源加载失败。真实失败走下面的 responseReceived(4xx/5xx)。
      const err = m.params.errorText || '';
      if (!/ERR_ABORTED/.test(err)) failedReqs.push(err);
    }
    if (m.method === 'Network.responseReceived') {
      const st = m.params.response.status; const u = m.params.response.url || '';
      if (st >= 400 && !/favicon\.ico$/.test(u)) failedReqs.push(`${st} ${u}`);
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
  return { ws, send, ev, errors, failedReqs, pageUrl: p.url };
}

module.exports = { ensure, ensureHttp, ensureChrome, connect, cleanup, sleep, wd, ROOT, DEFAULT_BASE, DEFAULT_PAGE };
