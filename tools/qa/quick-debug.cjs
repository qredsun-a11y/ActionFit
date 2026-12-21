// quick-debug.cjs —— 抓页面 console + 检查 MF.GLBAvatar 状态
const boot = require('./cdp-boot.cjs');
(async () => {
  const base = await boot.ensure();
  const { ws, send, ev, pageUrl } = await boot.connect(base, { urlMatch: /8765/ });
  console.log('url:', pageUrl);
  await send('Runtime.enable'); await send('Log.enable');
  const logs = [];
  const onEv = p => { if (p.method === 'Runtime.consoleAPICalled' || p.method === 'Log.entryAdded') logs.push(JSON.stringify(p.params).slice(0, 300)); };
  // @ts-ignore
  ws.on && ws.on('message', onEv);
  await send('Page.reload', { ignoreCache: true });
  await boot.sleep(6000);
  for (const expr of [
    `typeof MF`,
    `!!(window.MF && MF.GLBAvatar)`,
    `!!document.getElementById('three-canvas')`,
    `MF && MF.GLBAvatar ? MF.GLBAvatar.isReady() : 'no av'`,
    `MF && MF.GLBAvatar && MF.GLBAvatar._headSwapMounted`,
  ]) {
    try { console.log(expr, '=>', await ev(expr)); } catch (e) { console.log(expr, 'ERR', e.message); }
  }
  console.log('logs:', logs.slice(-12).join('\n'));
  await ws.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
