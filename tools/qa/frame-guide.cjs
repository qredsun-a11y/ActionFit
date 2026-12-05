/**
 * 真机取景实时指导（把骨架关键点画到页面上，给出调整建议）
 * 用法：node tools/qa/frame-guide.cjs [秒数，默认 60]
 *
 * 用途：真机回归前确认取景。页面上叠加实时骨架投影 + 文字建议，
 *   人按提示调整站位（后退 / 居中 / 全身入画）直到提示变绿。
 *
 * 判据（与 verify-all-actions-v5.cjs 的 FRAME_CHECK 对齐）：
 *   ① 关键点整体落在画面内（x∈[0.05,0.95]、y∈[0.1,0.95]）
 *   ② 躯干高（髋-肩）落在合理区间 → 反映人与镜头的距离
 *   ③ 踝可见度达标 → 反映脚部是否被裁/被挡
 */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 15000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);
(async () => {
  const SECONDS = parseInt(process.argv[2] || '60', 10);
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
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  await send('Runtime.enable');

  // 注入取景指导层（不触碰 MediaPipe / 检测逻辑，纯只读展示）
  const INJECT = `(function(){
    if(window.__guideInstalled) return 'ALREADY';
    window.__guideInstalled=true;
    var box=document.createElement('div');
    box.id='guide-overlay';
    box.style.cssText='position:fixed;inset:0;z-index:99999;pointer-events:none;font-family:monospace;';
    box.innerHTML='<canvas id="guide-canvas" style="position:absolute;inset:0;width:100%;height:100%;"></canvas>'+
      '<div id="guide-text" style="position:absolute;left:50%;top:12%;transform:translateX(-50%);'+
      'background:rgba(0,0,0,.82);color:#fff;padding:14px 20px;border-radius:10px;font-size:19px;'+
      'line-height:1.55;text-align:center;min-width:280px;border:2px solid #888;"></div>';
    document.body.appendChild(box);
    var c=document.getElementById('guide-canvas'), ctx=c.getContext('2d');
    function resize(){ c.width=innerWidth; c.height=innerHeight; }
    resize(); addEventListener('resize',resize);
    var CONN=[[11,12],[11,13],[13,15],[12,14],[14,16],[11,23],[12,24],[23,24],[23,25],[25,27],[24,26],[26,28]];
    var last=0;
    function draw(){
      requestAnimationFrame(draw);
      var d=window.MF&&MF.App&&MF.App.pose&&MF.App.pose.detector;
      var lm=(d&&d.smoothLm)||[];
      var W=innerWidth,H=innerHeight;
      ctx.clearRect(0,0,W,H);
      if(!lm.length){ setText('等待骨架…','#888'); return; }
      function px(i){ return lm[i]?lm[i].x*W:null; }
      function py(i){ return lm[i]?lm[i].y*H:null; }
      ctx.lineWidth=4; ctx.strokeStyle='rgba(124,252,0,.9)';
      CONN.forEach(function(p){ var a=px(p[0]),b=py(p[0]),c2=px(p[1]),d2=py(p[1]);
        if(a==null||c2==null) return; ctx.beginPath();ctx.moveTo(a,b);ctx.lineTo(c2,d2);ctx.stroke(); });
      ctx.fillStyle='#FFD700';
      [0,11,12,13,14,15,16,23,24,25,26,27,28].forEach(function(i){
        if(px(i)==null) return; ctx.beginPath();ctx.arc(px(i),py(i),7,0,7);ctx.fill(); });
      // 判定
      function vis(i){return lm[i]?((lm[i].visibility==null?1:lm[i].visibility)):0;}
      function yv(i){return lm[i]?lm[i].y:null;}
      var shY=(yv(11)+yv(12))/2, hipY=(yv(23)+yv(24))/2, ankY=(yv(27)+yv(28))/2;
      var torso=hipY-shY;
      var ys=[],xs=[];
      for(var i=0;i<33;i++){ if(lm[i]&&vis(i)>0.3){ ys.push(lm[i].y); xs.push(lm[i].x);} }
      var yMin=Math.min.apply(null,ys), yMax=Math.max.apply(null,ys);
      var xMin=Math.min.apply(null,xs), xMax=Math.max.apply(null,xs);
      var ankVis=Math.min(vis(27),vis(28));
      var msgs=[], ok=true;
      if(yMax>0.95){ ok=false; msgs.push('❌ 脚踝接近画面底边（y='+yMax.toFixed(2)+'）→ 请后退'); }
      else if(yMin<0.08){ ok=false; msgs.push('❌ 头部出画（y='+yMin.toFixed(2)+'）→ 请后退或下蹲'); }
      else msgs.push('✅ 全身在画面内（y '+yMin.toFixed(2)+'~'+yMax.toFixed(2)+'）');
      if(xMax>0.97||xMin<0.03){ ok=false; msgs.push('❌ 人偏出画面左右边界（x '+xMin.toFixed(2)+'~'+xMax.toFixed(2)+'）→ 请向画面中心站'); }
      else msgs.push('✅ 横向在画面内（x '+xMin.toFixed(2)+'~'+xMax.toFixed(2)+'）');
      if(torso<0.10){ ok=false; msgs.push('❌ 躯干过小（'+(torso*100).toFixed(1)+'%）→ 人太远，请靠近'); }
      else if(torso>0.45){ ok=false; msgs.push('❌ 躯干过大（'+(torso*100).toFixed(1)+'%）→ 人太近，请后退'); }
      else msgs.push('✅ 距离合适（躯干 '+(torso*100).toFixed(1)+'%）');
      if(ankVis<0.35){ ok=false; msgs.push('❌ 脚踝看不清（'+ankVis.toFixed(2)+'）→ 检查光线/脚部遮挡'); }
      else msgs.push('✅ 脚踝可见（'+ankVis.toFixed(2)+'）');
      setText(msgs.join('<br>'), ok?'#7CFC00':'#FF6B6B');
      last=Date.now();
    }
    function setText(html,color){
      var t=document.getElementById('guide-text');
      if(t){ t.innerHTML=html; t.style.borderColor=color; t.style.color=color; }
    }
    draw();
    return 'OK';
  })()`;
  console.log('INJECT=' + await ev(INJECT));

  console.log('取景指导已启动，观察手机屏幕顶部提示（变绿即可开始回归）');
  const start = Date.now();
  let lastLine = '';
  while ((Date.now() - start) / 1000 < SECONDS) {
    const st = await ev(`(function(){var d=window.MF&&MF.App.pose&&MF.App.pose.detector;
      var lm=(d&&d.smoothLm)||[];
      var t=document.getElementById('guide-text');
      return JSON.stringify({txt:t?t.innerText.replace(/\\n/g,' | '):'-', lm:lm.length,
        streak:d?d._calibStreak:null, baseline: d? !!d.baseline : null});})()`);
    if (st && st !== lastLine) { console.log('  ' + st); lastLine = st; }
    await sleep(1000);
  }
  await ev(`(function(){var o=document.getElementById('guide-overlay');if(o)o.remove();
    window.__guideInstalled=false;return true;})()`);
  console.log('指导结束。');
  ws.close(); process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
