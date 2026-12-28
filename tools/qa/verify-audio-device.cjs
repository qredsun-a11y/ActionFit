/**
 * verify-audio-device.cjs —— 真机 L4 音效验收（CDP，零真人动作）
 * ===========================================================================
 * 清缓存重载 → 核对版本戳 → 检查 HUD 双开关与骨架开关共存 →
 * 验证开关切换/持久化、AudioContext 解锁、BGM 排程、奖励音效合成，
 * 以及 game.js 的 start/pause/resume/stop 生命周期接线。
 *
 * 用法：node tools/qa/verify-audio-device.cjs
 */
'use strict';

const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const LOCAL_HTML = fs.readFileSync(path.resolve(__dirname, '../../index.html'), 'utf8');
const verOf = file => {
  const m = new RegExp(file.replace('.', '\\.') + '\\?v=([0-9a-z]+)').exec(LOCAL_HTML);
  return m ? m[1] : '?';
};
const EXPECT = {
  'audio.js': verOf('js/audio.js'),
  'style.css': verOf('css/style.css'),
  'game.js': verOf('js/game.js'),
  'main.js': verOf('js/main.js'),
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wd = (t, ms = 20000) => Promise.race([t, new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT')), ms))]);

let pass = 0, fail = 0;
const assert = (cond, msg, extra) => {
  if (cond) { pass++; console.log('  PASS', msg); }
  else { fail++; console.log('  FAIL', msg, extra != null ? JSON.stringify(extra) : ''); }
};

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

  const url = origin + '/?v=audio' + Date.now();
  console.log('NAV=' + url);
  await send('Page.navigate', { url });
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    if (await ev('!!(window.MF && MF.Audio && MF.App && MF.App.game)') === true) break;
  }

  console.log('\n=== 1. 版本戳与按钮 ===');
  const head = await evJson(`(function(){
    var s = Array.prototype.slice.call(document.querySelectorAll('script[src]')).map(function(x){return x.getAttribute('src');});
    var c = Array.prototype.slice.call(document.querySelectorAll('link[rel=stylesheet]')).map(function(x){return x.getAttribute('href');});
    return JSON.stringify({
      ver: { js: s, css: c },
      buttons: ['btn-bgm','btn-sfx','btn-skeleton-toggle'].map(function(id){var b=document.getElementById(id);return {id:id, exists:!!b, pressed:b?b.getAttribute('aria-pressed'):null};}),
      audioSupported: MF.Audio.isSupported(),
      bgm: MF.Audio.isBgmEnabled(), sfx: MF.Audio.isSfxEnabled(),
      storage: { bgm: localStorage.getItem('mf.audio.bgm'), sfx: localStorage.getItem('mf.audio.sfx') }
    });
  })()`);
  const allRefs = (head.ver && head.ver.js || []).concat(head.ver && head.ver.css || []);
  for (const [k, v] of Object.entries(EXPECT)) {
    assert(allRefs.some(s => s.includes(k + '?v=' + v)), `版本戳 ${k}?v=${v}`, head.ver);
  }
  const byId = {};
  (head.buttons || []).forEach(b => { byId[b.id] = b; });
  assert(byId['btn-bgm'] && byId['btn-bgm'].exists, 'HUD 存在 BGM 开关 btn-bgm');
  assert(byId['btn-sfx'] && byId['btn-sfx'].exists, 'HUD 存在音效开关 btn-sfx');
  assert(byId['btn-skeleton-toggle'] && byId['btn-skeleton-toggle'].exists, 'HUD 骨架开关与音频开关共存');
  assert(head.audioSupported === true, '真机 Web Audio 可用', head);

  console.log('\n=== 2. 开关切换与持久化 ===');
  const toggle = await evJson(`(function(){
    var a = MF.Audio, b = document.getElementById('btn-bgm'), s = document.getElementById('btn-sfx');
    var r = { before: { bgm:a.isBgmEnabled(), sfx:a.isSfxEnabled() } };
    b.click(); r.afterBgmOff = { bgm:a.isBgmEnabled(), pressed:b.getAttribute('aria-pressed'), cls:b.className, ls:localStorage.getItem('mf.audio.bgm') };
    b.click(); r.afterBgmOn = { bgm:a.isBgmEnabled(), pressed:b.getAttribute('aria-pressed'), cls:b.className };
    s.click(); r.afterSfxOff = { sfx:a.isSfxEnabled(), pressed:s.getAttribute('aria-pressed'), cls:s.className, ls:localStorage.getItem('mf.audio.sfx') };
    s.click(); r.afterSfxOn = { sfx:a.isSfxEnabled(), pressed:s.getAttribute('aria-pressed'), cls:s.className };
    return JSON.stringify(r);
  })()`);
  assert(toggle.afterBgmOff && toggle.afterBgmOff.bgm === false && toggle.afterBgmOff.cls.includes('off') && toggle.afterBgmOff.ls === '0',
    '点击 BGM 开关关闭并写入持久化', toggle.afterBgmOff);
  assert(toggle.afterBgmOn && toggle.afterBgmOn.bgm === true && !toggle.afterBgmOn.cls.includes('off'), '再次点击恢复 BGM', toggle.afterBgmOn);
  assert(toggle.afterSfxOff && toggle.afterSfxOff.sfx === false && toggle.afterSfxOff.cls.includes('off') && toggle.afterSfxOff.ls === '0',
    '点击音效开关关闭并写入持久化', toggle.afterSfxOff);
  assert(toggle.afterSfxOn && toggle.afterSfxOn.sfx === true, '再次点击恢复音效', toggle.afterSfxOn);

  console.log('\n=== 3. AudioContext 解锁与发声 ===');
  // CDP 的 Runtime.evaluate 不是用户手势：AudioContext 会停在 suspended、currentTime=0，
  // 导致 60ms 节流误杀与增益不递增。用 Input.dispatchMouseEvent 发 trusted click 解锁。
  const rect = await evJson(`(function(){
    var r = document.body.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.width * 0.5), y: Math.round(r.height * 0.5) });
  })()`);
  if (rect.x != null) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
    }
  }
  for (let i = 0; i < 20; i++) {
    await sleep(200);
    if (await ev('MF.Audio._ctx && MF.Audio._ctx.state === "running"') === true) break;
  }
  const sound = await evJson(`(function(){
    var a = MF.Audio;
    var ctx = a.unlock();
    var r = { ctx: !!ctx, state: ctx ? ctx.state : null, before: a.isBgmPlaying() };
    a.startBgm();
    r.playing = a.isBgmPlaying();
    return JSON.stringify(r);
  })()`);
  await sleep(350);   // 等 setTargetAtTime 渐变打开总线增益
  const gains = await evJson(`(function(){
    var a = MF.Audio;
    return JSON.stringify({ bgmGain: a._bgmGain ? a._bgmGain.gain.value : null,
      sfxGain: a._sfxGain ? a._sfxGain.gain.value : null, t: a._ctx ? a._ctx.currentTime : null });
  })()`);
  const reward = await ev('MF.Audio.playReward(1, "armstretch")');
  assert(sound.ctx === true && sound.state === 'running', 'AudioContext trusted 手势解锁并处于 running', sound);
  assert(sound.playing === true, 'startBgm 进入播放态', sound);
  assert(gains.bgmGain > 0 && gains.sfxGain > 0, 'BGM/SFX 总线增益打开', gains);
  assert(reward === true, '奖励音效 playReward 成功合成', { reward, gains });

  console.log('\n=== 3b. 高连击奖励音矩阵（防 REWARD_SCALE 越界） ===');
  const matrix = await evJson(`(function(){
    var a = MF.Audio, kinds = ['walk','jump','squat','armstretch'], fails = [], ok = 0;
    for (var c = 1; c <= 12; c++) {
      for (var i = 0; i < kinds.length; i++) {
        a._lastRewardAt = -1;   // 绕过 60ms 同帧节流，专注测音阶边界
        try { if (a.playReward(c, kinds[i]) !== true) fails.push(c + ':' + kinds[i] + ':false'); else ok++; }
        catch (e) { fails.push(c + ':' + kinds[i] + ':' + e.message); }
      }
    }
    return JSON.stringify({ ok: ok, fails: fails });
  })()`);
  assert(matrix.ok === 48 && (!matrix.fails || matrix.fails.length === 0),
    '4 种动作 × combo 1..12 共 48 次奖励音全部无异常', matrix);

  console.log('\n=== 3c. 真机输出电平（奖励音 > 语音提示） ===');
  const level = await evJson(`(async function(){
    var a = MF.Audio, ctx = a._ctx;
    if (!ctx || ctx.state !== 'running') return JSON.stringify({ err: 'ctx not running' });
    function tap(node, fn) {
      return new Promise(function (resolve) {
        var an = ctx.createAnalyser(); an.fftSize = 2048;
        var buf = new Float32Array(an.fftSize), dst = ctx.destination;
        node.disconnect(); node.connect(an); an.connect(dst);
        var t0 = performance.now(), peak = 0;
        fn();
        var iv = setInterval(function () {
          an.getFloatTimeDomainData(buf);
          for (var k = 0; k < buf.length; k++) { var v = Math.abs(buf[k]); if (v > peak) peak = v; }
          if (performance.now() - t0 > 650) {
            clearInterval(iv); node.disconnect(); node.connect(dst); an.disconnect();
            resolve(+peak.toFixed(4));
          }
        }, 8);
      });
    }
    var rewardPeak = await tap(a._sfxLimiter || a._sfxGain, function () { a.playReward(1, 'squat'); });
    var bgmPeak = await tap(a._bgmGain, function () { a.startBgm(); });
    return JSON.stringify({ rewardPeak: rewardPeak, bgmPeak: bgmPeak,
      voiceVolume: MF.Voice._volume, threshold: +(MF.Voice._volume * 1.25).toFixed(4),
      sampleRate: ctx.sampleRate });
  })()`);
  assert(level.rewardPeak != null && level.rewardPeak >= level.threshold,
    '真机奖励音效峰值 ≥ 语音音量×1.25（严格大于语音提示）', level);
  assert(level.bgmPeak != null && level.bgmPeak < level.voiceVolume,
    '真机 BGM 峰值低于语音音量（不盖口令）', level);

  console.log('\n=== 4. game.js 生命周期接线 ===');
  const life = await evJson(`(function(){
    var g = MF.App.game, a = MF.Audio;
    var r = {};
    g.loadLevel('hainan', null);
    g.start();
    r.afterStart = a.isBgmPlaying();
    g.pause();
    r.afterPause = a.isBgmPlaying();
    g.resume();
    r.afterResume = a.isBgmPlaying();
    g.stop();
    r.afterStop = a.isBgmPlaying();
    return JSON.stringify(r);
  })()`);
  assert(life.afterStart === true, 'game.start 启动 BGM', life);
  assert(life.afterPause === false, 'game.pause 暂停 BGM', life);
  assert(life.afterResume === true, 'game.resume 恢复 BGM', life);
  assert(life.afterStop === false, 'game.stop 停止 BGM', life);

  console.log(`\n合计：${pass} PASS / ${fail} FAIL`);
  ws.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
