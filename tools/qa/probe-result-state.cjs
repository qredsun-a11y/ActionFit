/**
 * 结算页现场取证（只读，不改状态）
 * 用法：node tools/qa/probe-result-state.cjs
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

  console.log('=== 当前屏幕与状态 ===');
  console.log(await ev(`(function(){
    var screens=[];
    document.querySelectorAll('.screen').forEach(function(s){
      screens.push({id:s.id, active:s.classList.contains('active'), disp:getComputedStyle(s).display});
    });
    var g=MF.App.game;
    return JSON.stringify({
      currentScreen: MF.App.currentScreen,
      screens: screens,
      gameState: g.getState?g.getState():null,
      gameLevel: g.level?g.level.id:null,
      score: g.score, combo: g.combo,
      poseRunning: !!(MF.App.pose&&MF.App.pose.running),
      resultScoreDom: (document.getElementById('result-score')||{}).textContent,
      resultStarsDom: (document.getElementById('result-stars')||{}).textContent,
      resultStatsDom: (document.getElementById('result-stats')||{}).innerText,
      lvOverlay: !!document.getElementById('lv-overlay'),
      lvTickAlive: !!window.__lvTick,
    }, null, 1);
  })()`));

  console.log('\n=== 手动重放 _onGameResult（捕获异常）===');
  console.log(await ev(`(function(){
    var g=MF.App.game;
    if(!g.level) return 'NO_LEVEL';
    var fake={
      score:g.score, stars:3, hitCount:10, totalSegs:g.level.sequence.length,
      rate:1.11, duration:g.elapsed, level:g.level, maxScore:100
    };
    try{
      MF.App._onGameResult(fake);
      return JSON.stringify({
        ok:true,
        currentScreen: MF.App.currentScreen,
        resultActive: document.getElementById('screen-result').classList.contains('active'),
        gameState: g.getState()
      });
    }catch(e){
      return JSON.stringify({ok:false, err:(e&&(e.stack||e.message))||String(e),
        currentScreen: MF.App.currentScreen,
        resultActive: document.getElementById('screen-result').classList.contains('active')});
    }
  })()`));

  await sleep(1500);
  console.log('\n=== 重放后各屏 active ===');
  console.log(await ev(`(function(){
    var a=[];document.querySelectorAll('.screen').forEach(function(s){a.push(s.id+'='+s.classList.contains('active'));});
    return a.join(' | ')+' || currentScreen='+MF.App.currentScreen+' gameState='+MF.App.game.getState();
  })()`));

  console.log('\n=== console / 异常 ===');
  const seen = new Map();
  for (const l of logs) seen.set(l.slice(0, 200), (seen.get(l.slice(0, 200)) || 0) + 1);
  if (!seen.size) console.log('(无)');
  for (const [k, n] of seen) console.log((n > 1 ? '(' + n + 'x) ' : '') + k);

  ws.close(); process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
