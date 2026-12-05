/**
 * synth-gait.cjs —— 运动学合成步态序列生成器（零真人，仅供链路自洽验证）
 * =============================================================================
 * ⚠️ 重要边界：合成数据**不是真人数据**。
 *   判定阈值（THRESH 表）是真人三轮实测标定出来的，合成序列的特征量级
 *   与真人分布未必一致 —— 「合成的不认」不等于「真人的不认」。
 *
 *   所以本模块的唯一正当用途是：
 *     验证**重放链的时间轴处理正确**（每帧真实时间戳被正确使用），
 *     而不是证明阈值本身正确。
 *
 * 生成原理：
 *   左右踝交替抬升 → 踝抬升差 d = amp·sin(phase) 过零 → 每次过零记一次翻转
 *   → 相邻翻转间隔 = 周期/2 → flipHz = 1/(周期/2) = 2/周期
 *   同时模拟真机帧率抖动（间隔带噪声），这是「必须用真实时间戳」的原因。
 *
 * 起始留一段静止：与真机流程一致（先站立等基线校准，再开始走）。
 */
const L = {
  LEFT_SHOULDER: 11, RIGHT_SHOULDER: 12,
  LEFT_HIP: 23, RIGHT_HIP: 24,
  LEFT_KNEE: 25, RIGHT_KNEE: 26,
  LEFT_ANKLE: 27, RIGHT_ANKLE: 28,
};

/**
 * 合成一段步态序列
 * @param {Array} baseLm 站立基准骨架（33 点，镜像后坐标）
 * @param {object} opt {
 *   period: 左右交替完整周期（秒），默认 1.4 → 理论 flipHz = 2/period
 *   fps: 帧率，默认 16（真机实测 13~25）
 *   jitter: 帧间隔抖动（ms），默认 12
 *   seconds: 行走时长（秒），默认 6
 *   stillSeconds: 起始静止时长（秒），默认 1.0（留给基线校准）
 *   amp: 踝最大抬升量（归一化坐标），默认 0.12
 *   kneeRatio: 膝跟随踝的比例，默认 0.6
 *   hipBob: 髋部起伏幅度，默认 0.008（远小于 jumpRise 阈值，不会误触发跳跃）
 *   seed: 随机种子（保证可复现），默认 12345
 * }
 */
function synthWalk(baseLm, opt = {}) {
  const period = opt.period != null ? opt.period : 1.4;
  const fps = opt.fps != null ? opt.fps : 16;
  const jitter = opt.jitter != null ? opt.jitter : 12;
  const seconds = opt.seconds != null ? opt.seconds : 6;
  const stillSeconds = opt.stillSeconds != null ? opt.stillSeconds : 1.0;
  const amp = opt.amp != null ? opt.amp : 0.12;
  const kneeRatio = opt.kneeRatio != null ? opt.kneeRatio : 0.6;
  const hipBob = opt.hipBob != null ? opt.hipBob : 0.008;
  const seed = opt.seed != null ? opt.seed : 12345;

  // 可复现随机（xorshift）
  let s = seed >>> 0;
  const rnd = () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };

  const baseAnkleY = (baseLm[L.LEFT_ANKLE].y + baseLm[L.RIGHT_ANKLE].y) / 2;
  const baseKneeY = (baseLm[L.LEFT_KNEE].y + baseLm[L.RIGHT_KNEE].y) / 2;
  const baseHipY = (baseLm[L.LEFT_HIP].y + baseLm[L.RIGHT_HIP].y) / 2;

  const frames = [];
  const total = stillSeconds + seconds;
  const nominal = 1000 / fps;
  let t = 0;
  // 多跑 0.5s 让最后几帧也能进窗口
  const n = Math.ceil((total * 1000) / nominal) + 1;

  for (let i = 0; i < n; i++) {
    const walkT = t / 1000 - stillSeconds;
    const phase = (2 * Math.PI * walkT) / period;
    const sL = walkT > 0 ? Math.max(0, Math.sin(phase)) : 0;
    const sR = walkT > 0 ? Math.max(0, -Math.sin(phase)) : 0;
    const liftL = amp * sL;
    const liftR = amp * sR;
    const bob = walkT > 0 ? hipBob * Math.sin(2 * phase) : 0;

    const lm = baseLm.map(p => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility }));
    lm[L.LEFT_ANKLE].y = baseAnkleY - liftL;
    lm[L.RIGHT_ANKLE].y = baseAnkleY - liftR;
    lm[L.LEFT_KNEE].y = baseKneeY - liftL * kneeRatio;
    lm[L.RIGHT_KNEE].y = baseKneeY - liftR * kneeRatio;
    lm[L.LEFT_HIP].y = baseHipY - bob;
    lm[L.RIGHT_HIP].y = baseHipY - bob;

    frames.push({ t: Math.round(t), lm });

    // 下一帧间隔：标称 + 均匀抖动（模拟真机帧率波动 13~25fps）
    t += nominal + (rnd() - 0.5) * 2 * jitter;
  }
  return frames;
}

module.exports = { synthWalk, L };
