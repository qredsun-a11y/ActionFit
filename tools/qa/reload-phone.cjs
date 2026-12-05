/* 真机页面重载（带时间戳破缓存）+ 校验新步态代码是否已加载
 * 用法：node tools/qa/reload-phone.cjs
 * 前置：adb forward 已建立；手机需在 Chrome 里已打开 https://192.168.101.10:8443
 */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 10000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);
(async () => {
  const tabs = (await (await fetch('http://127.0.0.1:19222/json')).json()).filter(x => x.type === 'page' && x.url.includes('8443'));
  if (!tabs.length) { console.log('NO_TAB'); process.exit(2); }
  const t = tabs[0];
  console.log('TAB=' + t.id.slice(0, 8) + ' ' + t.url.slice(-24));
  const ws = new WebSocket(t.webSocketDebuggerUrl); await wd(new Promise(r => ws.onopen = r));
  let id = 0; const pend = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (m, p = {}) => wd(new Promise(r => { const n = ++id; pend.set(n, r); ws.send(JSON.stringify({ id: n, method: m, params: p })); }));
  const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  try { await send('Network.setCacheDisabled', { cacheDisabled: true }); } catch (e) { }
  // 🔧 必须清浏览器缓存：仅靠 URL 加时间戳只能破 HTML 的缓存，
  //   css/style.css 等静态资源仍会命中旧缓存 → 页面样式全乱（真机踩过坑）。
  try { await send('Network.clearBrowserCache'); } catch (e) { }
  try { await send('Browser.grantPermissions', { permissions: [{ name: 'camera' }], origin: 'https://192.168.101.10:8443' }); } catch (e) { }

  const url = 'https://192.168.101.10:8443/?v=gait' + Date.now();
  console.log('NAV=' + url);
  await send('Page.navigate', { url });
  await sleep(3500);

  const chk = await ev(`(function(){
    try{
      if(!window.MF||!MF.Pose||!MF.Pose.ActionDetector) return JSON.stringify({mf:false, keys:window.MF?Object.keys(MF).slice(0,20):[]});
      var P=MF.Pose.ActionDetector.prototype;
      return JSON.stringify({
        mf:true,
        hasGaitFeatures: typeof P._gaitFeatures==='function',
        hasUpdateGait:   typeof P._updateGait==='function',
        hasVoice: !!(MF.Voice&&typeof MF.Voice.speak==='function'),
        screen: MF.App&&MF.App.currentScreen
      });
    }catch(e){return JSON.stringify({err:e.message});}})()`);
  console.log('CHECK=' + chk);
  ws.close(); process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
