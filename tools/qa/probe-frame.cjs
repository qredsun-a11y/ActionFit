/**
 * 摄像头画面诊断：把 video 的实际像素抓下来做 ASCII 可视化 + 亮度统计
 * 用法：node tools/qa/probe-frame.cjs
 *
 * 目的：区分「MediaPipe 没检测到人」与「摄像头本身就没画面（黑屏/错流）」。
 *   - 全黑（mean≈0, std≈0）→ 摄像头没出画面，是流的问题
 *   - 有结构（std 大）→ 画面正常，问题在人体不在画内 / 模型没认出来
 */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 20000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);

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

  console.log('=== 样式与 DOM 状态 ===');
  console.log(await ev(`(function(){
    var pv=document.querySelector('.cal-preview');
    var body=document.body;
    var cs=getComputedStyle(body);
    var sheets=document.styleSheets.length;
    var vids=[];
    document.querySelectorAll('video').forEach(function(v){
      var r=v.getBoundingClientRect();
      vids.push({id:v.id||'(anon)', hasStream:!!v.srcObject, rs:v.readyState,
                vw:v.videoWidth, vh:v.videoHeight,
                rect:[Math.round(r.width),Math.round(r.height)],
                disp:getComputedStyle(v).display, op:getComputedStyle(v).opacity});
    });
    return JSON.stringify({styleSheets:sheets, bodyFont:cs.fontSize, bodyBg:cs.backgroundColor,
      hasCalPreview:!!pv, vids:vids, dpr:devicePixelRatio,
      innerWH:[innerWidth,innerHeight]});
  })()`));

  console.log('\n=== 视频像素采样（48x32 ASCII，亮度 0-9）===');
  for (let round = 0; round < 2; round++) {
    const r = await ev(`(function(){
      var v=document.getElementById('cal-video')||document.querySelector('video');
      if(!v) return JSON.stringify({err:'NO_VIDEO'});
      if(!v.videoWidth) return JSON.stringify({err:'NO_FRAMES', rs:v.readyState});
      var W=48,H=32;
      var c=document.createElement('canvas'); c.width=W;c.height=H;
      var ctx=c.getContext('2d');
      try{ ctx.drawImage(v,0,0,W,H); }catch(e){ return JSON.stringify({err:'DRAW:'+e.message}); }
      var d=ctx.getImageData(0,0,W,H).data;
      var sum=0,sum2=0,n=W*H;
      var art=[];
      for(var y=0;y<H;y++){
        var line='';
        for(var x=0;x<W;x++){
          var i=(y*W+x)*4;
          var lum=0.2126*d[i]+0.7152*d[i+1]+0.0722*d[i+2];
          sum+=lum; sum2+=lum*lum;
          line += '0123456789'[Math.min(9,Math.floor(lum/25.6))];
        }
        art.push(line);
      }
      var mean=sum/n, std=Math.sqrt(sum2/n-mean*mean);
      return JSON.stringify({mean:+mean.toFixed(1), std:+std.toFixed(1), art:art});
    })()`);
    let o; try { o = JSON.parse(r); } catch (e) { console.log('  ' + r); continue; }
    if (o.err) { console.log('  ERR ' + o.err); continue; }
    console.log(`  --- 第${round + 1}帧  mean=${o.mean} std=${o.std} ---`);
    o.art.forEach(l => console.log('  |' + l + '|'));
    if (round === 0) await sleep(1500);
  }

  console.log('\n=== 画面在视口内 vs 视口外 对照（lm 是否有骨架）===');
  const readLm = `JSON.stringify({lm:(MF.App.pose.lastLandmarks||[]).length, smooth:(MF.App.pose.detector.smoothLm||[]).length})`;
  console.log('  视口外: ' + await ev(readLm));
  await ev(`(function(){var v=document.getElementById('cal-video');if(v){v.style.setProperty('position','fixed','important');v.style.setProperty('top','0','important');v.style.setProperty('left','0','important');v.style.setProperty('z-index','999999','important');v.style.setProperty('width','150px','important');v.style.setProperty('height','200px','important');}return true;})()`);
  await sleep(4000);
  console.log('  视口内: ' + await ev(readLm));

  ws.close(); process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
