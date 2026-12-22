/**
 * probe-squat-gain.cjs —— 受控实验：停真人 pose，独占合成骨架，测根 y 跟随增益
 * 用法：node tools/qa/probe-squat-gain.cjs
 * 输出：不同 ROOT_Y_GAIN / 是否重复乘 MAP.SCALE 下的 stand→squat rootY 变化
 */
'use strict';
const WebSocket = require('ws');
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const tabs = (await (await fetch('http://127.0.0.1:19222/json')).json())
    .filter(x => x.type === 'page' && x.url.includes('8443'));
  if (!tabs.length) { console.log('NO_TAB'); process.exit(2); }
  const ws = new WebSocket(tabs[0].webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 512 * 1024 });
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  let id = 0; const pend = new Map();
  ws.on('message', raw => { let m; try { m = JSON.parse(raw.toString()); } catch { return; } if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (method, params = {}) => new Promise(res => { const n = ++id; pend.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return 'ERR:' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return r.result && r.result.result ? r.result.result.value : undefined;
  };

  // 停真人 pose（关键：避免真人帧污染合成骨架测量）
  await ev(`(function(){if(MF.App._stopPoseIfRunning)MF.App._stopPoseIfRunning();return true})()`);
  await ev(`(function(){MF.App.showGame('hainan');return true})()`);
  await sleep(600);
  await ev(`(function(){var a=MF.GLBAvatar;if(!a.isReady())a.init(document.getElementById('three-canvas'),MF.App.gender);return true})()`);
  for (let i = 0; i < 40; i++) { await sleep(300); if (await ev('MF.GLBAvatar.isReady()') === true) break; }

  const mk = mode => {
    const p = new Array(33).fill(null).map(() => ({ x: .5, y: .5, z: 0, visibility: 1 }));
    const s = (i, x, y) => { p[i] = { x, y, z: 0, visibility: 1 }; };
    const base = (hipY, shY) => {
      s(0,.5,shY-.05); s(11,.57,shY); s(12,.43,shY);
      s(13,.62,shY+.09); s(14,.38,shY+.09);
      s(15,.65,hipY+.14); s(16,.35,hipY+.14);
      s(23,.54,hipY); s(24,.46,hipY);
      s(25,.54,hipY+.16); s(26,.46,hipY+.16);
      s(27,.54,.82); s(28,.46,.82);
    };
    if (mode === 'stand') base(.52,.35);
    else if (mode === 'micro') base(.54,.37);
    else if (mode === 'squat') base(.66,.49);   // 髋降 0.14 归一化
    return p;
  };
  const feed = async (lm, n) => { for (let i = 0; i < n; i++) await ev(`(function(){MF.GLBAvatar.updateFromPose(JSON.parse('${JSON.stringify(lm)}'));return true})()`); };
  const rootY = async () => +await ev('+MF.GLBAvatar._model.position.y.toFixed(4)');

  // 产品代码 d.y * MAP.SCALE(3) * ROOT_Y_GAIN。
  // 设 ROOT_Y_GAIN = effG/3 即可让"有效增益" = effG（模拟去掉双乘后的效果）。
  // effG=2.55 就是当前 0.85×3 的实况。
  const cases = [
    { effG: 2.55, max: .50, name: '当前实况(有效2.55/限0.50)' },
    { effG: 1.80, max: .45, name: '定案实况(有效1.80/限0.45)' },
    { effG: 1.00, max: .35, name: '去双乘 effG=1.00/限0.35' },
    { effG: 0.85, max: .35, name: '去双乘 effG=0.85/限0.35' },
    { effG: 0.60, max: .30, name: '去双乘 effG=0.60/限0.30' },
  ];
  for (const c of cases) {
    const gain = +(c.effG / 3).toFixed(5);
    await ev(`(function(){var a=MF.GLBAvatar;a.ROOT_Y_GAIN=${gain};a.ROOT_Y_MAX=${c.max};a._rootRef=null;a._rootSmooth=null;a._rootCalm=0;a._lastHipRaw=null;return true})()`);
    await feed(mk('stand'), 50); await sleep(60); const stand = await rootY();
    await feed(mk('micro'), 50); await sleep(60); const micro = await rootY();
    await feed(mk('stand'), 50); await sleep(60); const stand2 = await rootY();
    await feed(mk('squat'), 60); await sleep(60); const squat = await rootY();
    console.log(c.name, '| stand=' + stand, 'micro=' + micro, 'squat=' + squat,
      '| 微抖Δ=' + Math.abs(micro-stand).toFixed(4), '下蹲Δ=' + (stand2-squat).toFixed(4));
  }
  await ev(`(function(){MF.App.showHome();return true})()`);
  ws.close();
})().catch(e => { console.error('FATAL ' + e.message); process.exit(1); });
