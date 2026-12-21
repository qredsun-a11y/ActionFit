/**
 * verify-head-pitch-mapping.cjs —— 离线验证「头部俯仰 + 左右映射」两处修复（L2）
 * ============================================================
 * 无需浏览器、无需真人、无需摄像头。检查 js/avatar-glb.js 的静态配置，
 * 并用 tools/qa/fixtures/stand-*.json 复现「修复前头被压低」的几何根因。
 *
 * 用法：node tools/qa/verify-head-pitch-mapping.cjs
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'js/avatar-glb.js'), 'utf8');

const R = { pass: 0, fail: 0 };
const chk = (name, ok, detail) => {
  ok ? R.pass++ : R.fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
};

// 截取 BONE_MAP 定义块
const bmStart = SRC.indexOf('const BONE_MAP');
const bmEnd = SRC.indexOf('};', bmStart);
const BM = SRC.slice(bmStart, bmEnd);

console.log('=== 1. 头部俯仰修复 ===');

// 1a. head/neck 必须已从驱动表移除（声明性出现允许，但不得作为映射项）
const headAsMap = /mixamorigHead\s*:\s*\[/.test(BM);
const neckAsMap = /mixamorigNeck\s*:\s*\[/.test(BM);
chk('mixamorigHead 已从 BONE_MAP 驱动项移除', !headAsMap);
chk('mixamorigNeck 已从 BONE_MAP 驱动项移除', !neckAsMap);

// 1b. updateFromPose 里必须把头颈【世界朝向】锁定到 bind（local = parentWorld⁻¹ ⊗ bindWorld）
//     只复位 localQuat 不够：父骨骼 spine2 被真人骨架带动前倾会传导到头（实测多低头14°）
const hasReset = /mixamorigNeck'\,\s*'mixamorigHead'/.test(SRC)
  && /parentQ\.invert\(\)\.multiply\(hr\.quat\)/.test(SRC);
chk('头颈世界朝向锁定到 bind (parentWorld⁻¹⊗bindWorld)', hasReset);

// 1b2. 面部正视：rotationOffset.x 三处均为 0（头骨锁定后 0=平视）
const rotXs = [...SRC.matchAll(/rotationOffset:\s*\{\s*x:\s*(-?[\d.]+)/g)].map(m => parseFloat(m[1]));
chk('rotationOffset.x 三处均为 0（面部平视）', rotXs.length >= 3 && rotXs.every(v => v === 0), JSON.stringify(rotXs));

// 1c. ANCHOR_Y 必须保持 0.95（不是被误用来调俯仰）
const ay = SRC.match(/ANCHOR_Y:\s*([\d.]+)/);
chk('ANCHOR_Y 保持 0.95（整体平移锚点非俯仰）', ay && parseFloat(ay[1]) === 0.95, ay && ay[1]);

// 1d. 用 fixture 复现根因：修复前 [肩中点→鼻尖] 的深度差会把头压向前下方
const SCALE = 3.0, DEPTH = 0.35, ANCHOR_Y = 0.95;
const my = q => (ANCHOR_Y - q.y) * SCALE;
const mz = q => -(q.z || 0) * SCALE * DEPTH;
const tilt = (lm) => {
  const sh = { y: (lm[11].y + lm[12].y) / 2, z: ((lm[11].z || 0) + (lm[12].z || 0)) / 2 };
  const dy = my(lm[0]) - my(sh);   // 鼻尖更高 → 正
  const dz = mz(lm[0]) - mz(sh);   // 鼻尖更靠模型 +Z → 正
  // bind 方向≈世界竖直 +Y；目标 dir=(0,dy,dz)；夹角=atan(dz/dy)
  return Math.atan2(Math.abs(dz), Math.abs(dy)) * 180 / Math.PI;
};
const load = f => JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/qa/fixtures/', f), 'utf8')).landmarks;
const near = load('stand-a.json'), far = load('stand-far.json');
const tiltNear = tilt(near), tiltFar = tilt(far);
console.log(`     修复前几何: 近景前倾=${tiltNear.toFixed(1)}°  远景前倾=${tiltFar.toFixed(1)}°`);
chk('根因复现：远景(1.5-2m)前倾角 > 近景', tiltFar > tiltNear,
    `${tiltFar.toFixed(1)}° > ${tiltNear.toFixed(1)}°`);
chk('根因复现：远景前倾角显著 (>40°)，足以造成"低头"观感', tiltFar > 40, `${tiltFar.toFixed(1)}°`);
console.log('     修复后: 头颈不吃该向量 → 恒定保持 bind 正视，前倾角不再随距离变化');

console.log('=== 2. 左右镜像映射修复 ===');
// 上肢：真人右→模型左，真人左→模型右
chk('模型左臂 ← 真人右肩右肘 (L.RS,L.RE)', /mixamorigLeftArm\s*:\s*\[L\.RS,\s*L\.RE\]/.test(BM));
chk('模型左前臂 ← 真人右肘右腕 (L.RE,L.RW)', /mixamorigLeftForeArm\s*:\s*\[L\.RE,\s*L\.RW\]/.test(BM));
chk('模型右臂 ← 真人左肩左肘 (L.LS,L.LE)', /mixamorigRightArm\s*:\s*\[L\.LS,\s*L\.LE\]/.test(BM));
chk('模型右前臂 ← 真人左肘左腕 (L.LE,L.LW)', /mixamorigRightForeArm\s*:\s*\[L\.LE,\s*L\.LW\]/.test(BM));
// 下肢：同样交叉
chk('模型左大腿 ← 真人右髋右膝 (L.RH,L.RK)', /mixamorigLeftUpLeg\s*:\s*\[L\.RH,\s*L\.RK\]/.test(BM));
chk('模型右大腿 ← 真人左髋左膝 (L.LH,L.LK)', /mixamorigRightUpLeg\s*:\s*\[L\.LH,\s*L\.LK\]/.test(BM));
chk('模型左小腿 ← 真人右膝右踝 (L.RK,L.RA)', /mixamorigLeftLeg\s*:\s*\[L\.RK,\s*L\.RA\]/.test(BM));
chk('模型右小腿 ← 真人左膝左踝 (L.LK,L.LA)', /mixamorigRightLeg\s*:\s*\[L\.LK,\s*L\.LA\]/.test(BM));

console.log(`\n=== 结果: ${R.pass} PASS / ${R.fail} FAIL ===`);
if (R.fail) process.exitCode = 1;
