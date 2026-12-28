/**
 * MediaPipe 健康监控：重载真机页面并持续观察推理链路是否产出结果
 * 用法：node tools/qa/probe-health.cjs [秒数，默认 45]
 *
 * 观察项：
 *   lm     detector.smoothLm 长度（0 = 没收到骨架）
 *   res    累计 onResults 回调次数
 *   snd    累计 pose.send 调用次数
 *   ready  派发闸门（true=可发下一帧，false=有帧在飞行中）
 *   tick   rAF 链活性
 *
 * 判读：
 *   snd>0 且 res=0   → 帧投进去了但 graph 不产出（graph 卡死/积压）
 *   snd=0            → 派发分支没进（video/pose/running 有问题）
 *   res>0 且 lm=0    → 结果里没有 poseLandmarks（画面里没人 / 帧被跳过）
 */
const sr = require('./style-readiness.cjs');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 20000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);

(async () => {
  const SECONDS = parseInt(process.argv[2] || '45', 10);
  // 单活动 tab 纪律：只处理 8443 游戏 tab，关掉僵死多余 tab
  const { tab } = await sr.closeExtraGameTabs({ preferRe: null });
  if (!tab) { console.log('NO_TAB'); process.exit(2); }
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await wd(new Promise(r => (ws.onopen = r)));
  let id = 0; const pend = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (m, p = {}) => wd(new Promise(r => { const n = ++id; pend.set(n, r); ws.send(JSON.stringify({ id: n, method: m, params: p })); }));
  const ev = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return 'EXC:' + JSON.stringify(r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description || r.result.exceptionDetails.text);
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  try { await send('Security.setIgnoreCertificateErrors', { ignore: true }); } catch (e) {}
  try { await send('Network.setCacheDisabled', { cacheDisabled: true }); } catch (e) {}
  try { await send('Network.clearBrowserCache'); } catch (e) {}
  const origin = (tab.url.match(/^https?:\/\/[^/]+/) || ['https://192.168.101.15:8443'])[0];
  try { await send('Browser.setPermission', { permission: { name: 'camera' }, setting: 'granted', origin }); } catch (e) {}

  const url = origin + '/?v=health' + Date.now();
  console.log('NAV=' + url);
  await send('Page.navigate', { url });
  const waitLoaded = async () => {
    for (let i = 0; i < 30; i++) {
      await sleep(200);
      const ready = await ev('(function(){return document.readyState==="complete" && !!(window.MF&&MF.App&&MF.App.switchScreen);})()');
      if (ready) break;
    }
  };
  const styleState = await sr.assertStyleReady({ send, ev, waitReady: waitLoaded, label: 'probe-health' });
  console.log('STYLE=' + JSON.stringify(styleState));

  // 等页面起来 + 挂计数器（只包我们自己的 _onResults 与外层 send，不改 MediaPipe 内部）
  let hooked = false;
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    const r = await ev(`(function(){
      if(!window.MF||!MF.App||!MF.App.pose) return 'NO_APP';
      var p=MF.App.pose;
      if(!window.__hc){
        window.__hc={res:0,snd:0};
        var origRes=p._onResults.bind(p);
        p._onResults=function(results){ window.__hc.res++; return origRes(results); };
        var mp=p.pose;
        if(mp&&!mp.__wrapped){
          mp.__wrapped=true;
          var origSend=mp.send.bind(mp);
          mp.send=function(){ window.__hc.snd++; return origSend.apply(null,arguments); };
        }
      }
      return 'OK';
    })()`);
    if (r === 'OK') { hooked = true; break; }
  }
  console.log('HOOK=' + (hooked ? 'OK' : 'FAIL'));

  // 触发进入校准页（摄像头在这里启动）；用 --flow 参数开启
  if (process.argv.includes('--flow')) {
    await ev(`window.MF.App.showGame(window.MF.Levels.all[0].id)`);
    await sleep(900);
    await ev(`(function(){var b=document.getElementById('mc-start-btn');if(b)b.click();return true;})()`);
    console.log('FLOW=已触发进入校准页');
  }

  console.log('\n时间(s) | lm  | res | snd | ready | tick | baseline | 备注');
  const t0 = Date.now();
  let prev = null;
  while ((Date.now() - t0) / 1000 < SECONDS) {
    await sleep(1000);
    const s = await ev(`(function(){
      var p=window.MF&&MF.App&&MF.App.pose, d=p&&p.detector;
      // send 包装要等 pose.start() 之后才有实例，故每轮幂等地补装
      if(p&&p.pose&&!p.pose.__wrapped){
        p.pose.__wrapped=true;
        var mp=p.pose, origSend=mp.send.bind(mp);
        mp.send=function(){ window.__hc.snd++; return origSend.apply(null,arguments); };
      }
      var h=window.__hc||{res:0,snd:0};
      return JSON.stringify({lm:d&&d.smoothLm?d.smoothLm.length:0, res:h.res, snd:h.snd,
        ready:p?p._readyToSend:null, tick:p?p._loopTick:null, base:!!(d&&d.baseline),
        run:!!(p&&p.running), vrs:p&&p.video?p.video.readyState:null,
        cam: !!(window.MF&&MF.Platform&&MF.Platform.camera&&MF.Platform.camera._stream)});
    })()`);
    let o = null;
    try { o = JSON.parse(s); } catch (e) { console.log('  ' + s); continue; }
    const el = ((Date.now() - t0) / 1000).toFixed(0).padStart(6);
    const note = [];
    if (o.snd === 0) note.push('派发分支未进');
    if (o.snd > 0 && o.res === 0) note.push('graph 无产出');
    if (o.res > 0 && o.lm === 0) note.push('结果无骨架');
    if (o.base) note.push('基线OK');
    console.log(`${el} | ${String(o.lm).padStart(3)} | ${String(o.res).padStart(3)} | ${String(o.snd).padStart(3)} | ${String(o.ready).padStart(5)} | ${String(o.tick).padStart(4)} | ${o.base ? 'YES' : ' - '} | ${note.join(',')}`);
    prev = o;
  }
  console.log('\n末态=' + JSON.stringify(prev));
  ws.close(); process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
