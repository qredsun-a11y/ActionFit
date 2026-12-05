/**
 * 视口内外对照实验（只读 + 一次可逆的样式搬运）
 * 用法：node tools/qa/probe-viewport.cjs
 *
 * 目的：验证「video 元素位于视口外 → MediaPipe texImage2D 拿不到有效帧 → onResults 不触发」
 *       这一假设。做法：
 *   ① 读当前状态（video rect / 是否与视口相交 / smoothLm 长度）
 *   ② 把 video 搬到视口内（position:fixed;top:0;left:0），等 3s，再读
 *   ③ 搬回原位，再等 3s，再读
 *   ④ 若「视口内 lm>0、视口外 lm=0」→ 假设成立
 *
 * 注意：脚本不碰 MediaPipe / 检测器逻辑，只改 video 的 CSS，可随时恢复。
 */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 20000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);

const SNAP = `(function(){
  var d = window.MF && MF.App && MF.App.pose && MF.App.pose.detector;
  var p = window.MF && MF.App && MF.App.pose;
  var vids = document.querySelectorAll('video');
  var v = document.getElementById('cal-video') || (vids.length ? vids[0] : null);
  var out = {
    lm: d ? (d.smoothLm ? d.smoothLm.length : 0) : -1,
    baseline: !!(d && d.baseline),
    running: !!(p && p.running),
    tick: p ? (p._loopTick||0) : -1,
    ready: p ? p._readyToSend : null,
    videoCount: vids.length,
    innerH: innerHeight, innerW: innerWidth, scrollY: scrollY,
  };
  if (v) {
    var r = v.getBoundingClientRect();
    out.vid = {
      id: v.id, parent: (v.parentElement && v.parentElement.id) || (v.parentElement && v.parentElement.className) || '?',
      top: Math.round(r.top), left: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height),
      inViewport: (r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth),
      readyState: v.readyState, paused: v.paused, curTime: Math.round(v.currentTime*100)/100,
      videoW: v.videoWidth, videoH: v.videoHeight,
      connected: v.isConnected,
    };
    // 祖先链的可见性
    var chain = [], n = v;
    while (n && n !== document.documentElement) {
      var cs = getComputedStyle(n);
      chain.push({ tag: n.tagName, id: n.id || '', cls: (n.className||'').toString().slice(0,40),
                   disp: cs.display, vis: cs.visibility, op: cs.opacity, pos: cs.position, z: cs.zIndex });
      n = n.parentElement;
    }
    out.chain = chain;
  }
  return JSON.stringify(out);
})()`;

(async () => {
  const tabs = (await (await fetch('http://127.0.0.1:19222/json')).json())
    .filter(x => x.type === 'page' && x.url.includes('8443'));
  tabs.sort((a, b) => {
    const ts = u => { const m = /[?&]v=(\d+)/.exec(u || ''); return m ? +m[1] : 0; };
    return ts(b.url) - ts(a.url);
  });
  if (!tabs.length) { console.log('NO_TAB'); process.exit(2); }
  console.log('TAB=' + tabs[0].url);
  const ws = new WebSocket(tabs[0].webSocketDebuggerUrl);
  await wd(new Promise(r => (ws.onopen = r)));
  let id = 0; const pend = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (m, p = {}) => wd(new Promise(r => { const n = ++id; pend.set(n, r); ws.send(JSON.stringify({ id: n, method: m, params: p })); }));
  const ev = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return 'EXC:' + (r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description || 'err');
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  await send('Runtime.enable');

  console.log('\n=== ① 初始状态 ===');
  console.log(await ev(SNAP));

  // 备份 video 的原始样式（存到 window.__vpBackup，可恢复）
  console.log('\n=== ② 把 video 搬到视口内（position:fixed;top:0;left:0）===');
  console.log(await ev(`(function(){
    var v = document.getElementById('cal-video') || document.querySelector('video');
    if (!v) return 'NO_VIDEO';
    window.__vpBackup = { cssText: v.style.cssText, parent: v.parentElement, next: v.nextSibling };
    v.style.setProperty('position','fixed','important');
    v.style.setProperty('top','0','important');
    v.style.setProperty('left','0','important');
    v.style.setProperty('z-index','999999','important');
    v.style.setProperty('opacity','1','important');
    v.style.setProperty('width','160px','important');
    v.style.setProperty('height','213px','important');
    v.style.setProperty('display','block','important');
    v.scrollIntoView && v.scrollIntoView();
    return 'MOVED';
  })()`));
  await sleep(3500);
  console.log(await ev(SNAP));

  console.log('\n=== ③ 恢复原位 ===');
  console.log(await ev(`(function(){
    var v = document.getElementById('cal-video') || document.querySelector('video');
    if (!v || !window.__vpBackup) return 'NO_BACKUP';
    v.style.cssText = window.__vpBackup.cssText;
    return 'RESTORED';
  })()`));
  await sleep(3500);
  console.log(await ev(SNAP));

  ws.close(); process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
