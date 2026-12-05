/**
 * 检测循环自愈回归测试（headless，验证 stop→start 后循环能复活）
 * 用法：node tools/qa/verify-pose-restart.cjs
 *
 * 背景：原 _detectionLoop 开头是 `if (!this.running) return;`，
 *   这会**永久掐断 rAF 递归链** —— 链一断，之后即使 running 被重新置回 true，
 *   也没有任何东西会再调用 _detectionLoop()，检测彻底死掉。
 *   症状：摄像头在跑、video.readyState=4、running=true，但 lastLandmarks 永远 null，
 *         基线永远校准不出来（真机实测踩过）。
 *
 *   修法：引入 _loopAlive 标志与 running 分离：
 *     · running=false 时**继续续链**（只是不派发推理），链不会死
 *     · stop() 才真正关停（_loopAlive=false）
 *     · start() 保证链存活（_loopStarted 防并行双链）
 *
 * 本测试用 vm 加载 pose.js，直接驱动 MediaPipePoseAdapter 的循环逻辑：
 *   场景1：正常启动 → 循环持续派发
 *   场景2：stop() 后再 start() → 循环能复活（关键回归点）
 *   场景3：stop() 后不再 start → 循环真正停止（不空转）
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');
const sandbox = { globalThis: null, console, setTimeout, clearTimeout, Math, Date, performance: { now: () => Date.now() } };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

// ---- 伪 MediaPipe / 伪摄像头 ----
// ⚠️ 必须先挂好 MF.Platform 再加载 pose.js —— pose.js 顶层就把 MF.Platform
//    捕获成局部常量（const Platform = MF.Platform），后赋值无效。
let sendCount = 0;
const counts = {};              // 每个 adapter 各自的 send 次数（按实例隔离）
function makeFakePose(tag) {
  let onResultsCb = null;
  return {
    tag,
    setOptions() {},
    // 保存回调，send 时异步触发（模拟真实 MediaPipe：结果通过 onResults 回调派发）
    onResults(cb) { onResultsCb = cb; },
    initialize: () => Promise.resolve(),
    // 🔧 关键：真实 MediaPipe 的 send() promise 在「帧已投喂」时就 resolve，
    //   真正的推理结果通过 onResults 异步回调。测试桩必须复现这个时序，
    //   否则测不出「派发节奏由 onResults 驱动」这个新逻辑。
    send: () => {
      sendCount++;
      counts[tag] = (counts[tag] || 0) + 1;
      setTimeout(() => {
        if (onResultsCb) onResultsCb({ poseLandmarks: null });
      }, 0);
      return Promise.resolve();
    },
    close() {},
  };
}
const fakeVideo = { readyState: 4, videoWidth: 480, videoHeight: 640, srcObject: {} };
sandbox.MF = {
  Platform: {
    camera: {
      open: () => Promise.resolve(fakeVideo),
      close: () => {},
    },
  },
};
// pose.js 引用 global.Pose —— 按创建顺序分配 tag，让每个 adapter 的 send 计数独立
let poseSeq = 0;
sandbox.Pose = function () { return makeFakePose('p' + (++poseSeq)); };

for (const f of ['actions.js', 'pose.js']) {
  const s = fs.readFileSync(path.join(ROOT, 'js', f), 'utf8');
  vm.runInContext(s, sandbox, { filename: f });
}

const MF = sandbox.MF;
const Adapter = MF.Pose.MediaPipePoseAdapter;

let pass = 0, fail = 0;
function chk(name, ok, detail) {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
}

// 模拟 rAF：手动驱动帧
let rafQueue = [];
sandbox.requestAnimationFrame = (fn) => { rafQueue.push(fn); return rafQueue.length; };
sandbox.cancelAnimationFrame = () => {};
// 让 Promise 微任务落地（send().finally() 复位 _sending 需要一次微任务轮次）
const flush = () => new Promise(r => setImmediate(r));
async function tick(n = 1) {
  for (let i = 0; i < n; i++) {
    const q = rafQueue;
    rafQueue = [];
    q.forEach(fn => { try { fn(); } catch (e) { console.error('tick err:', e.message); } });
    await flush();
  }
}

(async () => {
  // ---- 场景 1：正常启动 ----
  const a = new Adapter();
  await a.start();
  const aTag = a.pose.tag;
  await tick(5);
  chk('场景1 启动后循环持续派发', (counts[aTag] || 0) > 0, `sendCount=${counts[aTag] || 0}`);
  chk('场景1 loopAlive=true', a._loopAlive === true, String(a._loopAlive));
  chk('场景1 loopStarted=true', a._loopStarted === true, String(a._loopStarted));

  // ---- 场景 2：stop() 后再 start()，循环必须复活 ----
  a.stop();
  chk('场景2 stop() 后 running=false', a.running === false, String(a.running));
  chk('场景2 stop() 后 loopAlive 仍为 true（链不掐断）', a._loopAlive === true, String(a._loopAlive));

  // 关键：停掉后 running=false，链应仍在续（只是不派发）
  const beforeRestart = counts[aTag] || 0;
  await tick(3);
  chk('场景2 stop 后不再派发推理', (counts[aTag] || 0) === beforeRestart, `sendCount=${counts[aTag] || 0}（应保持 ${beforeRestart}）`);
  chk('场景2 stop 后链仍续（rafQueue 有下一帧）', rafQueue.length > 0, `rafQueue=${rafQueue.length}`);

  // 重新 start → 循环必须复活（restart 会创建新的 fake pose 实例，计数记在新 tag 上）
  await a.start();
  const aTag2 = a.pose.tag;
  await tick(5);
  chk('场景2 restart 后循环复活并派发', (counts[aTag2] || 0) > 0,
    `sendCount=${counts[aTag2] || 0}`);
  chk('场景2 restart 后 running=true', a.running === true, String(a.running));

  // ---- 场景 3：stop() 后不再 start，链空转但不派发推理 ----
  const c = new Adapter();
  await c.start();
  const cTag = c.pose.tag;
  await tick(3);
  const cBefore = counts[cTag] || 0;
  c.stop();
  await tick(5);
  chk('场景3 stop 后不再派发推理', (counts[cTag] || 0) === cBefore, `sendCount(c)=${counts[cTag] || 0}（应保持 ${cBefore}）`);
  chk('场景3 stop 后链仍在续（空转，不掐链）', rafQueue.length > 0, `rafQueue=${rafQueue.length}`);

  console.log(`\nSUMMARY pass=${pass} fail=${fail}`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
