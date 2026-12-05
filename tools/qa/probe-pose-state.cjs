/* 干净重载后只读探针：不注入 stop/start、不改循环，仅读取状态
 * 用法：node tools/qa/probe-pose-state.cjs
 */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 15000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);
(async () => {
  const tabs = (await (await fetch('http://127.0.0.1:19222/json')).json())
    .filter(x => x.type === 'page' && x.url.includes('8443'));
  tabs.sort((a, b) => {
    const ts = u => { const m = /[?&]v=(\d+)/.exec(u || ''); return m ? +m[1] : 0; };
    return ts(b.url) - ts(a.url);
  });
  if (!tabs.length) { console.log('NO_TAB'); process.exit(2); }
  const ws = new WebSocket(tabs[0].webSocketDebuggerUrl);
  await wd(new Promise(r => (ws.onopen = r)));
  let id = 0; const pend = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (m, p = {}) => wd(new Promise(r => { const n = ++id; pend.set(n, r); ws.send(JSON.stringify({ id: n, method: m, params: p })); }));
  const ev = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  await send('Runtime.enable');

  console.log('URL=' + tabs[0].url);
  // 先看看是否已经在校准页/游戏页
  console.log('PRE=' + await ev(`(function(){var p=MF.App.pose||{};return JSON.stringify({
    screen:MF.App.currentScreen, running:p.running, lm:(p.lastLandmarks||[]).length,
    loopAlive:p._loopAlive, loopStarted:p._loopStarted, sending:p._sending,
    videoReady:p.video?p.video.readyState:-1});})()`));

  // 进校准页
  await ev(`window.alert=function(m){window.__alerts=window.__alerts||[];window.__alerts.push(String(m));console.warn('[ALERT]',m);};`);
  await ev(`window.MF.App.showGame(window.MF.Levels.all[0].id)`);
  await sleep(1000);
  await ev(`(function(){var b=document.getElementById('mc-start-btn');if(b)b.click();return !!b;})()`);

  for (let i = 0; i < 24; i++) {
    await sleep(1500);
    const st = await ev(`(function(){var p=MF.App.pose||{},d=p.detector||{};
      return JSON.stringify({running:p.running, lm:(p.lastLandmarks||[]).length,
        loopAlive:p._loopAlive, loopStarted:p._loopStarted, sending:p._sending,
        vReady:p.video?p.video.readyState:-1, hasPose:!!p.pose,
        th:d.baseline?+d.baseline.torsoHeight.toFixed(4):null,
        alerts:(window.__alerts||[]).length});})()`);
    console.log(`#${String(i + 1).padStart(2)} ${st}`);
    if (st && /"lm":3[0-9]/.test(st)) { console.log('→ 骨架已出，链路正常'); break; }
  }
  console.log('ALERTS=' + await ev(`JSON.stringify(window.__alerts||[])`));
  ws.close(); process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
