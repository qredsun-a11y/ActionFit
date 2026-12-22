/**
 * verify-all-fixtures-systems.cjs —— 8 动作昨天真机 fixture × 三种关节源全量对比（L2）
 * 用途：评估「模型投影（旧/镜像交叉）」与「真人骨架系」对全部八动作的命中与站立误触。
 * 用法：node tools/qa/verify-all-fixtures-systems.cjs
 */
'use strict';
const core = require('./foot-eval-core.cjs');
const { evalFixture } = require('./verify-arm-mirror-fixture.cjs');
const ACTIONS = ['leftraise', 'rightraise', 'bothraise', 'armstretch', 'walk', 'run', 'jump', 'squat'];
const MODES = ['old', 'mirrored', 'real'];
console.log('action      mode       hitsAct hitsStand  frameInside(action)');
for (const a of ACTIONS) {
  const fx = core.loadFixture(a);
  for (const m of MODES) {
    const r = evalFixture(fx, a, m);
    const ins = Object.keys(r.frameInside).map(id => id + ':' + r.frameInside[id].action).join(' ');
    console.log(a.padEnd(12) + m.padEnd(11) + String(r.hitsAction).padStart(5) + String(r.hitsStand).padStart(9) + '  ' + ins);
  }
  console.log('');
}
