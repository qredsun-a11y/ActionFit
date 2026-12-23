/**
 * mock-level-landmarks.cjs —— 方案原型取景：地标背景 × 两种奖励点样式（L3 headless，零真人）
 * ---------------------------------------------------------------------------
 * 输出：
 *   tools/qa/screen-captures/level-landmarks-mock-a.png  地标背景 + 现状奖励点
 *   tools/qa/screen-captures/level-landmarks-mock-b.png  地标背景 + 双描边奖励点
 *   tools/qa/screen-captures/level-landmarks-mock.json  逐关对比度数据
 *
 * 用法：node tools/qa/mock-level-landmarks.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const cap = require('./level-bg-capture.cjs');

const OUT_A = path.join(__dirname, 'screen-captures', 'level-landmarks-mock-a.png');
const OUT_B = path.join(__dirname, 'screen-captures', 'level-landmarks-mock-b.png');
const OUT_JSON = path.join(__dirname, 'screen-captures', 'level-landmarks-mock.json');

(async () => {
  const a = await cap.capture('mock');
  const titlesA = a.rows.map(x => ({ full: x.fullName, sub: '新地标背景 + 现状奖励点' }));
  const urlA = await cap.montage(a.base, a.pngs,
    '方案 A：地区地标背景 × 现状奖励点（单层亮青描边）',
    '背景换成各地地标剪影，奖励点仍是产品原样式',
    titlesA);
  fs.writeFileSync(OUT_A, Buffer.from(urlA.split(',')[1], 'base64'));

  const b = await cap.capture('mockHalo');
  const titlesB = b.rows.map(x => ({ full: x.fullName, sub: '新地标背景 + 双描边奖励点' }));
  const urlB = await cap.montage(b.base, b.pngs,
    '方案 B：地区地标背景 × 双描边奖励点（深色外圈 + 亮青主圈 + 白芯）',
    '在方案 A 基础上给激活点加深色外圈与白色内核',
    titlesB);
  fs.writeFileSync(OUT_B, Buffer.from(urlB.split(',')[1], 'base64'));

  fs.writeFileSync(OUT_JSON, JSON.stringify({ mock: a.rows, mockHalo: b.rows }, null, 2), 'utf8');

  console.log('\n══ 战斗区「描边与背景对比度 ≥ 3:1」的像素占比 ══');
  console.log('关卡'.padEnd(16) + '单层亮青描边  双描边(任一层可分)');
  a.rows.forEach((x, i) => {
    const y = b.rows[i];
    console.log(
      x.fullName.padEnd(14) +
      String((100 - x.single.below3).toFixed(1) + '%').padStart(13) +
      String((100 - y.dual.below3).toFixed(1) + '%').padStart(18));
  });
  console.log('\n[shot]', OUT_A);
  console.log('[shot]', OUT_B);
  require('./cdp-boot.cjs').cleanup();
  process.exit(0);
})().catch(e => { console.error('FATAL', e); require('./cdp-boot.cjs').cleanup(); process.exit(2); });
