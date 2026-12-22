// 只读：通过 CDP Debugger 取页面实际编译加载的 JS 源码，比对关键参数是否命中缓存旧版
const WebSocket = require('ws');

(async () => {
  const tabs = await (await fetch('http://127.0.0.1:19222/json')).json();
  const t = tabs.find(x => x.type === 'page' && x.url.includes('8443'));
  if (!t) { console.log('NO_PAGE'); return; }
  const w = new WebSocket(t.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 8 * 1024 * 1024 });
  await new Promise(r => w.once('open', r));
  let id = 0;
  const pend = new Map();
  w.on('message', raw => {
    const m = JSON.parse(raw);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  const send = (method, params = {}) => new Promise(res => {
    const n = ++id; pend.set(n, res); w.send(JSON.stringify({ id: n, method, params }));
  });

  const scripts = [];
  // 先注册监听，再 enable —— enable 会重放所有已解析脚本
  w.on('message', raw => {
    const m = JSON.parse(raw);
    if (m.method === 'Debugger.scriptParsed') scripts.push({ id: m.params.scriptId, url: m.params.url });
  });
  await send('Debugger.enable');
  await new Promise(r => setTimeout(r, 500));

  const targets = ['reward-points.js', 'avatar-glb.js', 'game.js'];
  for (const name of targets) {
    const s = scripts.find(x => x.url.includes(name));
    if (!s) { console.log(name + ': NOT_LOADED'); continue; }
    const r = await send('Debugger.getScriptSource', { scriptId: s.id });
    const src = (r.result && r.result.scriptSource) || '';
    const checks = {
      'reward-points.js': [
        ['P5左脚dx=-0.050', /dx:\s*-0\.050/],
        ['P5右脚dx=+0.021(dy0.192)', /dx:\s*0\.021,\s*dy:\s*0\.192/],
        ['foot窗口window=1.2', /window:\s*1\.2/],
      ],
      'avatar-glb.js': [
        ['ROOT_Y_GAIN=0.85', /ROOT_Y_GAIN:\s*0\.85/],
        ['ROOT_Y_MAX=0.35', /ROOT_Y_MAX:\s*0\.35/],
        ['去重复乘MAP.SCALE', /clamp\(d\.y \* this\.ROOT_Y_GAIN/],
      ],
      'game.js': [
        ['PAUSED续帧', /_rafId\s*=\s*requestAnimationFrame\(this\._tick\)/],
      ],
    }[name];
    console.log('=== ' + name + ' ===');
    console.log('  URL: ' + s.url);
    checks.forEach(([label, re]) => console.log('  ' + (re.test(src) ? 'YES ' : 'NO  ') + label));
  }
  w.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
