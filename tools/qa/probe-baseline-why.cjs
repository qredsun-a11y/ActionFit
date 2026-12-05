/**
 * 基线校准卡壳诊断：逐项打印 _goodFrame / _geomSane 的每个子条件
 * 用法：node tools/qa/probe-baseline-why.cjs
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
    if (r.result && r.result.exceptionDetails) return 'EXC:' + (r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description || r.result.exceptionDetails.text);
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  await send('Runtime.enable');

  console.log('=== 基线校准子条件（连续采样 8 次）===');
  for (let k = 0; k < 8; k++) {
    const r = await ev(`(function(){
      var d = MF.App.pose.detector;
      var lm = d.smoothLm;
      if(!lm || !lm.length) return JSON.stringify({err:'NO_LM'});
      function v(i){ return lm[i] ? +(lm[i].visibility==null?1:lm[i].visibility).toFixed(2) : null; }
      function y(i){ return lm[i] ? +lm[i].y.toFixed(3) : null; }
      var strictIds=[0,11,12,23,24,25,26], ankleIds=[27,28];
      var strictFail=strictIds.filter(function(i){ return !lm[i] || (lm[i].visibility||0) < 0.5; });
      var ankleFail=ankleIds.filter(function(i){ return !lm[i] || (lm[i].visibility||0) < 0.35; });
      var shY=(y(11)+y(12))/2, hipY=(y(23)+y(24))/2, ankY=(y(27)+y(28))/2;
      var torso=hipY-shY, body=ankY-shY;
      var geomOK = (torso>0.05) && (body>torso) && !(body>torso*4);
      return JSON.stringify({
        streak: d._calibStreak||0, baseline: !!d.baseline,
        goodFrame: strictFail.length===0 && ankleFail.length===0,
        strictFail: strictFail.map(function(i){return i+':'+v(i);}),
        ankleFail: ankleFail.map(function(i){return i+':'+v(i);}),
        vis: { nose:v(0), lS:v(11), rS:v(12), lH:v(23), rH:v(24), lK:v(25), rK:v(26), lA:v(27), rA:v(28) },
        y: { sh:+shY.toFixed(3), hip:+hipY.toFixed(3), ank:+ankY.toFixed(3) },
        torso:+torso.toFixed(4), body:+body.toFixed(4),
        geomSane: geomOK,
        geomWhy: (torso<=0.05?'躯干高≤0.05 ':'')+(!(body>torso)?'身高≤躯干高 ':'')+(body>torso*4?'身高/躯干比>4 ':'')
      });
    })()`);
    console.log('  ' + r);
    await sleep(1000);
  }
  ws.close(); process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
