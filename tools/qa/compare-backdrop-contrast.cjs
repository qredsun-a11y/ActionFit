/**
 * compare-backdrop-contrast.cjs —— 关卡背景改造前后同口径对照（L3 headless，零真人）
 * ---------------------------------------------------------------------------
 * 目的：用同一套对比度口径量出「改造前（程序化回退）」与「改造后（位图地标）」的差值，
 *      避免拿不同口径的数字互相比较。
 *
 * 做法：同一页面先正常取景（走位图），再把 level.scene.img 置空强制走程序化回退取景，
 *      两轮都用同一套指标（战斗区占比 + 逐点邻域对比度）。
 *
 * 输出：
 *   tools/qa/screen-captures/backdrop-before-after.png   前后并排对照大图
 *   tools/qa/screen-captures/backdrop-before-after.json  逐关逐点前后数据
 *
 * 用法：node tools/qa/compare-backdrop-contrast.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const cap = require('./level-bg-capture.cjs');

const OUT_PNG = path.join(__dirname, 'screen-captures', 'backdrop-before-after.png');
const OUT_JSON = path.join(__dirname, 'screen-captures', 'backdrop-before-after.json');

// 点位分组：foot=判定门槛（脚下），air=已知缺陷（空中）
// group 取值来自 js/reward-points.js：foot / low / leftUpper / rightUpper / bothUpper / sidePair / high
const FOOT_GROUPS = ['foot', 'low'];
const AIR_GROUPS = ['leftUpper', 'rightUpper', 'bothUpper', 'sidePair', 'high'];

function groupAvg(row, groups) {
  const vals = row.points.filter(p => groups.includes(p.group)).map(p => p.contrast);
  if (!vals.length) return null;
  return +(vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2);
}

(async () => {
  console.log('[1/2] 取景：改造后（位图地标）…');
  const after = await cap.capture('product');

  console.log('[2/2] 取景：改造前（强制程序化回退）…');
  const before = await cap.capture('product', { forceProcedural: true });

  const rows = after.rows.map((a, i) => {
    const b = before.rows[i];
    return {
      id: a.id, fullName: a.fullName,
      backdrop: a.backdrop,
      before: {
        bgBelow3: b.single.below3, redBelow3: b.red.below3,
        foot: groupAvg(b, FOOT_GROUPS), air: groupAvg(b, AIR_GROUPS)
      },
      after: {
        bgBelow3: a.single.below3, redBelow3: a.red.below3,
        foot: groupAvg(a, FOOT_GROUPS), air: groupAvg(a, AIR_GROUPS)
      }
    };
  });

  console.log('\n══ 改造前（程序化）→ 改造后（位图地标）══');
  console.log('关卡'.padEnd(15) + '背景源   脚下类对比度        空中类对比度        战斗区<3:1占比');
  rows.forEach(r => {
    const mark = (v) => (v === null ? '  n/a' : String(v).padStart(6));
    console.log(
      r.fullName.padEnd(13) +
      (r.backdrop === 'bitmap' ? '位图' : '程序化').padEnd(8) +
      mark(r.before.foot) + ' → ' + mark(r.after.foot) + '   ' +
      mark(r.before.air) + ' → ' + mark(r.after.air) + '   ' +
      String(r.before.bgBelow3 + '%').padStart(6) + ' → ' +
      String(r.after.bgBelow3 + '%').padStart(6));
  });

  // 并排对照图：每关「改造前 | 改造后」
  const pngs = [];
  const titles = [];
  rows.forEach((r, i) => {
    pngs.push(before.pngs[i]);
    titles.push({ full: r.fullName, sub: '改造前 · 程序化回退' });
    pngs.push(after.pngs[i]);
    titles.push({ full: '', sub: '改造后 · 位图地标' });
  });
  const url = await cap.montage(before.base, pngs,
    '关卡背景改造前后对照（产品 drawScene × 产品 rp.draw）',
    '同一页面、同一指标、同一 fixture：左=改造前程序化背景，右=改造后位图地标背景',
    titles, 4);
  fs.writeFileSync(OUT_PNG, Buffer.from(url.split(',')[1], 'base64'));
  fs.writeFileSync(OUT_JSON, JSON.stringify(rows, null, 2), 'utf8');

  console.log('\n[shot]', OUT_PNG);
  require('./cdp-boot.cjs').cleanup();
  process.exit(0);
})().catch(e => { console.error('FATAL', e); require('./cdp-boot.cjs').cleanup(); process.exit(2); });
