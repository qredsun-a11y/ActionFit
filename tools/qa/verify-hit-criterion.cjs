/**
 * 观测台命中口径对比验证（onAction vs 得分变化）
 * 用法：node tools/qa/verify-hit-criterion.cjs
 *
 * 验证目标：证明「得分/连击变化」口径会把非动作事件（吃宝石）误报成动作命中，
 * 而 onAction 口径只报告真实的动作识别事件。
 *
 * 做法：在 headless 页面里直接驱动 Game：
 *   1) 起一个关卡，喂一个正确动作 → 观察两种口径是否都报命中
 *   2) 不做任何动作，只让宝石被吃到（score +=5）→ 观察两种口径的差异
 *   3) 喂一个错误动作（与目标不符）→ onAction 应报「识别到了但不是目标」
 *
 * 不依赖摄像头，直接构造 game 状态，速度快且结果确定。
 */
const CDP = process.env.CDP_BASE || 'http://[::1]:9222';
const wd = (t, ms = 8000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const tabs = await (await fetch(CDP + '/json')).json();
  const p = tabs.find(x => x.type === 'page' && (x.url.includes('8765') || x.url.includes('8443')));
  if (!p) { console.error('FATAL 无可用 page 标签'); process.exit(1); }

  const ws = new WebSocket(p.webSocketDebuggerUrl);
  await wd(new Promise(r => (ws.onopen = r)));
  let id = 0; const pend = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (m, pr = {}) => wd(new Promise(r => { const n = ++id; pend.set(n, r); ws.send(JSON.stringify({ id: n, method: m, params: pr })); }));
  const ev = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) throw new Error('EVAL: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.reload', { ignoreCache: true });
  await sleep(3000);

  const R = { pass: 0, fail: 0 };
  const chk = (name, ok, detail) => {
    ok ? R.pass++ : R.fail++;
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
  };

  // 装好 onAction 监听器（与 live-monitor.js 同款包装逻辑）
  const inj = await ev(`(function(){
    if(!window.MF||!MF.App) return 'NO_APP';
    var g = MF.App.game;
    window.__hits = [];
    var d = MF.App.pose && MF.App.pose.detector;
    if(!d) return 'NO_DETECTOR';
    var orig = d.onAction;
    d.onAction = function(action, conf, dur){
      var seg = (typeof g._currentSegment==='function') ? g._currentSegment() : null;
      window.__hits.push({a:action, match: seg ? (seg.action===action) : null, target: seg?seg.action:null});
      if(orig) return orig.apply(this, arguments);
    };
    return 'OK';
  })()`);
  chk('onAction 监听器注入', inj === 'OK', inj);

  // 起一个关卡并直接进入 PLAYING（不走摄像头）
  const setup = await ev(`(function(){
    var g = MF.App.game;
    var lv = MF.Levels.all[0];
    g.level = lv;
    g.reset && g.reset();
    g.state = 'playing';
    g.score = 0; g.combo = 0;
    g.hits.length = 0;
    return JSON.stringify({state:g.state, target:(g._currentSegment()||{}).action, seq:lv.sequence.map(function(s){return s.action;})});
  })()`);
  console.log('SETUP=' + setup);
  const target = (JSON.parse(setup || '{}').target) || 'walk';

  // ── 场景 1：正确动作命中 ─────────────────────────────────────────
  // ⚠️ 必须走 d.onAction（检测器层回调），不能直接调 g.feedAction。
  //    真实链路是：detector._applyDebounce → d.onAction → main.js 回调 → g.feedAction。
  //    直接调 feedAction 只跳过检测器，onAction 监听器自然不触发。
  const s1 = await ev(`(function(){
    var g=MF.App.game, h=window.__hits, d=MF.App.pose.detector;
    var before = {score:g.score, combo:g.combo, hits:h.length};
    var act = (g._currentSegment()||{}).action;
    d.onAction(act, 1, 400);           // 模拟检测器防抖后触发
    return JSON.stringify({before:before, after:{score:g.score, combo:g.combo, hits:h.length},
      lastHit:h.length?h[h.length-1]:null});
  })()`);
  const o1 = JSON.parse(s1 || '{}');
  const scoreChanged = o1.after && o1.before && (o1.after.score !== o1.before.score);
  const onActionFired = o1.after && o1.after.hits > o1.before.hits;
  chk('正确动作：得分口径报命中', scoreChanged === true, 'score ' + (o1.before && o1.before.score) + '→' + (o1.after && o1.after.score));
  chk('正确动作：onAction 口径报命中', onActionFired === true, 'hits ' + (o1.before && o1.before.hits) + '→' + (o1.after && o1.after.hits));

  // ── 场景 2：只吃宝石，不做任何动作 ───────────────────────────────
  const s2 = await ev(`(function(){
    var g=MF.App.game, h=window.__hits;
    var before = {score:g.score, combo:g.combo, hits:h.length};
    // 模拟吃到宝石：直接改 score（等价于 game.js:251 的 this.score += 5）
    g.score += 5;
    return JSON.stringify({before:before, after:{score:g.score, combo:g.combo, hits:h.length}});
  })()`);
  const o2 = JSON.parse(s2 || '{}');
  const scoreChanged2 = o2.after && o2.before && (o2.after.score !== o2.before.score);
  const onActionFired2 = o2.after && o2.after.hits > o2.before.hits;
  chk('吃宝石：得分口径误报为命中', scoreChanged2 === true,
    'score ' + (o2.before && o2.before.score) + '→' + (o2.after && o2.after.score) + '（得分变了，但不是动作）');
  chk('吃宝石：onAction 口径不误报', onActionFired2 === false,
    'hits ' + (o2.before && o2.before.hits) + '→' + (o2.after && o2.after.hits) + '（正确不报）');

  // ── 场景 3：做了错误动作（识别到了，但不是目标） ─────────────────
  const s3 = await ev(`(function(){
    var g=MF.App.game, h=window.__hits, d=MF.App.pose.detector;
    var before = {score:g.score, combo:g.combo, hits:h.length};
    var cur = (g._currentSegment()||{}).action;
    var wrong = ['walk','run','jump','squat','armstretch','leftrase','rightraise','bothraise']
      .filter(function(x){return x!==cur;})[0];
    d.onAction(wrong, 1, 400);          // 模拟检测器防抖后触发
    return JSON.stringify({before:before, after:{score:g.score, combo:g.combo, hits:h.length},
      lastHit:h.length?h[h.length-1]:null, wrong:wrong, target:cur});
  })()`);
  const o3 = JSON.parse(s3 || '{}');
  const onActionFired3 = o3.after && o3.after.hits > o3.before.hits;
  const matchFlag = o3.lastHit ? o3.lastHit.match : null;
  chk('错误动作：onAction 仍报告事件（识别层视角）', onActionFired3 === true,
    'hits ' + (o3.before && o3.before.hits) + '→' + (o3.after && o3.after.hits));
  chk('错误动作：被标记为 match=false（可区分对错）', matchFlag === false,
    '动作=' + (o3.lastHit && o3.lastHit.a) + ' 目标=' + (o3.lastHit && o3.lastHit.target) + ' match=' + matchFlag);
  chk('错误动作：得分不涨（游戏层本就没给分）',
    o3.after && o3.before && o3.after.score === o3.before.score,
    'score ' + (o3.before && o3.before.score) + '→' + (o3.after && o3.after.score));

  console.log('\nSUMMARY ' + JSON.stringify({ pass: R.pass, fail: R.fail }));
  ws.close();
  process.exit(R.fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
