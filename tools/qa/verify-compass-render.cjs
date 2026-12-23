/**
 * verify-compass-render.cjs —— 新中式流光罗盘能量阵实拍验收（L3 headless，零真人）
 * ---------------------------------------------------------------------------
 * 口径：真实合成层截图差分（背景 + 3D 角色 + 产品 rp.draw 奖励点）
 *       - 对比度 = 罗盘墨迹（轮廓带，排除 0.28 柔光底盘）vs 背后真实像素
 *       -  exclusivity = 仅当前动作点位有墨迹，非当前动作点位区域为零墨迹
 *       - 脚点桥接 = 左右脚环之间中点是否被墨迹填满
 * 输出：
 *   tools/qa/screen-captures/compass-render.png
 *   tools/qa/screen-captures/compass-render.json
 * 用法：node tools/qa/verify-compass-render.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const cap = require('./level-bg-capture.cjs');
const boot = require('./cdp-boot.cjs');

const OUT_PNG = path.join(__dirname, 'screen-captures', 'compass-render.png');
const OUT_JSON = path.join(__dirname, 'screen-captures', 'compass-render.json');
const LEVELS = ['hainan', 'jiangnan', 'guilin'];
const CASES = [
  { action: 'walk', hot: false, tag: '脚下/待命中' },
  { action: 'bothraise', hot: false, tag: '空中/待命中' },
  { action: 'bothraise', hot: true, tag: '空中/命中充能' },
];

(async () => {
  const r = await cap.capture('product');
  const { ev, send } = r.base;
  const rect = r.rows[0].rect;

  // 从产品源码解析 GROUPS.required，QA 侧不维护副本
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'reward-points.js'), 'utf8');
  const groupsSrc = src.match(/const GROUPS = \{([\s\S]*?)\n  \};/)[1];
  const groupMap = {};
  const re = /(\w+):\s*\{[^}]*?required:\s*\[([^\]]*)\]/g;
  let m;
  while ((m = re.exec(groupsSrc))) {
    groupMap[m[1]] = (m[2].match(/'([^']+)'/g) || []).map(s => s.slice(1, -1));
  }

  await ev(`window.__QA_GROUPS = ${JSON.stringify(groupMap)}; (function(){
    var rc = document.getElementById('reward-canvas');
    rc.classList.add('active'); rc.style.display='';
    if (MF.Game) MF.Game.state = 'idle';
    window.__COMPASS = function(lvId, action, hot){
      var rp = MF.RewardPoints, lm = rp._lastLm;
      var lv = MF.Levels.get(lvId);
      if (MF.Game) MF.Game.level = lv;
      var W = rc.clientWidth || 540, H = rc.clientHeight || 1008;
      var gc = document.getElementById('game-canvas');
      gc.width = W; gc.height = H;
      MF.Scenes.drawScene(gc.getContext('2d'), W, H, lv,
        {scrollX:0, time:0, action:action, combo:0, inAir:false, progress:0, showRunway:false});
      rp.beginPhase(action, 20, 0.133);
      rp.update(lm, action, 0.016);
      rp._bursts.length = 0;
      if (hot) {
        (window.__QA_POINTS || []).forEach(function(p){
          if (p.group === rp._activeGroup && rp._state[p.id]) {
            rp._state[p.id].armed = false;
            rp._state[p.id].inside = true;
            rp._state[p.id].cooldownUntil = rp._now + 1;
          }
        });
      }
      rc.width = W; rc.height = H;
      // 统计罗盘实际绘制调用（直接证明「只画当前动作点位」）
      var calls = [], origDraw = rp._drawCompassArray;
      rp._drawCompassArray = function(c,x,y,rx,ry,tt,o){
        calls.push({x:+x.toFixed(1),y:+y.toFixed(1),rx:+rx.toFixed(1),ry:+ry.toFixed(1)});
        return origDraw.apply(this, arguments);
      };
      rp.draw(rc, W, H);
      rp._drawCompassArray = origDraw;
      window.__CALLS = calls;
      var placed = [], others = [];
      (window.__QA_POINTS || []).forEach(function(p){
        var pos = rp._pointPos(p, lm); if (!pos) return;
        var sc = pos.s || 1;
        var o = { id:p.id, group:p.group, x:pos.x*W, y:pos.y*H, rx:p.rx*W*sc, ry:p.ry*H*sc };
        var req = (window.__QA_GROUPS || {})[rp._activeGroup] || [];
        if (req.indexOf(p.id) >= 0) placed.push(o);
        else others.push(o);
      });
      window.__PLACED = placed;
      window.__OTHERS = others;
      window.__CANVAS = { W: W, H: H };
      return true;
    };
    // 基线 = 仅活动区域椭圆（rp.draw 在 _activeGroup=null 时只画活动区后直接 return）
    window.__CLR = function(){
      var rc = document.getElementById('reward-canvas');
      var rp = MF.RewardPoints;
      var prev = rp._activeGroup;
      rp._activeGroup = null;
      rp.draw(rc, rc.clientWidth, rc.clientHeight);
      rp._activeGroup = prev;
      return true;
    };
    window.__DIFF = async function(pngA, pngB, placed, others){
      async function load(png){
        var bmp = await createImageBitmap(await (await fetch('data:image/png;base64,'+png)).blob());
        var c = document.createElement('canvas'); c.width=bmp.width; c.height=bmp.height;
        c.getContext('2d').drawImage(bmp,0,0);
        var d = c.getContext('2d').getImageData(0,0,c.width,c.height);
        return { data:d.data, w:d.width, h:d.height };
      }
      var a = await load(pngA), b = await load(pngB);
      var A=a.data, B=b.data, W=a.w, H=a.h;
      function lum(r,g,bl){ var f=function(c){c/=255;return c<=0.03928?c/12.92:Math.pow((c+0.055)/1.055,2.4);};
        return 0.2126*f(r)+0.7152*f(g)+0.0722*f(bl); }
      function ratio(x,y){ var l1=lum(x[0],x[1],x[2]), l2=lum(y[0],y[1],y[2]);
        if(l1<l2){var t=l1;l1=l2;l2=t;} return (l1+0.05)/(l2+0.05); }
      function pct(arr,q){ if(!arr.length)return 0; var s=arr.slice().sort(function(x,y){return x-y;});
        return +s[Math.min(s.length-1,Math.floor(s.length*q))].toFixed(2); }
      function inkAt(xx,yy){
        if(xx<0||xx>=W||yy<0||yy>=H) return 0;
        var i=(yy*W+xx)*4;
        return Math.abs(A[i]-B[i])+Math.abs(A[i+1]-B[i+1])+Math.abs(A[i+2]-B[i+2]);
      }
      var out=[];
      placed.forEach(function(p){
        var pad=8, vals=[], band=[], ink=0;
        var x0=Math.max(0,Math.floor(p.x-p.rx-pad)), x1=Math.min(W-1,Math.ceil(p.x+p.rx+pad));
        var y0=Math.max(0,Math.floor(p.y-p.ry-pad)), y1=Math.min(H-1,Math.ceil(p.y+p.ry+pad));
        for(var yy=y0;yy<=y1;yy++) for(var xx=x0;xx<=x1;xx++){
          var i=(yy*W+xx)*4;
          var d=inkAt(xx,yy);
          if(d<28) continue;
          ink++; var c=ratio([A[i],A[i+1],A[i+2]],[B[i],B[i+1],B[i+2]]);
          vals.push(c);
          var nd=Math.sqrt(Math.pow((xx-p.x)/Math.max(p.rx,1),2)+Math.pow((yy-p.y)/Math.max(p.ry,1),2));
          if(Math.abs(nd-1)<=0.18 && d>=60) band.push(c);   // 罗盘外环/锚边/流光轨
        }
        out.push({ id:p.id, group:p.group,
          bgLum:+lum(B[(Math.round(p.y)*W+Math.round(p.x))*4],B[(Math.round(p.y)*W+Math.round(p.x))*4+1],B[(Math.round(p.y)*W+Math.round(p.x))*4+2]).toFixed(3),
          ink:ink, p90:pct(vals,0.9), max:pct(vals,0.999),
          bandP90:pct(band,0.9), bandMax:pct(band,0.999),
          bandBelow3:+(band.filter(function(v){return v<3;}).length/Math.max(band.length,1)*100).toFixed(1) });
      });
      // 非 active 点位是否残留墨迹（扣除 active 点包围盒扩张 12px，避免重叠误计）
      function inActive(xx,yy){
        for(var k=0;k<placed.length;k++){
          var q=placed[k];
          if(Math.abs(xx-q.x)<=q.rx+12 && Math.abs(yy-q.y)<=q.ry+12) return true;
        }
        return false;
      }
      var leak=0, leakIds=[];
      (others||[]).forEach(function(p){
        var n=0;
        for(var yy=Math.max(0,Math.floor(p.y-p.ry));yy<=Math.min(H-1,Math.ceil(p.y+p.ry));yy+=2)
          for(var xx=Math.max(0,Math.floor(p.x-p.rx));xx<=Math.min(W-1,Math.ceil(p.x+p.rx));xx+=2)
            if(!inActive(xx,yy) && inkAt(xx,yy)>=60) n++;
        if(n>0){ leak+=n; leakIds.push(p.id+':'+n); }
      });
      // 脚点桥接：两脚环中点 5px 半径内「实线墨迹」占比（阈值 60，排除 0.28 柔光微差）
      var bridge=null;
      var lf=placed.filter(function(p){return p.id==='leftFoot';})[0];
      var rf=placed.filter(function(p){return p.id==='rightFoot';})[0];
      if(lf&&rf){
        var mx=(lf.x+rf.x)/2, my=(lf.y+rf.y)/2, hit=0, tot=0;
        for(var yy=Math.floor(my-5);yy<=Math.ceil(my+5);yy++)
          for(var xx=Math.floor(mx-3);xx<=Math.ceil(mx+3);xx++){ tot++; if(inkAt(xx,yy)>=60) hit++; }
        bridge={ ratio:+(hit/tot).toFixed(3), gapPx:+(Math.hypot(rf.x-lf.x,rf.y-lf.y)-lf.rx-rf.rx).toFixed(1) };
      }
      return { points:out, leak:leak, leakIds:leakIds, bridge:bridge };
    };
    return true;
  })()`);

  const results = [];
  const shots = [];
  for (const lvId of LEVELS) {
    for (const c of CASES) {
      await ev(`(function(){ return window.__COMPASS(${JSON.stringify(lvId)}, ${JSON.stringify(c.action)}, ${!!c.hot}); })()`);
      await new Promise(z => setTimeout(z, 80));
      const sA = (await send('Page.captureScreenshot', { format: 'png', clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 } })).result.data;
      await ev('window.__CLR()');
      const sB = (await send('Page.captureScreenshot', { format: 'png', clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 } })).result.data;
      const d = JSON.parse(await ev(`(async function(){ return JSON.stringify(await window.__DIFF(${JSON.stringify(sA)}, ${JSON.stringify(sB)}, window.__PLACED, window.__OTHERS)); })()`));
      const calls = JSON.parse(await ev('JSON.stringify(window.__CALLS || [])'));
      results.push({ level: lvId, action: c.action, hot: c.hot, tag: c.tag, calls, ...d });
      shots.push({ png: sA, title: lvId + ' · ' + c.tag });
      console.log('[shot]', lvId, c.tag, 'drawn=', calls.length, 'required=', d.points.length,
        'match=', calls.length === d.points.length ? 'OK' : 'MISMATCH');
    }
  }

  const urls = shots.map(s => 'data:image/png;base64,' + s.png);
  const titles = shots.map(s => s.title);
  const montUrl = await ev(`(async function(){
    var URLS = ${JSON.stringify(urls)}, TITLES = ${JSON.stringify(titles)};
    var IMGS=[]; for(var i=0;i<URLS.length;i++) IMGS.push(await createImageBitmap(await (await fetch(URLS[i])).blob()));
    var TW=216, TH=403, PAD=10, LBL=34, HDR=54, COLS=3, ROWS=3;
    var c=document.createElement('canvas');
    c.width = PAD + COLS*(TW+PAD); c.height = HDR + ROWS*(TH+LBL+PAD);
    var g=c.getContext('2d');
    g.fillStyle='#0f172a'; g.fillRect(0,0,c.width,c.height);
    g.fillStyle='#f8fafc'; g.font='bold 20px system-ui'; g.textAlign='left';
    g.fillText('新中式流光罗盘能量阵 —— 产品 rp.draw 实拍（仅当前动作点位）', PAD, 34);
    for(var k=0;k<IMGS.length;k++){
      var col=k%COLS, row=Math.floor(k/COLS);
      var x=PAD+col*(TW+PAD), y=HDR+row*(TH+LBL+PAD);
      g.drawImage(IMGS[k], x, y, TW, TH);
      g.fillStyle='#fde68a'; g.font='bold 13px system-ui'; g.fillText(TITLES[k], x+4, y+TH+20);
    }
    return c.toDataURL('image/png');
  })()`);
  fs.writeFileSync(OUT_PNG, Buffer.from(montUrl.split(',')[1], 'base64'));
  fs.writeFileSync(OUT_JSON, JSON.stringify(results, null, 2), 'utf8');

  console.log('\n══ 罗盘轮廓带对比度（bandP90 / bandMax / 轮廓带<3:1%）══');
  results.forEach(r0 => {
    const active = r0.points.filter(x => x.bandP90 > 0);
    const p90 = active.length ? (active.reduce((a, x) => a + x.bandP90, 0) / active.length).toFixed(2) : 'n/a';
    const mx = active.length ? Math.max(...active.map(x => x.bandMax)).toFixed(2) : 'n/a';
    const b3 = active.length ? (active.reduce((a, x) => a + x.bandBelow3, 0) / active.length).toFixed(1) : 'n/a';
    console.log(r0.level.padEnd(10), r0.tag.padEnd(12), 'points=', String(active.length).padEnd(3),
      'p90=', String(p90).padStart(6), 'max=', String(mx).padStart(6), '<3%=', b3 + '%',
      'leak=', r0.leak);
  });
  console.log('[png]', OUT_PNG);
  boot.cleanup();
  process.exit(0);
})().catch(e => { console.error('FATAL', e); boot.cleanup(); process.exit(2); });
