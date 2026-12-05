const boot = require('./cdp-boot.cjs');

const OBS_SEC = parseInt(process.argv[2] || '18', 10);
const PAGE_URL = process.env.PAGE_URL || boot.DEFAULT_PAGE;
const CDP_BASE = process.env.CDP_BASE || boot.DEFAULT_BASE;

const sleep = boot.sleep;
const wd = boot.wd;

const R = { pass: 0, fail: 0 };
const chk = (name, ok, detail) => {
  ok ? R.pass++ : R.fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
};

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

  // 自举 HTTP 服务 + headless Chrome（脚本自启自清理，不依赖外部常驻实例）
  await boot.ensure({ base: CDP_BASE, pageUrl: PAGE_URL });
  chk('页面可访问', true, PAGE_URL);
  chk('CDP 可连接', true, CDP_BASE);

  const { ws, send, ev, errors } = await boot.connect(CDP_BASE, { urlMatch: /8765|8443/ });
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
  boot.cleanup();
  console.log(`\nSUMMARY pass=${R.pass} fail=${R.fail}`);
  process.exit(R.fail ? 1 : 0);
})().catch(e => {
  console.error('[FATAL]', e && e.message || e);
  boot.cleanup();
  process.exit(1);
});
