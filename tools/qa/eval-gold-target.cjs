/**
 * eval-gold-target.cjs —— 「暖金色全息流光能量靶环」可行性实测（L3 headless，零真人）
 * ---------------------------------------------------------------------------
 * 测量口径（按可信度从高到低）：
 *   ① 真实合成层截图差分 —— 截「背景+3D角色+奖励点」与「背景+3D角色」两张图，
 *      逐像素相减得到奖励点实际墨迹，再算「墨迹 vs 它背后的真实背景」的对比度。
 *      这一口径包含 3D 角色的遮挡关系，是玩家真正看到的效果。
 *   ② 脚点双环桥接检测 —— 采样两脚环之间中点，看外发光/外描边是否把左右两环糊在一起。
 *   ③ 帧成本 —— 呼吸 shadowBlur 的每帧开销。
 *
 * 对比风格：现行单层亮青 / 双描边 / 本方案四层暖金 / 修正版暖金（自适应）
 *
 * 输出：
 *   tools/qa/screen-captures/gold-target-eval.json
 *   tools/qa/screen-captures/gold-target-eval.png
 *
 * 用法：node tools/qa/eval-gold-target.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const cap = require('./level-bg-capture.cjs');

const OUT_JSON = path.join(__dirname, 'screen-captures', 'gold-target-eval.json');
const OUT_PNG = path.join(__dirname, 'screen-captures', 'gold-target-eval.png');

/* ── 页面内：四种奖励点渲染风格 ───────────────────────────── */
const STYLES_SRC = `
(function(){
  var TAU = Math.PI * 2;
  function lum(r,g,b){ var f=function(c){c/=255;return c<=0.03928?c/12.92:Math.pow((c+0.055)/1.055,2.4);};
    return 0.2126*f(r)+0.7152*f(g)+0.0722*f(b); }
  function ratio(a,b){ var l1=lum(a[0],a[1],a[2]), l2=lum(b[0],b[1],b[2]);
    if (l1<l2){var t=l1;l1=l2;l2=t;} return (l1+0.05)/(l2+0.05); }
  function sorted(a){return a.slice().sort(function(x,y){return x-y;});}
  function pct(a,q){ if(!a.length) return 0; var s=sorted(a); return +s[Math.min(s.length-1,Math.floor(s.length*q))].toFixed(2); }

  // A 现行单层亮青（等价 rp.draw 的 active 分支）
  function sCyan(ctx,x,y,rx,ry,o){
    ctx.save(); ctx.translate(x,y);
    ctx.strokeStyle='rgba(34,211,238,0.95)'; ctx.lineWidth=3;
    ctx.fillStyle='rgba(34,211,238,0.18)';
    ctx.beginPath(); ctx.ellipse(0,0,rx,ry,0,0,TAU); ctx.fill(); ctx.stroke();
    ctx.restore();
  }
  // B 双描边（近黑外圈 + 亮青），上一轮原型方案
  function sDual(ctx,x,y,rx,ry,o){
    ctx.save(); ctx.translate(x,y);
    ctx.strokeStyle='rgba(3,7,18,0.88)'; ctx.lineWidth=6.5;
    ctx.beginPath(); ctx.ellipse(0,0,rx,ry,0,0,TAU); ctx.stroke();
    ctx.strokeStyle='rgba(34,211,238,0.95)'; ctx.lineWidth=3;
    ctx.beginPath(); ctx.ellipse(0,0,rx,ry,0,0,TAU); ctx.stroke();
    ctx.restore();
  }
  // C 本方案四层暖金（严格按任务需求）
  function sGold(ctx,x,y,rx,ry,o){ window.GoldTarget.draw(ctx,x,y,rx,ry,o); }
  // D 修正版暖金（自适应描边 + 地平线适配暗锚边）
  function sGoldFix(ctx,x,y,rx,ry,o){ window.GoldTarget.draw(ctx,x,y,rx,ry,Object.assign({fix:true},o)); }

  var STYLES = { cyan:sCyan, dual:sDual, gold:sGold, goldFix:sGoldFix };

  // 在真实 reward-canvas 上画一套点
  window.__paintStyle = function(styleName, opts){
    // 让奖励点画布可见，并停掉游戏状态机对它的接管（否则下一帧就被产品的 rp.draw 覆盖）
    var rc = document.getElementById('reward-canvas');
    rc.classList.add('active'); rc.style.display = '';
    if (MF.Game) MF.Game.state = 'idle';
    var W = rc.clientWidth || 540, H = rc.clientHeight || 1008;
    rc.width = W; rc.height = H;
    var rx = rc.getContext('2d');
    rx.clearRect(0,0,W,H);
    var rp = MF.RewardPoints, PTS = window.__QA_POINTS || [];
    var placed = [];
    var s = Object.assign({ t: performance.now(), armed: true }, opts||{});
    PTS.forEach(function(p){
      var pos = rp._pointPos(p, rp._lastLm); if (!pos) return;
      var sc = pos.s || 1;
      var x = pos.x*W, y = pos.y*H;
      var erx = p.rx*W*sc, ery = p.ry*H*sc;
      STYLES[styleName](rx, x, y, erx, ery, s);
      placed.push({ id:p.id, group:p.group, x:x, y:y, rx:erx, ry:ery });
    });
    window.__CANVAS = { W: W, H: H };
    window.__PLACED = placed;
    return placed.length;
  };

  window.__placed = function(){ return window.__PLACED; };

  // 两张截图差分：找出奖励点墨迹，算其相对真实背景（含 3D 角色）的对比度
  window.__diffInk = async function(pngA, pngB, placed, bandPad){
    async function load(png){
      var bmp = await createImageBitmap(await (await fetch('data:image/png;base64,'+png)).blob());
      var c = document.createElement('canvas'); c.width=bmp.width; c.height=bmp.height;
      c.getContext('2d').drawImage(bmp,0,0);
      var d = c.getContext('2d').getImageData(0,0,c.width,c.height);
      return { data: d.data, w: d.width, h: d.height };
    }
    var a = await load(pngA), b = await load(pngB);
    var A = a.data, B = b.data, W = a.w, H = a.h;
    // 墨迹阈值：任一通道差 > 6
    function isInk(i){ return Math.abs(A[i]-B[i])>6 || Math.abs(A[i+1]-B[i+1])>6 || Math.abs(A[i+2]-B[i+2])>6; }
    var out = [];
    placed.forEach(function(p){
      var pad = 12;
      var x0=Math.max(0,Math.floor(p.x-p.rx-pad)), x1=Math.min(W-1,Math.ceil(p.x+p.rx+pad));
      var y0=Math.max(0,Math.floor(p.y-p.ry-pad)), y1=Math.min(H-1,Math.ceil(p.y+p.ry+pad));
      var vals=[], bandVals=[], bgLums=[];
      for (var yy=y0; yy<=y1; yy++) for (var xx=x0; xx<=x1; xx++) {
        var i=(yy*W+xx)*4;
        if (!isInk(i)) continue;
        var fg=[A[i],A[i+1],A[i+2]], bg=[B[i],B[i+1],B[i+2]];
        var c = ratio(fg,bg);
        vals.push(c);
        // 轮廓带：到椭圆边界的归一化距离 <= bandPad
        var dx=(xx-p.x)/Math.max(p.rx,1), dy=(yy-p.y)/Math.max(p.ry,1);
        var d = Math.sqrt(dx*dx+dy*dy);
        if (Math.abs(d-1) <= (bandPad||0.35)) { bandVals.push(c); bgLums.push(lum(bg[0],bg[1],bg[2])); }
      }
      out.push({
        id:p.id, group:p.group, rx:+p.rx.toFixed(1), ry:+p.ry.toFixed(1),
        ink: vals.length,
        bgLum: +pct(bgLums,0.5).toFixed(4),
        inkMax: pct(vals,0.999), inkP90: pct(vals,0.90), inkMedian: pct(vals,0.5),
        inkBelow3: +(vals.filter(function(v){return v<3;}).length/vals.length*100).toFixed(1),
        bandMax: pct(bandVals,0.999), bandP90: pct(bandVals,0.90), bandMedian: pct(bandVals,0.5),
        bandBelow3: +(bandVals.filter(function(v){return v<3;}).length/Math.max(bandVals.length,1)*100).toFixed(1)
      });
    });
    return out;
  };

  // 脚点双环桥接：取两环连线中点 ±2px 的墨迹
  window.__bridge = async function(pngA, pngB, placed){
    async function load(png){
      var bmp = await createImageBitmap(await (await fetch('data:image/png;base64,'+png)).blob());
      var c = document.createElement('canvas'); c.width=bmp.width; c.height=bmp.height;
      c.getContext('2d').drawImage(bmp,0,0);
      var d = c.getContext('2d').getImageData(0,0,c.width,c.height);
      return { data: d.data, w: d.width, h: d.height };
    }
    var a = await load(pngA), b = await load(pngB);
    var A = a.data, B = b.data, W = a.w, H = a.h;
    var lf=null, rf=null;
    placed.forEach(function(p){ if(p.id==='leftFoot') lf=p; if(p.id==='rightFoot') rf=p; });
    if(!lf||!rf) return null;
    var mx=(lf.x+rf.x)/2, my=(lf.y+rf.y)/2;
    var dx=rf.x-lf.x, dy=rf.y-lf.y, len=Math.hypot(dx,dy);
    var ux=dx/len, uy=dy/len, inkMax=0, lit=0;
    for (var d=-2; d<=2; d+=0.5) {
      var px=Math.round(mx+ux*d), py=Math.round(my+uy*d);
      if(px<0||px>=W||py<0||py>=H) continue;
      var i=(py*W+px)*4;
      var diff = Math.abs(A[i]-B[i])>6||Math.abs(A[i+1]-B[i+1])>6||Math.abs(A[i+2]-B[i+2])>6;
      if (diff) inkMax = Math.max(inkMax, Math.abs(A[i]-B[i]));
      lit++;
    }
    // 环边缘间距（沿连线）
    return { centerGapPx:+len.toFixed(1), edgeGapPx:+(len-lf.rx-rf.rx).toFixed(1),
             inkAtMid: inkMax, samples: lit };
  };

  // 帧成本
  window.__perf = function(styleName, opts, n){
    var rc = document.getElementById('reward-canvas');
    var W = rc.clientWidth||540, H = rc.clientHeight||1008;
    rc.width=W; rc.height=H;
    var rx=rc.getContext('2d');
    var placed = window.__PLACED || [];
    if(!placed.length) return null;
    var s = Object.assign({ t: performance.now(), armed:true }, opts||{});
    for(var w=0;w<10;w++){ rx.clearRect(0,0,W,H);
      placed.forEach(function(p){ STYLES[styleName](rx,p.x,p.y,p.rx,p.ry,Object.assign({},s,{t:s.t+w*16})); }); }
    var t0=performance.now();
    for(var f=0;f<n;f++){ rx.clearRect(0,0,W,H);
      for(var k=0;k<placed.length;k++) STYLES[styleName](rx,placed[k].x,placed[k].y,placed[k].rx,placed[k].ry,Object.assign({},s,{t:s.t+f*16})); }
    var t1=performance.now();
    return { frames:n, points:placed.length, msPerFrame:+((t1-t0)/n).toFixed(3), totalMs:+(t1-t0).toFixed(1) };
  };
  return true;
})();
`;

/* ── 页面内：两张截图差分（异步）需要包一层 ─────────────────── */
const DIFF_WRAP = `
(async function(){
  var placed = window.__placed();
  var rows = await window.__diffInk(window.__pngA, window.__pngB, placed, 0.35);
  var br = await window.__bridge(window.__pngA, window.__pngB, placed);
  return JSON.stringify({ rows: rows, bridge: br });
})()
`;

(async () => {
  const capRes = await cap.capture('product');
  const { ev, send } = capRes.base;

  await ev(fs.readFileSync(path.join(__dirname, 'gold-target-art.js'), 'utf8'));
  await ev(STYLES_SRC);

  const levelIds = JSON.parse(await ev(
    "(function(){return JSON.stringify(MF.Levels.ALL_LEVELS.map(function(l){return l.id;}));})()"));
  const levelNames = JSON.parse(await ev(
    "(function(){return JSON.stringify(MF.Levels.ALL_LEVELS.map(function(l){return l.fullName;}));})()"));

  // 取景矩形
  const rect = JSON.parse(await ev(
    "(function(){var st=document.querySelector('.stage');var r=st.getBoundingClientRect();return JSON.stringify({x:r.left,y:r.top,width:r.width,height:r.height});})()"));

  const STYLES = [
    { key: 'cyan', style: 'cyan', opts: {} },
    { key: 'dual', style: 'dual', opts: {} },
    { key: 'goldSpec', style: 'gold', opts: { variant: 'spec', glow: 'shadow' } },
    { key: 'goldTuned', style: 'goldFix', opts: { variant: 'tuned', glow: 'shadow' } }
  ];

  async function shot() {
    const s = await send('Page.captureScreenshot', {
      format: 'png',
      clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 }
    });
    return s.result.data;
  }

  const results = [];
  const bridges = {};
  const shots = {};   // 供对照大图用

  for (let i = 0; i < levelIds.length; i++) {
    const lvId = levelIds[i];
    const perStyle = {};
    for (const st of STYLES) {
      // 1) 画奖励点 → 截 A
      // 只换游戏当前关卡（背景由产品 _render 每帧重绘），并停掉状态机接管奖励点画布
      await ev(`(function(){ if (MF.Game) { MF.Game.level = MF.Levels.get(${JSON.stringify(lvId)}); MF.Game.state='idle'; } return true; })()`);
      await new Promise(r => setTimeout(r, 400));
      await ev(`window.__paintStyle(${JSON.stringify(st.style)}, ${JSON.stringify(st.opts)})`);
      await new Promise(r => setTimeout(r, 120));
      const pngA = await shot();
      // 2) 清空奖励点 → 截 B（纯背景 + 3D 角色）
      await ev("(function(){var rc=document.getElementById('reward-canvas');var x=rc.getContext('2d');x.clearRect(0,0,rc.width,rc.height);return true;})()");
      await ev("(function(){ if (MF.Game) MF.Game.state='idle'; return true; })()");
      await new Promise(r => setTimeout(r, 120));
      const pngB = await shot();

      await ev(`(function(){ window.__pngA = ${JSON.stringify(pngA)}; window.__pngB = ${JSON.stringify(pngB)}; return true; })()`);
      const d = JSON.parse(await ev(DIFF_WRAP));
      perStyle[st.key] = d.rows;
      if (i === 0) bridges[st.key] = d.bridge;
      if (i === 0) {
        shots[st.key] = pngA;
        fs.writeFileSync(path.join(__dirname, 'screen-captures', 'gold-shotA-' + st.key + '.png'), Buffer.from(pngA, 'base64'));
        fs.writeFileSync(path.join(__dirname, 'screen-captures', 'gold-shotB-' + st.key + '.png'), Buffer.from(pngB, 'base64'));
      }
    }
    results.push({ id: lvId, fullName: levelNames[i], styles: perStyle });
  }

  // 帧成本
  const perf = {};
  await ev(`window.__paintStyle('gold', ${JSON.stringify({variant:'spec',glow:'shadow'})})`);
  for (const st of STYLES) {
    perf[st.key] = JSON.parse(await ev(
      `JSON.stringify(window.__perf(${JSON.stringify(st.style)}, ${JSON.stringify(st.opts)}, 60))`));
  }

  // ── 摘要 ──
  const FOOT = ['foot', 'low'];
  const AIR = ['leftUpper', 'rightUpper', 'bothUpper', 'sidePair', 'high'];
  const agg = (rows, gs) => {
    const sel = rows.filter(r => gs.includes(r.group));
    const f = (k) => { const v = sel.map(r => r[k]); return v.length ? +(v.reduce((a,b)=>a+b,0)/v.length).toFixed(2) : null; };
    return { max: f('bandMax'), p90: f('bandP90'), below3: +(sel.reduce((a,r)=>a+r.bandBelow3,0)/Math.max(sel.length,1)).toFixed(1) };
  };
  console.log('\n══ 轮廓带对比度（真实合成层，含 3D 角色遮挡；10 关 × 全部点位）══');
  console.log('风格'.padEnd(10) + '脚下类 max/p90/<3%'.padEnd(26) + '空中类 max/p90/<3%');
  for (const st of STYLES) {
    const rows = results.flatMap(r => r.styles[st.key]);
    const f = agg(rows, FOOT), a = agg(rows, AIR);
    console.log(st.key.padEnd(10) +
      (String(f.max)+'/'+String(f.p90)+'/'+f.below3+'%').padEnd(26) +
      (String(a.max)+'/'+String(a.p90)+'/'+a.below3+'%'));
  }

  console.log('\n══ 脚点双环桥接（中点 ±2px 是否有墨迹）══');
  for (const st of STYLES) {
    const b = bridges[st.key];
    if (!b) { console.log(st.key.padEnd(10), 'n/a'); continue; }
    console.log(st.key.padEnd(10) + '中心距 ' + String(b.centerGapPx).padStart(5) +
      'px  环缘距 ' + String(b.edgeGapPx).padStart(5) + 'px  中点墨迹差 ' + String(b.inkAtMid).padStart(3) +
      (b.inkAtMid > 6 ? '   ⚠ 两环被桥接' : '   ✓ 两环分离'));
  }

  console.log('\n══ 帧成本（10 点位 / 60 帧）══');
  for (const st of STYLES) {
    console.log(st.key.padEnd(10) + String(perf[st.key].msPerFrame).padStart(8) + ' ms/帧');
  }

  fs.writeFileSync(OUT_JSON, JSON.stringify({ results, bridges, perf }, null, 2), 'utf8');
  console.log('\n[data]', OUT_JSON);

  require('./cdp-boot.cjs').cleanup();
  process.exit(0);
})().catch(e => { console.error('FATAL', e); require('./cdp-boot.cjs').cleanup(); process.exit(2); });
