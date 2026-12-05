/**
 * 真实关卡计分链路验证（真机，完整通关一关）
 * 用法：node tools/qa/verify-level-scoring.cjs [关卡id，默认 jiangnan] [--no-overlay]
 *
 * 与 verify-all-actions-v5.cjs 的区别：
 *   v5 屏蔽了 MF.App._startLevel → 关卡永不启动，只测「识别层能不能认出 8 个动作」；
 *   本脚本**不屏蔽**，让关卡真实跑完（countdown → playing → 9 段自动推进 → 结算），
 *   验证的是**识别 → 计分 → 结算 → 存档**整条游戏链路。
 *
 * 核心验收口径 —— 分数必须「可对账」：
 *   动作分 = Σ(每次有效命中) [10 + min(combo-1, 5)*2]      （game.js:135-138）
 *   宝石分 = 5 × 宝石数                                     （game.js:251）
 *   实际分 = 动作分 + 宝石分  → 两者必须完全相等，差额为 0
 *
 * 前置：手机已解锁、已站到摄像头前 1.5~2m 全身入镜、adb forward 已建立
 *      （adb forward --remove-all && adb forward tcp:19222 localabstract:chrome_devtools_remote）
 */
const fs = require('fs');
const path = require('path');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 15000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);

// 布桩：包住 game 的三个关键面 —— score 赋值、feedAction、onHit
// ⚠️ 只读包装、不改行为；包装后仍转发原调用。
const INSTRUMENT = `(function(){
  var g = MF.App.game;
  if (window.__lv) return 'ALREADY';
  window.__lv = { scoreLog: [], feedLog: [], hitLog: [], segLog: [], armed: true };

  // ① score setter 拦截：记录每一次分数变化（用于区分动作分 / 宝石分）
  var _score = g.score;
  Object.defineProperty(g, 'score', {
    configurable: true,
    get: function(){ return _score; },
    set: function(v){
      var d = v - _score;
      _score = v;
      window.__lv.scoreLog.push({ t: Math.round(performance.now()), d: d,
        combo: g.combo, seg: g.segmentIndex, state: g.getState && g.getState() });
    }
  });

  // ② feedAction 包装：记录每个动作事件的段上下文与分数增量
  var origFeed = g.feedAction.bind(g);
  g.feedAction = function(a, c, d){
    var seg = g.getCurrentSegment ? g.getCurrentSegment() : null;
    var before = { score: g.score, combo: g.combo };
    origFeed(a, c, d);
    window.__lv.feedLog.push({ t: Math.round(performance.now()), a: a,
      seg: seg ? seg.index : -1, segAction: seg ? seg.action : null,
      state: g.getState ? g.getState() : null,
      dScore: g.score - before.score,
      comboBefore: before.combo, comboAfter: g.combo });
  };

  // ③ onHit 包装：记录命中回调（飘字 + 语音的实际触发次数）
  var oh = g.onHit;
  g.onHit = function(combo, score){
    window.__lv.hitLog.push({ t: Math.round(performance.now()), combo: combo, score: score });
    if (oh) return oh.apply(this, arguments);
  };
  return 'OK';
})()`;

// 每秒采样一次关卡状态
const SAMPLE = `(function(){
  var g = MF.App.game, d = MF.App.pose && MF.App.pose.detector;
  var seg = g.getCurrentSegment ? g.getCurrentSegment() : null;
  var lv = window.__lv || { segLog: [] };
  // 记录段推进时刻
  var cur = lv.curSeg;
  if (cur === undefined) { cur = -1; lv.curSeg = -1; }
  if (seg && seg.index !== cur) {
    lv.curSeg = seg.index;
    lv.segLog.push({ seg: seg.index, t: Math.round(performance.now()),
      action: seg.action, dur: seg.duration });
  }
  return JSON.stringify({
    state: g.getState ? g.getState() : null,
    currentScreen: MF.App.currentScreen,
    seg: seg ? seg.index : -1, segTotal: seg ? seg.total : null,
    segAction: seg ? seg.action : null,
    segElapsed: seg ? +seg.duration - +g.segmentElapsed.toFixed(2) : null,
    combo: g.combo, score: g.score,
    target: d ? d.targetAction : null,
    hitsOk: g.hits ? g.hits.filter(function(h){return h.ok;}).length : 0,
    hitsBad: g.hits ? g.hits.filter(function(h){return !h.ok;}).length : 0,
    running: !!(MF.App.pose && MF.App.pose.running),
    lm: MF.App.pose && MF.App.pose.lastLandmarks ? MF.App.pose.lastLandmarks.length : 0,
    segLogLen: lv.segLog.length
  });
})()`;

(async () => {
  const args = process.argv.slice(2);
  const levelId = args.find(a => !a.startsWith('--')) || 'jiangnan';
  const useOverlay = !args.includes('--no-overlay');
  const base = 'http://127.0.0.1:19222';
  const tabs = (await (await fetch(base + '/json')).json()).filter(x => x.type === 'page' && x.url.includes('8443'));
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
    if (r.result && r.result.exceptionDetails) return 'ERR:' + (r.result.exceptionDetails.text || '?');
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  try { await send('Network.setCacheDisabled', { cacheDisabled: true }); } catch (e) {}
  try { await send('Network.clearBrowserCache'); } catch (e) {}
  try { await send('Browser.grantPermissions', { permissions: [{ name: 'camera' }], origin: 'https://192.168.101.10:8443' }); } catch (e) {}

  // ① 重载到干净状态
  await send('Page.navigate', { url: 'https://192.168.101.10:8443/?v=level' + Date.now() });
  console.log('NAV ok，等待页面就绪…');
  let ready = false;
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    const r = await ev(`(function(){return (window.MF&&MF.App&&MF.App.game)?'OK':'NO';})()`);
    if (r === 'OK') { ready = true; break; }
  }
  if (!ready) { console.log('ABORT: 页面未就绪'); ws.close(); process.exit(2); }

  // ② 布桩（必须在关卡启动前装好，否则漏事件）
  console.log('INSTRUMENT=' + await ev(INSTRUMENT));

  // ③ 进关卡 → 校准页 → 真实启动关卡（**不屏蔽 _startLevel**）
  console.log('LEVEL=' + levelId);
  await ev(`window.MF.App.showGame('${levelId}')`);
  await sleep(900);
  await ev(`(function(){var b=document.getElementById('mc-start-btn');if(b)b.click();return true;})()`);

  // ④ 等校准成功 → 关卡自动启动（countdown 3s → playing）
  console.log('等待骨架校准（请保持全身入镜、静止站立）…');
  let st = null, calibOk = false;
  for (let i = 0; i < 60; i++) {
    st = await ev(`(function(){var p=MF.App.pose||{},d=p.detector||{};
      return JSON.stringify({running:p.running,lm:(p.lastLandmarks||[]).length,
        th:d.baseline?+d.baseline.torsoHeight.toFixed(4):null,
        state:(MF.App.game||{}).state});})()`);
    if (st && /"th":[0-9.]/.test(st)) { calibOk = true; break; }
    if (i % 6 === 0) console.log('  ' + st);
    await sleep(1000);
  }
  console.log('CALIB=' + st);
  if (!calibOk) { console.log('ABORT: 基线未校准（请确认人站在摄像头前 1.5~2m 全身入镜）'); ws.close(); process.exit(2); }

  // ⑤ 测试辅助浮层（仅提示当前目标动作；不改动游戏逻辑）
  if (useOverlay) {
    await ev(`(function(){
      var o=document.getElementById('lv-overlay'); if(o)o.remove();
      var b=document.createElement('div'); b.id='lv-overlay';
      b.style.cssText='position:fixed;left:0;right:0;bottom:0;z-index:99999;background:rgba(0,0,0,.86);color:#fff;font-family:monospace;padding:12px 16px;pointer-events:none;border-top:3px solid #7CFC00;';
      b.innerHTML='<div id="lv-a" style="font-size:30px;font-weight:bold;color:#7CFC00;"></div>'+
                  '<div id="lv-b" style="font-size:17px;color:#FFD700;margin-top:4px;"></div>';
      (document.body||document.documentElement).appendChild(b);
      window.__lvTick=setInterval(function(){
        var g=MF.App.game, s=g.getCurrentSegment?g.getCurrentSegment():null;
        var a=document.getElementById('lv-a'), bb=document.getElementById('lv-b');
        if(!a)return;
        if(s){ a.textContent='请做：'+(MF.Actions.label(s.action)||s.action);
               bb.textContent='第 '+(s.index+1)+'/'+s.total+' 段 · 剩'+Math.max(0,Math.ceil(s.duration-g.segmentElapsed))+'秒 · 分数 '+g.score+' · 连击 '+g.combo; }
        else { a.textContent = g.getState()==='result' ? '✅ 闯关完成！' : '准备…';
               bb.textContent = '分数 '+g.score+' · 连击 '+g.combo; }
      },250);
      return true;})()`);
  }

  // ⑥ 跟跑到关卡结束
  console.log('\n关卡运行中，请按提示依次完成每个动作段…\n');
  console.log('  state   | 段/总 | 目标动作     | 剩秒 | 连击 | 分数 | 命中/错 | target');
  const samples = [];
  const t0 = Date.now();
  let last = '';
  while ((Date.now() - t0) / 1000 < 200) {
    const s = await ev(SAMPLE);
    if (s && s.indexOf('ERR:') !== 0) {
      let o; try { o = JSON.parse(s); } catch (e) { o = null; }
      if (o) {
        samples.push(o);
        const line = `  ${String(o.state).padEnd(8)} | ${String(o.seg).padStart(2)}/${o.segTotal || '-'} | ${String(o.segAction || '-').padEnd(13)} | ${String(o.segElapsed == null ? '-' : o.segElapsed).padStart(4)} | ${String(o.combo).padStart(4)} | ${String(o.score).padStart(4)} | ${String(o.hitsOk).padStart(2)}/${String(o.hitsBad).padStart(2)} | ${o.target || '-'}`;
        if (line !== last) { console.log(line); last = line; }
        if (o.state === 'result' || o.currentScreen === 'result') break;
      }
    }
    await sleep(700);
  }

  // ⑦ 收尾：拉取全部记录
  const dump = JSON.parse(await ev(`(function(){
    var g=MF.App.game, lv=window.__lv||{};
    var res=document.getElementById('screen-result');
    var scoreEl=document.getElementById('result-score');
    var starsEl=document.getElementById('result-stars');
    var statsEl=document.getElementById('result-stats');
    return JSON.stringify({
      scoreLog: lv.scoreLog||[], feedLog: lv.feedLog||[], hitLog: lv.hitLog||[], segLog: lv.segLog||[],
      finalScore: g.score, finalCombo: g.combo,
      hits: g.hits||[],
      state: g.getState?g.getState():null,
      resultVisible: res ? res.classList.contains('active') : null,
      domScore: scoreEl?scoreEl.textContent:null,
      domStars: starsEl?starsEl.textContent:null,
      domStats: statsEl?statsEl.innerText:null,
      domTitle: (document.getElementById('result-title')||{}).textContent||null,
      best: MF.Storage.levelBest('${levelId}'),
      daily: (function(){ try { return MF.Storage.getDaily().filter(function(x){return x.levelId==='${levelId}';}); } catch(e){ return null; } })(),
      poseRunning: !!(MF.App.pose && MF.App.pose.running),
      levelId: '${levelId}',
      levelSeq: (MF.App.game.level && MF.App.game.level.sequence)||null,
    });
  })()`) || '{}');

  await ev(`(function(){if(window.__lvTick)clearInterval(window.__lvTick);var o=document.getElementById('lv-overlay');if(o)o.remove();return true;})()`);

  // ================= 对账与判定 =================
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: String(detail) });

  // ⚠️ 对账口径：只有 **真正加了分** 的 feedAction 事件才算「命中」。
  //   feedAction 每帧都会被 onAction 调用（动作稳定 300ms 后持续触发），
  //   绝大多数调用被 game 内部的同段去重挡掉（dScore === 0）。
  //   把它们算成命中会把动作分放大几十倍（2026-12-05 首轮实测：436 次「命中」 vs 实际 10 次加分）。
  const okHits = dump.feedLog.filter(f => f.dScore > 0);            // 真正加分的命中
  const dedupHits = dump.feedLog.filter(f => f.segAction && f.a === f.segAction && f.dScore === 0);
  const badHits = dump.feedLog.filter(f => f.segAction && f.a !== f.segAction);
  const formulaMismatch = okHits.filter(f => f.dScore !== 10 + Math.min(f.comboAfter - 1, 5) * 2);
  const actionScore = okHits.reduce((s, f) => s + f.dScore, 0);
  const actionScoreByFormula = okHits.reduce((s, f) => s + 10 + Math.min(f.comboAfter - 1, 5) * 2, 0);
  const gemEvents = dump.scoreLog.filter(e => e.d === 5);
  const gemScore = gemEvents.length * 5;
  const resetEvents = dump.scoreLog.filter(e => e.d < 0);
  const otherEvents = dump.scoreLog.filter(e => e.d !== 0 && e.d !== 5 && e.d < 0);
  const unexplained = dump.finalScore - (actionScore + gemScore);

  console.log('\n================= 对账明细 =================');
  console.log(`feedAction 调用总数: ${dump.feedLog.length}（其中被同段去重挡掉 ${dedupHits.length}）`);
  console.log(`真正加分的命中次数: ${okHits.length}`);
  console.log(`无效动作（动作!=段目标）: ${badHits.length} 次，增量合计 ${badHits.reduce((s, f) => s + f.dScore, 0)}`);
  console.log(`onHit 回调触发: ${dump.hitLog.length} 次`);
  console.log(`动作分（实际累加） = ${actionScore}`);
  console.log(`动作分（按公式推算）= ${actionScoreByFormula}`);
  console.log(`宝石分 = 5 × ${gemEvents.length} = ${gemScore}`);
  console.log(`实际最终分 = ${dump.finalScore}`);
  console.log(`差额（应为 0）= ${unexplained}`);
  console.log(`分数重置事件（start/reset，噪声）= ${resetEvents.length} 次`);
  if (otherEvents.length) console.log(`其它分数变动 = ${JSON.stringify(otherEvents)}`);

  // C1 动作命中 → 加分
  add('C1 动作命中转化为加分', okHits.length > 0 && actionScore > 0, `加分 ${okHits.length} 次 → 动作分 ${actionScore}`);
  // C2 分数完全对账
  add('C2 分数完全对账（动作分+宝石分==实际分）', unexplained === 0, `差额 ${unexplained}`);
  add('C2b 每次加分值符合 10+min(combo-1,5)*2', formulaMismatch.length === 0,
    formulaMismatch.length ? `不符 ${formulaMismatch.length} 次: ${JSON.stringify(formulaMismatch.slice(0, 3))}` : `${okHits.length} 次全部符合`);
  // C3 错动作不加分
  add('C3 错动作不加分', badHits.every(f => f.dScore === 0), `错动作 ${badHits.length} 次，增量合计 ${badHits.reduce((s, f) => s + f.dScore, 0)}`);
  // C4 同段防抖：每段内有效命中 ≤ 1
  const perSeg = {};
  okHits.forEach(f => { perSeg[f.seg] = (perSeg[f.seg] || 0) + 1; });
  const overSeg = Object.keys(perSeg).filter(k => perSeg[k] > 1);
  add('C4 同段最多计 1 次分', overSeg.length === 0, `各段加分次数 ${JSON.stringify(perSeg)}${overSeg.length ? ' 超限段: ' + overSeg.join(',') : ''}`);
  // C5 换段后可再计分（多段各自有命中）
  const hitSegs = Object.keys(perSeg).length;
  add('C5 换段后可再次计分', hitSegs >= 2, `有命中的段数 ${hitSegs}`);
  // C6 combo 累加
  const maxCombo = Math.max(0, ...dump.hitLog.map(h => h.combo || 0));
  add('C6 combo 连击累加', maxCombo >= 2, `最高 combo ${maxCombo}`);
  // C7 onHit 回调次数 == 有效命中数
  add('C7 onHit 回调与加分次数一致', dump.hitLog.length === okHits.length, `onHit ${dump.hitLog.length} vs 加分 ${okHits.length}`);
  // C8 段推进准时
  const segLog = dump.segLog || [];
  const durErrs = [];
  for (let i = 0; i < segLog.length; i++) {
    const next = segLog[i + 1];
    const end = next ? next.t : dump.segLog[segLog.length - 1].t;
    const actual = (end - segLog[i].t) / 1000;
    if (next && Math.abs(actual - segLog[i].dur) > 1.5) durErrs.push(`seg${segLog[i].seg}: 实测${actual.toFixed(1)}s vs 配置${segLog[i].dur}s`);
  }
  add('C8 段推进准时（误差 ≤1.5s）', durErrs.length === 0, durErrs.length ? durErrs.join('; ') : `${segLog.length} 段全部准时`);
  // C9 目标动作限定与段一致
  const tgtBad = samples.filter(s => s.state === 'playing' && s.segAction && s.target && s.target !== s.segAction);
  add('C9 目标动作限定与段一致', tgtBad.length === 0, `不一致采样 ${tgtBad.length} 次`);
  // C10 结算页分数一致
  add('C10 结算页分数与实际分一致', String(dump.domScore) === String(dump.finalScore), `DOM=${dump.domScore} vs 实际=${dump.finalScore}`);
  // C11 星级正确
  const totalSegs = dump.levelSeq ? dump.levelSeq.length : 0;
  const hitSegSet = new Set(okHits.map(f => f.seg));
  const rate = totalSegs ? Math.min(1, hitSegSet.size / totalSegs) : 0;
  const expStars = rate >= 0.9 ? 3 : rate >= 0.7 ? 2 : rate >= 0.5 ? 1 : 0;
  const domStarCount = (dump.domStars || '').split('★').length - 1;
  add('C11 星级与命中率一致', domStarCount === expStars, `DOM=${dump.domStars}(${domStarCount}星) vs 期望 ${expStars}星（命中段 ${hitSegSet.size}/${totalSegs} = ${(rate * 100).toFixed(0)}%）`);
  const statRate = (dump.domStats || '').match(/完成率\s*(\d+)%/);
  add('C11b 结算页完成率 ≤100%', !statRate || Number(statRate[1]) <= 100, `结算页「${(dump.domStats || '').replace(/\s+/g, ' ').trim()}」`);
  // C12 存档写入
  add('C12 最高分存档已写入', !!(dump.best && Number(dump.best.score) === Number(dump.finalScore)), `levelBest=${JSON.stringify(dump.best)}`);
  // C13 通关后摄像头已停
  add('C13 通关后摄像头已停止', dump.poseRunning === false, `pose.running=${dump.poseRunning}`);
  // C14 结算页可见
  add('C14 结算页已展示', dump.resultVisible === true, `state=${dump.state} currentScreen=${dump.currentScreen} resultVisible=${dump.resultVisible}`);
  add('C15 结算后 game.state 保持 result', dump.state === 'result', `state=${dump.state}（修复前被 game.stop() 覆盖成 idle）`);
  // C15 每日打卡记录已写入
  const dailyHit = Array.isArray(dump.daily) ? dump.daily[dump.daily.length - 1] : null;
  add('C15 每日打卡记录已写入', !!(dailyHit && Number(dailyHit.score) === Number(dump.finalScore)), `daily=${JSON.stringify(dump.daily)}`);

  console.log('\n================= 验收结果 =================');
  let bad = 0;
  for (const c of checks) { console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}  → ${c.detail}`); if (!c.ok) bad++; }
  console.log(`\nSUMMARY pass=${checks.length - bad} fail=${bad}`);

  const outFile = path.join(__dirname, 'verify-level-scoring.json');
  fs.writeFileSync(outFile, JSON.stringify({
    ts: new Date().toISOString(), levelId,
    checks, dump, summary: { pass: checks.length - bad, fail: bad },
  }, null, 2));
  console.log('RESULT_FILE=' + outFile);

  ws.close(); process.exit(bad ? 1 : 0);
})().catch(e => { console.error('FATAL:', e.message); process.exit(1); });
