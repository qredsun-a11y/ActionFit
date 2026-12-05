/**
 * 结算页切换失败定位：逐行复现 _onGameResult 尾段，找出抛异常的那一行
 * 用法：node tools/qa/probe-result-switch.cjs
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

  console.log('=== 逐行复现 _onGameResult 尾段 ===');
  console.log(await ev(`(function(){
    var out = [];
    function step(name, fn){
      try { var v = fn(); out.push({ step:name, ok:true, v: v===undefined?null:v }); }
      catch(e){ out.push({ step:name, ok:false, err: (e && (e.message||e.description)) || String(e) }); }
    }
    var lv = { id:'jiangnan', name:'江南水乡', seasonLabel:'烟雨', bgColor:'#14b8a6', emoji:'🏯' };
    step('Levels.nextId',      function(){ return MF.Levels.nextId('jiangnan'); });
    step('Levels.isUnlocked',  function(){ return MF.Levels.isUnlocked('guilin'); });
    step('Levels.get(guilin)', function(){ var l=MF.Levels.get('guilin'); return l? l.id : null; });
    step('nextBtn 取元素',     function(){ var b=document.getElementById('btn-next'); if(!b) throw new Error('btn-next 不存在'); return !!b; });
    step('switchScreen',       function(){ MF.App.switchScreen('result'); return MF.App.currentScreen; });
    step('切屏后 result.active',function(){ return document.getElementById('screen-result').classList.contains('active'); });
    return JSON.stringify(out, null, 1);
  })()`));

  console.log('\n=== Levels 模块结构 ===');
  console.log(await ev(`(function(){
    return JSON.stringify({
      keys: Object.keys(MF.Levels),
      allLen: MF.Levels.all ? MF.Levels.all.length : null,
      ids: MF.Levels.all ? MF.Levels.all.map(function(l){return l.id;}) : null,
      nextIdSrc: String(MF.Levels.nextId).slice(0, 400),
      isUnlockedSrc: String(MF.Levels.isUnlocked).slice(0, 400)
    }, null, 1);
  })()`));

  ws.close(); process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
