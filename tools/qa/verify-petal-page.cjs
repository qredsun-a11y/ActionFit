/**
 * verify-petal-page.cjs —— 页面级集成校验（headless Chrome，零摄像头零真人）
 * ===========================================================================
 * 在真实浏览器 DOM 与 Canvas 环境中验证：
 *   1. 关卡页已去除游戏背景、3D 人物模型、首页性别选择、结果页地理卡片
 *   2. 保留镜像真人 video、33 骨架点 pose-canvas、奖励区域 reward-canvas
 *   3. 页面加载无 JS 报错；脚本不加载 scenes/three/avatar-glb
 *   4. 用真机 fixture 骨架驱动 RewardPoints.update + draw，
 *      奖励区域与暖金散花光点在真实 canvas 上可见，且状态机可循环
 *
 * 用法：node tools/qa/verify-petal-page.cjs
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '../..');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm',
  '.binarypb': 'application/octet-stream', '.data': 'application/octet-stream', '.tflite': 'application/octet-stream' };

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  if (urlPath === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  const file = path.join(ROOT, urlPath === '/' ? 'index.html' : urlPath);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    console.log('  [HTTP 404]', urlPath);
    res.writeHead(404); res.end('Not found'); return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log('  ✓ ' + name + (detail ? '  ' + detail : '')); }
  else { fail++; console.log('  ✗ ' + name + (detail ? '  ' + detail : '')); }
}

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'networkidle2' });

    console.log('='.repeat(72));
    console.log(' 页面级集成校验（headless Chrome，零摄像头零真人）');
    console.log('='.repeat(72));

    const dom = await page.evaluate(() => {
      const ids = ['video', 'pose-canvas', 'reward-canvas', 'game-canvas', 'three-canvas', 'gender-picker', 'result-geo-card'];
      const has = {};
      ids.forEach(id => { has[id] = !!document.getElementById(id); });
      return {
        has,
        scripts: Array.from(document.scripts).map(s => s.getAttribute('src') || '').filter(Boolean),
        mf: {
          reward: !!window.MF.RewardPoints,
          usePointRewards: window.MF.usePointRewards,
          scenes: !!window.MF.Scenes,
          avatar3d: !!window.MF.Avatar3D,
          glb: !!window.MF.GLBAvatar,
          pose: !!window.MF.Pose,
        },
      };
    });

    console.log('\n[1] 页面结构与模块加载');
    check('保留镜像真人 video', dom.has.video);
    check('保留 33 骨架点 pose-canvas', dom.has['pose-canvas']);
    check('保留奖励区域 reward-canvas', dom.has['reward-canvas']);
    check('去除游戏背景 game-canvas', !dom.has['game-canvas']);
    check('去除人物模型 three-canvas', !dom.has['three-canvas']);
    check('去除首页性别选择', !dom.has['gender-picker']);
    check('去除结果页地理知识卡片', !dom.has['result-geo-card']);
    check('RewardPoints 已加载且启用', dom.mf.reward && dom.mf.usePointRewards === true);
    check('Pose 33 骨架模块已加载', dom.mf.pose);
    check('无 Scenes / Avatar3D / GLBAvatar 依赖',
      !dom.mf.scenes && !dom.mf.avatar3d && !dom.mf.glb);
    check('未引入 3D/场景脚本',
      !dom.scripts.some(s => /avatar-glb|three-avatar|scenes\.js|three\.min/.test(s)));
    check('页面加载无 JS 错误', errors.length === 0, errors.join(' ; '));

    console.log('\n[2] 真实 Canvas 奖励区域与散花绘制');
    const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/points-leftraise-2026-12-21.json'), 'utf8'));
    const frames = fx.frames.map(fr => ({ t: fr.t / 1000, still: fr.still, p: fr.p }));
    const drawRes = await page.evaluate((frames, torsoH) => {
      const RP = window.MF.RewardPoints;
      const canvas = document.getElementById('reward-canvas');
      canvas.classList.add('active');
      const w = 540, h = 1008;
      RP.reset();
      RP._testTime = 0;
      const toLm = p => p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] }));
      RP.lockLayout(toLm(frames[0].p));
      RP.beginPhase('leftraise', 20, torsoH);
      let hits = 0, nonEmptyPixels = 0, sawFading = false, sawHidden = false, sawShownAgain = false;
      const ctx = canvas.getContext('2d');
      for (const fr of frames) {
        RP._testTime = fr.t;
        const lm = toLm(fr.p);
        const before = RP.getTotalHits();
        RP.update(lm, 'leftraise', 0.07);
        hits += RP.getTotalHits() - before;
        RP.draw(canvas, w, h);
        const data = ctx.getImageData(0, 0, w, h).data;
        for (let i = 3; i < data.length; i += 4 * 97) if (data[i] > 0) nonEmptyPixels++;
        const ph = RP._cycle && RP._cycle.phase;
        if (ph === 'fading') sawFading = true;
        if (sawFading && ph === 'hidden') sawHidden = true;
        if (sawHidden && ph === 'shown') sawShownAgain = true;
      }
      return { hits, nonEmptyPixels, sawFading, sawHidden, sawShownAgain, petals: RP._petals.length };
    }, frames, fx.gold.baseline.torsoHeight);

    check('真实 Canvas 有奖励区域/光点像素', drawRes.nonEmptyPixels > 0,
      `采样非透明像素=${drawRes.nonEmptyPixels}`);
    check('动作到位触发散花', drawRes.hits >= 1 && drawRes.sawFading,
      `hits=${drawRes.hits}`);
    check('散花后隐藏再重新出现', drawRes.sawHidden && drawRes.sawShownAgain);
    check('页面运行无 JS 错误', errors.length === 0, errors.join(' ; '));
  } finally {
    await browser.close();
    server.close();
  }
  console.log('\n' + '='.repeat(72));
  console.log(` 结果：${pass} 通过 / ${fail} 失败`);
  console.log('='.repeat(72));
  process.exit(fail ? 1 : 0);
})().catch(err => {
  console.error(err);
  server.close();
  process.exit(1);
});
