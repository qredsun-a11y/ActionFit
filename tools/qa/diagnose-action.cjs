/* 动作子条件逐步诊断（真机）：看每个动作的判定子条件各自是否满足
 * 用法：node tools/qa/diagnose-action.cjs <action> [秒数]
 * 例：node tools/qa/diagnose-action.cjs armstretch 15
 */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 15000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);
(async () => {
  const ACTION = process.argv[2] || 'armstretch';
  const SECONDS = parseInt(process.argv[3] || '15', 10);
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

  console.log('ACTION=' + ACTION);
  const start = Date.now();
  let best = null;
  while ((Date.now() - start) / 1000 < SECONDS) {
    const snap = await ev(`(function(){
      var d=MF.App.pose.detector, lm=d.smoothLm||[], b=d.baseline||{};
      var L={NOSE:0,LS:11,RS:12,LE:13,RE:14,LW:15,RW:16,LHIP:23,RHIP:24,LK:25,RK:26,LA:27,RA:28};
      function Y(i){return lm[i]?lm[i].y:null;} function X(i){return lm[i]?lm[i].x:null;}
      function V(i){return lm[i]?((lm[i].visibility==null?1:lm[i].visibility)):0;}
      var th=b.torsoHeight||0;
      var shY=(Y(L.LS)+Y(L.RS))/2, hipY=(Y(L.LHIP)+Y(L.RHIP))/2;
      var out={th:+th.toFixed(4), action:d.currentAction};
      // armstretch 子条件
      out.wristNearY_L=+(Math.abs(Y(L.LW)-Y(L.LS))).toFixed(3);
      out.wristNearY_R=+(Math.abs(Y(L.RW)-Y(L.RS))).toFixed(3);
      out.wristFarX_L=+(Math.abs(X(L.LW)-X(L.LS))).toFixed(3);
      out.wristFarX_R=+(Math.abs(X(L.RW)-X(L.RS))).toFixed(3);
      out.thrY=+(th*0.25).toFixed(3); out.thrX=+(th*0.3).toFixed(3);
      out.nearY_L=out.wristNearY_L<out.thrY; out.nearY_R=out.wristNearY_R<out.thrY;
      out.farX_L=out.wristFarX_L>out.thrX; out.farX_R=out.wristFarX_R>out.thrX;
      // jump 子条件
      out.hipY=+hipY.toFixed(3); out.shY=+shY.toFixed(3);
      out.hipPeakY=d._hipPeakY!=null?+d._hipPeakY.toFixed(3):null;
      out.hipRiseFrom=d._hipRiseFrom!=null?+d._hipRiseFrom.toFixed(3):null;
      out.hipDescent=d._hipDescent; out.jumpHoldUntil=d._jumpHoldUntil||0;
      out.vis={lw:+V(L.LW).toFixed(2), rw:+V(L.RW).toFixed(2), la:+V(L.LA).toFixed(2), ra:+V(L.RA).toFixed(2)};
      return JSON.stringify(out);})()`);
    if (snap && snap.indexOf('ERR') !== 0) {
      const s = JSON.parse(snap);
      if (!best || JSON.stringify(s) !== JSON.stringify(best)) { console.log('  ' + JSON.stringify(s)); best = s; }
    }
    await sleep(600);
  }
  ws.close(); process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
