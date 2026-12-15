/**
 * jump 判定单元测试（headless，合成跳跃）
 * 用法：node tools/qa/test-jump-detect.cjs
 *
 * 跳跃模型：髋部 y 在起跳→顶点→落地过程中先变小（升高）再变大（回落），
 * 叠加肩/膝/踝的同向位移，模拟一个完整跳跃周期。
 * 关键点：跳跃周期长度随真实帧率变化（手机 13~25fps），本测试用不同周期长度
 * 覆盖 13~25fps。判定实现 2026-12-16 重做为「滑动窗口谷点检测」：带时间戳髋部
 * 序列找局部谷点(顶点)，谷前有上升、谷后有回落、时间冷却防重复；连续跳时每跳
 * 各自成谷互不干扰（旧的「单顶点锁定+帧冷却」在连续跳时会卡死）。阈值 jumpRise
 * 从 0.20 降到 0.12，故小幅度下限用例用 0.10。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');
const sandbox = { globalThis: null, console, setTimeout, clearTimeout, Math, Date };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
// 加载顺序须与 index.html 一致：actions.js → pose.js（pose.js 依赖 MF.Actions）
for (const f of ['actions.js', 'pose.js']) {
  const s = fs.readFileSync(path.join(ROOT, 'js', f), 'utf8');
  vm.runInContext(s, sandbox, { filename: f });
}

const MF = sandbox.MF;
const D = MF.Pose.ActionDetector;

const TORSO_H = 0.19, HIP_Y = 0.55, SH_Y = HIP_Y - TORSO_H, ANK_Y = HIP_Y + TORSO_H * 2.63;

function baseLandmarks() {
  const lm = [];
  for (let i = 0; i < 33; i++) lm[i] = { x: 0.5, y: 0.5, z: 0, visibility: 0.99 };
  const put = (i, x, y) => { lm[i] = { x, y, z: 0, visibility: 0.99 }; };
  put(0, 0.5, SH_Y - TORSO_H * 0.73);
  put(11, 0.44, SH_Y); put(12, 0.56, SH_Y);
  put(13, 0.42, SH_Y + TORSO_H * 0.63); put(14, 0.58, SH_Y + TORSO_H * 0.63);
  put(15, 0.41, SH_Y + TORSO_H * 1.26); put(16, 0.59, SH_Y + TORSO_H * 1.26);
  put(23, 0.46, HIP_Y); put(24, 0.54, HIP_Y);
  put(25, 0.46, HIP_Y + TORSO_H * 0.79); put(26, 0.54, HIP_Y + TORSO_H * 0.79);
  put(27, 0.46, ANK_Y); put(28, 0.54, ANK_Y);
  return lm;
}

/** t 秒处的跳跃位移（正=上升高度，单位与躯干高同量纲） */
function jumpOffset(t, cycleS, amp) {
  const p = (t % cycleS) / cycleS;        // 0~1 周期内相位
  // 0~0.45 上升，0.45~0.6 顶点附近，0.6~1 回落
  if (p < 0.45) return amp * Math.sin((p / 0.45) * Math.PI / 2);
  if (p < 0.6) return amp;
  return amp * Math.cos(((p - 0.6) / 0.4) * Math.PI / 2);
}

function runCase(o) {
  const { target = 'jump', fps = 15, cycleS = 0.9, amp = TORSO_H * 0.35, seconds = 6, jumpEvery = 1.5 } = o;
  const d = new D();
  const dt = 1000 / fps;
  let t = 0;
  for (let i = 0; i < 20; i++) d.feed(baseLandmarks(), i * dt);   // 静止校准
  d.setTargetAction(target);
  const hits = [];
  d.onAction = (a) => { if (a !== 'none') hits.push({ a, t: t / 1000 }); };
  const n = Math.round(seconds * fps);
  for (let i = 0; i < n; i++) {
    t += dt;
    const phase = (t / 1000) % jumpEvery;
    const off = (phase < cycleS) ? jumpOffset(phase, cycleS, amp) : 0;   // 跳跃占空比
    const dy = -off;      // y 变小 = 升高
    const lm = baseLandmarks();
    for (const i of [0, 11, 12, 23, 24, 25, 26, 27, 28]) lm[i].y += dy;
    d.feed(lm, 1000 + t);
  }
  return { hits: hits.length, first: hits.length ? +hits[0].t.toFixed(2) : null, last: hits.length ? hits[hits.length - 1].a : null };
}

const CASES = [
  { name: 'jump-13fps/0.9s周期', fps: 13, cycleS: 0.9, expect: 'jump' },
  { name: 'jump-15fps/0.8s周期', fps: 15, cycleS: 0.8, expect: 'jump' },
  { name: 'jump-20fps/0.7s周期', fps: 20, cycleS: 0.7, expect: 'jump' },
  { name: 'jump-25fps/0.6s周期', fps: 25, cycleS: 0.6, expect: 'jump' },
  { name: 'jump-慢跳(1.1s周期)', fps: 15, cycleS: 1.1, expect: 'jump' },
  // 🔧 2026-12-16 状态机重做后阈值 jumpRise=0.12（原0.20）：下限小幅度用例 0.15→0.10
  { name: 'jump-小幅度(0.10躯干高,低于阈值0.12→不算跳)', fps: 15, cycleS: 0.9, amp: TORSO_H * 0.10, expect: 'none' },
  { name: 'jump-刚过阈值(0.25躯干高)', fps: 15, cycleS: 0.9, amp: TORSO_H * 0.25, expect: 'jump' },
  { name: 'jump-大跳(0.8躯干高)', fps: 15, cycleS: 0.9, amp: TORSO_H * 0.8, expect: 'jump' },
  { name: '不跳(应none)', fps: 15, cycleS: 0, expect: 'none' },
  { name: 'jump信号打walk目标(不应walk)', fps: 15, cycleS: 0.9, target: 'walk', expect: 'none' },
];

console.log('=== jump 判定测试 ===');
let fails = 0;
for (const c of CASES) {
  const r = runCase(c);
  const got = r.hits > 0 ? r.last : 'none';
  const ok = got === c.expect;
  if (!ok) fails++;
  console.log(c.name.padEnd(30), `hits=${String(r.hits).padStart(3)}`, `first=${String(r.first).padStart(5)}`,
    ` ${got} (期望 ${c.expect}) ${ok ? 'OK' : '<<< FAIL'}`);
}
console.log(`\n失败 ${fails} / ${CASES.length}`);
process.exit(fails ? 1 : 0);
