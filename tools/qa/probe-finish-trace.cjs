/**
 * 结算流程运行时取证：hook switchScreen + _onGameResult，重放 game._finish() 的真实路径
 * 用法：node tools/qa/probe-finish-trace.cjs
 *
 * 目的：确定「_onGameResult 明明执行完了，结算屏却没留下」到底是谁切走的。
 * 做法：
 *   1) hook MF.App.switchScreen，记录每次调用的名字 + 调用栈 + 时间戳
 *   2) hook MF.App._onGameResult，记录进入与抛错
 *   3) 切回 game 屏，复位 state 到 RESULT 前的条件
 *   4) 调 MF.App.game._finish()（真实路径：state=RESULT → onResult → _onGameResult）
 *   5) 等 1s，看各屏 active 状态与完整调用轨迹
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
  const logs = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
    if (m.method === 'Runtime.consoleAPICalled') {
      logs.push('[' + m.params.type + '] ' + (m.params.args || []).map(a => a.value ?? a.description ?? a.type).join(' '));
    } else if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      logs.push('[EXCEPTION] ' + ((d.exception && (d.exception.description || d.exception.value)) || d.text) +
        ' @' + (d.url || '') + ':' + (d.lineNumber != null ? d.lineNumber : '?'));
    }
  };
  const send = (m, p = {}) => wd(new Promise(r => { const n = ++id; pend.set(n, r); ws.send(JSON.stringify({ id: n, method: m, params: p })); }));
  const ev = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return 'EXC:' + (r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description || r.result.exceptionDetails.text);
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  await send('Runtime.enable');

  console.log('=== 装 hook ===');
  console.log(await ev(`(function(){
    window.__trace = [];
    var app = MF.App;
    if (!app.__hooked) {
      app.__hooked = true;
      var origSwitch = app.switchScreen.bind(app);
      app.switchScreen = function(name){
        var st = (new Error()).stack.split('\\n').slice(1,5).join(' | ');
        window.__trace.push({ what:'switchScreen', name:name, t:Math.round(performance.now()), stack:st });
        return origSwitch(name);
      };
      var origRes = app._onGameResult.bind(app);
      app._onGameResult = function(result){
        window.__trace.push({ what:'_onGameResult:enter', t:Math.round(performance.now()), score:result&&result.score });
        try {
          var r = origRes(result);
          window.__trace.push({ what:'_onGameResult:ok', t:Math.round(performance.now()), currentScreen:app.currentScreen });
          return r;
        } catch(e){
          window.__trace.push({ what:'_onGameResult:THROW', t:Math.round(performance.now()), err:(e&&(e.message||e.description))||String(e) });
          throw e;
        }
      };
    }
    return 'HOOKED';
  })()`));

  console.log('\n=== 重放真实结算路径 game._finish() ===');
  console.log(await ev(`(function(){
    var g = MF.App.game;
    if(!g.level) return 'NO_LEVEL';
    // 复位到「关卡刚结束」的前置条件
    app_switch_back();
    function app_switch_back(){ MF.App.switchScreen('game'); }
    g.state = 'playing';
    g.segmentIndex = g.level.sequence.length;
    window.__trace.push({ what:'manual:_finish', t:Math.round(performance.now()) });
    try {
      g._finish();
      return JSON.stringify({ ok:true, state:g.getState(), currentScreen:MF.App.currentScreen });
    } catch(e){
      return JSON.stringify({ ok:false, err:(e&&(e.stack||e.message))||String(e), state:g.getState() });
    }
  })()`));

  await sleep(1500);
  console.log('\n=== 轨迹 ===');
  console.log(await ev(`JSON.stringify(window.__trace, null, 1)`));

  console.log('\n=== 1.5s 后各屏 active ===');
  console.log(await ev(`(function(){
    var a=[];document.querySelectorAll('.screen').forEach(function(s){a.push(s.id+'='+s.classList.contains('active')+'/'+getComputedStyle(s).display);});
    return a.join(' | ')+' || currentScreen='+MF.App.currentScreen+' gameState='+MF.App.game.getState();
  })()`));

  console.log('\n=== console / 异常 ===');
  const seen = new Map();
  for (const l of logs) seen.set(l.slice(0, 220), (seen.get(l.slice(0, 220)) || 0) + 1);
  if (!seen.size) console.log('(无)');
  for (const [k, n] of seen) console.log((n > 1 ? '(' + n + 'x) ' : '') + k);

  ws.close(); process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
