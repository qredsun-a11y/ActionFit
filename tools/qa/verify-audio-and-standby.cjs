/**
 * verify-audio-and-standby.cjs —— 离线验证（零浏览器、零真人）：
 *   1) js/audio.js 的 BGM / 奖励音效 / 独立开关 / 持久化 / 生命周期 / 节流 / 动作区分
 *   2) 产品源码接线断言：game.js 奖励与暂停、main.js 开关与出框站立、avatar-glb.js 站立复位、版本戳
 *
 * 用法：node tools/qa/verify-audio-and-standby.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
let pass = 0, fail = 0;
function assert(cond, msg) {
  if (cond) { pass++; console.log('  PASS', msg); }
  else { fail++; console.log('  FAIL', msg); }
}

class FakeParam {
  constructor(v) { this.value = v; this.last = v; }
  setValueAtTime(v) { this.last = v; return this; }
  linearRampToValueAtTime(v) { this.last = v; return this; }
  exponentialRampToValueAtTime(v) { this.last = v; return this; }
  setTargetAtTime(v) { this.last = v; return this; }
}
class FakeNode {
  constructor(ctx) { this.ctx = ctx; this.gain = new FakeParam(1); this.frequency = new FakeParam(440); }
  connect() { return this; }
  start(t) { this.ctx._starts.push({ freq: +this.frequency.last.toFixed(2), t: +(t || 0).toFixed(3), type: this.type }); }
  stop() {}
}
class FakeCtx {
  constructor() { this.currentTime = 0; this.state = 'running'; this.destination = {}; this._starts = []; }
  createGain() { return new FakeNode(this); }
  createOscillator() { const n = new FakeNode(this); n.type = 'sine'; return n; }
  createBiquadFilter() { return new FakeNode(this); }
  resume() { this.state = 'running'; return Promise.resolve(); }
}

function loadAudio(storage, ctx) {
  const sandbox = {
    console,
    setInterval: () => 1,
    clearInterval: () => {},
    document: { addEventListener() {} },
    localStorage: {
      getItem: (k) => (k in storage ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); },
    },
    AudioContext: function () { return ctx; },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.MF = { Platform: { storage: {
    get: (k) => (k in storage ? storage[k] : null),
    set: (k, v) => { storage[k] = String(v); },
  } }, Actions: {
    kind: (id) => ({ walk: 'step', run: 'step', jump: 'vertical', squat: 'pose',
      armstretch: 'arm', leftraise: 'arm', rightraise: 'arm', bothraise: 'arm' })[id] || null,
  } };
  vm.runInNewContext(read('js/audio.js'), sandbox, { filename: 'js/audio.js' });
  return sandbox.MF.Audio;
}

console.log('=== 1. audio.js 单元测试 ===');
const storage = {};
const ctx = new FakeCtx();
const A = loadAudio(storage, ctx);

assert(A.isSupported() === true, 'Web Audio 可用');
assert(A.isBgmEnabled() === true && A.isSfxEnabled() === true, '默认两个开关均开启');
assert(Boolean(A.unlock()), '手势解锁返回 AudioContext');

// BGM 生命周期
A.startBgm();
assert(A.isBgmPlaying() === true, 'startBgm 后处于播放态');
assert(ctx._starts.length > 0, 'BGM 排程产生了音符 (' + ctx._starts.length + ')');
assert(A._bgmGain.gain.last > 0, 'BGM 总线增益 > 0');

A.pauseBgm();
assert(A.isBgmPlaying() === false && A._bgmGain.gain.last === 0, 'pauseBgm 淡出且停止排程');
A.resumeBgm();
assert(A.isBgmPlaying() === true && A._bgmGain.gain.last > 0, 'resumeBgm 恢复播放');
A.stopBgm();
assert(A.isBgmPlaying() === false && A._bgmGain.gain.last === 0, 'stopBgm 停止并淡出');

// 奖励音效 + 动作区分 + 连击递进
ctx._starts.length = 0;
assert(A.playReward(1, 'walk') === true, '奖励音效触发成功');
const walkFreq = ctx._starts[0].freq;
assert(ctx._starts.length === 4, 'combo=1 触发 2 个音 × 2 泛音 = 4 个振荡器');
assert(A.playReward(2, 'walk') === false, '60ms 内重复触发被节流');

ctx.currentTime += 0.2;
ctx._starts.length = 0;
assert(A.playReward(1, 'jump') === true, 'jump 动作奖励触发成功');
assert(ctx._starts[0].freq !== walkFreq, `不同动作类型产生不同音高 (walk ${walkFreq} vs jump ${ctx._starts[0].freq})`);

ctx.currentTime += 0.2;
ctx._starts.length = 0;
A.playReward(6, 'bothraise');
assert(ctx._starts.length === 8, `combo>=6 触发 4 个音 × 2 泛音 = 8 个振荡器 (${ctx._starts.length})`);
const combo6Freq = ctx._starts[0].freq;
ctx.currentTime += 0.2;
ctx._starts.length = 0;
A.playReward(1, 'bothraise');
assert(ctx._starts[0].freq < combo6Freq, `连击越高音高越递进 (combo1 ${ctx._starts[0].freq} < combo6 ${combo6Freq})`);

// 独立开关：关闭 SFX 不影响 BGM
ctx._starts.length = 0;
A.setSfxEnabled(false);
assert(storage['mf.audio.sfx'] === '0', '关闭音效写入持久化');
assert(A.playReward(1, 'walk') === false && ctx._starts.length === 0, '音效关闭时 playReward 静默');
A.startBgm();
assert(A.isBgmPlaying() && A._bgmGain.gain.last > 0, '音效关闭不影响 BGM 播放');

// 关闭 BGM 不影响 SFX
A.setBgmEnabled(false);
assert(storage['mf.audio.bgm'] === '0', '关闭音乐写入持久化');
assert(A._bgmGain.gain.last === 0, '音乐关闭立即静音（含已排程音符）');
A.setSfxEnabled(true);
ctx.currentTime += 0.2;
assert(A.playReward(1, 'walk') === true && ctx._starts.length > 0, '音乐关闭时奖励音效仍可播放');

// 重载后持久化生效
const A2 = loadAudio(storage, new FakeCtx());
assert(A2.isBgmEnabled() === false && A2.isSfxEnabled() === true, '页面重载后开关状态保持不变');

console.log('=== 2. 产品源码接线断言 ===');
const game = read('js/game.js');
const main = read('js/main.js');
const glb = read('js/avatar-glb.js');
const html = read('index.html');
const css = read('css/style.css');

assert(/onPointReward\(info\)\s*\{[\s\S]*?MF\.Audio\.playReward\(this\.combo,\s*info\.action\)/.test(game),
  'game.onPointReward 在奖励得分时播放音效');
assert(/pause\(\)\s*\{[\s\S]*?MF\.Audio\.pauseBgm\(\)/.test(game), 'game.pause 暂停 BGM');
assert(/resume\(\)\s*\{[\s\S]*?MF\.Audio\.resumeBgm\(\)/.test(game), 'game.resume 恢复 BGM');
assert(/start\(\)\s*\{[\s\S]*?MF\.Audio\.startBgm\(\)/.test(game), 'game.start 启动 BGM');
assert(/stop\(\)\s*\{[\s\S]*?MF\.Audio\.stopBgm\(\)/.test(game), 'game.stop 停止 BGM');

assert(/id="btn-bgm"[^>]*data-audio="bgm"/.test(html) && /id="btn-sfx"[^>]*data-audio="sfx"/.test(html),
  'HUD 提供 BGM 与音效两个独立开关按钮');
assert(/<script src="js\/audio\.js\?v=20261225a"><\/script>/.test(html), 'index.html 引入 audio.js 且带版本戳');
assert(/\.audio-toggle\.off\s*\{/.test(css), 'CSS 定义关闭态样式');
assert(/bindAudioToggle\('btn-bgm',\s*'bgm'\)/.test(main) && /bindAudioToggle\('btn-sfx',\s*'sfx'\)/.test(main),
  'main.js 绑定两个开关');
assert(/_syncAudioButtons\(\)/.test(main), 'main.js 初始化与切换时同步按钮外观');

assert(/this\._standByModel\(\);/.test(main) && /this\._standByModel\(false\);/.test(main),
  '出框边沿与暂停期间均保持模型站立姿态');
assert(/_standByModel\(force\)[\s\S]*?glb\.standBy\(\)/.test(main), '出框调用 GLBAvatar.standBy()');
assert(/standBy\(\)\s*\{\s*return this\.reset\(\);\s*\}/.test(glb), 'avatar-glb.js 暴露 standBy()');
assert(/this\._maskCutUniforms\.rootY\.value = 0/.test(glb), '站立复位清零 uRootY 补偿');
assert(/this\._idleAction\.stop\(\);[\s\S]*?this\._idleAction\.reset\(\);[\s\S]*?this\._idleAction\.play\(\);[\s\S]*?this\._mixer\.update\(0\)/.test(glb),
  '站立复位从 Idle 首帧立即落位，避免残留动作/T-pose');

for (const f of ['css/style.css', 'js/avatar-glb.js', 'js/game.js', 'js/main.js']) {
  assert(html.includes(f + '?v=20261225a'), `${f} 版本戳已升级`);
}

console.log(`\n合计：${pass} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
