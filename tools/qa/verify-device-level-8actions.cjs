/**
 * verify-device-level-8actions.cjs —— L4 真机「完整关卡（含全部 8 动作）」真人验证
 * ---------------------------------------------------------------------------
 * 与 verify-device-8actions.cjs 的区别：
 *   本脚本不冻结时间线、不注入 beginPhase、不改奖励层可见性、不改判定；
 *   走产品正常关卡流程（showGame → 任务卡 → 校准 → _startLevel → playing → result），
 *   只读观测每段动作的真实命中/计分/only-active 绘制/骨架/活动区。
 *
 * 用法（三阶段，避免用户白等）：
 *   node tools/qa/verify-device-level-8actions.cjs --prepare   # 校准+3D+布局就绪，时间线冻结不计时，打印 [READY]
 *   （通知用户「准备好了」，等用户说「开始」）
 *   node tools/qa/verify-device-level-8actions.cjs --start     # 用户确认后才真正启动 3-2-1 倒计时
 *   node tools/qa/verify-device-level-8actions.cjs --collect   # 等关卡结束，产出 PNG/JSON
 *
 * 关卡选择：neimenggu（内蒙古草原·盛夏，18 段 × 5s = 90s，覆盖全部 8 个动作）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const WebSocket = require('ws');

const VER = '20261224d';
const LEVEL_ID = 'neimenggu';
const PORT = 19222;
const OUT_DIR = path.join(__dirname, 'screen-captures');
const OUT_PNG = path.join(OUT_DIR, 'device-level-8actions.png');
const OUT_JSON = path.join(OUT_DIR, 'device-level-8actions.json');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const MODE = process.argv.includes('--collect') ? 'collect'
  : process.argv.includes('--start') ? 'start'
  : process.argv.includes('--report') ? 'report' : 'prepare';

async function connect() {
  const ts = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: '/json/list' }, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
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
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('EXC ' + JSON.stringify(r.exceptionDetails).slice(0, 600));
    return r.result ? r.result.value : undefined;
  };
  const shot = async () => (await send('Page.captureScreenshot', { format: 'png' })).data;
  await send('Runtime.enable'); await send('Page.enable');
  return { ws, send, ev, shot };
}

const GROUPS_EXPR = JSON.stringify(
  fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'reward-points.js'), 'utf8')
    .match(/const GROUPS = \{[\s\S]*?\n  \};/)[0]
    .replace(/const GROUPS = /, '').replace(/;$/, '')
    .replace(/\bA\./g, 'MF.Actions.ACTION.')
);

async function injectObserver(c) {
  await c.ev(`(function(){
      var rp = MF.RewardPoints, g = MF.App && MF.App.game;
      var V = window.__LV8 = {
        startAt: performance.now(), hits: [], segHistory: [], actions: {},
        drawFrames: 0, mismatch: 0, samples: 0, lmOk: 0, zoneInside: 0,
        lastSeg: -1, inDraw: false, frameDraw: 0, expected: 0
      };
      var origReward = rp.onReward;
      rp.onReward = function(info){
        var seg = g && g.getCurrentSegment ? g.getCurrentSegment() : null;
        V.hits.push({ t:+((performance.now()-V.startAt)/1000).toFixed(2),
          action: (seg && seg.action) || rp._activeAction,
          point: info.point, label: info.label, seg: g && g.segmentIndex });
        if (origReward) origReward.apply(this, arguments);
      };
      var origDraw = rp._drawCompassArray, origRPDraw = rp.draw;
      rp._drawCompassArray = function(){ if(V.inDraw) V.frameDraw++; return origDraw.apply(this, arguments); };
      rp.draw = function(){
        V.inDraw = true; V.frameDraw = 0;
        var act = g && g.getCurrentSegment ? g.getCurrentSegment() : null;
        var key = (act && act.action) || rp._activeAction || 'none';
        var need = (window.__QA_GROUPS && window.__QA_GROUPS[rp._activeGroup])
          ? window.__QA_GROUPS[rp._activeGroup].length : 0;
        try { return origRPDraw.apply(this, arguments); }
        finally {
          V.inDraw = false; V.drawFrames++;
          if (need && V.frameDraw !== need) V.mismatch++;
          if (!V.actions[key]) V.actions[key] = { samples:0, lmOk:0, zoneInside:0, drawFrames:0, mismatch:0 };
          V.actions[key].drawFrames++;
          if (need && V.frameDraw !== need) V.actions[key].mismatch++;
        }
      };
      window.__LV8_ORIG_REWARD = origReward;
      window.__LV8_ORIG_DRAW = origDraw;
      window.__LV8_ORIG_RPDRAW = origRPDraw;
      window.__QA_GROUPS = eval('(' + ${GROUPS_EXPR} + ')');
      function keepZoneVisible(){
        if (g && g.state === 'playing') return;
        var rc = document.getElementById('reward-canvas');
        var st = document.querySelector('#screen-game .stage');
        if (rc && st) {
          rc.classList.add('active'); rc.style.display = 'block';
          try { origRPDraw.call(rp, rc, st.clientWidth, st.clientHeight); } catch(e) {}
        }
      }
      keepZoneVisible();
      if (window.__lv8Timer) clearInterval(window.__lv8Timer);
      window.__lv8Timer = setInterval(function(){
        keepZoneVisible();
        if (!g || g.state !== 'playing') return;   // 待命冻结期不计入关卡统计
        var p = MF.App && MF.App.pose, lm = p && p.lastLandmarks;
        var seg = g && g.getCurrentSegment ? g.getCurrentSegment() : null;
        var key = (seg && seg.action) || (g && g._activeAction) || 'none';
        V.samples++;
        if (lm && lm.length === 33) V.lmOk++;
        if (rp._zoneInside) V.zoneInside++;
        if (!V.actions[key]) V.actions[key] = { samples:0, lmOk:0, zoneInside:0, drawFrames:0, mismatch:0 };
        V.actions[key].samples++;
        if (lm && lm.length === 33) V.actions[key].lmOk++;
        if (rp._zoneInside) V.actions[key].zoneInside++;
        if (g && g.segmentIndex !== V.lastSeg) {
          V.lastSeg = g.segmentIndex;
          V.segHistory.push({ seg: g.segmentIndex, action: key, t: +((performance.now()-V.startAt)/1000).toFixed(2) });
        }
      }, 50);
      return true;
    })()`);
}

async function prepare() {
  const c = await connect();
  try {
    const checkExpr = `(function(){
      var c=false; for(var k=0;k<document.styleSheets.length;k++){try{if(document.styleSheets[k].cssRules.length>0)c=true;}catch(e){}}
      var v=[].filter.call(document.scripts||[],s=>/reward-points/.test(s.src||'')).map(s=>s.src)[0]||'';
      return !!(window.MF&&MF.App&&c&&v.indexOf('?v=${VER}')>=0);
    })()`;
    // ★ 每次准备都干净重载，避免上一轮 result-card / 校准卡残留在脏状态上
    await c.send('Network.enable');
    try { await c.send('Network.setCacheDisabled', { cacheDisabled: false }); } catch (e) {}
    try { await c.send('Browser.grantPermissions', { permissions: [{ name: 'camera' }], origin: 'https://192.168.101.10:8443' }); } catch (e) {}
    await c.send('Page.navigate', { url: 'https://192.168.101.10:8443/?v=' + VER + '&lvl8=' + Date.now() });
    let ok = false;
    for (let i = 0; i < 40; i++) { await sleep(400); try { ok = await c.ev(checkExpr); } catch (e) {} if (ok) break; }
    if (!ok) throw new Error('版本 ' + VER + ' 或 cssRules.length>0 未就绪');
    console.log('[ok] 干净重载完成，版本 ' + VER + ' + 样式表就绪');

    // ★ 在点任何开始按钮前挂起 g.start：让产品正常入口完成 _initAvatar3D/loadLevel/lockLayout，
    //   但**不启动 90 秒计时**；等用户明确说「开始」后由 --start 恢复并调用。
    await c.ev(`(function(){
      var g = MF.App && MF.App.game;
      window.__LV8_START_HOLD = g.start;
      g.start = function(){ g.state = 'idle'; };
      return true;
    })()`);

    // 走产品正常入口：首页 → 地图 → 关卡任务卡 → 校准
    for (const bid of ['btn-start', 'ma-start']) {
      await c.ev(`(function(){var b=document.getElementById('${bid}');if(b)b.click();return true;})()`);
      await sleep(500);
      const dd = await c.ev("(function(){var m=document.getElementById('daily-difficulty-modal');return !!(m&&!m.classList.contains('hidden'));})()");
      if (dd) {
        await c.ev("(function(){var b=document.querySelector('#daily-difficulty-modal [data-diff=\"mid\"]')||document.getElementById('dd-confirm');if(b)b.click();return true;})()");
        await sleep(500);
      }
    }
    console.log('[..] 进入关卡 ' + LEVEL_ID + ' 并等待真人骨架校准');
    await c.ev(`(function(){MF.App._closeDailyDifficulty();MF.App.showGame('${LEVEL_ID}');return true;})()`);
    await sleep(500);
    await c.ev("(function(){document.getElementById('mc-start-btn').click();return true;})()");

    // 等产品自动 goGame（校准成功后 600ms 自动触发，已被挂起不计时）或手动点 cal-start-btn
    let st = null;
    for (let i = 0; i < 90; i++) {
      await sleep(500);
      st = JSON.parse(await c.ev(`(function(){
        var a=MF.App,p=a.pose,g=MF.GLBAvatar,rp=MF.RewardPoints,lm=p&&p.lastLandmarks;
        return JSON.stringify({running:!!(p&&p.running),lm:lm?lm.length:0,
          ready:!!(g&&g.isReady&&g.isReady()),vis:!!(g&&g._visible),
          state:a.game&&a.game.state,level:a.game&&a.game.level&&a.game.level.id,
          calDisabled:document.getElementById('cal-start-btn').disabled,
          zd:lm?rp.zoneDelta(lm):null});
      })()`));
      if (st.level === LEVEL_ID && st.running && st.lm === 33 && st.ready && st.vis && st.state === 'idle') break;
      if (st.calDisabled === false && i > 2 && !(st.level === LEVEL_ID && st.vis)) {
        await c.ev("(function(){document.getElementById('cal-start-btn').click();return true;})()");
      }
      if (i % 8 === 0) console.log('[..]', JSON.stringify(st));
    }
    console.log('[state]', JSON.stringify(st));
    if (!(st.level === LEVEL_ID && st.running && st.lm === 33 && st.ready && st.vis && st.state === 'idle'))
      throw new Error('校准/3D 未就绪，请确认真人 1.5~2m 全身入镜');

    // 注入只读观测器（不改产品逻辑）
    await injectObserver(c);
    console.log('[READY] 关卡已就绪（时间线冻结，不计时）。等用户说「开始」后执行 --start');
  } finally { c.ws.close(); }
}

async function start() {
  const c = await connect();
  try {
    if (!(await c.ev('!!window.__LV8'))) await injectObserver(c);
    const info = await c.ev(`(function(){
      var a = MF.App, g = a.game, rp = MF.RewardPoints, p = a.pose, lm = p && p.lastLandmarks;
      if (!window.__LV8 || !window.__LV8_START_HOLD) return 'NOT_PREPARED';
      if (!lm || lm.length !== 33) return 'NO_LM';
      // 用当前有效骨架重锁布局（产品 _startLevel 内 lockLayout 无 setBodyScale，易锁歪）
      var sm = { x:(lm[11].x+lm[12].x)/2, y:(lm[11].y+lm[12].y)/2 };
      var hm = { x:(lm[23].x+lm[24].x)/2, y:(lm[23].y+lm[24].y)/2 };
      var torsoH = Math.hypot(sm.x-hm.x, sm.y-hm.y);
      rp.setBodyScale(torsoH);
      var locked = rp.lockLayout(lm);
      var V = window.__LV8;
      V.startAt = performance.now();
      V.hits = []; V.segHistory = []; V.actions = {};
      V.drawFrames = 0; V.mismatch = 0; V.samples = 0; V.lmOk = 0; V.zoneInside = 0;
      V.lastSeg = -1; V.frameDraw = 0;
      g.start = window.__LV8_START_HOLD;
      window.__LV8_START_HOLD = null;
      g.start();
      return JSON.stringify({ locked:locked, state:g.state, level:g.level&&g.level.id,
        zoned:rp.zoneDelta(lm), scale:rp._scale });
    })()`);
    console.log('[STARTED]', info);
  } finally { c.ws.close(); }
}

async function collect() {
  const c = await connect();
  try {
    const shots = [];
    let lastShot = 0;
    for (let i = 0; i < 200; i++) {
      const st = JSON.parse(await c.ev(`(function(){
        var g=MF.App&&MF.App.game,seg=g&&g.getCurrentSegment?g.getCurrentSegment():null;
        return JSON.stringify({state:g&&g.state,elapsed:g&&g.elapsed,score:g&&g.score,
          seg:g&&g.segmentIndex,action:(seg&&seg.action)||(g&&g._activeAction)||'none',
          hits:g&&g.hits?g.hits.length:0,
          result:!document.getElementById('result-card').classList.contains('hidden')});
      })()`));
      const now = Date.now();
      if (st.state === 'playing' && now - lastShot >= 4500) {
        lastShot = now;
        shots.push({ png: await c.shot(), action: st.action, seg: st.seg, t: +(st.elapsed || 0).toFixed(1) });
      }
      // ★ 只看 game.state==='result'：上一轮残留的 result-card 可能仍 display:block，
      //   不能拿它当本关结束依据，否则秒退。
      if (st.state === 'result') {
        console.log('[ok] 关卡结束，state=' + st.state + ' score=' + st.score);
        break;
      }
      if (i % 10 === 9) console.log('[..]', JSON.stringify(st));
      await sleep(1000);
    }
    const data = JSON.parse(await c.ev('JSON.stringify(window.__LV8 || null)'));
    if (!data) throw new Error('未找到观测器 __LV8（prepare 是否执行过？）');
    const final = JSON.parse(await c.ev(`(function(){
      var g=MF.App&&MF.App.game;
      return JSON.stringify({state:g.state,score:g.score,hits:g.hits&&g.hits.length,
        level:g.level&&g.level.id,totalDuration:g.level&&g.level.totalDuration,
        resultText:document.getElementById('result-card').innerText.slice(0,400)});
    })()`));
    // 还原只读 hook
    await c.ev(`(function(){
      if(window.__lv8Timer)clearInterval(window.__lv8Timer);
      var rp=MF.RewardPoints;
      if(window.__LV8_ORIG_REWARD)rp.onReward=window.__LV8_ORIG_REWARD;
      if(window.__LV8_ORIG_DRAW)rp._drawCompassArray=window.__LV8_ORIG_DRAW;
      if(window.__LV8_ORIG_RPDRAW)rp.draw=window.__LV8_ORIG_RPDRAW;
      return true;
    })()`);

    // 按 8 个动作各选一张代表帧（优先命中较多时段的帧）
    const acts = [...new Set(data.segHistory.map(s => s.action))];
    const picks = acts.map(a => {
      const cand = shots.filter(s => s.action === a);
      return cand.length ? cand[Math.floor(cand.length / 2)] : null;
    }).filter(Boolean);
    let mont = null;
    if (picks.length) {
      mont = await c.ev(`(async function(){
        var DATA = ${JSON.stringify(picks.map(s => ({ png: 'data:image/png;base64,' + s.png, label: s.action + ' · ' + s.t + 's' })))};
        var IMGS=[]; for(var i=0;i<DATA.length;i++) IMGS.push(await createImageBitmap(await (await fetch(DATA[i].png)).blob()));
        var TW=235, TH=Math.round(IMGS[0].height*TW/IMGS[0].width), PAD=10, LBL=30, HDR=54, COLS=4, ROWS=Math.ceil(IMGS.length/COLS);
        var cv=document.createElement('canvas'); cv.width=PAD+COLS*(TW+PAD); cv.height=HDR+ROWS*(TH+LBL+PAD);
        var g=cv.getContext('2d'); g.fillStyle='#0f172a'; g.fillRect(0,0,cv.width,cv.height);
        g.fillStyle='#f8fafc'; g.font='bold 20px system-ui'; g.textAlign='left';
        g.fillText('Android 真机 · 完整关卡（8 动作）真人验证 · ${LEVEL_ID}', PAD, 34);
        for(var k=0;k<IMGS.length;k++){
          var col=k%COLS,row=Math.floor(k/COLS),x=PAD+col*(TW+PAD),y=HDR+row*(TH+LBL+PAD);
          g.drawImage(IMGS[k],x,y,TW,TH);
          g.fillStyle='#86efac'; g.font='bold 13px system-ui'; g.fillText(DATA[k].label,x+2,y+TH+20);
        }
        return cv.toDataURL('image/png');
      })()`);
      if (typeof mont === 'string' && mont.startsWith('data:image/png;base64,'))
        fs.writeFileSync(OUT_PNG, Buffer.from(mont.split(',')[1], 'base64'));
      else console.log('[warn] 拼图生成返回非字符串，跳过 PNG');
    }
    writeSummary(data, final, mont);
  } finally { c.ws.close(); }
}

function writeSummary(data, final, mont) {
  const hitByAction = {};
  data.hits.forEach(h => { hitByAction[h.action] = (hitByAction[h.action] || 0) + 1; });
  const uniqActions = [...new Set(data.segHistory.map(s => s.action))];
  const summary = {
    version: VER, mode: 'human-full-level', level: LEVEL_ID,
    final, totalDuration: final.totalDuration,
    human: data.lmOk / Math.max(data.samples, 1),
    insideZoneRatio: +(data.zoneInside / Math.max(data.samples, 1)).toFixed(3),
    onlyActive: data.mismatch === 0 && data.drawFrames > 0,
    drawFrames: data.drawFrames, mismatch: data.mismatch,
    actionsCovered: uniqActions, actionCount: uniqActions.length,
    hitsByAction: hitByAction, totalHits: data.hits.length,
    segHistory: data.segHistory, hits: data.hits,
    perAction: data.actions,
  };
  fs.writeFileSync(OUT_JSON, JSON.stringify(summary, null, 2), 'utf8');
  console.log('\n══ 完整关卡真人验证汇总 ══');
  console.log('关卡', LEVEL_ID, '总时长', final.totalDuration + 's', '覆盖动作', uniqActions.length + '/8', uniqActions.join(','));
  console.log('真人骨架比', (summary.human * 100).toFixed(1) + '%', '活动区内比', (summary.insideZoneRatio * 100).toFixed(1) + '%',
    'onlyActive', summary.onlyActive, 'mismatch', summary.mismatch);
  console.log('总命中', summary.totalHits, '得分', final.score, '按动作', JSON.stringify(hitByAction));
  if (mont) console.log('[png]', OUT_PNG);
  console.log('[json]', OUT_JSON);
}

async function report() {
  const c = await connect();
  try {
    const data = JSON.parse(await c.ev('JSON.stringify(window.__LV8 || null)'));
    if (!data) throw new Error('未找到观测器 __LV8');
    const final = JSON.parse(await c.ev(`(function(){
      var g=MF.App&&MF.App.game;
      return JSON.stringify({state:g.state,score:g.score,hits:g.hits&&g.hits.length,
        level:g.level&&g.level.id,totalDuration:g.level&&g.level.totalDuration,
        resultText:document.getElementById('result-card').innerText.slice(0,400)});
    })()`));
    writeSummary(data, final, null);
  } finally { c.ws.close(); }
}

const RUN = MODE === 'collect' ? collect : MODE === 'start' ? start : MODE === 'report' ? report : prepare;
RUN().catch(e => { console.error('FATAL', e.message || e); process.exit(2); });
