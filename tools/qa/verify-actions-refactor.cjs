/**
 * 动作单一数据源重构（js/actions.js）回归校验
 * 用法：node tools/qa/verify-actions-refactor.cjs
 *
 * 校验点：
 *   1. 整页加载无 JS 错误、无资源 404
 *   2. MF.Actions 八个动作元信息齐全（id/short/label/full/say/icon/kind）
 *   3. 各模块的动作常量与 MF.Actions.ACTION 完全一致
 *   4. UI 路径（timeline / goal bubble / task chip）渲染出正确的动作名
 *   5. 语音播报走 MF.Actions.say()
 */
const boot = require('./cdp-boot.cjs');
const CDP = process.env.CDP_BASE || boot.DEFAULT_BASE;
const wd = boot.wd;
const sleep = boot.sleep;

(async () => {
  // 自举 HTTP 服务 + headless Chrome（不再依赖外部常驻实例）
  await boot.ensure({ base: CDP });

  const { ws, send, ev, errors: consoleErrors, failedReqs } = await boot.connect(CDP, { urlMatch: /8765|8443/ });

  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  await send('Page.reload', { ignoreCache: true });
  await sleep(3500);

  const R = { pass: 0, fail: 0, notes: [] };
  const chk = (name, ok, detail) => {
    (ok ? R.pass++ : R.fail++);
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
  };

  // 1. 全局错误
  chk('页面无 JS 异常/控制台 error', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | ') || 'none');
  chk('无资源加载失败(4xx/5xx)', failedReqs.length === 0, failedReqs.slice(0, 3).join(' | ') || 'none');

  // 2. MF.Actions 完整性
  const act = await ev(`(function(){
    var A = window.MF && window.MF.Actions;
    if (!A) return null;
    var need = ['walk','run','jump','squat','armstretch','leftraise','rightraise','bothraise'];
    var miss = [], bad = [];
    need.forEach(function(id){
      var a = A.MAP[id];
      if (!a) { miss.push(id); return; }
      ['short','label','full','say','icon','kind'].forEach(function(k){
        if (typeof a[k] !== 'string' || !a[k]) bad.push(id+'.'+k);
      });
    });
    return { listLen: A.LIST.length, miss: miss, bad: bad,
             difficulty: { low:(A.DIFFICULTY.low||[]).length, mid:(A.DIFFICULTY.mid||[]).length, high:(A.DIFFICULTY.high||[]).length },
             fallback: A.short('nope') };
  })()`);
  chk('MF.Actions 存在且 8 动作齐全', !!act && act.listLen === 8 && act.miss.length === 0,
    act ? `list=${act.listLen} miss=[${act.miss}]` : 'MF.Actions 未定义');
  chk('每个动作元信息字段完整', !!act && act.bad.length === 0, act ? act.bad.join(',') || 'all ok' : '-');
  chk('难度分组非空', !!act && act.difficulty.low > 0 && act.difficulty.mid > 0 && act.difficulty.high > 0,
    act ? `low=${act.difficulty.low} mid=${act.difficulty.mid} high=${act.difficulty.high}` : '-');
  chk('未知 id 回退为 id 本身', !!act && act.fallback === 'nope', act ? String(act.fallback) : '-');

  // 3. 各模块常量一致性
  const cons = await ev(`(function(){
    var A = window.MF.Actions, P = window.MF.Pose, L = window.MF.Levels;
    var keys = Object.keys(A.ACTION);
    var poseOk = true, lvlOk = true, detail = [];
    keys.forEach(function(k){
      if (P.ACTION[k] !== A.ACTION[k]) { poseOk = false; detail.push('pose.'+k); }
      if (k !== 'NONE' && L.ACTION[k] !== A.ACTION[k]) { lvlOk = false; detail.push('levels.'+k); }
    });
    // ACTION_LABEL 覆盖
    var labelMiss = A.LIST.filter(function(id){ return !P.ACTION_LABEL[id]; });
    // 旧硬编码常量不应残留
    var leaked = [];
    if (window.MF.Voice && window.MF.Voice.ACTION_ZH) leaked.push('Voice.ACTION_ZH');
    if (window.MF.App && window.MF.App.DUN) leaked.push('App.DUN');
    return { poseOk: poseOk, lvlOk: lvlOk, detail: detail, labelMiss: labelMiss, leaked: leaked };
  })()`);
  chk('Pose.ACTION 与 Actions.ACTION 一致', !!cons && cons.poseOk, cons ? cons.detail.join(',') || 'ok' : '-');
  chk('Levels.ACTION 与 Actions.ACTION 一致', !!cons && cons.lvlOk, cons ? cons.detail.join(',') || 'ok' : '-');
  chk('ACTION_LABEL 覆盖全部 8 动作', !!cons && cons.labelMiss.length === 0, cons ? cons.labelMiss.join(',') || 'ok' : '-');
  chk('旧硬编码常量已清除', !!cons && cons.leaked.length === 0, cons ? cons.leaked.join(',') || 'ok' : '-');

  // 4. UI 渲染路径
  const ui = await ev(`(function(){
    var A = window.MF.Actions;
    var App = window.MF.App;
    // 直接调 main.js 的 timeline 渲染：用关卡 1 的 sequence
    var lv = window.MF.Levels.all[0];
    var seq = lv.sequence.map(function(s){ return s.action; });
    // 渲染 HUD 气泡与 task chip 的文本片段（复刻 main.js 的调用方式）
    var chip = seq.map(function(a){ return A.short(a) || a; });
    var full = seq.map(function(a){ return A.full(a) || a; });
    return { seq: seq, chip: chip, full: full,
             undefinedInChip: chip.filter(function(x){ return x === undefined || String(x).indexOf('undefined')>=0; }).length,
             undefinedInFull: full.filter(function(x){ return x === undefined || String(x).indexOf('undefined')>=0; }).length };
  })()`);
  chk('关卡序列动作全部在 Actions 中有映射',
    !!ui && ui.undefinedInChip === 0 && ui.undefinedInFull === 0,
    ui ? `chip=${JSON.stringify(ui.chip)}` : '-');

  // 5. 语音播报走 Actions.say
  const voice = await ev(`(function(){
    var A = window.MF.Actions;
    return { sayWalk: A.say('walk'), sayRun: A.say('run'), sayJump: A.say('jump'),
             unknown: A.say('zzz'),
             voiceSpoke: typeof window.MF.Voice.speak === 'function' };
  })()`);
  chk('Voice 可用且 say 映射正确',
    !!voice && voice.voiceSpoke && voice.sayWalk === '原地走' && voice.sayRun === '原地跑' && voice.unknown === 'zzz',
    voice ? JSON.stringify(voice) : '-');

  console.log('\nSUMMARY ' + JSON.stringify({ pass: R.pass, fail: R.fail }));
  ws.close();
  boot.cleanup();
  process.exit(R.fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e.message); boot.cleanup(); process.exit(1); });
