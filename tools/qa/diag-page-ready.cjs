/**
 * diag-page-ready.cjs —— 真机 8443 页面就绪诊断：捕获 console/异常，定位初始化卡在哪
 * 前置：adb forward tcp:19222；Chrome 前台 8443。
 */
const boot = require('./cdp-boot.cjs');
const BASE = `http://127.0.0.1:${process.env.CDP_PORT || '19222'}`;

(async () => {
  let ws;
  try {
    const { send, ev, pageUrl, ws: w, errors, failedReqs } = await boot.connect(BASE, { urlMatch: /8443/ });
    ws = w;
    console.log('[cdp]', pageUrl);
    await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });

    const logs = [];
    // Runtime.consoleAPICalled / exceptionThrown 事件
    // cdp-boot 的 ev 只做 evaluate，这里直接挂 ws.on message（若库暴露 id 机制则跳过）
    await send('Page.reload', { ignoreCache: true });

    for (let i = 0; i < 20; i++) {
      await boot.sleep(1000);
      let st;
      try {
        st = await ev(`(function(){return JSON.stringify({
          ready: document.readyState,
          canvas: !!document.getElementById('three-canvas'),
          MF: typeof window.MF,
          GLBAvatar: !!(window.MF && window.MF.GLBAvatar),
          isReady: !!(window.MF && window.MF.GLBAvatar && window.MF.GLBAvatar.isReady && window.MF.GLBAvatar.isReady()),
          mounted: !!(window.MF && window.MF.GLBAvatar && window.MF.GLBAvatar._headSwapMounted),
          failed: !!(window.MF && window.MF.GLBAvatar && window.MF.GLBAvatar._failed),
          loading: !!(window.MF && window.MF.GLBAvatar && window.MF.GLBAvatar._loading)
        });})()`);
      } catch (e) { st = 'EVAL_ERR ' + e.message; }
      console.log('[t+' + (i+1) + 's]', st);
      if (String(st).includes('"isReady":true')) break;
    }
    console.log('[errors]', JSON.stringify(errors, null, 2));
    console.log('[failedReqs]', JSON.stringify(failedReqs, null, 2));
  } catch (e) {
    console.error('FAIL:', e && (e.message || e));
    process.exitCode = 1;
  } finally { try { if (ws) ws.close(); } catch (e) {} }
})();
