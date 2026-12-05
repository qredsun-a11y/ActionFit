/**
 * 抓真机页面的 console / 未捕获异常 / 浏览器日志
 * 用法：node tools/qa/probe-console.cjs [秒数，默认 12]
 *
 * 用途：MediaPipe onResults 不触发时，graph 内部往往先抛错。
 *      本脚本只**被动监听**，不注入、不改页面状态。
 */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 20000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);

(async () => {
  const SECONDS = parseInt(process.argv[2] || '12', 10);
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
  const logs = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
    if (m.method === 'Runtime.consoleAPICalled') {
      const a = (m.params.args || []).map(x => {
        try { return x.value !== undefined ? String(x.value) : (x.description || x.type); } catch (_) { return x.type; }
      }).join(' ');
      logs.push('[' + m.params.type + '] ' + a);
    } else if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      logs.push('[EXCEPTION] ' + (d.exception && (d.exception.description || d.exception.value) || d.text) +
        ' @' + (d.url || '') + ':' + (d.lineNumber != null ? d.lineNumber : '?'));
    } else if (m.method === 'Log.entryAdded') {
      const en = m.params.entry;
      logs.push('[log:' + en.level + '] ' + en.text + ' ' + (en.url || ''));
    }
  };
  const send = (m, p = {}) => wd(new Promise(r => { const n = ++id; pend.set(n, r); ws.send(JSON.stringify({ id: n, method: m, params: p })); }));
  await send('Runtime.enable');
  await send('Log.enable');

  const ev = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    return r.result && r.result.result ? r.result.result.value : undefined;
  };

  console.log('TAB=' + tabs[0].url);
  console.log('监听 ' + SECONDS + ' 秒…');

  // 顺便确认两个 video 的 srcObject 状态
  console.log('\nVIDS=' + await ev(`(function(){
    var out=[];
    document.querySelectorAll('video').forEach(function(v){
      out.push({id:v.id, hasStream:!!v.srcObject, tracks: v.srcObject? (v.srcObject.getVideoTracks()||[]).map(function(t){return t.label+'/'+t.readyState;}) : [],
                rs:v.readyState, ct:Math.round(v.currentTime*100)/100, connected:v.isConnected});
    });
    return JSON.stringify(out);
  })()`));

  const t0 = Date.now();
  while ((Date.now() - t0) / 1000 < SECONDS) {
    await sleep(1000);
    const st = await ev(`(function(){var d=window.MF&&MF.App&&MF.App.pose&&MF.App.pose.detector;
      var p=window.MF&&MF.App&&MF.App.pose;
      return JSON.stringify({lm:d&&d.smoothLm?d.smoothLm.length:0, tick:p&&p._loopTick, ready:p&&p._readyToSend});})()`);
    console.log('  ' + st);
  }

  console.log('\n=== 捕获到的 console/异常 (' + logs.length + ' 条) ===');
  const seen = new Map();
  for (const l of logs) {
    const key = l.slice(0, 160);
    seen.set(key, (seen.get(key) || 0) + 1);
  }
  for (const [k, n] of seen) console.log((n > 1 ? '(' + n + 'x) ' : '') + k);

  ws.close(); process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
