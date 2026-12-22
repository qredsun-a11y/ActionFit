/**
 * probe-arm-mirror-version.cjs —— 真机加载源码核对（防浏览器缓存旧版）
 * 做法：禁用 CDP 缓存并强制刷新页面，然后通过 Debugger.getScriptSource
 *       核对 reward-points.js / avatar-glb.js 是否包含 2026-12-22 镜像修复。
 * 前置：adb forward tcp:19222 localabstract:chrome_devtools_remote
 */
'use strict';
const WebSocket = require('ws');

(async () => {
  const tabs = (await (await fetch('http://127.0.0.1:19222/json')).json())
    .filter((x) => x.type === 'page' && x.url.includes('8443'));
  if (!tabs.length) { console.log('NO_TAB'); process.exit(2); }
  const w = new WebSocket(tabs[0].webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 8 * 1024 * 1024 });
  await new Promise((r) => w.once('open', r));
  let id = 0;
  const p = new Map();
  const scripts = [];
  w.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); }
    if (m.method === 'Debugger.scriptParsed') scripts.push({ id: m.params.scriptId, url: m.params.url });
  });
  const send = (method, params = {}) => new Promise((res) => {
    const n = ++id; p.set(n, res); w.send(JSON.stringify({ id: n, method, params }));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Debugger.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.navigate', { url: 'https://192.168.101.10:8443/?v=armmirror' + Date.now() });
  await new Promise((r) => setTimeout(r, 4500));
  await send('Network.setCacheDisabled', { cacheDisabled: false });

  let allOk = true;
  for (const name of ['reward-points.js', 'avatar-glb.js']) {
    const s = scripts.filter((x) => x.url.includes(name)).slice(-1)[0];
    if (!s) { console.log(name + ': NOT_LOADED'); allOk = false; continue; }
    const r = await send('Debugger.getScriptSource', { scriptId: s.id });
    const src = (r.result && r.result.scriptSource) || '';
    console.log('=== ' + name + ' === ' + s.url);
    const checks = name === 'reward-points.js'
      ? [
          ['leftUpper anchor=model dx=-0.150', /id:\s*'leftUpper'[^}]*anchor:\s*'model'[^}]*dx:\s*-0\.150/.test(src)],
          ['rightUpper anchor=model dx=+0.140', /id:\s*'rightUpper'[^}]*anchor:\s*'model'[^}]*dx:\s*0\.140/.test(src)],
          ['bothLeftUp anchor=model dx=-0.150', /id:\s*'bothLeftUp'[^}]*anchor:\s*'model'[^}]*dx:\s*-0\.150/.test(src)],
          ['bothRightUp anchor=model dx=+0.100', /id:\s*'bothRightUp'[^}]*anchor:\s*'model'[^}]*dx:\s*0\.100/.test(src)],
          ['leftSide dx=-0.200', /id:\s*'leftSide'[^}]*dx:\s*-0\.200/.test(src)],
          ['leftFoot dx=-0.050', /id:\s*'leftFoot'[^}]*dx:\s*-0\.050/.test(src)],
          ['rightFoot dx=+0.016', /id:\s*'rightFoot'[^}]*dx:\s*0\.016/.test(src)],
          ['bothUpper window=0.50', /bothUpper:[^}]*window:\s*0\.50/.test(src)],
          ['版本戳 20261223a', /20261223a/.test(s.url)],
        ]
      : [
          ['BONE_OF 15->RightHand', /15:\s*'mixamorigRightHand'/.test(src)],
          ['BONE_OF 16->LeftHand', /16:\s*'mixamorigLeftHand'/.test(src)],
          ['ARM_LM_SMOOTH=0.20', /ARM_LM_SMOOTH:\s*0\.20/.test(src)],
          ['ARM_DIR_DEADZONE_DEG=3.5', /ARM_DIR_DEADZONE_DEG:\s*3\.5/.test(src)],
          ['ARM_BONE_SMOOTH=0.22', /ARM_BONE_SMOOTH:\s*0\.22/.test(src)],
          ['版本戳 20261223a', /20261223a/.test(s.url)],
        ];
    checks.forEach(([label, ok]) => {
      if (!ok) allOk = false;
      console.log('  ' + (ok ? 'YES ' : 'NO  ') + label);
    });
  }
  console.log('VERSION_CHECK=' + (allOk ? 'PASS' : 'FAIL'));
  w.close();
  process.exit(allOk ? 0 : 1);
})().catch((e) => { console.error('FATAL ' + e.message); process.exit(1); });
