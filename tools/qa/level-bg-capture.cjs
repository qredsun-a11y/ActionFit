/**
 * level-bg-capture.cjs —— 关卡背景对照取景的公共部件（L3 headless，零真人）
 * ---------------------------------------------------------------------------
 * 背景与奖励点是两层独立画布（#game-canvas / #reward-canvas），3D 角色在 WebGL 层。
 * WebGL 画布不能靠 toDataURL 取内容（preserveDrawingBuffer=false），
 * 所以这里改用「页面实拍」：
 *   1. 直接在真实画布上绘制背景层与奖励点层（产品代码 / 原型代码）；
 *   2. 用 CDP Page.captureScreenshot 按舞台矩形实拍，3D 角色自然在正确的合成层上。
 *
 * 用法：
 *   const cap = require('./level-bg-capture.cjs');
 *   const r = await cap.capture('product');   // 现状背景 + 产品奖励点
 *   const r = await cap.capture('mock');      // 地标原型背景 + 产品奖励点
 *   const r = await cap.capture('mockHalo');  // 地标原型背景 + 双描边奖励点
 *   r.rows  // 逐关对比度统计
 *   r.pngs  // 逐关舞台实拍（base64）
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const fs = require('fs');
const path = require('path');

const PAGE_URL = process.env.PAGE_URL || boot.DEFAULT_PAGE;
const FIXDIR = path.join(__dirname, 'fixtures');
const sleep = boot.sleep;

const MODES = {
  // 现状：产品 drawScene + 产品 rp.draw
  product: { bg: 'product', points: 'product' },
  // 原型背景 + 产品奖励点
  mock: { bg: 'mock', points: 'product' },
  // 原型背景 + 双描边奖励点
  mockHalo: { bg: 'mock', points: 'halo' },
};

/** 在页面里画背景层 */
const PAINT_BG = `
  var bgMode = __BG_MODE__;
  var gc = document.getElementById('game-canvas');
  var W = gc.clientWidth, H = gc.clientHeight;
  gc.width = W; gc.height = H;
  var gx = gc.getContext('2d');
  gx.clearRect(0,0,W,H);
  if (bgMode === 'mock') {
    MF.MockScenes.drawMockScene(gx, W, H, lv, { scrollX: 0, time: 0, scale: 1, strength: 1 });
  } else {
    MF.Scenes.drawScene(gx, W, H, lv, {
      scrollX: 0, time: 0, action: 'idle', combo: 0, inAir: false,
      progress: 0, showRunway: false
    });
  }
`;

/** 在页面里画奖励点层 */
const PAINT_POINTS = `
  var rc = document.getElementById('reward-canvas');
  rc.width = gc.clientWidth; rc.height = gc.clientHeight;
  rc.classList.add('active'); rc.style.display = '';
  var rx = rc.getContext('2d');
  rx.clearRect(0,0,rc.width,rc.height);
  if (__PTS_MODE__ === 'halo') {
    MF.MockScenes.drawPointsHalo(rx, rp, rp._lastLm, rc.width, rc.height, {});
  } else {
    rp.draw(rc, rc.width, rc.height);
  }
`;

async function capture(modeName, opts) {
  const mode = MODES[modeName];
  if (!mode) throw new Error('未知模式: ' + modeName);

  const base = await boot.ensure({ base: boot.DEFAULT_BASE, pageUrl: PAGE_URL });
  const conn = await boot.connect(base, { urlMatch: /8765|8443/ });
  const { send, ev, errors } = conn;
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 540, height: 1080, deviceScaleFactor: 1, mobile: true });
  await send('Page.navigate', { url: PAGE_URL });
  await sleep(3500);

  // 原型代码注入（mock / mockHalo 模式需要）
  if (mode.bg === 'mock' || mode.points === 'halo') {
    const mockSrc = fs.readFileSync(path.join(__dirname, 'mock-landmarks.js'), 'utf8');
    await ev(mockSrc);
    if (!(await ev("(function(){return !!(window.MF && MF.MockScenes)})()"))) {
      throw new Error('原型注入失败');
    }
  }

  // 模型就绪（模型与关卡无关，只初始化一次）
  await ev("(function(){ MF.App.showGame(MF.Levels.all[0].id); MF.App._initAvatar3D(); })()");
  let ready = false;
  for (let i = 0; i < 40; i++) {
    ready = await ev("(function(){var g=MF.GLBAvatar;return !!(g&&g.isReady&&g.isReady()&&g._visible)})()") === true;
    if (ready) break;
    await sleep(400);
  }
  if (!ready) throw new Error('模型未 ready');

  // 隐藏任务卡，露出舞台
  await ev("(function(){var m=document.getElementById('mission-card'); if(m) m.classList.add('hidden');})()");

  // fixture 驱动的布局（真实站距与体型）
  const j = JSON.parse(fs.readFileSync(path.join(FIXDIR, 'points-walk-2026-12-21.json'), 'utf8'));
  const still = (j.frames || []).filter(f => f.still)
    .map(f => f.p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] })));
  const torsoH = j.gold && j.gold.baseline && j.gold.baseline.torsoHeight || 0.133;

  await ev(`(function(){
    var g = MF.GLBAvatar, rp = MF.RewardPoints, D = ${JSON.stringify(still)};
    g.reset(); rp.reset();
    try {
      if (!MF.App.pose.detector) MF.App.pose.detector = {};
      MF.App.pose.detector.baseline = { torsoHeight: ${JSON.stringify(torsoH)} };
    } catch (e) {}
    for (var r = 0; r < 3; r++) D.forEach(function(lm){ g.updateFromPose(lm); });
    var lm = D[D.length - 1];
    rp.setBodyScale(${torsoH});
    rp.lockLayout(lm);
    g.updateFromPose(lm);
    rp.beginPhase('walk', 20, ${torsoH});
    rp.update(lm, 'walk', 0.016);
    return true;
  })()`);
  // ── 点位几何：从产品源码里现取（js/reward-points.js 的 POINTS 数组），
  //    避免 QA 侧维护一份副本导致参数漂移。
  const rpSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'reward-points.js'), 'utf8');
  const m = rpSrc.match(/const POINTS = \[[\s\S]*?\n  \];/);
  if (!m) throw new Error('未能从 js/reward-points.js 解析 POINTS 数组');
  const pointsLiteral = m[0].replace(/const POINTS = /, '').replace(/;$/, '');
  await ev(`(function(){
    var JMAP = { NOSE:0, LS:11, RS:12, LE:13, RE:14, LW:15, RW:16, LH:23, RH:24, LK:25, RK:26, LA:27, RA:28 };
    var src = ${JSON.stringify(pointsLiteral)};
    window.__QA_POINTS = eval('(' + src.replace(/J\\.(\\w+)/g, function(_, k){ return String(JMAP[k]); }) + ')');
    return true;
  })()`);

  await sleep(600);

  // 预热：先给每关各画一帧，触发 scenes.js 内部的位图 Image 创建，
  //      再等它们解码完成 —— 否则首帧会走「程序化回退」，拍到旧背景。
  await ev(`(function(){
    var c = document.createElement('canvas'); c.width = 540; c.height = 1008;
    var x = c.getContext('2d');
    MF.Levels.ALL_LEVELS.forEach(function(lv){
      try { MF.Scenes.drawScene(x, 540, 1008, lv, {scrollX:0,time:0,action:'idle',combo:0,inAir:false,progress:0,showRunway:false}); }
      catch (e) {}
    });
    return true;
  })()`);
  await sleep(2000);

  const loaded = await ev(`(async function(){
    var ps = [];
    MF.Levels.ALL_LEVELS.forEach(function(lv){
      if (!lv.scene || !lv.scene.img) return;
      ps.push(new Promise(function(res){
        var im = new Image();
        im.onload = im.onerror = function(){ res(); };
        im.src = lv.scene.img;
      }));
    });
    await Promise.all(ps);
    return true;
  })()`);
  if (!loaded) throw new Error('背景位图预载失败');

  const levelIds = JSON.parse(await ev(
    "(function(){return JSON.stringify(MF.Levels.ALL_LEVELS.map(function(l){return l.id;}));})()"));

  // 对照口径：清空位图路径 → 强制走程序化回退，用同一套指标量出「改造前」的背景数值。
  // 必须在预热/解码之后执行，否则首帧连位图都取不到（那是另一回事）。
  if (opts && opts.forceProcedural) {
    await ev(`(function(){
      MF.Levels.ALL_LEVELS.forEach(function(lv){ if (lv.scene) lv.scene.img = null; });
      return true;
    })()`);
  }

  const rows = [];
  const pngs = [];
  for (const id of levelIds) {
    const stats = await ev(`(function(){
      var lv = MF.Levels.get(${JSON.stringify(id)});
      var rp = MF.RewardPoints;
      ${PAINT_BG.replace('__BG_MODE__', JSON.stringify(mode.bg))}
      // ── 对比度统计：只取背景层（未叠加奖励点/模型）──
      function lum(r,g,b){ var f=function(c){c/=255;return c<=0.03928?c/12.92:Math.pow((c+0.055)/1.055,2.4);};
        return 0.2126*f(r)+0.7152*f(g)+0.0722*f(b); }
      function ratio(a,b){ var l1=lum(a[0],a[1],a[2]), l2=lum(b[0],b[1],b[2]);
        if (l1<l2){var t=l1;l1=l2;l2=t;} return (l1+0.05)/(l2+0.05); }
      function sat(r,g,b){ var mx=Math.max(r,g,b), mn=Math.min(r,g,b); if(mx===0)return 0; return (mx-mn)/mx; }
      function blend(fg,a,bg){ return [fg[0]*a+bg[0]*(1-a), fg[1]*a+bg[1]*(1-a), fg[2]*a+bg[2]*(1-a)]; }
      var CORE=[34,211,238], HALO=[3,7,18], RED=[248,113,113];
      var W=gc.width, H=gc.height;
      var x0=Math.floor(W*0.20), x1=Math.ceil(W*0.80), y0=Math.floor(H*0.22), y1=Math.ceil(H*0.97);
      var data = gx.getImageData(x0,y0,x1-x0,y1-y0).data;
      var n=0, satSum=0, lumSum=0, aR=[], bL=[], redR=[];
      for (var i=0;i<data.length;i+=4){
        var bgc=[data[i],data[i+1],data[i+2]];
        aR.push(ratio(blend(CORE,0.95,bgc), bgc));                 // 单层亮青描边
        bL.push(Math.max(ratio(CORE,bgc), ratio(blend(HALO,0.88,bgc), bgc))); // 双描边任一层可分
        redR.push(ratio(blend(RED,0.95,bgc), bgc));
        satSum+=sat(bgc[0],bgc[1],bgc[2]); lumSum+=lum(bgc[0],bgc[1],bgc[2]); n++;
      }
      function sorted(a){return a.slice().sort(function(x,y){return x-y;});}
      function pct(a,q){var s=sorted(a);return s[Math.min(s.length-1,Math.floor(s.length*q))];}
      function below(a,th){var c=0;for(var i2=0;i2<a.length;i2++)if(a[i2]<th)c++;return c/a.length;}

      // ── 点位邻域指标：每个奖励点周围取样，算「描边 vs 该处背景」的对比度中位 ──
      //   这才是玩家真正看到的「点看不看得清」，比整块区域平均更有意义。
      var QA_POINTS = window.__QA_POINTS || [];
      var full = gx.getImageData(0,0,W,H).data;
      function nearContrast(px, py, rad) {
        var vals = [];
        var rx = Math.max(4, rad), ry = Math.max(4, rad);
        for (var yy = Math.max(0, Math.round(py-ry)); yy <= Math.min(H-1, Math.round(py+ry)); yy += 2) {
          for (var xx = Math.max(0, Math.round(px-rx)); xx <= Math.min(W-1, Math.round(px+rx)); xx += 2) {
            var di = (yy*W+xx)*4;
            var bgc = [full[di], full[di+1], full[di+2]];
            vals.push(ratio(blend(CORE,0.95,bgc), bgc));
          }
        }
        if (!vals.length) return 0;
        vals = sorted(vals);
        return +vals[Math.floor(vals.length/2)].toFixed(2);
      }
      var ptRows = [];
      QA_POINTS.forEach(function(stub){
        var pos = rp._pointPos(stub, rp._lastLm);
        if (!pos) return;
        var px = pos.x*W, py = pos.y*H;
        var rad = Math.max(stub.rx*W*1.6, 10);
        var c = nearContrast(px, py, rad);
        ptRows.push({ id: stub.id, group: stub.group, active: rp._activeGroup===stub.group,
          x:+pos.x.toFixed(3), y:+pos.y.toFixed(3), contrast:c, ok: c>=3 });
      });

      var out = {
        id: lv.id, fullName: lv.fullName, bgColor: lv.bgColor,
        backdrop: (lv.scene && lv.scene.img) ? 'bitmap' : 'procedural',
        backdropImg: (lv.scene && lv.scene.img) ? lv.scene.img : null,
        meanSat:+(satSum/n).toFixed(3), meanLum:+(lumSum/n).toFixed(3),
        single: { p10:+pct(aR,0.1).toFixed(2), median:+pct(aR,0.5).toFixed(2), below3:+(below(aR,3)*100).toFixed(1) },
        dual:   { p10:+pct(bL,0.1).toFixed(2), median:+pct(bL,0.5).toFixed(2), below3:+(below(bL,3)*100).toFixed(1) },
        red:    { median:+pct(redR,0.5).toFixed(2), below3:+(below(redR,3)*100).toFixed(1) },
        points: ptRows
      };
      ${PAINT_POINTS.replace('__PTS_MODE__', JSON.stringify(mode.points))}
      var st = document.querySelector('.stage');
      var rect = st.getBoundingClientRect();
      out.rect = { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
      return JSON.stringify(out);
    })()`);
    const st = JSON.parse(stats);
    rows.push(st);

    // 页面实拍（舞台矩形）
    const shot = await send('Page.captureScreenshot', {
      format: 'png',
      clip: { x: st.rect.x, y: st.rect.y, width: st.rect.width, height: st.rect.height, scale: 1 },
    });
    const dataB64 = shot && shot.result ? shot.result.data : null;
    if (!dataB64) throw new Error('截图失败: ' + id);
    pngs.push({ id, data: dataB64 });
    await sleep(150);
  }

  const realErrors = errors.filter(e => !/favicon|Failed to load resource/i.test(e));
  if (realErrors.length) console.log('页面异常:', realErrors.slice(0, 3).join(' | '));
  return { rows, pngs, base: conn };
}

/** 把逐关舞台实拍拼成一张对照大图（页面内合成，避免引入图像库） */
async function montage(base, pngs, title, subtitle, titles, colsArg) {
  const urls = pngs.map(p => 'data:image/png;base64,' + p.data);
  for (let i = 0; i < urls.length; i++) {
    await base.ev(`(async function(){
      var IMGS = window.__MONT_IMGS || (window.__MONT_IMGS = []);
      IMGS[${i}] = await createImageBitmap(await (await fetch(${JSON.stringify(urls[i])})).blob());
      return true;
    })()`);
  }
  const finalUrl = await base.ev(`(async function(){
    var IMGS = window.__MONT_IMGS;
    var fulls = ${JSON.stringify(titles)};
    var TW = 216, TH = 396, PAD = 12, LBL = 42, HDR = 48;
    var cols = ${colsArg || 5}, rowsN = Math.ceil(IMGS.length / cols);
    var sheet = document.createElement('canvas');
    sheet.width = PAD + cols * (TW + PAD);
    sheet.height = HDR + PAD + rowsN * (TH + LBL + PAD);
    var sc = sheet.getContext('2d');
    sc.fillStyle = '#0b1020'; sc.fillRect(0, 0, sheet.width, sheet.height);
    sc.fillStyle = '#e2e8f0'; sc.font = 'bold 17px system-ui'; sc.textAlign = 'left';
    sc.fillText(${JSON.stringify(title)}, PAD, 25);
    sc.fillStyle = '#94a3b8'; sc.font = '12px system-ui';
    sc.fillText(${JSON.stringify(subtitle)}, PAD, 42);
    for (var i = 0; i < IMGS.length; i++) {
      var cx = PAD + (i % cols) * (TW + PAD);
      var cy = HDR + PAD + Math.floor(i / cols) * (TH + LBL + PAD);
      sc.drawImage(IMGS[i], cx, cy, TW, TH);
      sc.strokeStyle = 'rgba(255,255,255,0.20)'; sc.strokeRect(cx, cy, TW, TH);
      sc.fillStyle = '#e2e8f0'; sc.font = '13px system-ui'; sc.textAlign = 'left';
      sc.fillText(fulls[i].full, cx, cy + TH + 17);
      sc.fillStyle = '#94a3b8'; sc.font = '11px system-ui';
      sc.fillText(fulls[i].sub, cx, cy + TH + 33);
    }
    return sheet.toDataURL('image/png');
  })()`);
  return finalUrl;
}

module.exports = { capture, montage, MODES, PAGE_URL };
