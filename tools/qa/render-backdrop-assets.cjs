/**
 * render-backdrop-assets.cjs —— 由美术母版渲染关卡位图背景（L3 headless，零真人）
 * ---------------------------------------------------------------------------
 * 母版：tools/qa/backdrop-art.js（每关一套天空/地面配色 + 地区地标建筑）
 * 产物：assets/backgrounds/<levelId>.webp（1080×1440，WebP q0.82）
 *
 * 地平线固定在图高 62%（母版与运行时共用该值），运行时按此锚定到舞台 64% 高度，
 * 保证不同机型、不同纵横比下地平线与 3D 角色站位一致。
 *
 * 用法：node tools/qa/render-backdrop-assets.cjs
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const fs = require('fs');
const path = require('path');

const PAGE_URL = process.env.PAGE_URL || boot.DEFAULT_PAGE;
const OUT_DIR = path.join(__dirname, '..', '..', 'assets', 'backgrounds');
const IW = 1080, IH = 1440;
const QUALITY = 0.82;
// 先做前 6 关 Demo（后 4 关仍用程序化背景）
const LEVELS = ['hainan', 'donghai', 'jiangnan', 'guilin', 'huabei', 'xibei'];

(async () => {
  const base = await boot.ensure({ base: boot.DEFAULT_BASE, pageUrl: PAGE_URL });
  const { send, ev, errors } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url: PAGE_URL });
  await boot.sleep(3000);

  const artSrc = fs.readFileSync(path.join(__dirname, 'backdrop-art.js'), 'utf8');
  await ev(artSrc);
  if (!(await ev("(function(){return !!(window.MF && MF.BackdropArt)})()"))) {
    console.error('美术母版注入失败');
    boot.cleanup(); process.exit(2);
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });

  let total = 0;
  for (const id of LEVELS) {
    const dataUrl = await ev(`(function(){
      var lv = MF.Levels.get(${JSON.stringify(id)});
      if (!lv) return '';
      var c = document.createElement('canvas');
      c.width = ${IW}; c.height = ${IH};
      var x = c.getContext('2d');
      MF.BackdropArt.drawBackdrop(x, c.width, c.height, lv);
      return c.toDataURL('image/webp', ${QUALITY});
    })()`);
    if (!dataUrl || !dataUrl.startsWith('data:image/webp')) {
      console.error('渲染失败:', id, dataUrl.slice(0, 40));
      continue;
    }
    const buf = Buffer.from(dataUrl.split(',')[1], 'base64');
    const out = path.join(OUT_DIR, id + '.webp');
    fs.writeFileSync(out, buf);
    total += buf.length;
    console.log(`  ${id}.webp  ${(buf.length / 1024).toFixed(0)} KB`);
  }
  console.log(`\n合计 ${(total / 1024).toFixed(0)} KB → ${OUT_DIR}`);

  const realErrors = errors.filter(e => !/favicon|Failed to load resource/i.test(e));
  if (realErrors.length) console.log('页面异常:', realErrors.slice(0, 3).join(' | '));
  boot.cleanup();
  process.exit(0);
})().catch(e => { console.error('FATAL', e); boot.cleanup(); process.exit(2); });
