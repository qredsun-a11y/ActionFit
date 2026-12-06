/**
 * capture-gait-fixture.cjs —— 真机步态序列采集（落地多帧 landmark fixture）
 * =============================================================================
 * 用法：
 *   node tools/qa/capture-gait-fixture.cjs [动作] [秒数]
 *   动作：walk（默认）| run | jump   秒数：默认 10
 *
 * 前置（同 verify-all-actions-v5）：
 *   · 手机已解锁、已站到摄像头前 1.5~2m **全身入镜**
 *   · adb forward --remove-all && adb forward tcp:19222 localabstract:chrome_devtools_remote
 *   · HTTPS 服务在跑：python tools/https-server.py 8443 .certs/cert.pem .certs/key.pem .
 *
 * 产出：
 *   tools/qa/fixtures/gait-<action>-<日期>.json
 *   {
 *     format: "compact-v1",           // 帧内用紧凑数组 [x,y,z,visibility] × 33
 *     frames: [{t, p}],               // t = 真机 performance.now() 毫秒（真实时间戳）
 *     gold: { action, flipHz, avgLiftNorm, frameHz, spanS, samples }
 *   }
 *   `gold` 是**真机当时实测的步态特征**（在线判定链里的值），
 *   离线重放必须复现它 —— 否则说明重放链与真机不等价，结论不可信。
 *
 * 采完立刻在同进程离线重放并比对，输出对照表。
 */
const fs = require('fs');
const path = require('path');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 15000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);

const ROOT = path.resolve(__dirname, '..', '..');
const FIXDIR = path.join(__dirname, 'fixtures');

const ACTION_PROMPTS = {
  walk: { label: '原地走（原地踏步，中等抬腿，节奏平稳）', voice: '请原地踏步走动，抬腿到中等高度，节奏平稳' },
  run:  { label: '原地跑（高抬腿，快节奏）', voice: '请原地跑步，抬腿要高，节奏要快' },
  jump: { label: '跳跃（原地跳起来）', voice: '请跳起来' },
};

(async () => {
  const action = (process.argv[2] || 'walk').toLowerCase();
  const seconds = parseInt(process.argv[3] || '10', 10);
  if (!ACTION_PROMPTS[action]) {
    console.error('不支持的动作：' + action + '（可选 walk/run/jump）');
    process.exit(2);
  }
  const prompt = ACTION_PROMPTS[action];

  const base = 'http://127.0.0.1:19222';
  let tabs;
  try { tabs = (await (await fetch(base + '/json')).json()).filter(x => x.type === 'page' && x.url.includes('8443')); }
  catch (e) { console.error('NO_TAB: 连不上真机 CDP（' + base + '）—— adb forward 掉了吗？'); process.exit(2); }
  if (!tabs.length) { console.error('NO_TAB: 真机没有打开 8443 页面的标签'); process.exit(2); }

  const ws = new WebSocket(tabs[0].webSocketDebuggerUrl);
  await wd(new Promise(r => ws.onopen = r));
  let id = 0; const pend = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (m, p = {}) => wd(new Promise(r => { const n = ++id; pend.set(n, r); ws.send(JSON.stringify({ id: n, method: m, params: p })); }));
  const ev = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return 'ERR:' + (r.result.exceptionDetails.text || '?');
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  await send('Runtime.enable'); await send('Page.enable');
  try { await send('Browser.grantPermissions', { permissions: [{ name: 'camera' }], origin: 'https://192.168.101.10:8443' }); } catch (e) {}

  // 0) 重载页面
  //    ⚠️ 必须重载：hook 是包装 `_onResults` 实现的，若页面里已存在旧包装，
  //    新 hook 会套在旧 hook 外 → **每帧被记录两次**（实测帧率从 15.5 翻倍到 31、
  //    帧数虚高一倍，fixture 成了脏数据）。重载保证 hook 从干净的原始函数起装。
  await send('Page.reload', { ignoreCache: true });
  await sleep(5000);
  console.log('RELOAD=OK');

  // 1) 屏蔽阻塞 alert + 屏蔽 _startLevel（关卡绝不启动，摄像头留在校准页）
  console.log('PREP=' + await ev(`(function(){
    window.__alerts=[];
    window.alert=function(m){window.__alerts.push(String(m));};
    if(!window.__origStartLevel) window.__origStartLevel=MF.App._startLevel;
    MF.App._startLevel=function(){};
    return 'OK';})()`));

  // 2) 进校准页 + 等基线
  //    ⚠️ 真机坑：**Chrome 必须在手机前台**。
  //    Android Chrome 在后台标签页拿不到摄像头（getUserMedia 直接挂起），
  //    症状是「校准卡显示了但 pose.running 一直是 false、pose.start() 永不 settle」。
  //    → 下面在等待期若 pose 没起来就主动重试 start()，并在超时后明确提示。
  await ev(`window.MF.App.showGame(window.MF.Levels.all[0].id)`); await sleep(900);
  await ev(`(function(){var b=document.getElementById('mc-start-btn');if(b)b.click();return true;})()`);

  let st = null;
  let retried = false;
  for (let i = 0; i < 90; i++) {
    st = await ev(`(function(){var p=MF.App.pose||{},d=p.detector||{};
      return JSON.stringify({running:p.running,lm:(p.lastLandmarks||[]).length,
        th:d.baseline?+d.baseline.torsoHeight.toFixed(4):null});})()`);
    if (st && /"th":[0-9.]/.test(st)) break;
    if (i % 8 === 0) console.log('  ' + st);
    // 兜底：pose 没起来就重试一次（Chrome 在后台时首次 start 会永久挂起）
    if (i === 6 && !/\"running\":true/.test(st)) {
      console.log('  [兜底] pose 未启动，重试 pose.start()（若 Chrome 不在前台会继续挂起）');
      await ev(`(function(){try{MF.App.pose.start();}catch(e){}return true;})()`);
      retried = true;
    }
    await sleep(1000);
  }
  console.log('CALIB=' + st);
  if (!st || !/"th":[0-9.]/.test(st)) {
    console.log('ABORT: 基线未校准');
    if (retried) {
      console.log('       常见原因：① 手机锁屏或 Chrome 不在前台（Android 后台标签页拿不到摄像头）');
      console.log('                 ② 人不在画面内 / 未全身入镜');
    }
    console.log('       提示：把手机解锁、Chrome 切到前台并打开 8443 页面，人站到摄像头前 1.5~2m');
    ws.close(); process.exit(2);
  }

  // 3) 全身入镜硬校验（与 verify-all-actions-v5 同一判据口径）
  const frame = JSON.parse(await ev(`(function(){
    var p=MF.App.pose||{},d=p.detector||{},lm=p.lastLandmarks||[];
    function vis(i){return lm[i]?+((lm[i].visibility==null?1:lm[i].visibility)).toFixed(2):null;}
    function y(i){return lm[i]?+lm[i].y.toFixed(3):null;}
    var b=d.baseline||{};
    var ay=(y(27)!=null&&y(28)!=null)?(y(27)+y(28))/2:(y(27)!=null?y(27):y(28));
    var th=b.torsoHeight||0;
    var liftNorm=(th>0&&ay!=null&&b.ankleY!=null)?+((b.ankleY-ay)/th).toFixed(3):null;
    return JSON.stringify({
      lhip:vis(23),rhip:vis(24),lknee:vis(25),rknee:vis(26),lank:vis(27),rank:vis(28),
      ankleY:[y(27),y(28)],th:th?+th.toFixed(4):null,liftNorm:liftNorm});})()`) || '{}');
  const legVis = [frame.lhip, frame.rhip, frame.lknee, frame.rknee, frame.lank, frame.rank].filter(v => v != null);
  const visMin = legVis.length ? Math.min(...legVis) : 0;
  const ankleMaxY = Math.max(...(frame.ankleY || [0]).map(v => v == null ? 0 : v));
  const inFrame = ankleMaxY <= 0.98;
  const thOK = frame.th != null && frame.th >= 0.10 && frame.th <= 0.45;
  const visOK = visMin >= 0.25;
  const frameOK = inFrame && thOK && visOK;
  console.log('FRAME_CHECK=' + JSON.stringify({ frameOK, inFrame, thOK, visOK, visMin, ankleMaxY, th: frame.th }));
  if (!frameOK) {
    console.log('ABORT: 未满足全身入镜条件（踝 y≤0.98 / 躯干高 0.10~0.45 / 可见度≥0.25）');
    console.log('       不采用「仅上半身入镜」放宽：腿部特征失真会使走/跑/跳结论无效');
    ws.close(); process.exit(3);
  }

  // 4) 装采集 hook：逐帧记录（已镜像）landmarks + 真实时间戳 + 步态特征
  console.log('HOOK=' + await ev(`(function(){
    var p=MF.App.pose, d=p.detector||{};
    window.__cap={frames:[],gait:[],acts:[],on:false,stillUntil:0,t0:performance.now()};
    {
      if(!p.__capRaw) p.__capRaw=p._onResults;
      var orig=p.__capRaw;

      p._onResults=function(results){
        var r=orig.apply(p,arguments);  // 内部已 detector.feed，步态特征是本帧最新的
        var c=window.__cap;
        if(c&&c.on){
          var lm=p.lastLandmarks;
          if(lm&&lm.length===33){
            var now=performance.now();
            var still=now<c.stillUntil;
            c.frames.push({t:Math.round(now),still:still,p:lm.map(function(q){
              return [+q.x.toFixed(4),+q.y.toFixed(4),+q.z.toFixed(3),+(q.visibility==null?1:q.visibility).toFixed(3)];
            })});
            var g=d._lastGait||{};
            c.gait.push({t:Math.round(now),still:still,
              flipHz:+(g.flipHz||0).toFixed(4), avgLiftNorm:+(g.avgLiftNorm||0).toFixed(4),
              avgLift:+(g.avgLift||0).toFixed(4), frames:g.frames||0, spanS:+(g.spanS||0).toFixed(3)});
          }
        }
        return r;
      };
    }
    var o=document.getElementById('verify-overlay');if(o)o.remove();
    var box=document.createElement('div');box.id='verify-overlay';
    box.style.cssText='position:fixed;top:0;left:0;right:0;z-index:99999;background:rgba(0,0,0,.92);color:#fff;font-family:monospace;padding:14px 16px;pointer-events:none;border-bottom:4px solid #7CFC00;';
    box.innerHTML='<div id="vo-title" style="font-size:26px;font-weight:bold;color:#7CFC00;line-height:1.3;"></div>'+
      '<div id="vo-sub" style="font-size:17px;color:#FFD700;margin-top:6px;"></div>'+
      '<div id="vo-status" style="font-size:20px;color:#9FE8FF;margin-top:8px;"></div>';
    (document.body||document.documentElement).appendChild(box);
    return 'OK';})()`));

  // 5) 接管 onAction，记录真机判定（带 still 标志）
  await ev(`(function(){
    var d=MF.App.pose.detector;
    if(!d.__capRawAct) d.__capRawAct=d.onAction;
    var orig=d.__capRawAct;
    d.onAction=function(a,c,du){ if(a!=='none'){ window.__cap.acts.push({a:a,d:Math.round(du),still:performance.now()<window.__cap.stillUntil}); } return orig&&orig.apply(d,arguments); };
    return true;})()`);

  // 语音播报：复用 MF.Voice.speak（自带中文语音选择、800ms 去重、优先级打断），
  // 并轮询 speechSynthesis 等它真正播完，避免语音占掉采集窗口。
  const say = async (text, opts) => {
    try {
      await ev(`MF.Voice.speak(${JSON.stringify(text)}, ${JSON.stringify(opts || {})})`);
    } catch (e) { return 'ERR'; }
    for (let i = 0; i < 40; i++) {
      const busy = await ev(`(window.speechSynthesis && (speechSynthesis.speaking || speechSynthesis.pending)) ? 1 : 0`);
      if (!busy) return 'done';
      await sleep(200);
    }
    return 'timeout';
  };

  const showOverlay = (title, sub, status) => ev(`(function(){
    var t=document.getElementById('vo-title'),s=document.getElementById('vo-sub'),st=document.getElementById('vo-status');
    if(t)t.textContent=${JSON.stringify(title)}; if(s)s.textContent=${JSON.stringify(sub)}; if(st)st.textContent=${JSON.stringify(status)};
    return true;})()`);

  // 6) 静止段 → 动作段
  //    ⚠️ 必须先录一段**静止站立**，且采集前先 detector.reset()：
  //      · 真机的基线是站立时校准的；若离线重放从序列第一帧重新校准，
  //        而第一帧人已在动作中，基线会锚在「脚踝已抬起」的位置
  //        → 抬升量基准错、avgLiftNorm 差好几倍（实测 run：真机 0.324 vs 重放 0.065）。
  //      · reset() 把基线与步态历史清空，让基线由「采集这一刻的站立姿态」重新校准，
  //        与动作段严格对应。
  const STILL_SEC = 3.0;
  await ev(`(function(){
    try { MF.App.pose.detector.reset(); } catch(e) {}
    window.__cap.stillUntil = performance.now() + ${STILL_SEC} * 1000;
    window.__cap.on = true; window.__cap.t0 = performance.now();
    return true;})()`);
  await showOverlay('保持站立不动', '先站定 ' + STILL_SEC + ' 秒，让基线对准站立姿态', '准备中…');
  await say('请站好不动，保持站立姿态', { rate: 1.0 });
  const tStill0 = Date.now();
  while (Date.now() - tStill0 < STILL_SEC * 1000) {
    await showOverlay('保持站立不动', '', '静止 ' + Math.max(0, STILL_SEC - Math.floor((Date.now() - tStill0) / 1000)) + 's');
    await sleep(400);
  }
  await ev(`window.__cap.stillUntil = 0;`);   // 静止段结束

  // 6.5) 🔒 静止段守卫：确认人真的站定了
  //      症状（实测踩到）：人坐下/蹲下时采集 → avgLiftNorm 变**负数**、
  //      真机判定大量判成 squat、flipHz 虚高 —— 数据完全不可用。
  //      → 静止段的抬腿量应≈0、判定应全为 none，否则直接中止并提示。
  const stillCap = JSON.parse(await ev(`JSON.stringify({
    gait: window.__cap.gait.filter(function(g){return g.still;}),
    acts: window.__cap.acts.filter(function(a){return a.still;})
  })`) || '{}');
  const stillGait = stillCap.gait || [];
  const stillActs = stillCap.acts || [];
  const medOf = (arr, key) => {
    if (!arr.length) return null;
    const s = arr.map(x => x[key]).slice().sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };
  const stillLift = medOf(stillGait, 'avgLiftNorm');
  const stillBadActs = [...new Set(stillActs.map(a => a.a))];
  const stillOK = stillGait.length >= 10 && Math.abs(stillLift === null ? 9 : stillLift) < 0.05 && stillBadActs.length === 0;
  console.log('STILL_CHECK=' + JSON.stringify({
    samples: stillGait.length, avgLiftNorm: stillLift, badActions: stillBadActs, ok: stillOK,
  }));
  if (!stillOK) {
    console.log('ABORT: 静止段校验未通过 —— 人没有站定（可能坐下/蹲下/离开画面）');
    console.log('       抬腿量 ' + stillLift + '（应≈0）/ 误判动作 ' + JSON.stringify(stillBadActs));
    console.log('       请站到摄像头前 1.5~2m 全身入镜、站直不动，然后重跑');
    await say('采集取消，请站好不动', { rate: 1.0, priority: 'high' });
    ws.close(); process.exit(3);
  }

  await ev(`window.__cap.actFrom = performance.now();`);
  await say('开始采集，' + prompt.voice, { rate: 1.0, priority: 'high' });
  for (let c = 3; c >= 1; c--) {
    await showOverlay('准备：' + prompt.label, '即将开始采集 ' + seconds + ' 秒', '倒数 ' + c);
    await sleep(1000);
  }
  await showOverlay('采集进行中：' + prompt.label, '保持节奏平稳，别停', '剩余 ' + seconds + 's');

  const t0 = Date.now();
  while (Date.now() - t0 < seconds * 1000) {
    const left = Math.max(0, seconds - Math.floor((Date.now() - t0) / 1000));
    await showOverlay('采集中：' + prompt.label, '', '剩余 ' + left + 's');
    await sleep(500);
  }
  await ev(`window.__cap.actTo = performance.now(); window.__cap.on=false;`);
  await say('采集结束', { rate: 1.0, priority: 'high' });
  await showOverlay('采集结束', '正在落盘…', '');

  // 7) 取数据 + 算金标准
  const cap = JSON.parse(await ev(`JSON.stringify({
    frames: window.__cap.frames,
    gait: window.__cap.gait,
    acts: window.__cap.acts,
    actFrom: window.__cap.actFrom,
    actTo: window.__cap.actTo,
    t0: window.__cap.t0,
    baseline: (function(){var b=MF.App.pose.detector.baseline; return b?{shoulderY:b.shoulderY,hipY:b.hipY,ankleY:b.ankleY,torsoHeight:b.torsoHeight,bodyHeight:b.bodyHeight}:null;})()
  })`) || '{}');

  const frames = cap.frames || [];
  const gait = cap.gait || [];
  if (frames.length < 30) {
    console.log('ABORT: 只采到 ' + frames.length + ' 帧（有效 onResults 太少）');
    ws.close(); process.exit(2);
  }

  // 金标准：取「判别条件已满足」之后的稳定段中位数
  const actFromMs = (cap.actFrom != null && cap.t0 != null) ? Math.round(cap.actFrom - cap.t0) : 0;
  const actToMs = (cap.actTo != null && cap.t0 != null) ? Math.round(cap.actTo - cap.t0) : null;
  const stable = gait.filter(g => g.frames >= 12 && g.spanS >= 1.5 && g.flipHz > 0
    && cap.t0 != null && cap.actFrom != null
    && (g.t - cap.t0) >= actFromMs - 1 && (cap.actTo == null || (g.t - cap.t0) <= actToMs + 1));
  const med = (arr, key) => {
    if (!arr.length) return null;
    const s = arr.map(x => x[key]).slice().sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };
  const actCounts = {};
  for (const a of (cap.acts || [])) actCounts[a.a] = (actCounts[a.a] || 0) + 1;
  const gold = {
    action: action,
    flipHz: med(stable, 'flipHz'),
    avgLiftNorm: med(stable, 'avgLiftNorm'),
    frames: frames.length,
    spanS: +((frames[frames.length - 1].t - frames[0].t) / 1000).toFixed(2),
    frameHz: +((frames.length - 1) / ((frames[frames.length - 1].t - frames[0].t) / 1000)).toFixed(2),
    actCounts: actCounts,
    stableSamples: stable.length,
    stillSeconds: STILL_SEC,
    actionFromMs: actFromMs,
    actionToMs: actToMs,
    baseline: cap.baseline || null,
  };

  const stamp = new Date().toISOString().slice(0, 10);
  const fixture = {
    name: `gait-${action}-${stamp}`,
    format: 'compact-v1',
    pointFormat: ['x', 'y', 'z', 'visibility'],
    pointCount: 33,
    action: action,
    src: '真机 CDP 19222 / https://192.168.101.10:8443',
    capturedAt: new Date().toISOString(),
    gold: gold,
    note: 'frames[].t = 真机 performance.now() 毫秒（真实时间戳）；p = 33 点镜像后坐标 [x,y,z,vis]',
    frames: frames,
  };
  fs.mkdirSync(FIXDIR, { recursive: true });
  const fp = path.join(FIXDIR, fixture.name + '.json');
  fs.writeFileSync(fp, JSON.stringify(fixture), 'utf8');
  const kb = (fs.statSync(fp).size / 1024).toFixed(0);

  console.log('\n=== 采集结果 ===');
  console.log('  帧数 ' + frames.length + '  跨度 ' + gold.spanS + 's  实际帧率 ' + gold.frameHz + 'fps');
  console.log('  金标准 flipHz=' + gold.flipHz + '  avgLiftNorm=' + gold.avgLiftNorm + '  稳定样本 ' + gold.stableSamples);
  console.log('  真机判定计数 ' + JSON.stringify(gold.actCounts));
  console.log('  落盘 ' + path.relative(ROOT, fp) + '（' + kb + ' KB）');

  // 8) 立刻离线重放并比对 —— 这一步是本次采集的核心验收
  //    ⚠️ 两边都用**稳定段中位数**（判定条件同口径：样本 ≥12 且跨度 ≥1.5s）。
  //       拿真机中位数去比重放的末帧瞬时值 = 判据口径不对称，会得出假 FAIL。
  const { replay } = require('./replay-detector.cjs');
  const rep = replay({ frames: frames.map(f => ({ t: f.t, p: f.p })), gold: gold }, { fps: 16 });
  console.log('\n=== 离线重放对照 ===');
  console.log('  基线 ' + (rep.baselineInjected ? '已注入真机基线' : '由序列首帧校准'));
  console.log('  真机 flipHz=' + gold.flipHz + '   重放 flipHz=' + (rep.medFlipHz || 0).toFixed(3) + '（稳定段中位数）');
  console.log('  真机 avgLiftNorm=' + gold.avgLiftNorm + '   重放 avgLiftNorm=' + (rep.medAvgLiftNorm || 0).toFixed(4) + '（稳定段中位数）');
  console.log('  重放判定 ' + JSON.stringify(rep.counts) + '   真机判定 ' + JSON.stringify(gold.actCounts));
  const dh = Math.abs((rep.medFlipHz || 0) - (gold.flipHz || 0));
  const dl = Math.abs((rep.medAvgLiftNorm || 0) - (gold.avgLiftNorm || 0));
  console.log('  差值 flipHz=' + dh.toFixed(3) + '（容差 0.3）  avgLiftNorm=' + dl.toFixed(4) + '（容差 0.05）');
  const sameVerdict = (rep.counts[gold.action] || 0) > 0;
  console.log('  ' + (dh <= 0.3 && dl <= 0.05 && sameVerdict ? '✅ 重放链与真机等价' : '❌ 重放链与真机不等价 —— 需要排查'));

  try { ws.close(); } catch (e) {}
  process.exit(dh <= 0.3 && dl <= 0.05 && sameVerdict ? 0 : 1);
})().catch(e => { console.error('FATAL', e && e.message || e); process.exit(1); });
