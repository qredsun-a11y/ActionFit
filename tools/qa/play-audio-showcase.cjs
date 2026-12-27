/**
 * play-audio-showcase.cjs —— 真机音效全量试听（CDP，零真人动作）
 * ===========================================================================
 * 依次播放：BGM 完整循环 → 4 种动作音色 → 连击递进 → 8 动作实战叠加 →
 * BGM + 奖励音效 + TTS 语音叠播。屏幕底部窄条同步显示当前试听项，方便听感对照。
 *
 * 用法：node tools/qa/play-audio-showcase.cjs
 */
'use strict';

const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const LOCAL_HTML = fs.readFileSync(path.resolve(__dirname, '../../index.html'), 'utf8');
const EXPECT_AUDIO_VER = (/\bjs\/audio\.js\?v=([0-9a-z]+)/.exec(LOCAL_HTML) || [])[1];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 20000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);

(async () => {
  const tabs = (await (await fetch('http://127.0.0.1:19222/json')).json())
    .filter(x => x.type === 'page' && x.url.includes('8443'));
  if (!tabs.length) { console.log('NO_TAB'); process.exit(2); }
  const ws = new WebSocket(tabs[0].webSocketDebuggerUrl, { perMessageDeflate: false });
  await wd(new Promise(r => (ws.onopen = r)));
  let id = 0; const pend = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (m, p = {}) => wd(new Promise(r => { const n = ++id; pend.set(n, r); ws.send(JSON.stringify({ id: n, method: m, params: p })); }));
  const ev = async expression => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) {
      return 'EXC:' + String((r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description) || r.result.exceptionDetails.text);
    }
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  const evJson = async expression => {
    const raw = await ev(expression);
    if (typeof raw !== 'string' || raw.startsWith('EXC:')) return { raw };
    try { return JSON.parse(raw); } catch (e) { return { raw }; }
  };

  await send('Runtime.enable');
  await send('Page.enable');
  try { await send('Security.setIgnoreCertificateErrors', { ignore: true }); } catch (e) {}
  try { await send('Network.setCacheDisabled', { cacheDisabled: true }); } catch (e) {}
  try { await send('Network.clearBrowserCache'); } catch (e) {}
  const origin = (tabs[0].url.match(/^https?:\/\/[^/]+/) || ['https://192.168.101.15:8443'])[0];
  try { await send('Browser.setPermission', { permission: { name: 'camera' }, setting: 'granted', origin }); } catch (e) {}
  const url = origin + '/?v=showcase' + Date.now();
  console.log('NAV=' + url);
  await send('Page.navigate', { url });
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    if (await ev('!!(window.MF && MF.Audio && MF.App && MF.App.game)') === true) break;
  }
  const loadedVer = await ev(`(function(){var s=document.querySelector('script[src*="js/audio.js"]');return s?s.getAttribute('src'):'';})()`);
  console.log('AUDIO_SRC=' + loadedVer + ' (expect ?v=' + EXPECT_AUDIO_VER + ')');
  if (!String(loadedVer).includes('?v=' + EXPECT_AUDIO_VER)) {
    console.log('FATAL 设备未加载最新 audio.js 版本戳');
    process.exit(1);
  }
  let warns = 0;
  await ev(`(function(){
    var old = document.getElementById('qa-audio-showcase-banner');
    if (old) old.remove();
    var d = document.createElement('div');
    d.id = 'qa-audio-showcase-banner';
    d.style.cssText = 'position:fixed;left:2%;right:2%;bottom:6px;z-index:99999;padding:10px 14px;' +
      'background:rgba(8,12,24,.92);border:1px solid #FBBF24;border-radius:8px;color:#FEF9C3;' +
      'font:700 17px/1.35 sans-serif;text-align:center;pointer-events:none;box-shadow:0 4px 18px rgba(0,0,0,.5)';
    d.textContent = '音效试听准备中…';
    document.body.appendChild(d);
    return true;
  })()`);

  const banner = async text => {
    await ev(`(function(){var d=document.getElementById('qa-audio-showcase-banner');if(d)d.textContent=${JSON.stringify(text)};})()`);
    console.log('▶ ' + text);
  };
  const playReward = async (combo, action) => {
    const ok = await ev(`MF.Audio.playReward(${combo}, ${JSON.stringify(action)})`);
    if (ok !== true) { warns++; console.log('  [WARN] playReward 未发声:', combo, action, ok); }
  };

  // trusted 手势解锁 AudioContext（CDP Runtime.evaluate 不算用户手势）
  const rect = await evJson(`(function(){var r=document.body.getBoundingClientRect();return JSON.stringify({x:Math.round(r.width*0.5),y:Math.round(r.height*0.5)});})()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
  }
  for (let i = 0; i < 20; i++) {
    await sleep(200);
    if (await ev('MF.Audio._ctx && MF.Audio._ctx.state === "running"') === true) break;
  }
  const state = await evJson(`(function(){
    var a = MF.Audio;
    return JSON.stringify({ state: a._ctx && a._ctx.state, origBgm: a.isBgmEnabled(), origSfx: a.isSfxEnabled() });
  })()`);
  if (state.state !== 'running') {
    console.log('FATAL AudioContext 未解锁:', state);
    process.exit(1);
  }
  const origBgm = state.origBgm !== false;
  const origSfx = state.origSfx !== false;
  await ev(`(function(){var a=MF.Audio;a.setBgmEnabled(true);a.setSfxEnabled(true);a.stopBgm();return true;})()`);
  await sleep(120);

  try {
    // ① BGM 完整 32 步循环（32 × 0.2778s ≈ 8.9s）
    await banner('1/5 背景音乐 BGM · 五声音阶 32 步完整循环（约 9 秒）');
    await ev('MF.Audio.startBgm()');
    await sleep(9200);
    await ev('MF.Audio.stopBgm()');
    await sleep(200);

    // ② 4 种动作音色（纯 SFX，无 BGM）
    await banner('2/5 奖励音效 · 4 种动作音色（step / vertical / pose / arm）');
    const kinds = [
      ['walk', 'step · 原地走'],
      ['jump', 'vertical · 跳跃'],
      ['squat', 'pose · 下蹲'],
      ['armstretch', 'arm · 手臂伸展'],
    ];
    for (const [action, label] of kinds) {
      await banner('2/5 音色：' + label + '（combo=1）');
      await playReward(1, action);
      await sleep(1150);
    }

    // ③ 连击递进和声层次
    await banner('3/5 连击递进 · 2 音 → 3 音 → 4 音和声');
    for (const combo of [1, 3, 6]) {
      await banner('3/5 连击 combo=' + combo + (combo === 1 ? '（2 音）' : combo === 3 ? '（3 音）' : '（4 音）'));
      await playReward(combo, 'armstretch');
      await sleep(1300);
    }

    // ④ 8 个动作实战叠加 BGM + SFX
    await banner('4/5 实战叠加 · BGM + 8 动作奖励音效');
    await ev('MF.Audio.startBgm()');
    await sleep(400);
    const all = [
      ['walk', 1], ['run', 2], ['jump', 3], ['squat', 4],
      ['armstretch', 5], ['leftraise', 6], ['rightraise', 7], ['bothraise', 8],
    ];
    for (const [action, combo] of all) {
      const zh = await ev(`MF.Actions.say(${JSON.stringify(action)})`);
      await banner(`4/5 ${zh} · combo=${combo}`);
      await playReward(combo, action);
      await sleep(1000);
    }

    // ⑤ BGM + SFX + TTS 语音叠播（验证不压过播报）
    await banner('5/5 叠播检验 · BGM + 奖励音效 + 语音播报');
    await ev(`MF.Voice.speak('好，下一段：手臂伸展', { priority: 'high', rate: 1.0 })`);
    await sleep(500);
    await playReward(4, 'armstretch');
    await sleep(2400);
    await ev(`MF.Voice.speak('漂亮，三连击！', { rate: 1.25, pitch: 1.2 })`);
    await sleep(400);
    await playReward(3, 'jump');
    await sleep(2200);

    await banner('试听完毕 · 请反馈 BGM 音量 / 音色与语音是否冲突');
    console.log('\nDONE, warns=' + warns);
    if (warns > 0) process.exitCode = 1;
  } finally {
    await ev(`(function(){
      var a = MF.Audio, d = document.getElementById('qa-audio-showcase-banner');
      a.stopBgm();
      a.setBgmEnabled(${origBgm});
      a.setSfxEnabled(${origSfx});
      MF.Voice.cancel();
      if (d) d.remove();
      return true;
    })()`);
    ws.close();
  }
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
