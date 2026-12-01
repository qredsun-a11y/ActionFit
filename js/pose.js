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

  // 动作常量
  const ACTION = {
    NONE: 'none',
    RUN: 'run', JUMP: 'jump', WALK: 'walk', SQUAT: 'squat',
    ARMSTRETCH: 'armstretch', LEFTRASE: 'leftrase',
    RIGHTRASE: 'rightraise', BOTHRAISE: 'bothraise',
  };

  // 动作中文显示名（UI 用）
  const ACTION_LABEL = {
    run: '🏃 原地跑', jump: '🦘 跳跃', walk: '🚶 原地走', squat: '🦵 蹲',
    armstretch: '✋ 手臂伸展', leftrase: '☝️ 左臂上举',
    rightraise: '☝️ 右臂上举', bothraise: '🙌 双臂上举',
    none: '待识别…',
  };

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
      this.actionStableSince = 0; // 当前动作首次识别到的时间戳
      this.stableThresholdMs = 300; // 防抖：稳定 300ms 才确认
      this.onAction = null; // 回调 (actionType, confidence, duration)
      this.onBaselineReady = null;

      // 历史缓冲用于跑步/跳跃等时间序列分析
      this._hipYHistory = []; // 骨盆 y 的最近 10 帧
      this._jumpCooldown = 0;
      this._runCounter = 0;
      this._walkCounter = 0;
      this._lastAnkleLiftL = 0;
      this._lastAnkleLiftR = 0;

      // 帧时间
      this._lastTs = 0;
      this._frameSkip = 0;
    }

    reset() {
      this.baseline = null;
      this.smoothLm = null;
      this.currentAction = ACTION.NONE;
      this.actionStableSince = 0;
      this._hipYHistory.length = 0;
      this._jumpCooldown = 0;
      this._runCounter = 0;
      this._walkCounter = 0;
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
      if (!this.baseline && this._goodFrame(this.smoothLm)) {
        this._calibrateBaseline(this.smoothLm);
        if (this.onBaselineReady) this.onBaselineReady();
      }

      // 检测动作
      if (!this.baseline) return;
      const action = this._detect(this.smoothLm, timestampMs);
      this._applyDebounce(action, timestampMs);
    }

    _goodFrame(lm) {
      // 关键部位可见度 >= 0.5
      const ids = [L.NOSE, L.LEFT_SHOULDER, L.RIGHT_SHOULDER,
                   L.LEFT_HIP, L.RIGHT_HIP, L.LEFT_KNEE, L.RIGHT_KNEE];
      for (const i of ids) if (!lm[i] || lm[i].visibility < 0.5) return false;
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

    /** 核心检测逻辑 */
    _detect(lm, ts) {
      const b = this.baseline;

      // 几何量
      const midShoulderY = (lm[L.LEFT_SHOULDER].y + lm[L.RIGHT_SHOULDER].y) / 2;
      const midHipY = (lm[L.LEFT_HIP].y + lm[L.RIGHT_HIP].y) / 2;
      const torsoH = b.torsoHeight;
      const bodyH = b.bodyHeight;

      // 1. 蹲（最高优先级，因为躯干 y 位置最低）
      const hipDrop = midHipY - b.hipY; // > 0 表示髋下移（图像 y 增大）→ 蹲
      if (hipDrop > torsoH * 0.35) {
        return ACTION.SQUAT;
      }

      // 2. 双臂上举 / 单臂上举（高优先级）
      const wristAboveShoulder_L = lm[L.LEFT_WRIST].y < midShoulderY - torsoH * 0.15;
      const wristAboveShoulder_R = lm[L.RIGHT_WRIST].y < midShoulderY - torsoH * 0.15;
      if (wristAboveShoulder_L && wristAboveShoulder_R) return ACTION.BOTHRAISE;
      if (wristAboveShoulder_L) return ACTION.LEFTRASE;
      if (wristAboveShoulder_R) return ACTION.RIGHTRASE;

      // 3. 手臂水平伸展
      const wristNearShoulderY_L = Math.abs(lm[L.LEFT_WRIST].y - lm[L.LEFT_SHOULDER].y) < torsoH * 0.25;
      const wristNearShoulderY_R = Math.abs(lm[L.RIGHT_WRIST].y - lm[L.RIGHT_SHOULDER].y) < torsoH * 0.25;
      const wristFarFromTorso_L = Math.abs(lm[L.LEFT_WRIST].x - lm[L.LEFT_SHOULDER].x) > torsoH * 0.3;
      const wristFarFromTorso_R = Math.abs(lm[L.RIGHT_WRIST].x - lm[L.RIGHT_SHOULDER].x) > torsoH * 0.3;
      if ((wristNearShoulderY_L && wristFarFromTorso_L) ||
          (wristNearShoulderY_R && wristFarFromTorso_R)) {
        return ACTION.ARMSTRETCH;
      }

      // 4. 跳跃 / 走 / 跑：靠骨盆 y 的时间序列变化
      this._hipYHistory.push(midHipY);
      if (this._hipYHistory.length > 10) this._hipYHistory.shift();

      // 4a. 跳跃检测：骨盆 y 先上升（人起跳）后下降（落地）脉冲
      if (this._jumpCooldown > 0) this._jumpCooldown -= 1;
      if (this._hipYHistory.length >= 6 && this._jumpCooldown === 0) {
        const rise = this._hipYHistory[0] - this._hipYHistory[3];  // 上升幅度
        const fall = this._hipYHistory[3] - this._hipYHistory[5];  // 下降幅度
        if (rise > torsoH * 0.2 && fall > torsoH * 0.15) {
          this._jumpCooldown = 30; // 冷却 30 帧
          return ACTION.JUMP;
        }
      }

      // 4b. 脚踝抬升幅度区分走 vs 跑
      const ankleLiftL = b.ankleY - lm[L.LEFT_ANKLE].y;  // 当前帧左脚抬升量
      const ankleLiftR = b.ankleY - lm[L.RIGHT_ANKLE].y;
      const ankleDiff = Math.abs(ankleLiftL - ankleLiftR); // 双脚交替差
      const midAnkleLift = (ankleLiftL + ankleLiftR) / 2;

      // 4c. 骨盆 y 方差判断活跃度
      if (this._hipYHistory.length >= 6) {
        const mean = avg(this._hipYHistory);
        let variance = 0;
        for (const v of this._hipYHistory) variance += (v - mean) * (v - mean);
        variance /= this._hipYHistory.length;
        const hipVarNorm = variance / (torsoH * torsoH); // 归一化

        if (hipVarNorm > 0.015 && midAnkleLift > torsoH * 0.15) {
          // 高方差 + 脚抬得高 → 跑
          return ACTION.RUN;
        } else if (hipVarNorm > 0.003 && midAnkleLift > torsoH * 0.05) {
          // 中等方差 + 小幅抬脚 → 走
          return ACTION.WALK;
        }
      }

      return ACTION.NONE;
    }

    _applyDebounce(action, ts) {
      if (action !== this.currentAction) {
        this.currentAction = action;
        this.actionStableSince = ts;
        return;
      }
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
      this.lastLandmarks = null; // 镜像后的 landmarks，供外部 drawSkeleton
    }

    setSkeletonCanvas(canvas) {
      this.canvas = canvas;
      this.ctx = canvas ? canvas.getContext('2d') : null;
    }

    setActionCallback(cb) { this.detector.onAction = cb; }
    setBaselineReady(cb) { this.detector.onBaselineReady = cb; }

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

        // 开跑
        this.running = true;
        this._detectionLoop();
      } catch (e) {
        console.error('[MediaPipePoseAdapter] start 失败:', e);
        throw e;
      }
    }

    stop() {
      this.running = false;
      if (this.pose) {
        try { this.pose.close(); } catch (e) {}
        this.pose = null;
      }
      Platform.camera.close();
      this.video = null;
      this.detector.reset();
    }

    _detectionLoop() {
      if (!this.running) return;
      // 上一帧推理未完成时不再派发（慢设备上推理可能超过帧间隔，堆积会拖垮页面）
      if (!this._sending && this.video && this.video.readyState >= 2) {
        this._sending = true;
        this.pose.send({ image: this.video })
          .catch(err => {
            console.warn('[MediaPipePoseAdapter] pose.send 错误:', err);
          })
          .finally(() => { this._sending = false; });
      }
      requestAnimationFrame(() => this._detectionLoop());
    }

    _onResults(results) {
      const ts = performance.now();
      if (!results.poseLandmarks) {
        this.lastLandmarks = null;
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
