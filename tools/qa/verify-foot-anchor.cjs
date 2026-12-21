/**
 * verify-foot-anchor.cjs —— 双脚漂浮修复验证（真机 CDP，喂合成骨架，不占真人）
 * ---------------------------------------------------------------------------
 * 判据：
 *  1) ROOT_Y_GAIN=0（源码配置）
 *  2) 初始化 GLB 模型后，喂两帧"仅髋高度不同"的骨架：真人胯部在画面里上下移动
 *     （y 0.40 → 0.60），模型根节点 y（脚底）应保持不变（脚锁定贴地），
 *     而 x 方向仍可随重心轻微跟随（ROOT_GAIN>0）。
 *  3) 输出结果供人工判读。
 *
 * 前置：adb forward tcp:19222 + HTTPS 8443 + 手机 Chrome 前台
 * 用法：node tools/qa/verify-foot-anchor.cjs
 */
'use strict';
const WebSocket = require('ws');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const tabs = (await (await fetch('http://127.0.0.1:19222/json')).json())
    .filter((x) => x.type === 'page' && x.url.includes('8443'));
  if (!tabs.length) { console.log('NO_TAB'); process.exit(2); }
  const ws = new WebSocket(tabs[0].webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  let id = 0; const pend = new Map();
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  const send = (method, params = {}) => new Promise((res) => {
    const n = ++id; pend.set(n, res); ws.send(JSON.stringify({ id: n, method, params }));
  });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return 'ERR:' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return r.result && r.result.result ? r.result.result.value : undefined;
  };

  let pass = 0, fail = 0;
  const check = (name, ok, info) => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? ' :: ' + info : ''}`);
    ok ? pass++ : fail++;
  };

  // 源码配置校验
  const cfg = await ev(`fetch('js/avatar-glb.js').then(r=>r.text()).then(t=>{
    var m=t.match(/ROOT_Y_GAIN:\\s*([-\\d.]+)/);
    return JSON.stringify({rootYGain:m?m[1]:null});
  })`);
  const c = JSON.parse(cfg);
  check('ROOT_Y_GAIN=0（脚底锁定）', c.rootYGain === '0', 'value=' + c.rootYGain);

  // 初始化模型（进 game 屏让 canvas 有尺寸）
  await ev(`(function(){MF.App.showGame(MF.Levels.all[0].id);return true;})()`);
  await sleep(600);
  await ev(`(function(){
    var av=MF.GLBAvatar;
    if(!av.isReady()) av.init(document.getElementById('three-canvas'), MF.App.gender);
    return true;
  })()`);
  // 等 ready
  let ready = false;
  for (let i = 0; i < 40; i++) {
    await sleep(300);
    ready = (await ev('MF.GLBAvatar.isReady()')) === true;
    if (ready) break;
  }
  if (!ready) { console.log('FAIL 模型未就绪'); await ev('MF.App.showHome()'); ws.close(); process.exit(1); }
  check('模型就绪', true);

  // 构造标准站立骨架（33 点，关键关节给合理值），仅改髋 y
  const mkLm = (hipY) => {
    const pts = new Array(33).fill(null).map(() => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 }));
    const set = (i, x, y) => { pts[i] = { x, y, z: 0, visibility: 1 }; };
    set(0, 0.50, 0.30);   // nose
    set(11, 0.57, 0.35);  // L shoulder
    set(12, 0.43, 0.35);  // R shoulder
    set(13, 0.62, 0.44); set(14, 0.38, 0.44); // elbows
    set(15, 0.65, 0.52); set(16, 0.35, 0.52); // wrists
    set(23, 0.54, hipY); set(24, 0.46, hipY); // hips ← 唯一变量
    set(25, 0.54, 0.68); set(26, 0.46, 0.68); // knees
    set(27, 0.54, 0.82); set(28, 0.46, 0.82); // ankles
    return pts;
  };

  // 先喂稳定的基准帧标定 _rootRef（多帧），再分别喂高/低髋帧
  const feedMany = async (lm, n) => {
    for (let i = 0; i < n; i++) {
      await ev(`(function(){window.__lm=JSON.parse('${JSON.stringify(lm)}');MF.GLBAvatar.updateFromPose(window.__lm);return true;})()`);
    }
  };
  const getRootY = async () => ev(`(function(){var m=MF.GLBAvatar._model;return m?m.position.y:null;})()`);
  const getRootX = async () => ev(`(function(){var m=MF.GLBAvatar._model;return m?m.position.x:null;})()`);

  await feedMany(mkLm(0.52), 20);       // 标定基准
  await sleep(100);
  const y0 = await getRootY();
  await feedMany(mkLm(0.40), 20);       // 胯抬高（y 变小）
  await sleep(100);
  const yHigh = await getRootY();
  await feedMany(mkLm(0.62), 20);       // 胯降低（y 变大）
  await sleep(100);
  const yLow = await getRootY();

  console.log(`ROOT_Y base=${y0} hipHigh=${yHigh} hipLow=${yLow}`);
  const dyHigh = Math.abs(yHigh - y0), dyLow = Math.abs(yLow - y0);
  check('胯抬高时脚底 y 不漂移', dyHigh < 1e-6, 'Δy=' + dyHigh.toFixed(6));
  check('胯降低时脚底 y 不漂移', dyLow < 1e-6, 'Δy=' + dyLow.toFixed(6));

  // x 方向：胯左右偏移应仍能跟随（ROOT_GAIN 未被误关）
  await feedMany(mkLm(0.52), 20);
  const x0 = await getRootX();
  const lmShift = mkLm(0.52);
  lmShift[23] = { x: 0.62, y: 0.52, z: 0, visibility: 1 };
  lmShift[24] = { x: 0.54, y: 0.52, z: 0, visibility: 1 };
  await feedMany(lmShift, 20);
  const xShift = await getRootX();
  console.log(`ROOT_X base=${x0} shifted=${xShift}`);
  check('x 方向仍有小幅重心跟随（未误关）', Math.abs(xShift - x0) > 1e-4, 'Δx=' + Math.abs(xShift - x0).toFixed(5));

  // 清理
  await ev(`(function(){MF.App._stopPoseIfRunning();MF.App.showHome();return true;})()`);
  console.log('SUMMARY=' + JSON.stringify({ pass, fail }));
  ws.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('FATAL: ' + e.message); process.exit(1); });
