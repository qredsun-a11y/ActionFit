/**
 * capture-landmarks.cjs —— 采集 landmark fixture（真人素材 → 33 点 JSON）
 * =============================================================================
 * 用法：
 *   node tools/qa/capture-landmarks.cjs <图片路径> [fixture名] [--flip] [--scale=0.7] [--shift=0.1,0.05]
 *
 * 做什么：
 *   用 MediaPipe IMAGE 模式从静态图片里抽出 33 个关键点，
 *   按运行时的镜像规则（x → 1-x）落盘成 JSON fixture。
 *   之后判定逻辑任何改动，都可以用 `replay-detector.cjs` 离线重放这些真实骨架，
 *   **不再需要真人配合**。
 *
 * 素材来源：
 *   图片不入库（体积大），只有 landmark fixture 入库。
 *   本机可用素材：.screenshots/.tmp/A_full_body_photograph_of_one__*.png
 *   采集前把图片路径作为参数传进来即可。
 *
 * 输出：
 *   tools/qa/fixtures/<name>.json
 *   { name, src, w, h, variant, capturedAt, landmarks:[{x,y,z,visibility}×33] }
 */
const { spawn } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..', '..');
const FIXDIR = path.join(__dirname, 'fixtures');

const args = process.argv.slice(2);
const flags = args.filter(a => a.startsWith('--'));
const pos = args.filter(a => !a.startsWith('--'));
const imgPath = pos[0];
const name = pos[1] || (imgPath ? path.basename(imgPath).replace(/\.[^.]+$/, '') : null);
const wantFlip = flags.includes('--flip');
const scaleArg = (flags.find(f => f.startsWith('--scale=')) || '').split('=')[1];
const shiftArg = (flags.find(f => f.startsWith('--shift=')) || '').split('=')[1];

if (!imgPath || !name) {
  console.error('用法：node tools/qa/capture-landmarks.cjs <图片路径> [fixture名] [--flip] [--scale=0.7] [--shift=0.1,0.05]');
  process.exit(2);
}
if (!fs.existsSync(imgPath)) {
  console.error('[FATAL] 图片不存在：' + imgPath);
  process.exit(2);
}

const CHROME_CANDS = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);
const CHROME = CHROME_CANDS.find(p => { try { return fs.existsSync(p); } catch (e) { return false; } });
if (!CHROME) { console.error('[FATAL] 未找到 Chrome/Edge'); process.exit(2); }

const PORT = 9335;
const PAGE_URL = process.env.PAGE_URL || 'http://127.0.0.1:8765/index.html';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 60000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);

(async () => {
  // --- HTTP 服务（页面需同源才能加载 vendor 资源） ---
  async function httpAlive(u) {
    try { const r = await fetch(u, { signal: AbortSignal.timeout(2000) }); return r.ok; } catch (e) { return false; }
  }
  const kids = [];
  if (!(await httpAlive(PAGE_URL))) {
    const m = PAGE_URL.match(/:(\d+)/);
    const py = ['python', 'python3'].find(p => {
      const r = require('child_process').spawnSync(p, ['--version'], { encoding: 'utf8', shell: true });
      return r.status === 0;
    });
    if (py) {
      const c = spawn(py, ['-m', 'http.server', m[1], '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore', shell: true });
      kids.push(c);
      for (let i = 0; i < 20; i++) { await sleep(400); if (await httpAlive(PAGE_URL)) break; }
    }
  }

  // --- Chrome ---
  const profile = path.join(os.tmpdir(), 'mf-capture-' + Date.now());
  fs.mkdirSync(profile, { recursive: true });
  const child = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*',
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    '--ignore-certificate-errors', 'about:blank',
  ], { stdio: 'ignore' });
  kids.push(child);

  let base = null;
  for (let i = 0; i < 50 && !base; i++) {
    await sleep(400);
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1200) });
      if (r.ok) base = `http://127.0.0.1:${PORT}`;
    } catch (e) {}
  }
  if (!base) { console.error('[FATAL] CDP 起不来'); kids.forEach(k => k.kill('SIGKILL')); process.exit(1); }

  const tabs = await (await fetch(base + '/json')).json();
  const p = tabs.find(x => x.type === 'page');
  const ws = new WebSocket(p.webSocketDebuggerUrl);
  await wd(new Promise((r, j) => { ws.onopen = r; ws.onerror = j; }));
  let id = 0; const pend = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (m, pr = {}) => wd(new Promise(r => { const n = ++id; pend.set(n, r); ws.send(JSON.stringify({ id: n, method: m, params: pr })); }));
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) throw new Error('EVAL: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 600));
    return r.result && r.result.result ? r.result.result.value : undefined;
  };

  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: PAGE_URL });
  await sleep(4000);

  // 图片走**同源 HTTP**（页面与图片同在项目根下）——避免 base64 大表达式，也避免跨域污染 canvas
  const ORIGIN = (PAGE_URL.match(/^(https?:\/\/[^/]+)/) || [, 'http://127.0.0.1:8765'])[1];
  const SRCDIR = path.join(ROOT, '.tmp', 'capture-src');
  fs.mkdirSync(SRCDIR, { recursive: true });
  const baseName = path.basename(imgPath);
  fs.copyFileSync(imgPath, path.join(SRCDIR, baseName));
  const imgUrl = `${ORIGIN}/.tmp/capture-src/${encodeURIComponent(baseName)}`;
  console.log('[图片]', imgUrl);

  const scale = scaleArg ? parseFloat(scaleArg) : null;
  const shift = shiftArg ? shiftArg.split(',').map(Number) : null;

  const out = await ev(`(async function(){
    try {
      var img = new Image();
      img.src = ${JSON.stringify(imgUrl)};
      await img.decode();
      var W = img.naturalWidth, H = img.naturalHeight;

      // 变体：在 canvas 上做 flip / scale / shift，再送 MediaPipe
      var cv = document.createElement('canvas');
      cv.width = W; cv.height = H;
      var cx = cv.getContext('2d');
      cx.save();
      cx.translate(${(shift ? shift[0] : 0)} * W, ${(shift ? shift[1] : 0)} * H);
      if (${scale}) { cx.translate(W/2, H/2); cx.scale(${scale}, ${scale}); cx.translate(-W/2, -H/2); }
      if (${wantFlip}) { cx.translate(W, 0); cx.scale(-1, 1); }
      cx.drawImage(img, 0, 0);
      cx.restore();

      var P = new window.Pose({ locateFile: function(f){ return 'vendor/mediapipe/pose/' + f; } });
      P.setOptions({ mode:'IMAGE', modelComplexity:1, smoothLandmarks:true, minDetectionConfidence:0.5 });
      window.__done = false; window.__res = null;
      P.onResults(function(r){ window.__res = r; window.__done = true; });
      await P.initialize();
      await P.send({ image: cv });
      for (var i=0;i<60 && !window.__done;i++) await new Promise(function(r){setTimeout(r,100);});
      var r = window.__res;
      if (!r || !r.poseLandmarks) return { ok:false, stage:'no-landmarks', W:W, H:H };
      // 按运行时镜像规则落盘
      var lm = r.poseLandmarks.map(function(p){
        return { x: +(1 - p.x).toFixed(6), y: +p.y.toFixed(6), z: +p.z.toFixed(6), visibility: +p.visibility.toFixed(6) };
      });
      return { ok:true, W:W, H:H, lm:lm };
    } catch(e) { return { ok:false, stage:'throw', err:(e && e.message)||String(e) }; }
  })()`);

  if (!out.ok) {
    console.error('[FAIL]', JSON.stringify(out));
    try { ws.close(); } catch (e) {}
    kids.forEach(k => { try { k.kill('SIGKILL'); } catch (e) {} });
    process.exit(1);
  }

  fs.mkdirSync(FIXDIR, { recursive: true });
  const variant = { flip: wantFlip, scale: scale || null, shift: shift || null };
  const fixture = {
    name,
    src: path.basename(imgPath),
    w: out.W, h: out.H,
    variant,
    capturedAt: new Date().toISOString(),
    pointCount: out.lm.length,
    landmarks: out.lm,
  };
  const fp = path.join(FIXDIR, name + '.json');
  fs.writeFileSync(fp, JSON.stringify(fixture, null, 1), 'utf8');
  console.log('[OK] ' + out.lm.length + ' landmarks → ' + path.relative(ROOT, fp));

  // 取景体检：踝/躯干比例是否落在可判定区间（与真机取景判据同口径）
  const L = { NOSE: 0, L_EYE: 2, R_EYE: 5, L_EAR: 7, R_EAR: 8, L_SHO: 11, R_SHO: 12,
              L_ELB: 13, R_ELB: 14, L_WRI: 15, R_WRI: 16, L_HIP: 23, R_HIP: 24,
              L_KNE: 25, R_KNE: 26, L_ANK: 27, R_ANK: 28 };
  const lm = out.lm;
  const ankY = Math.max(lm[L.L_ANK].y, lm[L.R_ANK].y);
  const th = Math.abs(lm[L.L_HIP].y - lm[L.L_SHO].y);
  const visMin = Math.min(lm[L.L_ANK].visibility, lm[L.R_ANK].visibility, lm[L.L_KNE].visibility, lm[L.R_KNE].visibility);
  console.log(`[取景] ankleY=${ankY.toFixed(4)} (需 ≤0.98)  躯干高=${th.toFixed(4)} (需 0.10~0.45)  visMin=${visMin.toFixed(4)} (需 ≥0.25)`);
  const frameOk = ankY <= 0.98 && th >= 0.10 && th <= 0.45 && visMin >= 0.25;
  console.log('[取景] ' + (frameOk ? 'PASS（该图可作判定样本）' : 'NOTE（该图取景不合格，只能作参考）'));

  try { ws.close(); } catch (e) {}
  kids.forEach(k => { try { k.kill('SIGKILL'); } catch (e) {} });
  process.exit(0);
})().catch(e => {
  console.error('[FATAL]', e && e.message || e);
  process.exit(1);
});
