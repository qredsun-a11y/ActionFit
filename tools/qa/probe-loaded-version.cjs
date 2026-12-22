// 只读：查询设备页面实际加载的产品代码参数，确认是否命中缓存旧版
const WebSocket = require('ws');

(async () => {
  const tabs = await (await fetch('http://127.0.0.1:19222/json')).json();
  const t = tabs.find(x => x.type === 'page' && x.url.includes('8443'));
  if (!t) { console.log('NO_PAGE'); return; }
  const w = new WebSocket(t.webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise(r => w.once('open', r));
  const E = `(function(){
    var rp = MF && MF.RewardPoints, a = MF && MF.GLBAvatar;
    if (!rp || !a) return {err: 'MF not loaded', hasMF: !!MF, keys: MF ? Object.keys(MF) : []};
    return {
      url: location.href,
      rpKeys: Object.keys(rp),
      aKeys: Object.keys(a).filter(function(k){return /ROOT|GAIN|MAX|Y_/i.test(k)}),
      hasPOINTS: !!rp.POINTS, hasGROUPS: !!rp.GROUPS
    };
  })()`;
  const to = setTimeout(() => { console.log('EVAL_TIMEOUT'); try { w.close(); } catch (e) {} }, 8000);
  w.on('message', m => {
    const k = JSON.parse(m);
    if (k.id === 1) {
      clearTimeout(to);
      console.log('FULL=' + JSON.stringify(k.result, null, 2));
      w.close();
    }
  });
  w.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: E, returnByValue: true } }));
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
