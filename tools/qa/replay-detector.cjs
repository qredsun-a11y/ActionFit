/**
 * replay-detector.cjs —— 离线重放动作判定（纯 Node，零浏览器、毫秒级）
 * =============================================================================
 * 用法：
 *   node tools/qa/replay-detector.cjs [fixture路径|目录 ...] [--frames=40] [--fps=30] [--expect=none]
 *
 * 做什么：
 *   把 capture-landmarks.cjs / capture-gait-fixture.cjs 采集的**真实 MediaPipe 骨架**
 *   喂进 ActionDetector，离线复现判定链路（基线校准 → 动作识别 → 防抖 → onAction），
 *   输出判定轨迹并断言结果。
 *
 *   fixture 支持三种形态：
 *     A) {frames:[{t, lm}]}   多帧带真实时间戳（真机采集产物）—— 首选
 *     B) {frames:[[lm,...]]}  多帧裸数组，时间戳按 FPS 均匀
 *     C) {landmarks:[lm,...]}  单帧，重复 --frames 次（静止误触发回归）
 *
 * 为什么重要：
 *   判定逻辑（THRESH 表、防抖、基线校准、步态状态机）改一次就要重跑真机 = 占用真人。
 *   本脚本让这类回归零真人完成。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const FIXDIR = path.join(__dirname, 'fixtures');

// ---- 加载运行时模块（顺序敏感：actions → platform → pose）----
require(path.join(ROOT, 'js', 'actions.js'));
require(path.join(ROOT, 'js', 'platform.js'));
require(path.join(ROOT, 'js', 'pose.js'));

const MF = globalThis.MF;
const { ActionDetector } = MF.Pose;
const A = MF.Actions.ACTION;

/**
 * 重放一段 fixture，返回判定结果
 * @param {object} data fixture 内容
 * @param {object} opt  {fps, frames, baseline}
 */
function replay(data, opt = {}) {
  const FPS = opt.fps || 30;
  const FRAMES = opt.frames || 40;
  const dt = 1000 / FPS;

  // ---- 序列解析：多种形态 ----
  //   A) {frames:[{t, lm}]}   多帧带真实时间戳 + 对象式关键点
  //   B) {frames:[{t, p}]}    多帧带真实时间戳 + 紧凑关键点数组 [x,y,z,vis]×33
  //   C) {frames:[[lm,...]]}  多帧裸数组，时间戳按 FPS 均匀
  //   D) {landmarks:[lm,...]}  单帧，重复 FRAMES 次（静止误触发回归）
  const raw = Array.isArray(data.frames) && data.frames.length ? data.frames : null;
  let seq, times, timeMode;
  if (raw) {
    seq = raw.map(f => {
      if (Array.isArray(f)) return f;
      if (f.lm) return f.lm;
      if (f.landmarks) return f.landmarks;
      if (f.p) return f.p.map(q => (Array.isArray(q)
        ? { x: q[0], y: q[1], z: q[2], visibility: q[3] }
        : q));
      return null;
    });
    const hasT = raw.every(f => !Array.isArray(f) && typeof f.t === 'number');
    const rawT = hasT ? raw.map(f => f.t) : raw.map((_, i) => i * dt);
    const t0 = rawT[0] || 0;
    times = rawT.map(t => t - t0);      // 归一化到 0，detector 用相对时间更稳
    timeMode = hasT ? '真实时间戳' : '按 FPS 均匀';
  } else {
    seq = new Array(FRAMES).fill(data.landmarks);
    times = seq.map((_, i) => i * dt);
    timeMode = '单帧重复';
  }

  const det = new ActionDetector();
  const events = [];
  const gaitSeries = [];          // 逐帧步态快照（用于稳定段中位数对比）
  let calibAt = null;
  let frameIdx = 0;

  // ⚠️ 基线注入：真机采集时基线是**站立不动**时校准的；
  //   若离线重放从序列第一帧重新校准，而第一帧人已在动作中，
  //   基线会锚在「脚踝已抬起」的位置 → 抬升量基准错、avgLiftNorm 差好几倍。
  //   → 有真机基线就注入，保证两边基准一致。
  const injected = opt.baseline || (data.gold && data.gold.baseline) || null;
  if (injected) {
    det.baseline = {
      shoulderY: injected.shoulderY, hipY: injected.hipY, ankleY: injected.ankleY,
      torsoHeight: injected.torsoHeight, bodyHeight: injected.bodyHeight,
    };
    calibAt = 0;
  }

  det.onBaselineReady = () => { if (calibAt === null) calibAt = frameIdx; };
  det.onAction = (action, conf, dur) => { events.push({ action, conf, dur, t: frameIdx }); };

  for (let i = 0; i < seq.length; i++) {
    frameIdx = i;
    const lm = seq[i];
    if (!lm || !lm.length) continue;
    det.feed(lm.map(p => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility })), times[i]);
    const g = det._lastGait || {};
    gaitSeries.push({
      t: times[i],
      flipHz: +(g.flipHz || 0).toFixed(4),
      avgLiftNorm: +(g.avgLiftNorm || 0).toFixed(4),
      avgLift: +(g.avgLift || 0).toFixed(4),
      frames: g.frames || 0,
      spanS: +(g.spanS || 0).toFixed(3),
    });
  }

  // 动作序列（合并连续同类）
  const chain = [];
  for (const e of events) {
    const last = chain[chain.length - 1];
    if (last && last.action === e.action) last.n++;
    else chain.push({ action: e.action, n: 1, conf: e.conf, dur: e.dur });
  }
  const counts = {};
  for (const e of events) counts[e.action] = (counts[e.action] || 0) + 1;

  const spanS = (times[times.length - 1] - times[0]) / 1000;
  const frameHz = spanS > 0 ? seq.length / spanS : 0;

  // 稳定段筛选：与判定条件同口径（样本数 ≥12 且窗口跨度 ≥1.5s）
  //   ⚠️ 两端口径必须**完全一致**，否则会得出假 FAIL：
  //   真机侧用「动作段时间范围 + flipHz>0」，重放侧必须用同一套条件。
  //   （踩过的坑：重放侧少了 flipHz>0 → 把静止段的 ≈0 值算进中位数，
  //     avgLiftNorm 差 0.119、flipHz 差 0.671 —— 是判据不对称，不是产品缺陷。）
  const range = opt.range || (data.gold && data.gold.actionFromMs != null
    ? [data.gold.actionFromMs, data.gold.actionToMs] : null);
  const inRange = (t) => {
    if (!range) return true;
    const rel = t - times[0];
    return rel >= range[0] - 1 && rel <= range[1] + 1;
  };
  const stable = gaitSeries.filter(g => g.frames >= 12 && g.spanS >= 1.5 && g.flipHz > 0 && inRange(g.t));
  const med = (arr, key) => {
    if (!arr.length) return null;
    const s = arr.map(x => x[key]).slice().sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };

  return {
    counts, chain, calibAt, events,
    gait: det._lastGait || {},
    gaitSeries, stable,
    medFlipHz: med(stable, 'flipHz'),
    medAvgLiftNorm: med(stable, 'avgLiftNorm'),
    spanS, frameHz, seqLen: seq.length, timeMode, times,
    detector: det,
    baselineInjected: !!injected,
  };
}

/** 打印 + 断言一个 fixture 的重放结果 */
function report(fx, res, chk, opt = {}) {
  const d = fx.data;
  const EXPECT = opt.expect;
  const GOLD_TOL_HZ = opt.tolHz != null ? opt.tolHz : 0.3;
  const GOLD_TOL_LIFT = opt.tolLift != null ? opt.tolLift : 0.05;

  console.log(`--- ${d.name || path.basename(fx.path)} ---`);
  console.log(`  来源 ${d.src || '?'}  ${d.w || '?'}x${d.h || '?'}  变体 ${JSON.stringify(d.variant || {})}`);
  console.log(`  帧数 ${res.seqLen}  时间跨度 ${res.spanS.toFixed(2)}s  实际帧率 ${res.frameHz.toFixed(1)}fps  时间轴 ${res.timeMode}`);
  console.log(`  基线 ${res.calibAt === null ? '❌ 未校准' : '✅ 第 ' + (res.calibAt + 1) + ' 帧'}`);
  console.log(`  判定链 ${res.chain.length ? res.chain.map(c => `${c.action}×${c.n}`).join(' → ') : '(无动作回调)'}`);
  console.log(`  计数 ${JSON.stringify(res.counts)}`);
  if (res.gait.flipHz !== undefined) {
    console.log(`  末帧步态 flipHz=${res.gait.flipHz.toFixed(3)}  avgLiftNorm=${(res.gait.avgLiftNorm || 0).toFixed(4)}  frames=${res.gait.frames}`);
  }
  if (res.stable && res.stable.length) {
    console.log(`  稳定段中位数 flipHz=${(res.medFlipHz || 0).toFixed(3)}  avgLiftNorm=${(res.medAvgLiftNorm || 0).toFixed(4)}  样本 ${res.stable.length}`);
  }
  if (res.baselineInjected) console.log('  基线：注入真机基线（与真机基准一致）');

  chk(`${d.name}: 基线成功校准`, res.calibAt !== null);

  // ---- 金标准比对（真机采集路线的核心验收）----
  //   fixture.gold = 真机采集当时测到的 flipHz / avgLiftNorm / 判成的动作。
  //   离线重放必须复现它 —— 否则说明重放链与真机不等价，结论不可信。
  //   ⚠️ 两边都用**稳定段中位数**（与判定条件同口径：样本 ≥12 且跨度 ≥1.5s），
  //      不能拿真机中位数去比重放的末帧瞬时值 —— 那是判据口径不对称，不是产品缺陷。
  const gold = d.gold;
  if (gold && typeof gold.flipHz === 'number') {
    const dh = Math.abs((res.medFlipHz || 0) - gold.flipHz);
    chk(`${d.name}: 重放 flipHz 与真机金标准一致(±${GOLD_TOL_HZ})`, dh <= GOLD_TOL_HZ,
      `重放 ${(res.medFlipHz || 0).toFixed(3)} vs 真机 ${gold.flipHz.toFixed(3)}（差 ${dh.toFixed(3)}）`);
    if (typeof gold.avgLiftNorm === 'number') {
      const dl = Math.abs((res.medAvgLiftNorm || 0) - gold.avgLiftNorm);
      chk(`${d.name}: 重放 avgLiftNorm 与真机金标准一致(±${GOLD_TOL_LIFT})`, dl <= GOLD_TOL_LIFT,
        `重放 ${(res.medAvgLiftNorm || 0).toFixed(4)} vs 真机 ${gold.avgLiftNorm.toFixed(4)}（差 ${dl.toFixed(4)}）`);
    }
    if (gold.action) {
      chk(`${d.name}: 重放判定与真机判定一致`, res.counts[gold.action] > 0,
        `真机 ${gold.action} / 重放 ${JSON.stringify(res.counts)}`);
    }
  }

  if (EXPECT) {
    // 有金标准的 fixture 走「与真机对账」分支，--expect 不再叠加（否则 gait 序列会被误判为 FAIL）
    if (!gold) {
      const hit = (res.counts[EXPECT] || 0) > 0;
      const others = Object.keys(res.counts).filter(k => k !== EXPECT && k !== A.NONE && res.counts[k] > 0);
      chk(`${d.name}: 判定为 ${EXPECT}`, hit, `实际 ${JSON.stringify(res.counts)}`);
      chk(`${d.name}: 无 ${EXPECT} 以外的误触发`, others.length === 0, others.join(',') || 'none');
    }
  }
  console.log('');
}

/** 收集 fixture 文件 */
function collectFixtures(targets) {
  const out = [];
  const push = (p) => {
    try {
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (j && (Array.isArray(j.landmarks) || Array.isArray(j.frames))) out.push({ path: p, data: j });
    } catch (e) { console.error('[SKIP] ' + p + ' → ' + e.message); }
  };
  if (!targets.length) {
    if (!fs.existsSync(FIXDIR)) return out;
    for (const f of fs.readdirSync(FIXDIR)) if (f.endsWith('.json')) push(path.join(FIXDIR, f));
  } else {
    for (const t of targets) {
      const p = path.isAbsolute(t) ? t : path.join(ROOT, t);
      if (!fs.existsSync(p)) { console.error('[SKIP] 不存在：' + t); continue; }
      if (fs.statSync(p).isDirectory()) {
        for (const f of fs.readdirSync(p)) if (f.endsWith('.json')) push(path.join(p, f));
      } else push(p);
    }
  }
  return out;
}

// ======================= 主流程 =======================
if (require.main === module) {
  const argv = process.argv.slice(2);
  const flags = argv.filter(a => a.startsWith('--'));
  const targets = argv.filter(a => !a.startsWith('--'));
  const FRAMES = parseInt((flags.find(f => f.startsWith('--frames=')) || '--frames=40').split('=')[1], 10);
  const FPS = parseInt((flags.find(f => f.startsWith('--fps=')) || '--fps=30').split('=')[1], 10);
  const EXPECT = (flags.find(f => f.startsWith('--expect=')) || '').split('=')[1];
  const GOLD_TOL_HZ = parseFloat((flags.find(f => f.startsWith('--tol-hz=')) || '--tol-hz=0.3').split('=')[1]);
  const GOLD_TOL_LIFT = parseFloat((flags.find(f => f.startsWith('--tol-lift=')) || '--tol-lift=0.05').split('=')[1]);

  const R = { pass: 0, fail: 0 };
  const chk = (name, ok, detail) => {
    ok ? R.pass++ : R.fail++;
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
  };

  console.log('=== 离线动作判定重放（真实骨架 fixture，零真人） ===');
  console.log(`frames=${FRAMES} fps=${FPS}  expect=${EXPECT || '(不断言)'}\n`);

  const fixtures = collectFixtures(targets);
  if (!fixtures.length) {
    console.error('[FATAL] 没有可用的 fixture。先跑 capture-landmarks.cjs 采集。');
    process.exit(2);
  }

  for (const fx of fixtures) {
    report(fx, replay(fx.data, { fps: FPS, frames: FRAMES }), chk,
      { expect: EXPECT, tolHz: GOLD_TOL_HZ, tolLift: GOLD_TOL_LIFT });
  }

  console.log(`SUMMARY pass=${R.pass} fail=${R.fail}`);
  process.exit(R.fail ? 1 : 0);
}

module.exports = { replay, report, collectFixtures };
