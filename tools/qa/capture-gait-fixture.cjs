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
    window.__cap={frames:[],gait:[],acts:[],on:false,t0:performance.now()};
    if(!p.__capHooked){
      p.__capHooked=true;
      var orig=p._onResults.bind(p);
      p._onResults=function(results){
        var r=orig(results);          // 内部已 detector.feed，步态特征是本帧最新的
        var c=window.__cap;
        if(c&&c.on){
          var lm=p.lastLandmarks;
          if(lm&&lm.length===33){
            c.frames.push({t:Math.round(performance.now()),p:lm.map(function(q){
              return [+q.x.toFixed(4),+q.y.toFixed(4),+q.z.toFixed(3),+(q.visibility==null?1:q.visibility).toFixed(3)];
            })});
            var g=d._lastGait||{};
            c.gait.push({t:Math.round(performance.now()),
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

  // 5) 接管 onAction，记录真机判定
  await ev(`(function(){
    var d=MF.App.pose.detector, orig=d.onAction;
    d.onAction=function(a,c,du){ if(a!=='none'){ window.__cap.acts.push({a:a,d:Math.round(du)}); } return orig&&orig.apply(this,arguments); };
    return true;})()`);

  // 6) 倒计时 → 采集
  const showOverlay = (title, sub, status) => ev(`(function(){
    var t=document.getElementById('vo-title'),s=document.getElementById('vo-sub'),st=document.getElementById('vo-status');
    if(t)t.textContent=${JSON.stringify(title)}; if(s)s.textContent=${JSON.stringify(sub)}; if(st)st.textContent=${JSON.stringify(status)};
    return true;})()`);

  for (let c = 3; c >= 1; c--) {
    await showOverlay('准备：' + prompt.label, '即将开始采集 ' + seconds + ' 秒', '倒数 ' + c);
    try { await ev(`MF.Voice.say(${JSON.stringify(prompt.voice)})`); } catch (e) {}
    await sleep(1000);
  }
  await ev(`window.__cap.on=true; window.__cap.t0=performance.now();`);
  await showOverlay('采集进行中：' + prompt.label, '保持节奏平稳，别停', '剩余 ' + seconds + 's');

  const t0 = Date.now();
  while (Date.now() - t0 < seconds * 1000) {
    const left = Math.max(0, seconds - Math.floor((Date.now() - t0) / 1000));
    await showOverlay('采集中：' + prompt.label, '', '剩余 ' + left + 's');
    await sleep(500);
  }
  await ev(`window.__cap.on=false;`);
  await showOverlay('采集结束', '正在落盘…', '');

  // 7) 取数据 + 算金标准
  const cap = JSON.parse(await ev(`JSON.stringify({
    frames: window.__cap.frames,
    gait: window.__cap.gait,
    acts: window.__cap.acts
  })`) || '{}');

  const frames = cap.frames || [];
  const gait = cap.gait || [];
  if (frames.length < 30) {
    console.log('ABORT: 只采到 ' + frames.length + ' 帧（有效 onResults 太少）');
    ws.close(); process.exit(2);
  }

  // 金标准：取「判别条件已满足」之后的稳定段中位数
  const stable = gait.filter(g => g.frames >= 12 && g.spanS >= 1.5 && g.flipHz > 0);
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
  const { replay } = require('./replay-detector.cjs');
  const rep = replay({ frames: frames.map(f => ({ t: f.t, p: f.p })) }, { fps: 16 });
  console.log('\n=== 离线重放对照 ===');
  console.log('  真机 flipHz=' + gold.flipHz + '   重放 flipHz=' + (rep.gait.flipHz || 0).toFixed(3));
  console.log('  真机 avgLiftNorm=' + gold.avgLiftNorm + '   重放 avgLiftNorm=' + (rep.gait.avgLiftNorm || 0).toFixed(4));
  console.log('  重放判定 ' + JSON.stringify(rep.counts));
  const dh = Math.abs((rep.gait.flipHz || 0) - (gold.flipHz || 0));
  const dl = Math.abs((rep.gait.avgLiftNorm || 0) - (gold.avgLiftNorm || 0));
  console.log('  差值 flipHz=' + dh.toFixed(3) + '（容差 0.3）  avgLiftNorm=' + dl.toFixed(4) + '（容差 0.05）');
  console.log('  ' + (dh <= 0.3 && dl <= 0.05 ? '✅ 重放链与真机等价' : '❌ 重放链与真机不等价 —— 需要排查'));

  try { ws.close(); } catch (e) {}
  process.exit(dh <= 0.3 && dl <= 0.05 ? 0 : 1);
})().catch(e => { console.error('FATAL', e && e.message || e); process.exit(1); });
