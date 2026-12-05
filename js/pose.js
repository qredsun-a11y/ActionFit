/**
 * pose.js —— 姿态估计 + 8 种大动作识别
 * -----------------------------------------------------------
 * PoseAdapter        统一接口
 * MediaPipePoseAdapter 浏览器实现（MediaPipe Pose + getUserMedia）
 * ActionDetector     8 种大动作检测 + 防抖状态机
 *
 * 坐标约定：所有算法内部用"镜像后"坐标（用户直觉左右一致）。
 * MediaPipe 原始 landmarks 的 x ∈ [0,1]（未镜像），
 *    镜像后 mirrorX = 1 - x
 */
(function (global) {
  'use strict';

  const MF = global.MF = global.MF || {};
  const Platform = MF.Platform;

  // MediaPipe 关键点索引（参考 https://google.github.io/mediapipe/solutions/pose.html）
  const L = {
    NOSE: 0, LEFT_SHOULDER: 11, RIGHT_SHOULDER: 12,
    LEFT_ELBOW: 13, RIGHT_ELBOW: 14, LEFT_WRIST: 15, RIGHT_WRIST: 16,
    LEFT_HIP: 23, RIGHT_HIP: 24,
    LEFT_KNEE: 25, RIGHT_KNEE: 26,
    LEFT_ANKLE: 27, RIGHT_ANKLE: 28,
  };

  // 动作常量 / 中文标签统一来自 MF.Actions（单一数据源，见 js/actions.js）
  const ACTION = MF.Actions.ACTION;
  const ACTION_LABEL = { none: '待识别…' };
  for (const id of MF.Actions.LIST) ACTION_LABEL[id] = MF.Actions.label(id);

  // ==========================================================
  // 工具函数
  // ==========================================================
  function dist(a, b) {
    const dx = a.x - b.x, dy = a.y - b.y;
    return Math.sqrt(dx * dx + dy * dy);
  }
  function avg(arr) { let s = 0; for (const v of arr) s += v; return s / arr.length; }
  function smooth(prev, cur, alpha) { return prev == null ? cur : prev * (1 - alpha) + cur * alpha; }

  // ==========================================================
  // ActionDetector —— 8 种大动作检测 + 防抖
  // ==========================================================
  class ActionDetector {
    constructor() {
      this.baseline = null; // 站立基线，首次骨架到时自动校准
      this.smoothLm = null; // EMA 平滑后的 landmarks
      this.alpha = 0.6;
      this.currentAction = ACTION.NONE;
      this.actionStableSince = null; // 当前动作首次识别到的时间戳（null=未开始计时）
      this.stableThresholdMs = 300; // 防抖：稳定 300ms 才确认
      this.onAction = null; // 回调 (actionType, confidence, duration)
      this.onBaselineReady = null;
      // 🔧 目标动作限定：设置后只判该动作（返回 target 或 NONE），
      // 避免 8 种动作级联抢占导致 leftrase/rightraise 吞掉其他动作。
      // 不设置（null）时保持全量识别，兼容其他场景。
      this.targetAction = null;

      // 历史缓冲用于跑步/跳跃等时间序列分析
      this._hipYHistory = []; // 骨盆 y 的最近 10 帧
      this._jumpCooldown = 0;
      this._runCounter = 0;
      this._walkCounter = 0;
      this._lastAnkleLiftL = 0;
      this._lastAnkleLiftR = 0;

      // 🔧 步态分析（走/跑区分）
      // 🔴 两轮真机采集（8 段 × 12s，2026-12-05）标定结论：
      //   抬腿幅度 avgLiftNorm（归一化到躯干高）：
      //     walk 0.031 / 0.079 / 0.091 / 0.102      run 0.208 / 0.275 / 0.346 / 0.499
      //     → 两轮一致分离，阈值 0.15 两侧余量约 ±0.05
      //   节奏 flipHz（左右踝交替翻转频率）：
      //     walk ≤1.91   run ≥2.22 → 阈值 2.05，但受帧率量化影响（13fps 时时间戳分辨率
      //     77ms），只能作辅助确认，不能单独当主判据。
      //   髋部方差 hipVarNorm：与原阈值量级差 30 倍，恒不命中，已弃用。
      this._gaitSamples = [];   // {t, l, r} 步态窗口样本（最近 _gaitWinMs 内）
      this._flipTimes = [];     // 左右踝交替翻转的时间戳
      this._flipIntervals = []; // 相邻翻转的时间间隔（秒），用于中位数估步频
      this._flipSign = 0;       // 当前交替方向（+1 左高 / -1 右高 / 0 未定）
      this._gaitWinMs = 3000;   // 步态统计窗口（3s：覆盖 ≥3 个步频周期，抬腿均值更稳）
      this._lastGait = null;    // 最近一次步态特征快照（调试/观测台用）

      // 帧时间
      this._lastTs = 0;
      this._frameSkip = 0;
    }

    reset() {
      this.baseline = null;
      this.smoothLm = null;
      this.currentAction = ACTION.NONE;
      this.actionStableSince = null;
      this._hipYHistory.length = 0;
      this._jumpCooldown = 0;
      this._runCounter = 0;
      this._walkCounter = 0;
      this._calibStreak = 0;   // 🔧 连续稳定帧计数（基线校准用）
      this._hipPeakY = null;   // 🔧 跳跃极值追踪（顶点 y，最小值）
      this._hipRiseFrom = 0;   // 🔧 起跳前的髋部 y
      this._hipDescent = false;// 🔧 是否已进入回落态（顶点锁定标志）
      this._jumpHoldUntil = 0; // 🔧 跳跃状态锁存截止时间
      // 🔧 步态状态一并清空，避免上一次动作的抬腿/翻转特征污染下一次判定
      this._gaitSamples.length = 0;
      this._flipTimes.length = 0;
      this._flipIntervals.length = 0;
      this._flipSign = 0;
      this._lastGait = null;
    }

    /** 设置只判的目标动作；传 null 恢复全量识别 */
    setTargetAction(action) {
      if (this.targetAction === action) return;
      this.targetAction = action || null;
      // 切换目标时重置防抖状态，避免上一次的动作残留
      this.currentAction = ACTION.NONE;
      // 🔧 修复：原来置 0，而 duration = ts - actionStableSince，ts 是
      // performance.now() 绝对值 → duration 变成上亿毫秒，立即满足 >=300ms，
      // 切换目标后第一帧就误判"已稳定"并触发 onAction（实测 armstretch 0.08s 命中 157 次）。
      // 置为 null 表示"尚未开始计时"，_applyDebounce 会用当前 ts 作为起点。
      this.actionStableSince = null;
      // 🔧 清空步态窗口：切换目标时，上一段的抬腿/翻转特征会残留在新窗口里，
      // 导致新段开头出现 ~1s 的误判（例如跑段残留让走段开头误判为走）。
      // 步态特征只服务于走/跑，故任何目标切换都重置。
      this._gaitSamples.length = 0;
      this._flipTimes.length = 0;
      this._flipIntervals.length = 0;
      this._flipSign = 0;
      this._lastGait = null;
    }

    /** 每帧喂入 landmarks（镜像后的 {x,y,z,visibility}[]） */
    feed(landmarks, timestampMs) {
      // EMA 平滑
      if (!this.smoothLm) {
        this.smoothLm = landmarks.map(p => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility }));
      } else {
        for (let i = 0; i < landmarks.length; i++) {
          this.smoothLm[i].x = smooth(this.smoothLm[i].x, landmarks[i].x, this.alpha);
          this.smoothLm[i].y = smooth(this.smoothLm[i].y, landmarks[i].y, this.alpha);
          this.smoothLm[i].z = smooth(this.smoothLm[i].z, landmarks[i].z, this.alpha);
          this.smoothLm[i].visibility = landmarks[i].visibility;
        }
      }

      // 校准站立基线（首次骨架，且骨架比较完整）
      // 🔧 基线可靠性修复（2026-12-04 真机八动作验证发现）：
      // 原来「单帧 _goodFrame 通过就校准」会在 MediaPipe 刚启动、关键点尚未收敛的
      // 那一帧校准 —— 那帧髋/踝被预测到躯干中部（shoulderY=0.423 / hipY=0.415 /
      // ankleY=0.417 挤成一团），导致 torsoHeight = -0.0078（负数）。
      // 负 torsoH 会让所有基于它的阈值（抬腿/伸展/蹲）全部错乱：
      // 抬腿量恒为负 → walk/run 永远不命中；距离阈值变负 → armstretch 恒命中（假通过）。
      // 改为：连续 N 帧几何合理（躯干高为正且比例合理）才校准。
      if (!this.baseline) {
        if (this._goodFrame(this.smoothLm) && this._geomSane(this.smoothLm)) {
          this._calibStreak = (this._calibStreak || 0) + 1;
        } else {
          this._calibStreak = 0;
        }
        if (this._calibStreak >= 8) {
          this._calibrateBaseline(this.smoothLm);
          if (this.onBaselineReady) this.onBaselineReady();
        }
      } else if (this.baseline.torsoHeight <= 0) {
        // 🔧 运行时自愈：基线几何异常（躯干高非正）→ 作废重校
        this.baseline = null;
        this._calibStreak = 0;
      }

      // 检测动作
      if (!this.baseline) return;
      const action = this._detect(this.smoothLm, timestampMs);
      this._applyDebounce(action, timestampMs);
    }

    /** 几何合理性校验：人体关键点必须满足解剖学关系，否则拒绝用于校准
     *  🔧 MediaPipe 启动初期关键点未收敛：髋/踝会被预测到躯干中部，
     *  导致躯干高为负、身高几乎为 0。此类帧必须拒绝。
     */
    _geomSane(lm) {
      const shY = (lm[L.LEFT_SHOULDER].y + lm[L.RIGHT_SHOULDER].y) / 2;
      const hipY = (lm[L.LEFT_HIP].y + lm[L.RIGHT_HIP].y) / 2;
      const ankY = (lm[L.LEFT_ANKLE].y + lm[L.RIGHT_ANKLE].y) / 2;
      const torso = hipY - shY;     // y 轴向下为正 → 髋应在肩下方，torso > 0
      const body = ankY - shY;     // 踝应在肩下方，body > 0
      if (!(torso > 0.05)) return false;   // 躯干高太小/为负 → 关键点未收敛
      if (!(body > torso)) return false;   // 踝必须低于髋
      if (body > torso * 4) return false;  // 身高/躯干比异常（人体约 1.7~2.4）
      return true;
    }

    _goodFrame(lm) {
      // 关键部位可见度 >= 0.5
      // 🔧 补上踝关节：原来不检查踝，导致踝不可见时 ankleY 取到 0，
      // 抬腿量恒为巨额负值 → walk/run 永不可能命中。
      // 踝是全身最难拍到的关节（真机实测常在 0.3~0.5），单独放宽到 0.35，
      // 否则正常站姿也过不了校准门槛。躯干/头/膝仍保持 0.5。
      const ids = [L.NOSE, L.LEFT_SHOULDER, L.RIGHT_SHOULDER,
                   L.LEFT_HIP, L.RIGHT_HIP, L.LEFT_KNEE, L.RIGHT_KNEE];
      for (const i of ids) if (!lm[i] || lm[i].visibility < 0.5) return false;
      for (const i of [L.LEFT_ANKLE, L.RIGHT_ANKLE]) {
        if (!lm[i] || lm[i].visibility < 0.35) return false;
      }
      return true;
    }

    _calibrateBaseline(lm) {
      const midShoulder = {
        x: (lm[L.LEFT_SHOULDER].x + lm[L.RIGHT_SHOULDER].x) / 2,
        y: (lm[L.LEFT_SHOULDER].y + lm[L.RIGHT_SHOULDER].y) / 2,
      };
      const midHip = {
        x: (lm[L.LEFT_HIP].x + lm[L.RIGHT_HIP].x) / 2,
        y: (lm[L.LEFT_HIP].y + lm[L.RIGHT_HIP].y) / 2,
      };
      const midAnkle = {
        x: (lm[L.LEFT_ANKLE].x + lm[L.RIGHT_ANKLE].x) / 2,
        y: (lm[L.LEFT_ANKLE].y + lm[L.RIGHT_ANKLE].y) / 2,
      };
      this.baseline = {
        shoulderY: midShoulder.y,
        hipY: midHip.y,
        ankleY: midAnkle.y,
        torsoHeight: midHip.y - midShoulder.y, // 躯干高度（像素相对值）
        bodyHeight: midAnkle.y - midShoulder.y, // 近似身高
      };
      console.log('[ActionDetector] 站立基线校准完成', this.baseline);
    }

    /** 核心检测逻辑
     *  🔧 目标动作限定：设置 targetAction 后只跑该动作对应分支，返回 target 或 NONE，
     *  根治 8 种动作级联抢占（上举条件太松吞掉走/伸展）导致的误判。
     *  时间序列状态（hipYHistory / jumpCooldown）始终无条件更新，
     *  保证切换到走/跑/跳目标时能立即判定。
     */
    _detect(lm, ts) {
      const b = this.baseline;
      const target = this.targetAction;
      const want = (a) => !target || target === a;

      // 🔧 防御性兜底：基线缺失或躯干高非正（关键点未收敛/校准失败）时，
      // 所有基于躯干高的阈值都会错乱（负数 → 恒命中或恒不命中）。
      // 此时直接返回 NONE，等基线自愈重校后再判定。
      if (!b || !(b.torsoHeight > 0)) return ACTION.NONE;

      // 几何量
      const midShoulderY = (lm[L.LEFT_SHOULDER].y + lm[L.RIGHT_SHOULDER].y) / 2;
      const midHipY = (lm[L.LEFT_HIP].y + lm[L.RIGHT_HIP].y) / 2;
      const torsoH = b.torsoHeight;

      // ===== 时间序列状态：无条件更新（与 target 无关）=====
      this._hipYHistory.push(midHipY);
      if (this._hipYHistory.length > 10) this._hipYHistory.shift();
      if (this._jumpCooldown > 0) this._jumpCooldown -= 1;

      // 跳跃检测（无论是否目标都消耗冷却，保持状态一致）
      // 🔧 重写（2026-12-05 真机八动作验证发现，jump 从未真机命中过）：
      // 原实现有两重致命问题：
      //  ① 用 _hipYHistory 固定偏移 [0]/[3]/[5] 算 rise/fall，要求跳跃顶点恰好落在
      //     index3，概率极低；且 10 帧窗口在手机 15~25fps 下仅覆盖 0.4~0.67s，
      //     装不下一个完整跳跃周期（起跳→顶点→落地约 0.6~1.0s）。
      //  ② jumpFired 是单帧脉冲，而 onAction 要求动作连续稳定 300ms 才触发 ——
      //     脉冲下一帧即回落 NONE，currentAction 被重置，duration 永远攒不满 → 恒不命中。
      // 改为「髋部极值追踪 + 时间锁存」：顶点位置任意可判定，且跳跃状态保持一段时间，
      // 让防抖能攒够 300ms。
      // 🔧 再修（2026-12-05 headless 合成测试暴露）：
      //   顶点后第一帧的回落量通常很小（人还在最高点附近），此时若直接重置峰值，
      //   后续帧就再也累积不出落差 → 跳跃永远不触发（与旧实现「窗口太短」同一病根）。
      //   改为「顶点锁定 + 回落量跨帧累积」：进入回落态后顶点保持不动，
      //   直到落差满足阈值（触发跳跃）或髋部回到起跳前高度（判定为非跳跃，重置追踪）。
      let jumpFired = false;
      if (this._jumpCooldown > 0) this._jumpCooldown -= 1;
      if (this._hipPeakY == null) {
        this._hipPeakY = midHipY;
        this._hipRiseFrom = midHipY;
        this._hipDescent = false;
      } else if (!this._hipDescent && midHipY < this._hipPeakY) {
        // 仍在上升（y 越小 = 位置越高）：更新顶点
        this._hipPeakY = midHipY;
      } else {
        // 已过顶点，正在回落：顶点锁定，落差跨帧累积
        if (!this._hipDescent) this._hipDescent = true;
        const riseAmt = this._hipRiseFrom - this._hipPeakY;  // 上升幅度（正）
        const dropAmt = midHipY - this._hipPeakY;           // 回落幅度（正）
        if (riseAmt > torsoH * 0.2 && dropAmt > torsoH * 0.15 && this._jumpCooldown === 0) {
          this._jumpCooldown = 15;
          this._jumpHoldUntil = ts + 700;   // 跳跃状态保持 700ms
          jumpFired = true;
          this._hipPeakY = midHipY; this._hipRiseFrom = midHipY; this._hipDescent = false;
        } else if (midHipY >= this._hipRiseFrom - torsoH * 0.05) {
          // 已回到起跳前高度 → 本次不是跳跃（或已落地），重置追踪
          this._hipPeakY = midHipY; this._hipRiseFrom = midHipY; this._hipDescent = false;
        }
      }
      // 时间锁存：起跳后的一段时间内持续判定为 jump，保证防抖能攒够 300ms
      const jumpActive = jumpFired || (this._jumpHoldUntil != null && ts < this._jumpHoldUntil);


      // 骨盆方差 + 脚踝抬升（走/跑判定基础）
      // 🔧 hipVarNorm 保留仅作诊断，不再参与走/跑判定（真机证明该特征量级对不上阈值）
      let hipVarNorm = 0, midAnkleLift = 0;
      if (this._hipYHistory.length >= 6) {
        const mean = avg(this._hipYHistory);
        let variance = 0;
        for (const v of this._hipYHistory) variance += (v - mean) * (v - mean);
        variance /= this._hipYHistory.length;
        hipVarNorm = variance / (torsoH * torsoH);
      }
      const ankleLiftL = b.ankleY - lm[L.LEFT_ANKLE].y;  // 当前帧左脚抬升量
      const ankleLiftR = b.ankleY - lm[L.RIGHT_ANKLE].y;
      midAnkleLift = (ankleLiftL + ankleLiftR) / 2;

      // 🔧 步态特征更新（与 target 无关，始终更新，保证切换目标后能立即判定）
      this._updateGait(ts, ankleLiftL, ankleLiftR, torsoH);

      // 1. 蹲
      if (want(ACTION.SQUAT)) {
        const hipDrop = midHipY - b.hipY; // >0 表示髋下移 → 蹲
        if (hipDrop > torsoH * 0.35) return ACTION.SQUAT;
      }

      // 2. 上举（仅在目标是上举类时判定，避免抢占走/伸展）
      const wristAboveShoulder_L = lm[L.LEFT_WRIST].y < midShoulderY - torsoH * 0.15;
      const wristAboveShoulder_R = lm[L.RIGHT_WRIST].y < midShoulderY - torsoH * 0.15;
      if (want(ACTION.BOTHRAISE) && wristAboveShoulder_L && wristAboveShoulder_R) return ACTION.BOTHRAISE;
      if (want(ACTION.LEFTRASE) && wristAboveShoulder_L) return ACTION.LEFTRASE;
      if (want(ACTION.RIGHTRASE) && wristAboveShoulder_R) return ACTION.RIGHTRASE;

      // 3. 手臂水平伸展
      if (want(ACTION.ARMSTRETCH)) {
        const wristNearShoulderY_L = Math.abs(lm[L.LEFT_WRIST].y - lm[L.LEFT_SHOULDER].y) < torsoH * 0.25;
        const wristNearShoulderY_R = Math.abs(lm[L.RIGHT_WRIST].y - lm[L.RIGHT_SHOULDER].y) < torsoH * 0.25;
        const wristFarFromTorso_L = Math.abs(lm[L.LEFT_WRIST].x - lm[L.LEFT_SHOULDER].x) > torsoH * 0.3;
        const wristFarFromTorso_R = Math.abs(lm[L.RIGHT_WRIST].x - lm[L.RIGHT_SHOULDER].x) > torsoH * 0.3;
        if ((wristNearShoulderY_L && wristFarFromTorso_L) ||
            (wristNearShoulderY_R && wristFarFromTorso_R)) {
          return ACTION.ARMSTRETCH;
        }
      }

      // 4. 跳跃 / 跑 / 走
      if (want(ACTION.JUMP) && jumpActive) return ACTION.JUMP;

      // 🔧 走/跑判定（真机 14 段采集标定，全部正确）
      // 主判据 = 步频 flipHz（阈值 2.05；实测 walk ≤1.91 / run ≥2.22，两轮一致）
      // 辅助     = 抬腿幅度 avgLiftNorm（阈值 0.28；实测 walk ≤0.172 / run ≥0.208）
      //   幅度阈值不能低：玩家按「原地走」提示做时抬腿可到 0.17（中等高度），
      //   若用 0.15 会把 walk 误判成 run 而屏蔽掉 walk 命中（真机实测 8 动作验证中 walk 0 命中）。
      //   幅度只作「高抬腿=跑」的兜底，不作为走/跑的互斥分界。
      if (want(ACTION.RUN) || want(ACTION.WALK)) {
        const G = this._gaitFeatures(torsoH);
        this._lastGait = G;
        // 需要 ≥1.5s 步态数据、≥12 帧样本才敢判别，避免起步窗口填充期误判
        if (G.spanS >= 1.5 && G.frames >= 12) {
          const stepping = G.lastFlipAgeMs < 1600 && G.avgLiftNorm > 0.025;  // 确实在踏步
          const fast = G.flipHz >= 2.05;                                      // 节奏快 → 跑
          const high = G.avgLiftNorm >= 0.28;                                 // 抬腿很高 → 跑
          // 跑：节奏快，或抬腿很高
          if (want(ACTION.RUN) && stepping && (fast || high)) return ACTION.RUN;
          // 走：只要在踏步且没有高抬腿。刻意不被 fast 挡住 ——
          //   玩家走得偏快时仍应判走，否则关卡 1~5 关的大量 walk 段会频繁丢分；
          //   而「跑」的抬腿幅度（≥0.28）足以把真正的跑排除在 walk 之外。
          if (want(ACTION.WALK) && stepping && !high) return ACTION.WALK;
        }
      }

      return ACTION.NONE;
    }

    /** 步态特征更新：左右踝交替翻转（带死区抑制抖动）+ 窗口采样
     *  🔧 真机数据表明「髋部起伏方差」无法区分走/跑，改为跟踪踝部交替节奏。
     */
    _updateGait(ts, liftL, liftR, torsoH) {
      const d = liftL - liftR;                 // 左右踝抬升差
      const deadband = torsoH * 0.06;          // 死区：差值太小时不翻转，避免噪声抖动被计成高频率
      if (this._flipSign === 0) {
        if (Math.abs(d) > deadband) this._flipSign = d > 0 ? 1 : -1;
      } else if (Math.abs(d) > deadband && ((d > 0) !== (this._flipSign > 0))) {
        this._flipSign = d > 0 ? 1 : -1;
        this._flipTimes.push(ts);
        // 记录相邻翻转间隔，供中位数估步频（抗单次噪声翻转）
        const n = this._flipTimes.length;
        if (n >= 2) {
          const interval = (this._flipTimes[n - 1] - this._flipTimes[n - 2]) / 1000;
          if (interval > 0.12 && interval < 2.5) {
            this._flipIntervals.push(interval);
            while (this._flipIntervals.length > 8) this._flipIntervals.shift();
          }
        }
      }
      this._gaitSamples.push({ t: ts, l: liftL, r: liftR });
      const win = this._gaitWinMs;
      while (this._gaitSamples.length && ts - this._gaitSamples[0].t > win) this._gaitSamples.shift();
      while (this._flipTimes.length && ts - this._flipTimes[0] > win) this._flipTimes.shift();
    }

    /** 步态特征计算（走/跑判别用） */
    _gaitFeatures(torsoH) {
      const S = this._gaitSamples;
      const out = {
        flips: 0, flipHz: 0, flipHzWin: 0, avgLift: 0, avgLiftNorm: 0,
        spanS: 0, frameHz: 0, frames: S.length, lastFlipAgeMs: Infinity, hipVarNorm: 0,
      };
      if (S.length < 4) return out;
      const t0 = S[0].t, t1 = S[S.length - 1].t;
      const spanS = (t1 - t0) / 1000;
      out.spanS = spanS;
      if (spanS <= 0) return out;
      out.frameHz = (S.length - 1) / spanS;
      // 只统计落在样本窗口内的翻转，避免窗口填充期频率被高估
      let flips = 0, lastFlip = -Infinity;
      for (const ft of this._flipTimes) {
        if (ft >= t0) { flips++; if (ft > lastFlip) lastFlip = ft; }
      }
      out.flips = flips;
      out.flipHzWin = flips / spanS;           // 窗口计数口径（仅诊断用，量化误差大）
      // 🔧 步频主口径：最近 5 个「翻转间隔」的中位数。
      //   「窗口内翻转数 / 窗口长度」在 13fps 下量化步长 0.33Hz，会让阈值附近的判定抖动；
      //   间隔中位数直接用相邻翻转的真实时间差，抗噪且分辨率高。
      const iv = this._flipIntervals;
      if (iv.length >= 3) {
        const arr = iv.slice(-5).sort((a, b) => a - b);
        const med = arr[Math.floor(arr.length / 2)];
        out.flipHz = med > 0 ? 1 / med : 0;
      } else {
        out.flipHz = out.flipHzWin;
      }
      out.lastFlipAgeMs = flips > 0 ? (t1 - lastFlip) : Infinity;
      let sumL = 0, sumR = 0;
      for (const s of S) { sumL += s.l; sumR += s.r; }
      const avgL = sumL / S.length, avgR = sumR / S.length;
      const avgLift = Math.max(avgL, avgR);   // 取抬得更高的那条腿，容忍左右不对称
      out.avgLift = avgLift;
      out.avgLiftNorm = torsoH > 0 ? avgLift / torsoH : 0;
      return out;
    }

    _applyDebounce(action, ts) {
      if (action !== this.currentAction) {
        this.currentAction = action;
        this.actionStableSince = ts;
        return;
      }
      // 🔧 首次进入该动作（或目标切换后）actionStableSince 可能为 null → 用当前 ts 起算
      if (this.actionStableSince == null) this.actionStableSince = ts;
      const duration = ts - this.actionStableSince;
      if (this.onAction && duration >= this.stableThresholdMs) {
        this.onAction(action, Math.min(1, duration / 1000), duration);
      }
    }
  }

  // ==========================================================
  // MediaPipePoseAdapter
  // ==========================================================
  class MediaPipePoseAdapter {
    constructor() {
      this.pose = null;
      this.video = null;
      this.canvas = null;      // 用于 drawSkeleton
      this.ctx = null;
      this.onPose = null;      // 回调 (mirroredLandmarks, timestamp)
      this.detector = new ActionDetector();
      this.running = false;
      this._loopAlive = false;   // 检测循环是否存活（与 running 分离，见 _detectionLoop 注释）
      this._readyToSend = true; // 是否允许投喂下一帧（由 onResults 回调放开，见 _detectionLoop 注释）
      this.lastLandmarks = null; // 镜像后的 landmarks，供外部 drawSkeleton
    }

    setSkeletonCanvas(canvas) {
      this.canvas = canvas;
      this.ctx = canvas ? canvas.getContext('2d') : null;
    }

    setActionCallback(cb) { this.detector.onAction = cb; }
    setBaselineReady(cb) { this.detector.onBaselineReady = cb; }
    setTargetAction(action) { this.detector.setTargetAction(action); }

    async start() {
      if (this.running) return;
      try {
        // 打开摄像头
        this.video = await Platform.camera.open();

        // 初始化 MediaPipe Pose
        // 本地自托管（同源 vendor 目录，无外网依赖）
        this.pose = new global.Pose({
          locateFile: f => `vendor/mediapipe/pose/${f}`,
        });
        this.pose.setOptions({
          modelComplexity: 1,
          smoothLandmarks: true,
          enableSegmentation: false,
          minDetectionConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });
        this.pose.onResults(results => this._onResults(results));

        // 关键：显式 await 初始化（wasm 实例化 + 模型加载），
        // 避免 rAF 循环里 send() 并发触发 initialize 导致模块二次进入 abort
        await this.pose.initialize();

        // 🔧 initialize 期间可能已被 stop()（this.pose 被置 null、video 被释放）——
        //   此时不该再把 running 置 true，否则会出现「running=true 但检测循环已死」的假活状态。
        if (!this.pose) {
          throw new Error('pose 在初始化期间被关闭');
        }

        // 开跑
        this.running = true;
        // 🔧 重置派发闸门：上一轮若在等 onResults 回调，_readyToSend 可能是 false，
        //   重启后若不重置会一直不派发。
        this._readyToSend = true;
        // 🔧 确保检测循环存活。
        //   _loopStarted 只表示"曾经起过链"，不代表链现在还活着 —— rAF 链是"一次性"的，
        //   任何一帧 return 掉就再也没人会调下一帧。
        //   用 _loopTick（每帧自增）做**活性探测**：起链后等一小段时间看 tick 是否在涨；
        //   没涨说明链已停摆，重新起一条（旧链已死，不会产生并行双链）。
        this._loopAlive = true;
        if (!this._loopStarted) {
          this._loopStarted = true;
          this._loopTick = 0;
          this._detectionLoop();
        } else {
          // 已有链：探测它是否还活着（等 ~3 帧看 tick 是否增长）
          const before = this._loopTick || 0;
          await new Promise(r => setTimeout(r, 120));
          if ((this._loopTick || 0) === before) {
            console.warn('[MediaPipePoseAdapter] 检测链已停摆，重新启动');
            this._loopTick = 0;
            this._detectionLoop();
          }
        }
      } catch (e) {
        console.error('[MediaPipePoseAdapter] start 失败:', e);
        throw e;
      }
    }

    stop() {
      this.running = false;
      // ⚠️ **不杀检测链**（_loopAlive 保持 true），只停派发。
      //   原因：rAF 链一旦在某帧 return 掉，就再也没人会调用下一帧 —— 链是"一次性"的，
      //   掐断后无法复活。空转代价只是一次极轻的 rAF 回调（不发推理、不占 GPU），
      //   远小于"链死掉后检测彻底失灵"的风险。
      //   start() 时 _loopStarted 仍为 true，不会起第二条链（避免并行双推理流）。
      if (this.pose) {
        try { this.pose.close(); } catch (e) {}
        this.pose = null;
      }
      Platform.camera.close();
      this.video = null;
      this.detector.reset();
    }

    _detectionLoop() {
      // 🔧 真机踩坑：原来这里 `if (!this.running) return;` 会**永久掐断递归链** ——
      //   链一断，后续即使 running 被重新置回 true，也没有任何东西会再调用
      //   _detectionLoop()，检测彻底死掉（症状：摄像头在跑、video.readyState=4、
      //   但 lastLandmarks 永远是 null，基线永远校准不出来）。
      //   修法：**链只由 _loopAlive 控制**，running 只决定"这一帧要不要派发推理"。
      //   stop() 不掐链（链空转），start() 保证链存在（_loopStarted 防双链）。
      if (!this._loopAlive) return;   // 真正关停（仅构造后未启动过等极端情况）
      this._loopTick = (this._loopTick || 0) + 1;   // 活性探测用（start() 据此判断链是否停摆）
      // 🔧 另一个真机坑：**派发节奏必须由 onResults 回调驱动**，不能用 send() 的 promise。
      //   旧版 MediaPipe Solutions API 的 send() promise 在「帧已投喂给 graph」时就 resolve，
      //   而真正的推理结果是通过 a.I 串行链异步回调 onResults 派发的。
      //   用 promise 复位闸门 → 下一帧立刻投喂 → 并发压 graph →
      //   实测 261 次回调里 143 次的结果里**连 poseLandmarks 字段都没有**（不是 null，是缺失）
      //   → lastLandmarks 被置 null → 骨架时有时无 → 基线永远校准不出来。
      //   改成：只有收到 onResults 才允许发下一帧（_readyToSend），天然与 graph 速率对齐。
      if (this.running && this._readyToSend && this.video && this.video.readyState >= 2) {
        this._readyToSend = false;
        // 🔧 兜底：若 graph 卡死不回调，闸门会永久关闭 → 检测彻底停摆。
        //   超时后强制放开（宁可多投一帧，也好过彻底失灵）。
        clearTimeout(this._sendGuard);
        this._sendGuard = setTimeout(() => { this._readyToSend = true; }, 2000);
        this.pose.send({ image: this.video })
          .catch(err => {
            console.warn('[MediaPipePoseAdapter] pose.send 错误:', err);
            // send 失败时也要放开闸门，否则会永久卡住不再派发
            this._readyToSend = true;
          });
      }
      requestAnimationFrame(() => this._detectionLoop());
    }

    _onResults(results) {
      // 收到结果 → 允许投喂下一帧（与 graph 速率对齐，见 _detectionLoop 注释）
      this._readyToSend = true;
      const ts = performance.now();
      if (!results.poseLandmarks) {
        // ⚠️ 注意：这里**不能**把 lastLandmarks 置 null。
        //   MediaPipe 偶尔会产出「无 poseLandmarks 字段」的结果（帧被 graph 跳过），
        //   这不代表画面里没人。若置 null，会把上一帧的有效骨架抹掉 → 骨架时有时无。
        //   保留上一帧结果，等下一帧有效结果覆盖它。
        //
        // 🔍 真机定位提示（2026-12-05）：「骨架恒 0」有两种完全不同的成因，排查顺序是
        //   ① 先看 onResults 有没有在触发（探针：onResults 次数 vs send 次数）
        //      —— 若两者相等且都稳定增长，说明 graph 正常，问题在**画面里没人**；
        //   ② 只有 onResults 次数远少于 send 次数，才是 graph 积压/卡死。
        //   曾经把「画面里没人」误判成「onResults 不触发」，绕了很大一圈。
        return;
      }
      // 镜像 x 坐标，让用户左右直觉一致
      const mirrored = results.poseLandmarks.map(p => ({
        x: 1 - p.x, y: p.y, z: p.z, visibility: p.visibility,
      }));
      this.lastLandmarks = mirrored;
      this.detector.feed(mirrored, ts);
      if (this.onPose) this.onPose(mirrored, ts);
    }

    /** 绘制骨架到指定 canvas */
    drawSkeleton() {
      if (!this.ctx || !this.canvas || !this.lastLandmarks) return;
      const w = this.canvas.width, h = this.canvas.height;
      this.ctx.clearRect(0, 0, w, h);

      // 画连线（简化骨架）
      const CONNECTIONS = [
        [L.LEFT_SHOULDER, L.RIGHT_SHOULDER],
        [L.LEFT_SHOULDER, L.LEFT_ELBOW], [L.LEFT_ELBOW, L.LEFT_WRIST],
        [L.RIGHT_SHOULDER, L.RIGHT_ELBOW], [L.RIGHT_ELBOW, L.RIGHT_WRIST],
        [L.LEFT_SHOULDER, L.LEFT_HIP], [L.RIGHT_SHOULDER, L.RIGHT_HIP],
        [L.LEFT_HIP, L.RIGHT_HIP],
        [L.LEFT_HIP, L.LEFT_KNEE], [L.LEFT_KNEE, L.LEFT_ANKLE],
        [L.RIGHT_HIP, L.RIGHT_KNEE], [L.RIGHT_KNEE, L.RIGHT_ANKLE],
      ];
      this.ctx.strokeStyle = 'rgba(74, 222, 128, 0.85)';
      this.ctx.lineWidth = 3;
      for (const [a, b] of CONNECTIONS) {
        const pA = this.lastLandmarks[a], pB = this.lastLandmarks[b];
        if (!pA || !pB || pA.visibility < 0.4 || pB.visibility < 0.4) continue;
        this.ctx.beginPath();
        this.ctx.moveTo(pA.x * w, pA.y * h);
        this.ctx.lineTo(pB.x * w, pB.y * h);
        this.ctx.stroke();
      }

      // 画关键点
      this.ctx.fillStyle = '#4ade80';
      for (const p of this.lastLandmarks) {
        if (p.visibility < 0.4) continue;
        this.ctx.beginPath();
        this.ctx.arc(p.x * w, p.y * h, 4, 0, Math.PI * 2);
        this.ctx.fill();
      }
    }

    getBaseline() { return this.detector.baseline; }
  }

  // ==========================================================
  // DouyinPoseAdapter —— TODO 占位
  // ==========================================================
  class DouyinPoseAdapter {
    constructor() {
      this.detector = new ActionDetector();
    }
    async start() { throw new Error('DouyinPoseAdapter.start() 尚未实现'); }
    stop() {}
    setSkeletonCanvas() {}
    setActionCallback(cb) { this.detector.onAction = cb; }
    setBaselineReady(cb) { this.detector.onBaselineReady = cb; }
    setTargetAction(action) { this.detector.setTargetAction(action); }
  }

  // ==========================================================
  // 导出
  // ==========================================================
  const isDouyin = typeof global.tt !== 'undefined';
  const ActivePose = isDouyin ? DouyinPoseAdapter : MediaPipePoseAdapter;

  MF.Pose = {
    MediaPipePoseAdapter,
    DouyinPoseAdapter,
    Pose: ActivePose,               // 活动实现
    ActionDetector,
    ACTION,
    ACTION_LABEL,
    L,                              // 关键点索引
  };

})(typeof window !== 'undefined' ? window : globalThis);
