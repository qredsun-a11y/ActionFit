/**
 * verify-points-fixture-schema.cjs —— points-v1 fixture 结构验收（纯 Node，零浏览器零真人）
 * =============================================================================
 * 校验 points-v1 fixture：
 *   1. format === 'points-v1'、pointCount === 33
 *   2. 每帧 p 为 33 点 [x,y,z,vis]，数值有效
 *   3. 每帧 proj 含 7 个关节（NOSE/LW/RW/LA/RA/hipMid/shoulderMid）且 {x,y} 有效
 *   4. 每帧 anchor 含 3 个锚点（torsoBase/groundBase/ankleMid）且 {x,y} 有效
 *   5. 投影覆盖率 >= 90%（真人做动作时模型 ready，投影不该大面积缺失）
 *
 * 用法：
 *   node tools/qa/verify-points-fixture-schema.cjs                     # 扫 fixtures/points-*.json
 *   node tools/qa/verify-points-fixture-schema.cjs --fixture=<路径>     # 单个文件
 *   node tools/qa/verify-points-fixture-schema.cjs --selftest           # 内建正反例自检
 */
'use strict';
const fs = require('fs');
const path = require('path');
const FIXDIR = path.join(__dirname, 'fixtures');

const PROJ_KEYS = ['NOSE', 'LW', 'RW', 'LA', 'RA', 'hipMid', 'shoulderMid'];
const ANCHOR_KEYS = ['torsoBase', 'groundBase', 'ankleMid'];
const MIN_COVERAGE = 0.9;

const validXY = o => o && Number.isFinite(o.x) && Number.isFinite(o.y);

function verifyFixture(fx) {
  const errs = [];
  if (fx.format !== 'points-v1') errs.push('format != points-v1 (' + fx.format + ')');
  if (fx.pointCount !== 33) errs.push('pointCount != 33 (' + fx.pointCount + ')');
  const frames = fx.frames || [];
  if (!frames.length) errs.push('frames 为空');

  let projCount = 0, pBad = 0, projBad = 0, anchorBad = 0;
  frames.forEach((f, i) => {
    const p = f.p;
    if (!Array.isArray(p) || p.length !== 33 || p.some(q => !Array.isArray(q) || q.length < 2 || !Number.isFinite(q[0]) || !Number.isFinite(q[1]))) pBad++;
    const pr = f.proj;
    if (pr && ANCHOR_KEYS.every(k => validXY((f.anchor || {})[k]))) projCount++;
    if (!pr || PROJ_KEYS.some(k => !validXY(pr[k]))) projBad++;
    if (!f.anchor || ANCHOR_KEYS.some(k => !validXY(f.anchor[k]))) anchorBad++;
  });
  const coverage = frames.length ? projCount / frames.length : 0;
  if (pBad) errs.push('p 非法帧 ' + pBad);
  if (projBad) errs.push('proj 缺关节帧 ' + projBad);
  if (anchorBad) errs.push('anchor 缺锚点帧 ' + anchorBad);
  if (coverage < MIN_COVERAGE) errs.push('投影覆盖率 ' + (coverage * 100).toFixed(1) + '% < ' + (MIN_COVERAGE * 100) + '%');

  return { ok: errs.length === 0, errs, frames: frames.length, pBad, projBad, anchorBad, coverage };
}

function selftest() {
  const good = { format: 'points-v1', pointCount: 33, frames: [] };
  for (let i = 0; i < 5; i++) {
    good.frames.push({
      t: i, still: i < 2,
      p: Array.from({ length: 33 }, (_, j) => [0.1 + j * 0.01, 0.2 + j * 0.01, 0, 1]),
      proj: Object.fromEntries(PROJ_KEYS.map(k => [k, { x: 0.5, y: 0.5 }])),
      anchor: Object.fromEntries(ANCHOR_KEYS.map(k => [k, { x: 0.5, y: 0.8 }])),
    });
  }
  const rGood = verifyFixture(good);
  console.log('SELFTEST 正例: ' + (rGood.ok ? 'PASS' : 'FAIL (' + rGood.errs.join('; ') + ')'));

  const bad = JSON.parse(JSON.stringify(good));
  bad.frames[2].proj.LW = null;
  const rBad = verifyFixture(bad);
  const caught = !rBad.ok && rBad.projBad === 1;
  console.log('SELFTEST 反例(缺LW): ' + (caught ? 'PASS(正确拒绝)' : 'FAIL(' + rBad.errs.join('; ') + ')'));
  return rGood.ok && caught;
}

const args = process.argv.slice(2);
if (args.includes('--selftest')) {
  process.exit(selftest() ? 0 : 1);
}

let files = [];
const eqArg = args.find(a => a.indexOf('--fixture=') === 0);
const oneIdx = args.indexOf('--fixture');
if (eqArg) {
  files = [path.resolve(eqArg.slice('--fixture='.length))];
} else if (oneIdx >= 0 && args[oneIdx + 1]) {
  files = [path.resolve(args[oneIdx + 1])];
} else if (fs.existsSync(FIXDIR)) {
  files = fs.readdirSync(FIXDIR).filter(f => /^points-.*\.json$/.test(f)).map(f => path.join(FIXDIR, f));
}
if (!files.length) {
  console.error('NO_FIXTURE: 没有 points-*.json。用法加 --selftest 或 --fixture=<路径>');
  process.exit(2);
}

let fail = 0;
files.forEach(fp => {
  let fx;
  try { fx = JSON.parse(fs.readFileSync(fp, 'utf8')); }
  catch (e) { console.log('FAIL ' + path.basename(fp) + ' :: JSON 解析失败 ' + e.message); fail++; return; }
  const r = verifyFixture(fx);
  console.log((r.ok ? 'OK  ' : 'FAIL') + ' ' + path.basename(fp) +
    ' :: frames=' + r.frames + ' 覆盖率=' + (r.coverage * 100).toFixed(1) + '%' +
    (r.ok ? '' : ' :: ' + r.errs.join('; ')));
  if (!r.ok) fail++;
});
console.log('\n=== ' + (files.length - fail) + '/' + files.length + ' 通过 ===');
process.exit(fail ? 1 : 0);
