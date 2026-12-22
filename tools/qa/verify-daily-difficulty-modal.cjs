/**
 * verify-daily-difficulty-modal.cjs —— 每日挑战难度弹窗修复的页面级验证（L3 headless）
 * ---------------------------------------------------------------------------
 * 覆盖：
 *  1) 全通关后点首页主按钮 → 打开页面内难度弹窗，且不调用原生 prompt()
 *  2) 选项高亮 / 取消关闭 / 重新打开默认中等
 *  3) 选难度点确定 → 弹窗关闭、任务卡展示「每日挑战·X」、_pendingLevelId 为 level 对象
 *  4) 重复确定不会二次弹窗/二次启动
 *  5) _startLevel 用 level 对象能加载进 Game、HUD 正确（showGame 旧版在这里静默失败）
 *  6) 结果页对每日挑战不显示「第 0 站」、无空季标签
 *
 * 用法：node tools/qa/verify-daily-difficulty-modal.cjs
 */
'use strict';
const boot = require('./cdp-boot.cjs');

const PAGE_URL = process.env.PAGE_URL || boot.DEFAULT_PAGE;
const CDP_BASE = process.env.CDP_BASE || boot.DEFAULT_BASE;
const sleep = boot.sleep;

let pass = 0, fail = 0;
const chk = (name, ok, detail) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
};

(async () => {
  console.log('=== 每日挑战难度弹窗验证（headless L3） ===');
  console.log('PAGE_URL =', PAGE_URL);
  const base = await boot.ensure({ base: CDP_BASE, pageUrl: PAGE_URL });
  const { send, ev, errors } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url: PAGE_URL });
  await sleep(4000);

  // 注入所有关卡通关记录，使首页主按钮切换为「每日挑战」
  const init = JSON.parse(await ev(`(function(){
    var app = MF.App;
    if (!app) return JSON.stringify({err:'no MF.App'});
    MF.Levels.all.forEach(function(lv){ MF.Storage.setLevelBest(lv.id, 500, 3); });
    app.showHome();
    window.__promptCalls = 0;
    window.prompt = function(){ window.__promptCalls++; throw new Error('native prompt called'); };
    window.__mcCalls = 0;
    var orig = app._showMissionCard.bind(app);
    app._showMissionCard = function(lv){ window.__mcCalls++; return orig(lv); };
    return JSON.stringify({btn: document.getElementById('btn-start').textContent, cleared: MF.Levels.allLevelsCleared()});
  })()`));
  chk('页面初始化且全通关状态生效', !init.err && init.cleared === true, init.btn || init.err);
  chk('主按钮切换为每日挑战', /每日挑战/.test(init.btn || ''));

  // 1) 点主按钮 → 自定义弹窗出现，原生 prompt 未调用
  const step1 = JSON.parse(await ev(`(function(){
    document.getElementById('btn-start').click();
    var m = document.getElementById('daily-difficulty-modal');
    return JSON.stringify({
      visible: !!m && !m.classList.contains('hidden'),
      promptCalls: window.__promptCalls,
      defaultDiff: MF.App._dailyDiff,
      active: (m.querySelector('.dd-option.active') || {}).getAttribute && m.querySelector('.dd-option.active').getAttribute('data-diff')
    });
  })()`));
  chk('点主按钮打开页面内难度弹窗', step1.visible);
  chk('未调用原生 prompt()', step1.promptCalls === 0, 'calls=' + step1.promptCalls);
  chk('默认选中中等', step1.defaultDiff === 'normal' && step1.active === 'normal');

  // 2) 选项切换 + 取消
  const step2 = JSON.parse(await ev(`(function(){
    var m = document.getElementById('daily-difficulty-modal');
    m.querySelector('[data-diff="hard"]').click();
    var picked = MF.App._dailyDiff;
    document.getElementById('dd-cancel').click();
    return JSON.stringify({
      picked: picked, hidden: m.classList.contains('hidden'),
      screen: MF.App.currentScreen, mcCalls: window.__mcCalls
    });
  })()`));
  chk('点击选项切换高亮', step2.picked === 'hard', 'diff=' + step2.picked);
  chk('取消关闭弹窗且不进入关卡', step2.hidden && step2.screen === 'home' && step2.mcCalls === 0);

  // 3) 重新打开 → 选简单 → 点确定
  const step3 = JSON.parse(await ev(`(function(){
    document.getElementById('btn-start').click();
    var m = document.getElementById('daily-difficulty-modal');
    var reopened = !m.classList.contains('hidden') && MF.App._dailyDiff === 'normal';
    m.querySelector('[data-diff="easy"]').click();
    document.getElementById('dd-confirm').click();
    var lv = MF.App._pendingLevelId;
    return JSON.stringify({
      reopened: reopened,
      hidden: m.classList.contains('hidden'),
      screen: MF.App.currentScreen,
      missionVisible: !document.getElementById('mission-card').classList.contains('hidden'),
      name: document.getElementById('mc-name').textContent,
      meta: document.getElementById('mc-meta').textContent,
      promptCalls: window.__promptCalls,
      mcCalls: window.__mcCalls,
      isObj: !!(lv && typeof lv === 'object'),
      isDaily: !!(lv && lv.isDailyChallenge),
      lvDiff: lv && lv.difficulty,
      segs: lv && lv.sequence.length,
      totalDuration: lv && lv.totalDuration
    });
  })()`));
  chk('再次打开恢复默认中等', step3.reopened);
  chk('点确定后弹窗关闭', step3.hidden);
  chk('成功切到游戏任务卡（不再停留在首页反复弹窗）',
    step3.screen === 'game' && step3.missionVisible && step3.mcCalls === 1,
    'screen=' + step3.screen + ' mcCalls=' + step3.mcCalls);
  chk('任务卡标题为每日挑战·简单', step3.name === '每日挑战·简单', step3.name);
  chk('任务卡元信息完整且无多余「季」', !/季|undefined/.test(step3.meta) && /90秒/.test(step3.meta), step3.meta);
  chk('未调用原生 prompt()', step3.promptCalls === 0);
  chk('_pendingLevelId 为每日挑战 level 对象', step3.isObj && step3.isDaily && step3.lvDiff === 'easy',
    'segs=' + step3.segs + ' duration=' + step3.totalDuration);

  // 4) 重复点确定不能重复弹窗/重复启动
  const step4 = JSON.parse(await ev(`(function(){
    var m = document.getElementById('daily-difficulty-modal');
    document.getElementById('dd-confirm').click();
    MF.App._confirmDailyDifficulty();
    return JSON.stringify({hidden: m.classList.contains('hidden'), mcCalls: window.__mcCalls});
  })()`));
  chk('重复确定不会再次弹窗或重复启动', step4.hidden && step4.mcCalls === 1, 'mcCalls=' + step4.mcCalls);

  // 5) _startLevel 用 level 对象能完整加载（旧版 Levels.get(obj) 返回 undefined → 静默失败）
  const step5 = JSON.parse(await ev(`(async function(){
    var app = MF.App;
    var lv = app._pendingLevelId;
    var resolvedSame = app._resolveLevel(lv) === lv;
    // stub 摄像头与 3D，专注关卡解析/HUD 链路
    app.pose.running = true;
    if (!app.pose.video) app.pose.video = document.createElement('video');
    app._initAvatar3D = function(){};
    await app._startLevel();
    return JSON.stringify({
      resolvedSame: resolvedSame,
      gameLevelSame: app.game.level === lv,
      state: app.game.getState(),
      stateOk: app.game.getState() === MF.Game.STATE.COUNTDOWN,
      hudLevel: document.getElementById('hud-level').textContent,
      modalHidden: document.getElementById('daily-difficulty-modal').classList.contains('hidden')
    });
  })()`));
  chk('_resolveLevel 直通 level 对象', step5.resolvedSame);
  chk('Game.loadLevel 收到每日挑战对象', step5.gameLevelSame);
  chk('关卡成功启动进入倒计时', step5.stateOk, 'state=' + step5.state);
  chk('HUD 显示每日挑战·简单', /每日挑战·简单/.test(step5.hudLevel || ''), step5.hudLevel);
  chk('启动后难度弹窗保持隐藏', step5.modalHidden);

  // 6) 结果页对每日挑战的显示兼容
  const step6 = JSON.parse(await ev(`(function(){
    var app = MF.App;
    var lv = app._pendingLevelId;
    app._onGameResult({level: lv, score: 120, stars: 2, hitCount: 3, totalSegs: 5, rate: 0.6, duration: 90});
    return JSON.stringify({
      stamp: document.getElementById('result-stamp').textContent,
      geoName: document.getElementById('result-geo-name').textContent,
      nextHidden: document.getElementById('btn-next').style.display === 'none'
    });
  })()`));
  chk('结果页不显示「第 0 站」', !/第 0 站/.test(step6.stamp), step6.stamp);
  chk('结果页名称不含空季标签', !/ · $/.test(step6.geoName), step6.geoName);
  chk('每日挑战不显示下一关按钮', step6.nextHidden);

  const realErrors = errors.filter(e => !/favicon|Failed to load resource/i.test(e));
  chk('页面无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

  console.log(`\n=== 结果：${pass} PASS / ${fail} FAIL ===`);
  boot.cleanup();
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('FATAL', e);
  boot.cleanup();
  process.exit(2);
});
