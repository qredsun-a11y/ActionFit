/** 分析昨天真机 fixture 中手腕关节与点位的实际距离（真人系 vs 模型投影系） */
'use strict';
const fs = require('fs');
const path = require('path');
const core = require('./foot-eval-core.cjs');
const src = fs.readFileSync(path.resolve(__dirname, '../../js/reward-points.js'), 'utf8');
const POINTS = [];
const re = /\{\s*id:\s*'([^']+)',\s*group:\s*'[^']+',\s*anchor:\s*'([^']+)',\s*joint:\s*(J\.\w+|'[^']+'),\s*dx:\s*([-\d.]+),\s*dy:\s*([-\d.]+),\s*rx:\s*([-\d.]+),\s*ry:\s*([-\d.]+)/g;
let m;
while ((m = re.exec(src))) {
  POINTS.push({ id: m[1], anchor: m[2], joint: m[3].replace(/^J\./, '').replace(/'/g, ''), dx: +m[4], dy: +m[5], rx: +m[6], ry: +m[7] });
}
const JKEY = { LW: 'LW', RW: 'RW', LA: 'LA', RA: 'RA', NOSE: 'NOSE', hipMid: 'hipMid' };
const MIRROR = { LW: 'RW', RW: 'LW', LA: 'RA', RA: 'LA' };

const CASES = [
  { action: 'leftraise', ids: ['leftUpper', 'rightUpper'] },
  { action: 'rightraise', ids: ['rightUpper', 'leftUpper'] },
  { action: 'bothraise', ids: ['bothLeftUp', 'bothRightUp'] },
  { action: 'armstretch', ids: ['leftSide', 'rightSide'] },
];
for (const c of CASES) {
  const fx = core.loadFixture(c.action);
  const cls = core.classify(fx);
  const lay = core.lockLayout(cls, fx, 'real');
  console.log('\n=== ' + c.action + ' scale=' + lay.scale.toFixed(3) + ' torsoBase=' +
    JSON.stringify({ x: +lay.torsoBase.x.toFixed(3), y: +lay.torsoBase.y.toFixed(3) }) + ' ===');
  for (const id of c.ids) {
    const p = POINTS.find(x => x.id === id);
    const pos = core.pointPos(p, lay);
    for (const mode of ['real', 'mirrored']) {
      let minD = Infinity, best = null;
      for (const f of cls.action) {
        const key = (mode === 'mirrored' && MIRROR[p.joint]) ? MIRROR[p.joint] : p.joint;
        const j = core.jointOf(f, key, mode === 'real' ? 'real' : 'model');
        if (!j) continue;
        const s = pos.s;
        const d = Math.hypot((j.x - pos.x) / (p.rx * s), (j.y - pos.y) / (p.ry * s));
        if (d < minD) { minD = d; best = { jx: +j.x.toFixed(3), jy: +j.y.toFixed(3), t: f.t }; }
      }
      console.log('  ' + id.padEnd(12) + ' pos=(' + pos.x.toFixed(3) + ',' + pos.y.toFixed(3) + ') s=' + pos.s.toFixed(3)
        + '  ' + mode.padEnd(9) + ' minDist=' + minD.toFixed(3) + '  joint=' + JSON.stringify(best));
    }
  }
}
