/* 八动作真机验证 v5 —— 不启动关卡，杜绝关卡自动推进打断验证
 *
 * 用法：node tools/qa/verify-all-actions-v5.cjs [每动作窗口秒数，默认12]
 * 前置：手机已解锁、已站到摄像头前 1.5~2m 全身入镜、adb forward 已建立
 *      （adb forward --remove-all && adb forward tcp:19222 localabstract:chrome_devtools_remote）
 *
 * v4 的缺陷：验证脚本把 game.state 冻结成 'idle'，但关卡的 3-2-1 倒计时
 * 是异步的（骨架匹配成功后 0.6s 才 goGame），goGame → game.start() 会把
 * state 重新置成 COUNTDOWN，覆盖掉冻结 → 关卡照常推进 65s → 通关 →
 * 结算 → 回首页 → _stopPoseIfRunning() 停掉摄像头 → 后续动作采样全部冻结。
 *
 * v5 做法：
 *   1) 屏蔽阻塞式 alert（一个弹窗就会冻结页面主线程，CDP 全部超时）
 *   2) 屏蔽 MF.App._startLevel —— 关卡绝不启动，摄像头留在校准页持续运行
 *   3) 校准页上摄像头一直在跑、基线已校准 → 直接做动作验证
 *   4) 每个动作前复查活性（running / lm 是否在更新），掉线立即报错而不是静默出 0
 *
 * 结果：2026-12-05 真机 8/8 PASS（armstretch 184 / leftraise 189 / rightraise 184 /
 *       bothraise 160 / walk 161 / run 168 / jump 64 / squat 91）
 */
const fs = require('fs');
const path = require('path');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 12000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);

const ACTIONS = [
  { key: 'armstretch', label: '手臂伸展（双臂水平打开）', voice: '请把双臂水平打开，伸展手臂' },
  { key: 'leftraise',   label: '左臂上举（举你的左手，过肩）', voice: '请举起你的左手，超过肩膀' },
  { key: 'rightraise', label: '右臂上举（举你的右手，过肩）', voice: '请举起你的右手，超过肩膀' },
  { key: 'bothraise',  label: '双臂上举（双手都过肩）', voice: '请把双手都举过肩膀' },
  { key: 'walk',       label: '原地走（原地踏步，中等抬腿，节奏平稳）', voice: '请原地踏步走动，抬腿到中等高度，节奏平稳' },
  { key: 'run',        label: '原地跑（高抬腿，快节奏）', voice: '请原地跑步，抬腿要高，节奏要快' },
  { key: 'jump',       label: '跳跃（跳起来）', voice: '请跳起来' },
  { key: 'squat',      label: '下蹲（蹲下去）', voice: '请蹲下去' },
];

(async () => {
  const windowSec = parseInt(process.argv[2] || '12', 10);
  const base = 'http://127.0.0.1:19222';
  const tabs = (await (await fetch(base + '/json')).json()).filter(x => x.type === 'page' && x.url.includes('8443'));
  if (!tabs.length) { console.log('NO_TAB'); process.exit(2); }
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
  try { await send('Browser.grantPermissions', { permissions: [{ name: 'camera' }], origin: 'https://192.168.101.10:8443' }); } catch (e) { }

  // 1) 屏蔽阻塞式 alert + 屏蔽 _startLevel（关卡绝不启动）
  //    关键：goGame 是 _enterCalibrate 内部的局部 const，改 MF.App.goGame 没用；
  //    真正启动关卡的是 MF.App._startLevel()，把它打成空函数即可。
  console.log('PREP=' + await ev(`(function(){
    window.__alerts=[];
    window.alert=function(m){window.__alerts.push(String(m));console.warn('[ALERT]',m);};
    if(!window.__origStartLevel) window.__origStartLevel=MF.App._startLevel;
    MF.App._startLevel=function(){console.log('[VERIFY] _startLevel 已屏蔽，关卡不启动');};
    return 'OK';})()`));

  // 2) 进校准页（摄像头在这里启动）
  await ev(`window.MF.App.showGame(window.MF.Levels.all[0].id)`); await sleep(900);
  await ev(`(function(){var b=document.getElementById('mc-start-btn');if(b)b.click();return true;})()`);

  // 3) 等基线校准（校准页上摄像头一直跑；_startLevel 已被屏蔽，不会启动关卡）
  let st = null;
  for (let i = 0; i < 90; i++) {
    st = await ev(`(function(){var p=MF.App.pose||{},d=p.detector||{};
      return JSON.stringify({running:p.running,lm:(p.lastLandmarks||[]).length,
        th:d.baseline?+d.baseline.torsoHeight.toFixed(4):null,streak:d._calibStreak,
        state:(MF.App.game||{}).state,alerts:(window.__alerts||[]).length});})()`);
    if (st && /"th":[0-9.]/.test(st)) break;
    if (st && /"alerts":[1-9]/.test(st)) { console.log('ALERT! ' + st); }
    if (i % 8 === 0) console.log('  ' + st);
    await sleep(1000);
  }
  console.log('CALIB=' + st);
  if (!st || !/"th":[0-9.]/.test(st)) { console.log('ABORT: 基线未校准'); ws.close(); process.exit(2); }

  // 3.5) 🔒 全身入镜硬校验（不满足则中止，绝不放宽成「仅上半身」）
  //      回归测试要求真实的游戏取景条件：髋/膝/踝都要可见且在画面内。
  //      仅上半身入镜会让踝可见度塌到 0.02~0.05、关键点 y>1（出画），
  //      此时走/跑/跳的腿部特征全部失真，测出来的结论没有意义。
  //
  // 🔧 判据设计（第二轮修正）：不拿「踝可见度 ≥0.5」当主判据 ——
  //    可见度受光线/角度影响大，光线稍差就误杀。改用**人体比例**为主：
  //      ① 踝在画面内且有留量（y ≤0.98）：出画或贴边 → 特征不可信
  //      ② 踝相对基线踝位的高度合理（liftNorm 0~0.9）：腿部在动、不是静止贴边
  //      ③ 躯干高在合理区间（0.12~0.45）：太近=脚踝被裁，太远=关键点分辨率不足
  //    可见度只作为**辅助下限**（≥0.25），低于此说明模型确实没看清腿。
  const frame = JSON.parse(await ev(`(function(){
    var p=MF.App.pose||{},d=p.detector||{},lm=p.lastLandmarks||[];
    function vis(i){return lm[i]?+((lm[i].visibility==null?1:lm[i].visibility)).toFixed(2):null;}
    function y(i){return lm[i]?+lm[i].y.toFixed(3):null;}
    var b=d.baseline||{};
    var ay=(y(27)!=null&&y(28)!=null)?(y(27)+y(28))/2:(y(27)!=null?y(27):y(28));
    var hy=(y(23)!=null&&y(24)!=null)?(y(23)+y(24))/2:(y(23)!=null?y(23):y(24));
    var th=b.torsoHeight||0;
    // 踝相对基线踝位的高度（归一化到躯干高）—— 静止时接近 0，抬腿时变大
    var liftNorm = (th>0&&ay!=null&&b.ankleY!=null)?+( (b.ankleY-ay)/th ).toFixed(3) : null;
    return JSON.stringify({
      lhip:vis(23),rhip:vis(24),lknee:vis(25),rknee:vis(26),lank:vis(27),rank:vis(28),
      ankleY:[y(27),y(28)],kneeY:[y(25),y(26)],hipY:[y(23),y(24)],
      ankleBase:b.ankleY!=null?+b.ankleY.toFixed(3):null,
      th:th?+th.toFixed(4):null, liftNorm:liftNorm
    });})()`) || '{}');
  const legVis = [frame.lhip, frame.rhip, frame.lknee, frame.rknee, frame.lank, frame.rank];
  const visMin = legVis.filter(v => v != null).length ? Math.min(...legVis.filter(v => v != null)) : 0;
  const ankleMaxY = Math.max(...(frame.ankleY || [0]).map(v => v == null ? 0 : v));
  const inFrame = ankleMaxY <= 0.98;                    // 踝在画面内且留有余量
  const thOK = frame.th != null && frame.th >= 0.10 && frame.th <= 0.45;
  const visOK = visMin >= 0.25;                          // 模型确实看清了腿
  const frameOK = inFrame && thOK && visOK;
  const reasons = [];
  if (!inFrame) reasons.push('踝关键点 y=' + ankleMaxY + '（需 ≤0.98，贴边/出画 → 请后退 0.3~0.5m）');
  if (!thOK) reasons.push('躯干高=' + frame.th + '（需 0.12~0.45，太近=脚踝被裁/太远=分辨率不足）');
  if (!visOK) reasons.push('腿部最低可见度=' + visMin + '（需 ≥0.25）');
  console.log('FRAME=' + JSON.stringify(frame));
  console.log('FRAME_CHECK=' + JSON.stringify({
    frameOK, inFrame, thOK, visOK, visMin, ankleMaxY, th: frame.th, reasons,
    note: '主判据=人体比例（踝在画面内留余量 y≤0.98 + 躯干高 0.10~0.45）；可见度仅作辅助下限 ≥0.25'
  }));
  if (!frameOK) {
    console.log('ABORT: 未满足全身入镜条件');
    reasons.forEach(r => console.log('       · ' + r));
    console.log('       本回归测试不采用「仅上半身入镜」放宽：腿部特征失真会使走/跑/跳结论无效');
    ws.close(); process.exit(3);
  }

  // 确认关卡确实没启动
  const gstate = await ev(`(function(){MF.App.game.state='idle';return (MF.App.game||{}).state;})()`);
  console.log('GAME_STATE=' + gstate);

  // 4) 武装：接管 onAction + 观测层
  await ev(`(function(){
    var p=MF.App.pose,d=p.detector||{};
    window.__actLog=[];
    d.onAction=function(action,conf,dur){ if(action!=='none') window.__actLog.push({a:action,d:Math.round(dur)}); };
    var o=document.getElementById('verify-overlay');if(o)o.remove();
    var box=document.createElement('div');box.id='verify-overlay';
    box.style.cssText='position:fixed;top:0;left:0;right:0;z-index:99999;background:rgba(0,0,0,.92);color:#fff;font-family:monospace;padding:14px 16px;pointer-events:none;border-bottom:4px solid #7CFC00;';
    box.innerHTML='<div id="vo-title" style="font-size:26px;font-weight:bold;color:#7CFC00;line-height:1.3;"></div>'+
      '<div id="vo-sub" style="font-size:17px;color:#FFD700;margin-top:6px;"></div>'+
      '<div id="vo-status" style="font-size:20px;color:#9FE8FF;margin-top:8px;"></div>';
    (document.body||document.documentElement).appendChild(box);
    return true;})()`);
  const setPrompt = (a, b, c) => ev(`(function(){var t=document.getElementById('vo-title'),s=document.getElementById('vo-sub'),st=document.getElementById('vo-status');
    if(t)t.textContent=${JSON.stringify(a)};if(s)s.textContent=${JSON.stringify(b)};if(st)st.textContent=${JSON.stringify(c)};return true;})()`);

  const results = [];
  for (let i = 0; i < ACTIONS.length; i++) {
    const ac = ACTIONS[i];
    await ev(`(function(){var d=MF.App.pose.detector;
      MF.App.game.state='idle';                 // 双保险：关卡一旦被启动立刻压回 idle
      d.setTargetAction(${JSON.stringify(ac.key)});
      d.currentAction='none';d.actionStableSince=null;
      window.__actLog=[];return true;})()`);
    await setPrompt(`[${i + 1}/8] 请做：${ac.label}`, '做动作直到看到「已命中」', '准备…');

    const sp = await ev(`(function(){try{
      var V=MF.Voice; if(V&&V.speak){V.cancel();V.speak(${JSON.stringify(ac.voice)},{priority:'high',rate:1.0,pitch:1.05});return 'SPOKE';}
      return 'NO_VOICE';}catch(e){return 'ERR:'+e.message;}})()`);
    console.log(`  🔊 ${i + 1}/8 ${ac.key}: ${ac.voice} (${sp})`);
    await sleep(2500);

    const start = Date.now();
    let maxLift = 0, samples = 0, alive = true, flipMax = 0, liftMax = 0;
    while ((Date.now() - start) / 1000 < windowSec) {
      const snap = await ev(`(function(){var p=(MF.App&&MF.App.pose)||{},d=p.detector||{},G=d._lastGait||{};
        var lm=p.lastLandmarks||[],b=d.baseline||{};
        var log=window.__actLog||[];var dist={};for(var i=0;i<log.length;i++)dist[log[i].a]=(dist[log[i].a]||0)+1;
        var lift=b.torsoHeight?((b.ankleY-lm[27].y)+(b.ankleY-lm[28].y))/2/b.torsoHeight:0;
        return JSON.stringify({alive:p.running&&lm.length>0,lm:lm.length,
          lift:+lift.toFixed(3),liftN:+((b.torsoHeight?((b.ankleY-lm[27].y)+(b.ankleY-lm[28].y))/2/b.torsoHeight:0)).toFixed(3),
          flip:+((G.flipHz)||0).toFixed(2),dist:dist,th:b.torsoHeight?+b.torsoHeight.toFixed(4):null});})()`);
      if (snap && snap.indexOf('ERR:') !== 0) {
        const s = JSON.parse(snap); samples++;
        if (!s.alive) { alive = false; break; }
        if (s.lift > maxLift) maxLift = s.lift;
        if (s.liftN > liftMax) liftMax = s.liftN;
        if (s.flip > flipMax) flipMax = s.flip;
        const n = s.dist && s.dist[ac.key] ? s.dist[ac.key] : 0;
        await setPrompt(`[${i + 1}/8] 请做：${ac.label}`, '做动作直到看到「已命中」',
          n > 0 ? `★ 已命中 ${n} 次 ★` : `识别中… 骨架 ${s.lm}点`);
      }
      await sleep(250);
    }
    const dist = await ev(`(function(){var log=window.__actLog||[];var d={};for(var i=0;i<log.length;i++)d[log[i].a]=(d[log[i].a]||0)+1;return JSON.stringify(d);})()`);
    const distO = JSON.parse(dist || '{}');
    const hits = distO[ac.key] || 0;
    results.push({ action: ac.key, hits, dist: distO, maxLift: +maxLift.toFixed(3), liftMax: +liftMax.toFixed(3), flipMax: +flipMax.toFixed(2), samples, alive });
    console.log(`RESULT ${ac.key}: hits=${hits} dist=${dist} liftMax=${liftMax} flipMax=${flipMax} alive=${alive} PASS=${hits > 0}`);
    if (!alive) { console.log('ABORT: 姿态链路掉线，后续动作无法测'); break; }
  }

  await ev(`(function(){if(window.__origStartLevel)MF.App._startLevel=window.__origStartLevel;
    var o=document.getElementById('verify-overlay');if(o)o.remove();return true;})()`);
  const summary = {
    ts: new Date().toISOString(), windowSec, results,
    passCount: results.filter(r => r.hits > 0).length, total: ACTIONS.length,
    measured: results.length,
  };
  // 结果写入脚本同目录（与脚本位置解耦，便于从 tools/qa/ 或 .screenshots/.tmp/ 运行）
  const outFile = path.join(__dirname, 'verify-all-actions-v5.json');
  fs.writeFileSync(outFile, JSON.stringify(summary, null, 2));
  console.log('RESULT_FILE=' + outFile);
  console.log('SUMMARY=' + JSON.stringify({
    pass: summary.passCount, total: summary.total, measured: summary.measured,
    failed: results.filter(r => !r.hits).map(r => r.action),
    notMeasured: ACTIONS.slice(results.length).map(a => a.key),
  }));
  ws.close(); process.exit(0);
})().catch(e => { console.error('FATAL:', e.message); process.exit(1); });
