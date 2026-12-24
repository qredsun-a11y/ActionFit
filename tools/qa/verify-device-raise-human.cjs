/**
 * verify-device-raise-human.cjs —— 单臂上举「抬手即命中」L4 真人实测（需真人配合）
 * ---------------------------------------------------------------------------
 * 前置：运行 node tools/qa/start-device-debug.cjs（已升级版本戳 20261224k），
 *       等待真人 33 点骨架 + 3D 模型就绪 + 时间线冻结 + 底部调试条常驻。
 * 流程：站立基线 3s → 左臂纯上举 7s → 右臂纯上举 7s（语音 + 底部窄条实时提示），
 *       每帧记录真人手腕高度/深度、模型手腕与罗盘的归一距、产品 onReward 真实触发。
 * 输出：tools/qa/screen-captures/device-raise-human.json / .png
 * 用法：node tools/qa/verify-device-raise-human.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const WebSocket = require('ws');

const PORT = 19222;
const OUT_DIR = path.join(__dirname, 'screen-captures');
const OUT_JSON = path.join(OUT_DIR, 'device-raise-human.json');
const OUT_PNG = path.join(OUT_DIR, 'device-raise-human.png');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const listTargets = () => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port: PORT, path: '/json/list' }, res => {
    let d = ''; res.on('data', c => d += c);
    res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
  }).on('error', reject);
});

(async () => {
  const ts = await listTargets();
  const page = ts.find(t => t.type === 'page' && /8443/.test(t.url || ''));
  if (!page) throw new Error('找不到 8443 游戏页面');
  const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 32 * 1024 * 1024 });
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  let id = 0; const pend = new Map();
  ws.on('message', raw => {
    const m = JSON.parse(raw.toString());
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  const send = (method, params = {}) => new Promise((res, rej) => {
    const n = ++id;
    const t = setTimeout(() => { pend.delete(n); rej(new Error('CDP timeout: ' + method)); }, 30000);
    pend.set(n, m => { clearTimeout(t); if (m.error) rej(new Error(JSON.stringify(m.error))); else res(m.result); });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.exceptionDetails) throw new Error('EXC ' + JSON.stringify(r.exceptionDetails).slice(0, 600));
    return r.result ? r.result.value : undefined;
  };

  await send('Runtime.enable');
  await send('Page.enable');
  const pre = JSON.parse(await ev(`(function(){
    var a=MF.App,p=a.pose,g=MF.GLBAvatar,lm=p&&p.lastLandmarks;
    var sc=[].filter.call(document.scripts||[],function(s){return /reward-points\\.js/.test(s.src||'');})[0];
    return JSON.stringify({ver:sc?sc.src:'',lm:lm?lm.length:0,ready:!!(g&&g.isReady()),
      vis:!!(g&&g._visible),state:a.game&&a.game.state,
      casts:performance.getEntriesByType('resource').filter(function(x){return /avatar-glb\\.js/.test(x.name);}).map(function(x){return x.name;})});
  })()`));
  console.log('[pre]', JSON.stringify(pre));
  if (pre.lm !== 33 || !pre.ready || !pre.vis || !/20261224k/.test(pre.ver)) {
    throw new Error('前置状态未就绪（需真人 33 点 + 3D ready + 版本 20261224k），请先运行 start-device-debug.cjs');
  }

  const src = fs.readFileSync(path.join(__dirname, '../../js/reward-points.js'), 'utf8');
  const pts = {};
  for (const [id, side] of [['leftUpper', 'L'], ['rightUpper', 'R']]) {
    const m = src.match(new RegExp("\\{\\s*id:\\s*'" + id + "'[^}]+\\}"));
    if (!m) throw new Error('未解析点位 ' + id);
    const num = k => +(m[0].match(new RegExp(k + ':\\s*([+-]?[\\d.]+)'))[1]);
    pts[id] = { id, side, anchor: 'model', joint: side === 'L' ? 15 : 16,
      rx: num('rx'), ry: num('ry'), dx: num('dx'), dy: num('dy') };
  }

  // 停掉前置 HUD 定时器，重建实时提示条（底部窄条）+ 逐帧采样器
  await ev(`(function(){
    if(window.__v8HudTimer){clearInterval(window.__v8HudTimer);window.__v8HudTimer=null;}
    var rp=MF.RewardPoints, V=window.__RH={running:false,phase:'',t0:0,rec:[],hits:[],shot:false};
    if(window.__RH_ORIG_REWARD)rp.onReward=window.__RH_ORIG_REWARD;
    window.__RH_ORIG_REWARD=rp.onReward;
    rp.onReward=function(info){
      V.hits.push({t:+((performance.now()-V.t0)/1000).toFixed(2),phase:V.phase,point:info.point});
      if(window.__RH_ORIG_REWARD)window.__RH_ORIG_REWARD(info);
    };
    var oldBar=document.getElementById('v8-debug-bar'); if(oldBar)oldBar.remove();
    var box=document.getElementById('rh-debug-bar'); if(box)box.remove();
    box=document.createElement('div');box.id='rh-debug-bar';
    box.style.cssText='position:fixed;left:0;right:0;bottom:0;top:auto;z-index:99999;background:rgba(3,7,18,.9);color:#fff;font-family:monospace;padding:5px 10px;pointer-events:none;border-radius:0;line-height:1.4;';
    box.innerHTML='<div style="font-size:17px;font-weight:bold;color:#fbbf24;" id="rh-tip">准备中…</div>'+
      '<div style="font-size:12px;color:#e2e8f0;" id="rh-stat"></div>';
    (document.body||document.documentElement).appendChild(box);
    window.__RH_SET=function(phase,tip,voice,action,pt){
      V.phase=phase;V.t0=performance.now();V.rec=[];V.hits=[];V.running=true;
      var a=MF.App; if(a.game)a.game.state='idle';
      if(action)rp.beginPhase(action,60,0.133); else rp.reset();
      var rc=document.getElementById('reward-canvas');
      if(rc){rc.classList.add('active');rc.style.display='block';}
      var t=document.getElementById('rh-tip');if(t)t.textContent=tip;
      if(MF.Voice&&MF.Voice.speak){if(MF.Voice.cancel)MF.Voice.cancel();MF.Voice.speak(voice,{priority:'high',rate:1.0});}
      return true;
    };
    window.__RH_TAKE=function(){
      var o={rec:V.rec,hits:V.hits};V.rec=[];V.hits=[];
      return JSON.stringify(o);
    };
    window.__RH_STOP=function(){
      V.running=false;
      rp.onReward=window.__RH_ORIG_REWARD;
      var box=document.getElementById('rh-debug-bar');if(box)box.remove();
      if(MF.Voice&&MF.Voice.cancel)MF.Voice.cancel();
      return JSON.stringify({rec:V.rec,hits:V.hits});
    };
    if(window.__rhTimer)clearInterval(window.__rhTimer);
    window.__rhTimer=setInterval(function(){
      if(!V.running)return;
      var a=MF.App,p=a.pose,lm=p&&p.lastLandmarks;
      var rc=document.getElementById('reward-canvas'),stage=document.querySelector('.stage');
      if(!lm||lm.length!==33)return;
      var action=V.phase==='leftraise'?'leftraise':(V.phase==='rightraise'?'rightraise':null);
      if(action)rp.update(lm,action,0.05);
      if(rc&&stage&&stage.clientWidth>0){
        rc.classList.add('active');rc.style.display='block';
        rp.draw(rc,stage.clientWidth,stage.clientHeight);
      }
      var pt=${JSON.stringify(pts.leftUpper)};
      if(action)pt=V.phase==='leftraise'?${JSON.stringify(pts.leftUpper)}:${JSON.stringify(pts.rightUpper)};
      var own=pt.joint,sh=own===15?11:12;
      var w=lm[own],s=lm[sh];
      if(!w||!s)return;
      var dy=+(w.y-s.y).toFixed(4),dz=+(w.z-s.z).toFixed(4),dx=+(w.x-s.x).toFixed(4);
      var pos=rp._pointPos(pt,lm),jt=rp._midJoint(lm,pt.joint,pt),n=null;
      if(pos&&jt)n=+Math.hypot((jt.x-pos.x)/(pt.rx*(pos.s||1)),(jt.y-pos.y)/(pt.ry*(pos.s||1))).toFixed(3);
      var rh=MF.GLBAvatar.raisedHandScreen(pt.side);
      V.rec.push({t:+((performance.now()-V.t0)/1000).toFixed(2),phase:V.phase,dy,dz,dx,n,
        span:rh?+rh.span.toFixed(4):null,anchor:rh?[+rh.x.toFixed(4),+rh.y.toFixed(4)]:null});
      var st=document.getElementById('rh-stat');
      if(st)st.textContent='手臂高度 dy='+dy.toFixed(3)+'  前后 dz='+dz.toFixed(3)+
        '  距点='+(n==null?'--':n.toFixed(2))+'  累计奖励='+V.hits.length+
        '  '+(dy<=-0.15&&dz>=-0.25?(n!=null&&n<=1?'✓ 已命中':'抬手到位'):(dy<-0.03?'继续向上举':'站立待命'));
    },50);
    return true;
  })()`);

  const PHASES = [
    { id: 'still', ms: 3000, action: null,
      tip: '第 1/3 段：自然站立不动（3 秒）— 检测站立误触',
      voice: '自然站立，不要动，三秒' },
    { id: 'leftraise', ms: 7000, action: 'leftraise',
      tip: '第 2/3 段：屏幕左侧手臂【竖直举过头顶】，不是侧平举！不要向前划，保持 3 秒（7 秒）',
      voice: '屏幕左侧的手臂，竖直向上举过头顶，不是侧平举，不要向前划，保持三秒' },
    { id: 'rightraise', ms: 7000, action: 'rightraise',
      tip: '第 3/3 段：屏幕右侧手臂【竖直举过头顶】，不是侧平举！不要向前划，保持 3 秒（7 秒）',
      voice: '屏幕右侧的手臂，竖直向上举过头顶，不是侧平举，不要向前划，保持三秒' },
  ];

  const allRec = [], allHits = [];
  for (const ph of PHASES) {
    console.log('[phase]', ph.id, ph.tip);
    await ev(`window.__RH_SET(${JSON.stringify(ph.id)}, ${JSON.stringify(ph.tip)}, ${JSON.stringify(ph.voice)}, ${JSON.stringify(ph.action)}, ${JSON.stringify(ph.id === 'rightraise' ? pts.rightUpper : pts.leftUpper)})`);
    if (ph.id === 'leftraise') {
      await sleep(3500);
      try {
        const shot = (await send('Page.captureScreenshot', { format: 'png' })).data;
        fs.mkdirSync(OUT_DIR, { recursive: true });
        fs.writeFileSync(OUT_PNG, Buffer.from(shot, 'base64'));
        console.log('[ok] 抬手实拍已保存', OUT_PNG);
      } catch (e) { console.log('[..] 截图失败', e.message); }
      await sleep(ph.ms - 3500);
    } else {
      await sleep(ph.ms);
    }
    // ★ 每段结束立即取快照：下一段 __RH_SET 会清空 V.rec / V.hits
    const seg = JSON.parse(await ev('window.__RH_TAKE()'));
    allRec.push(...seg.rec);
    allHits.push(...seg.hits);
    console.log('[seg]', ph.id, 'frames=' + seg.rec.length, 'rewards=' + seg.hits.length);
  }

  const out = JSON.parse(await ev('window.__RH_STOP()'));
  const rec = allRec.concat(out.rec), hits = allHits.concat(out.hits);
  const stat = {};
  for (const ph of PHASES) {
    const rows = rec.filter(r => r.phase === ph.id);
    const pure = rows.filter(r => r.dy <= -0.15 && r.dz >= -0.25);
    const partial = rows.filter(r => r.dy < -0.03 && r.dy > -0.15 && r.dz >= -0.25);
    const sweep = rows.filter(r => r.dy <= -0.15 && r.dz < -0.25);
    const phHits = hits.filter(h => h.phase === ph.id);
    const minN = arr => arr.length && arr.every(r => r.n != null) ? +Math.min(...arr.map(r => r.n)).toFixed(3) : null;
    const maxN = arr => arr.length && arr.every(r => r.n != null) ? +Math.max(...arr.map(r => r.n)).toFixed(3) : null;
    stat[ph.id] = {
      frames: rows.length,
      dyMin: rows.length ? +Math.min(...rows.map(r => r.dy)).toFixed(3) : null,
      dzMin: rows.length ? +Math.min(...rows.map(r => r.dz)).toFixed(3) : null,
      pure: { n: pure.length, hitFrames: pure.filter(r => r.n != null && r.n <= 1).length, minN: minN(pure), maxN: maxN(pure) },
      partial: { n: partial.length, hitFrames: partial.filter(r => r.n != null && r.n <= 1).length },
      sweep: { n: sweep.length, hitFrames: sweep.filter(r => r.n != null && r.n <= 1).length },
      rewardEvents: phHits.length,
      firstRewardAt: phHits.length ? phHits[0].t : null,
    };
    console.log('[stat]', ph.id, JSON.stringify(stat[ph.id]));
  }
  const spans = rec.filter(r => r.span).map(r => r.span);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify({ at: new Date().toISOString(), stat, hits, spans, rec }, null, 2));
  console.log('[ok] 数据已保存', OUT_JSON);

  let pass = 0, fail = 0;
  const chk = (name, ok, detail) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`); };
  chk('真人 33 点骨架连续采样', rec.length > 100, 'frames=' + rec.length);
  chk('站立零误触', stat.still.rewardEvents === 0 && stat.still.pure.hitFrames === 0,
    `events=${stat.still.rewardEvents} frames=${stat.still.frames}`);
  for (const id of ['leftraise', 'rightraise']) {
    const s = stat[id];
    chk(`真人${id === 'leftraise' ? '左' : '右'}臂纯上举抬手即命中`,
      s.pure.n >= 5 && s.pure.hitFrames === s.pure.n && s.rewardEvents >= 1,
      `pure=${s.pure.hitFrames}/${s.pure.n} maxN=${s.pure.maxN} rewards=${s.rewardEvents} first=${s.firstRewardAt}s`);
  }
  console.log(`\n=== 真人实测：${pass} PASS / ${fail} FAIL ===`);
  ws.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL ' + (e && e.stack || e)); process.exit(1); });
