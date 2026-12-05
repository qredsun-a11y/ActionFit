/* 真机取景体检：实时输出全身入镜的关键指标
 * 用法：node tools/qa/check-framing.cjs
 * 用途：回归测试前确认取景达标（躯干高、踝可见度、踝 y），避免白跑一轮
 */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 10000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);
(async () => {
  const tabs = (await (await fetch('http://127.0.0.1:19222/json')).json())
    .filter(x => x.type === 'page' && x.url.includes('8443'));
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
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  await send('Runtime.enable');

  console.log('取景体检（连续采样 5 次，取最差一次判定）');
  console.log('─'.repeat(72));
  let worst = null;
  for (let i = 0; i < 5; i++) {
    const raw = await ev(`(function(){var p=MF.App.pose||{},d=p.detector||{},lm=p.lastLandmarks||[];
      function v(i){return lm[i]?+((lm[i].visibility==null?1:lm[i].visibility)).toFixed(2):null;}
      function y(i){return lm[i]?+lm[i].y.toFixed(2):null;}
      var b=d.baseline||{};
      return JSON.stringify({lm:lm.length,running:p.running,
        th:b.torsoHeight?+b.torsoHeight.toFixed(4):null,
        hip:v(23)<v(24)?v(23):v(24), knee:v(25)<v(26)?v(25):v(26), ank:v(27)<v(28)?v(27):v(28),
        ankleY:Math.max(y(27)||0,y(28)||0), noseY:y(0),
        camWH:p.video?p.video.videoWidth+'x'+p.video.videoHeight:'-'});})()`);
    const s = JSON.parse(raw || '{}');
    console.log(`  #${i + 1} lm=${s.lm} th=${s.th} 髋=${s.hip} 膝=${s.knee} 踝=${s.ank} 踝y=${s.ankleY} 鼻y=${s.noseY}`);
    const score = (s.ank == null ? 0 : s.ank) + (s.ankleY > 1 ? 0 : 1);
    if (!worst || score < worst.score) worst = { score, s };
    await sleep(600);
  }
  const s = worst.s;
  // 判据与 verify-all-actions-v5.cjs 保持一致：
  // 主判据 = 人体比例（踝在画面内留余量 + 躯干高在合理区间）；
  // 可见度仅作辅助下限（≥0.25），不拿 0.5 当硬门槛 —— 可见度受光线影响大，容易误杀。
  const checks = [
    { name: '骨架有输出', ok: s.lm >= 30, val: s.lm + ' 点' },
    { name: '踝在画面内留余量 (y≤0.98)', ok: s.ankleY <= 0.98, val: s.ankleY },
    { name: '躯干高 0.10~0.45', ok: s.th != null && s.th >= 0.10 && s.th <= 0.45, val: s.th + '（太近=脚踝被裁/太远=分辨率不足）' },
    { name: '腿部可见度 ≥0.25', ok: (s.ank ?? 0) >= 0.25, val: s.ank },
  ];
  console.log('─'.repeat(72));
  let bad = 0;
  for (const c of checks) { console.log(`${c.ok ? 'OK  ' : 'FAIL'} ${c.name}  → ${c.val}`); if (!c.ok) bad++; }
  if (bad) {
    console.log('\n未达标。建议：');
    if (s.ankleY > 0.98) console.log('  · 踝贴边/出画 → 后退 0.3~0.5m');
    if (s.th != null && s.th > 0.45) console.log('  · 躯干高偏大 → 人太近 → 后退到 1.8~2m');
    if (s.th != null && s.th < 0.12) console.log('  · 躯干高偏小 → 人太远或只露上半身 → 靠近到 1.5~2m');
    if ((s.ank ?? 0) < 0.25) console.log('  · 腿部可见度过低 → 可能是光线不足或脚部被遮挡');
  } else {
    console.log('\n取景达标，可执行回归测试：node tools/qa/verify-all-actions-v5.cjs 12');
  }
  ws.close(); process.exit(bad ? 1 : 0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
