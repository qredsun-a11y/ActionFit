/**
 * shot-level-backdrops.cjs —— 取景：产品背景 + 产品奖励点（L3 headless，零真人）
 * ---------------------------------------------------------------------------
 * 输出：
 *   tools/qa/screen-captures/level-backdrops-now.png   10 关对照大图
 *   tools/qa/screen-captures/level-backdrops-now.json 逐关对比度数据
 *
 * 用法：node tools/qa/shot-level-backdrops.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const cap = require('./level-bg-capture.cjs');

const OUT_PNG = path.join(__dirname, 'screen-captures', 'level-backdrops-now.png');
const OUT_JSON = path.join(__dirname, 'screen-captures', 'level-backdrops-now.json');

(async () => {
  const r = await cap.capture('product');
  const titles = r.rows.map(x => ({
    full: x.fullName,
    sub: (x.backdrop === 'bitmap' ? '位图地标' : '程序化回退') + '：' + x.bgColor
  }));
  const url = await cap.montage(r.base, r.pngs,
    '关卡背景（产品 drawScene） × 奖励点（产品 rp.draw）',
    '10 关同屏实拍 · 舞台 540×1008 · 真机 fixture 驱动 · 前 6 关位图地标，后 4 关仍程序化',
    titles);
  fs.writeFileSync(OUT_PNG, Buffer.from(url.split(',')[1], 'base64'));
  fs.writeFileSync(OUT_JSON, JSON.stringify(r.rows, null, 2), 'utf8');

  console.log('\n══ 战斗区背景 vs 奖励点对比度 ══');
  console.log('关卡'.padEnd(16) + '背景来源   饱和   亮度   单层青描边 p10/中位  <3:1占比  红提示<3:1');
  r.rows.forEach(x => {
    console.log(
      x.fullName.padEnd(14) +
      (x.backdrop === 'bitmap' ? '位图  ' : '程序化').padEnd(8) +
      String(x.meanSat).padStart(6) +
      String(x.meanLum).padStart(7) +
      (String(x.single.p10) + '/' + String(x.single.median)).padStart(16) +
      String(x.single.below3 + '%').padStart(11) +
      String(x.red.below3 + '%').padStart(11));
  });
  console.log('\n[shot]', OUT_PNG);
  require('./cdp-boot.cjs').cleanup();
  process.exit(0);
})().catch(e => { console.error('FATAL', e); require('./cdp-boot.cjs').cleanup(); process.exit(2); });
