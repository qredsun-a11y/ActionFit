/**
 * verify-no-2d-fallback.cjs —— 校验 GLB 模式下绝不闪现 2D 立绘（L3 headless，零真人）
 * ---------------------------------------------------------------------------
 * 场景：GLB 已就绪但 3D 层被隐藏（_visible=false），game._render() 走 use3D=false
 *       调用 _drawCharacter()；按 9ff5493 的产品意图，此时应只画 3D 占位图
 *       avatar-3d-*.png，绝不能画 avatar-male.png / avatar-female.png 2D 立绘。
 * 用法：node tools/qa/verify-no-2d-fallback.cjs
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const { sleep } = boot;

(async () => {
  const base = await boot.ensure({ base: boot.DEFAULT_BASE, pageUrl: boot.DEFAULT_PAGE });
  const c = await boot.connect(base, { urlMatch: /8765|8443/ });
  await c.send('Runtime.enable');
  await c.send('Page.enable');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 540, height: 1080, deviceScaleFactor: 1, mobile: true });
  await c.send('Page.navigate', { url: boot.DEFAULT_PAGE });
  await sleep(3500);
  for (let i = 0; i < 40; i++) {
    if (await c.ev('(function(){return !!(window.MF && MF.App && MF.App.game);})()')) break;
    await sleep(250);
  }

  await c.ev(`(function(){
    var g = MF.App.game;
    g.initAvatarImages();
    return true;
  })()`);

  // 等两张占位图 + 两张立绘都加载完
  let ok = false;
  for (let i = 0; i < 40; i++) {
    await sleep(150);
    ok = await c.ev(`(function(){var g=MF.App.game;return !!(g._avatar3dImgs.male&&g._avatar3dImgs.female&&g._avatarReady);})()`);
    if (ok) break;
  }
  if (!ok) throw new Error('_avatar3dImgs / _avatarImgs 未加载完成');

  const result = await c.ev(`(function(){
    var g = MF.App.game, cv = g.canvas;
    var ctx = cv.getContext('2d');
    var srcs = [];
    var orig = ctx.drawImage;
    ctx.drawImage = function(img){ srcs.push(String(img && img.src || '')); return orig.apply(this, arguments); };
    // 模拟 GLB 已就绪但 3D 层被隐藏（_hideAvatar3D 后）
    var origUse = MF.useGLBAvatar;
    MF.useGLBAvatar = true;
    g._drawCharacter(cv.clientWidth || 540, cv.clientHeight || 1008);
    ctx.drawImage = orig;
    MF.useGLBAvatar = origUse;
    return JSON.stringify({
      srcs: srcs,
      has2D: srcs.some(function(s){ return /avatar-(male|female)\.png/.test(s); }),
      has3DPlaceholder: srcs.some(function(s){ return /avatar-3d-(male|female)\.png/.test(s); }),
      img3dLoaded: !!(g._avatar3dImgs.male && g._avatar3dImgs.female),
      img2dLoaded: !!g._avatarReady
    });
  })()`);
  const r = JSON.parse(result);
  console.log('[drawImage srcs]', r.srcs.join(' | ') || '(none)');
  console.log('[2D 立绘]', r.has2D ? '✗ 出现' : '✓ 未出现',
              '| [3D 占位图]', r.has3DPlaceholder ? '✓ 出现' : '✗ 未出现');

  // 再覆盖「占位图未加载完」场景：宁可留空，也不闪 2D
  const empty = await c.ev(`(function(){
    var g = MF.App.game, cv = g.canvas, ctx = cv.getContext('2d');
    var keep = g._avatar3dImgs.male;
    delete g._avatar3dImgs.male;
    var srcs = [], orig = ctx.drawImage;
    ctx.drawImage = function(img){ srcs.push(String(img && img.src || '')); return orig.apply(this, arguments); };
    var origUse = MF.useGLBAvatar; MF.useGLBAvatar = true;
    g._drawCharacter(cv.clientWidth || 540, cv.clientHeight || 1008);
    ctx.drawImage = orig; MF.useGLBAvatar = origUse;
    g._avatar3dImgs.male = keep;
    return JSON.stringify(srcs);
  })()`);
  const emptySrcs = JSON.parse(empty);
  const emptyOk = emptySrcs.every(s => !/avatar-(male|female)\.png/.test(s));
  console.log('[占位图未就绪]', emptySrcs.length === 0 && emptyOk ? '✓ 留空，无 2D 闪现' : '✗ ' + emptySrcs.join(' | '));

  const pass = !r.has2D && r.has3DPlaceholder && emptySrcs.length === 0 && emptyOk;
  console.log(pass ? '✅ NO 2D FALLBACK PASS' : '❌ FAIL');
  boot.cleanup();
  process.exit(pass ? 0 : 1);
})().catch(e => { console.error('FATAL', e); boot.cleanup(); process.exit(2); });
