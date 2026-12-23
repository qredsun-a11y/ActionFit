/**
 * verify-scene-contrast.cjs —— 关卡背景 × 奖励点 对比度验收（L3 headless，零真人）
 * ---------------------------------------------------------------------------
 * 验收口径：
 *   ① 素材齐备：前 6 关都有 scene.img，且 assets/backgrounds/<id>.webp 真实存在；
 *   ② 地平线锚定：运行时把「图内地平线」对齐到「舞台 64% 高度」（源码断言）；
 *   ③ **脚下类奖励点**（左/右脚点、低点）在各自邻域内对比度 ≥ 3:1 —— 这是判定门槛，
 *      亮青描边只有在背景亮度 ≤0.145 时才可能达到（旧程序化背景地面是深藏青，4.44）；
 *   ④ 空中类奖励点（上举点/高点/展臂点）当前是**已知缺陷**（背景亮 + 单层亮青描边，
 *      对比度约 1.1~1.3），只做记录不作为失败条件 —— 修法是奖励点改双描边
 *      （深色外圈 + 亮青主圈 + 白芯），本轮按用户决定暂不改。
 *
 * 用法：node tools/qa/verify-scene-contrast.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const cap = require('./level-bg-capture.cjs');

const ROOT = path.join(__dirname, '..', '..');
const DEMO = ['hainan', 'donghai', 'jiangnan', 'guilin', 'huabei', 'xibei'];
const GROUND_POINTS = ['leftFoot', 'rightFoot', 'lowCenter'];
const THRESHOLD = 3.0;

(async () => {
  const failures = [];
  const notes = [];

  // ① 素材齐备（源码 + 磁盘）
  const levelsSrc = fs.readFileSync(path.join(ROOT, 'js', 'levels.js'), 'utf8');
  const scenesSrc = fs.readFileSync(path.join(ROOT, 'js', 'scenes.js'), 'utf8');
  for (const id of DEMO) {
    const re = new RegExp(`id:\\s*'${id}'[\\s\\S]{0,600}?scene:\\s*\\{ img:\\s*'([^']+)'`);
    const m = levelsSrc.match(re);
    if (!m) { failures.push(`${id}: levels.js 缺少 scene.img 配置`); continue; }
    const abs = path.join(ROOT, m[1]);
    if (!fs.existsSync(abs)) { failures.push(`${id}: 素材缺失 ${m[1]}`); continue; }
    const size = fs.statSync(abs).size;
    if (size > 120 * 1024) failures.push(`${id}: 素材过大 ${(size / 1024).toFixed(0)}KB（上限 120KB）`);
  }
  // ② 地平线锚定源码断言
  if (!/h\s*\*\s*0\.64\s*-\s*horizonPx/.test(scenesSrc)) {
    failures.push('scenes.js: 未找到地平线锚定逻辑（h*0.64 - horizonPx）');
  }
  if (!/_battleScrim\(ctx, w, h, level\)/.test(scenesSrc)) {
    failures.push('scenes.js: 位图背景未调用 _battleScrim（战斗区压暗缺失）');
  }

  // ③ ④ 实测对比度
  const r = await cap.capture('product');
  console.log('\n══ 奖励点邻域对比度（描边 vs 该处背景，中位）══');
  console.log('关卡'.padEnd(16) + '脚下类(走/跑/蹲)      空中类(举/展/跳)');
  r.rows.forEach(row => {
    if (!DEMO.includes(row.id)) return;
    const g = row.points.filter(p => GROUND_POINTS.includes(p.id));
    const a = row.points.filter(p => !GROUND_POINTS.includes(p.id));
    const gs = g.map(p => `${p.id.slice(0, 9)}=${p.contrast.toFixed(2)}`).join(' ');
    const as = a.map(p => `${p.id.slice(0, 9)}=${p.contrast.toFixed(2)}`).join(' ');
    console.log(row.fullName.padEnd(14) + gs.padEnd(24) + as);
    g.forEach(p => {
      if (p.contrast < THRESHOLD) {
        failures.push(`${row.fullName} ${p.id}: 邻域对比度 ${p.contrast} < ${THRESHOLD}`);
      }
    });
    const worstAir = Math.min(...a.map(p => p.contrast));
    if (worstAir < 3) {
      notes.push(`${row.fullName}: 空中类奖励点对比度 ${worstAir.toFixed(2)}（已知缺陷，需奖励点改双描边）`);
    }
  });

  console.log('\n' + (notes.length ? '已知缺陷（不计入失败）：\n  · ' + notes.join('\n  · ') : '无已知缺陷'));
  if (failures.length) {
    console.log('\n失败项：');
    failures.forEach(f => console.log('  ✗ ' + f));
    require('./cdp-boot.cjs').cleanup();
    process.exit(1);
  }
  console.log('\n✅ 场景对比度验收通过');
  require('./cdp-boot.cjs').cleanup();
  process.exit(0);
})().catch(e => { console.error('FATAL', e); require('./cdp-boot.cjs').cleanup(); process.exit(2); });
