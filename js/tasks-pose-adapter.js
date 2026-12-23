/**
 * tasks-pose-adapter.js —— B 方案：Tasks Vision PoseLandmarker 多人检测适配器
 * ============================================================
 * 与 MediaPipePoseAdapter 对外接口完全一致，main.js 无需改动。
 *
 * 内部：
 *   - PoseLandmarker(numPoses>=2, runningMode=VIDEO) 每帧检测所有人
 *   - PlayerLock.pick() 从多人中锁定主角（复用 A 兜底同一套锚点逻辑）
 *   - 只把主角骨架镜像后喂给 ActionDetector，其余人忽略
 *
 * 关键：**就地降级**。若 Tasks Vision 未就绪 / 模型加载失败 / 浏览器不支持，
 *   start() 内部创建一个 MediaPipePoseAdapter 作为 _fallback，并把后续所有调用
 *   代理过去 —— pose 对象引用不变，main.js 的校准闭包无需任何修改。
 */
(function (global) {
  'use strict';
  const MF = global.MF = global.MF || {};
  const Platform = MF.Platform;

  // Worker 内 importScripts 相对 Worker 脚本位置(/js/)解析，而 bridge 里的路径是相对文档(/)。
  // 因此传给 Worker 的路径必须归一化为绝对 URL，否则 ./vendor/... 会错解析成 /js/vendor/...。
  const toAbs = p => (!p || /^https?:\/\//i.test(p)) ? p : location.origin + '/' + String(p).replace(/^\.\//, '');

  const L = { NOSE: 0, LS: 11, RS: 12, LW: 15, RW: 16, LH: 23, RH: 24, LK: 25, RK: 26, LA: 27, RA: 28 };

  class TasksPoseAdapter {
    constructor(opts) {
      opts = opts || {};
      // Worker 灰度：默认关，由 main.js 的 ?worker=1 / MF.useWorkerPose 传入。
      // 关闭时走原有同步 detectForVideo 路径，行为零变化。
      this.useWorker = opts.useWorker === true;
      this._worker = null;
      this._workerReady = false;
      this._workerBusy = false;   // 背压闸门：只有空闲才送下一帧
      this._workerSeq = 0;        // 送帧序号，用于丢弃陈旧结果
      this._lastResultSeq = -1;
      this._lastResultAt = 0;     // watchdog：最近一次收到 RESULT 的时刻
      this._inferMs = 0;          // 最近一帧推理耗时（观测用）
      this._inferSamples = [];    // 最近 N 次推理耗时
      this._fallbackReason = null;
      this._fallbackCount = 0;
      this._resultTimes = [];     // 最近 N 次 _onResults 时刻，算 frameHz

      this._fallback = null;      // 降级后的 A 实例
      this.detector = null;
      this.landmarker = null;
      this.video = null;
      this.running = false;
      this.canvas = null;
      this.ctx = null;
      this.onPose = null;
      this.onPlayerLost = null;
      this.lastLandmarks = null;
      this.lastPeopleCount = 0;   // 最近一帧检测到的人数（供调试/实测采集）
      this._playerLock = null;
      this._lastVideoTime = -1;
      this._loopAlive = false;
      this._loopStarted = false;
      this._loopTick = 0;
      this._raf = 0;
      this.numPoses = 3;
      this.model = 'lite';
      // 缓存外部设置的回调，供降级时迁移
      this._cb = { action: null, baseline: null, target: null };
    }

    setSkeletonCanvas(canvas) {
      this.canvas = canvas;
      if (this._fallback) return this._fallback.setSkeletonCanvas(canvas);
      this.ctx = canvas ? canvas.getContext('2d') : null;
    }
    setActionCallback(cb) {
      this._cb.action = cb;
      if (this._fallback) return this._fallback.setActionCallback(cb);
      if (this.detector) this.detector.onAction = cb;
    }
    setBaselineReady(cb) {
      this._cb.baseline = cb;
      if (this._fallback) return this._fallback.setBaselineReady(cb);
      if (this.detector) this.detector.onBaselineReady = cb;
    }
    setTargetAction(action) {
      this._cb.target = action;
      if (this._fallback) return this._fallback.setTargetAction(action);
      if (this.detector) this.detector.setTargetAction(action);
    }
    setPlayerLostCallback(cb) {
      this.onPlayerLost = cb;
      if (this._fallback && this._fallback.setPlayerLostCallback) this._fallback.setPlayerLostCallback(cb);
      if (this._playerLock) this._playerLock.onPlayerLost = cb;
    }
    getBaseline() {
      if (this._fallback) return this._fallback.getBaseline();
      return this.detector && this.detector.baseline;
    }
    drawSkeleton() {
      if (this._fallback) return this._fallback.drawSkeleton();
      if (!this.ctx || !this.canvas || !this.lastLandmarks) return;
      const w = this.canvas.width, h = this.canvas.height;
      this.ctx.clearRect(0, 0, w, h);
      const lm = this.lastLandmarks;
      const CONNECTIONS = [
        [L.LS, L.RS], [L.LS, L.LW], [L.RS, L.RW],
        [L.LS, L.LH], [L.RS, L.RH],
        [L.LH, L.RH], [L.LH, L.LK], [L.LK, L.LA],
        [L.RH, L.RK], [L.RK, L.RA],
      ];
      this.ctx.strokeStyle = 'rgba(74, 222, 128, 0.85)';
      this.ctx.lineWidth = 3;
      for (const [a, b] of CONNECTIONS) {
        const pA = lm[a], pB = lm[b];
        if (!pA || !pB || pA.visibility < 0.4 || pB.visibility < 0.4) continue;
        this.ctx.beginPath();
        this.ctx.moveTo(pA.x * w, pA.y * h);
        this.ctx.lineTo(pB.x * w, pB.y * h);
        this.ctx.stroke();
      }
      this.ctx.fillStyle = '#4ade80';
      for (const p of lm) {
        if (p.visibility < 0.4) continue;
        this.ctx.beginPath();
        this.ctx.arc(p.x * w, p.y * h, 4, 0, Math.PI * 2);
        this.ctx.fill();
      }
    }

    /** 同步路径：在主线程创建 landmarker（Worker 未启用 / Worker 初始化失败时走这里） */
    async _createLandmarkerSync() {
      const TV = MF.TasksVision;
      const fileset = TV.fileset || await TV.FilesetResolver.forVisionTasks(TV.wasmPath);
      const modelPath = (TV.modelPath && TV.modelPath[this.model]) || (TV.modelPath && TV.modelPath.lite);
      if (!modelPath) throw new Error('未找到模型路径');
      const makeOpts = delegate => ({
        baseOptions: { modelAssetPath: modelPath, delegate },
        runningMode: 'VIDEO',
        numPoses: this.numPoses,
        minPoseDetectionConfidence: 0.5,
        minPosePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
      try {
        this.landmarker = await TV.PoseLandmarker.createFromOptions(fileset, makeOpts('GPU'));
        this._delegate = 'GPU';
      } catch (gpuErr) {
        console.warn('[TasksPose] GPU 失败改用 CPU:', gpuErr && gpuErr.message || gpuErr);
        this.landmarker = await TV.PoseLandmarker.createFromOptions(fileset, makeOpts('CPU'));
        this._delegate = 'CPU';
      }
    }

    /**
     * 启动 Worker。成功返回 true；失败（能力不支持/超时/ERROR）置 _fallbackReason 并返回 false。
     * 失败不直接降级到 A —— 由 start() 决定先退到同步多人路径。
     */
    _startWorker() {
      // 保险 1：能力探测
      if (typeof Worker === 'undefined' || typeof createImageBitmap === 'undefined') {
        this._fallbackReason = '能力不支持: Worker/createImageBitmap 缺失';
        return Promise.resolve(false);
      }
      const base = location.origin;
      return new Promise(resolve => {
        let settled = false;
        const finish = ok => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (!ok) this._stopWorker();
          resolve(ok);
        };
        try {
          this._worker = new Worker(base + '/js/pose-worker.js'); // classic，见协议注释
        } catch (e) {
          this._fallbackReason = 'Worker 创建失败: ' + (e && e.message || e);
          resolve(false);
          return;
        }
        this._worker.onmessage = (e) => this._onWorkerMessage(e, finish);
        this._worker.onerror = (e) => {
          this._fallbackReason = 'Worker onerror: ' + (e && e.message || e);
          finish(false);
        };
        // 保险 2：READY 超时
        const timer = setTimeout(() => {
          this._fallbackReason = 'Worker READY 超时(8s)';
          finish(false);
        }, 8000);
        const TV = MF.TasksVision;
        const modelPath = (TV.modelPath && TV.modelPath[this.model]) || (TV.modelPath && TV.modelPath.lite);
        this._worker.postMessage({
          type: 'INIT',
          bundleUrl: base + '/vendor/mediapipe/tasks-vision/vision_bundle.js',
          wasmPath: toAbs(TV.wasmPath),
          modelPath: toAbs(modelPath),
          numPoses: this.numPoses,
          minConfidence: 0.5,
        });
      });
    }

    _onWorkerMessage(e, initFinish) {
      if (!this._worker) return; // Worker 已关闭/降级，忽略迟到消息（慢设备超时后到的 READY）
      const d = e.data || {};
      if (d.type === 'READY') {
        this._workerReady = true;
        this._delegate = d.delegate;
        console.log('[TasksPose] Worker 就绪 delegate=' + d.delegate + ' numPoses=' + d.numPoses);
        if (initFinish) initFinish(true);
        return;
      }
      if (d.type === 'RESULT') {
        this._workerBusy = false;
        this._lastResultAt = performance.now();
        this._inferMs = d.inferMs || 0;
        this._inferSamples.push(d.inferMs || 0);
        if (this._inferSamples.length > 60) this._inferSamples.shift();
        // 丢弃陈旧结果：序号倒退（worker 队列里排队的老帧）直接忽略
        if (typeof d.seq === 'number' && d.seq < this._lastResultSeq) return;
        this._lastResultSeq = (typeof d.seq === 'number') ? d.seq : this._lastResultSeq;
        // 原始坐标包装成 _onResults 期望的形状 —— 镜像/锁定/feed 全部复用现有逻辑
        this._onResults({ landmarks: d.people }, d.ts);
        return;
      }
      if (d.type === 'ERROR') {
        console.warn('[TasksPose] Worker ERROR:', d.stage, d.message);
        this._workerBusy = false;
        if (!this._workerReady && initFinish) {
          this._fallbackReason = 'Worker INIT 错误: ' + d.stage + ' ' + d.message;
          initFinish(false);
        }
        return;
      }
    }

    /** 送一帧给 Worker（背压：只在空闲时由 _loop 调用） */
    _sendFrame() {
      if (!this._workerReady || this._workerBusy || !this.video) return;
      this._workerBusy = true;
      const ts = performance.now();
      const seq = ++this._workerSeq;
      createImageBitmap(this.video).then(bitmap => {
        if (!this._worker || !this._workerReady) { try { bitmap.close(); } catch (e) {} this._workerBusy = false; return; }
        this._worker.postMessage({ type: 'FRAME', bitmap, ts, seq }, [bitmap]);
      }).catch(err => {
        this._workerBusy = false;
        console.warn('[TasksPose] createImageBitmap 失败:', err && err.message || err);
      });
    }

    _stopWorker() {
      if (this._worker) {
        try { this._worker.postMessage({ type: 'CLOSE' }); } catch (e) {}
        try { this._worker.terminate(); } catch (e) {}
      }
      this._worker = null;
      this._workerReady = false;
      this._workerBusy = false;
    }

    /** 就地降级为 A：创建 MediaPipePoseAdapter，迁移回调，代理视频/canvas */
    async _degrade(reason) {
      console.warn('[TasksPose] 降级为单人 pose：', reason);
      if (this._fallback) return this._fallback;
      this._fallbackCount++;
      if (!MF.Pose || !MF.Pose.MediaPipePoseAdapter) throw new Error('无法降级：MediaPipePoseAdapter 不可用');
      try { if (this.landmarker) { this.landmarker.close(); this.landmarker = null; } } catch (e) {}
      this._stopWorker();
      this._loopAlive = false;
      cancelAnimationFrame(this._raf);

      const A = new MF.Pose.MediaPipePoseAdapter();
      this._fallback = A;
      // 迁移回调与已设置状态
      if (this._cb.action) A.setActionCallback(this._cb.action);
      if (this._cb.baseline) A.setBaselineReady(this._cb.baseline);
      if (this._cb.target) A.setTargetAction(this._cb.target);
      if (this.onPlayerLost && A.setPlayerLostCallback) A.setPlayerLostCallback(this.onPlayerLost);
      if (this.canvas) A.setSkeletonCanvas(this.canvas);
      if (this.onPose) A.onPose = this.onPose;
      // 摄像头可能已被本适配器打开；关掉让 A 重新打开（Platform 共用同一 video）
      try { Platform.camera.close(); } catch (e) {}
      this.video = null;
      await A.start();
      return A;
    }

    async start() {
      if (this.running || this._fallback) return;
      const TV = MF.TasksVision;
      if (!TV || !TV.FilesetResolver || !TV.PoseLandmarker || TV.error) {
        return this._degrade('Tasks Vision 未就绪: ' + (TV && TV.error || 'ESM 未加载'));
      }
      try {
        this.video = await Platform.camera.open();

        // 推理路径选择：Worker 优先（开关开时），失败降级到同步多人，同步再失败才降 A。
        let mode = 'sync';
        if (this.useWorker) {
          const ok = await this._startWorker();
          if (ok) mode = 'worker';
          else console.warn('[TasksPose] Worker 不可用，退回同步多人：', this._fallbackReason);
        }
        if (mode === 'sync') await this._createLandmarkerSync();
        this._mode = mode;

        // ActionDetector 来自 pose.js 导出
        const AD = MF.Pose && MF.Pose.ActionDetector;
        if (!AD) throw new Error('ActionDetector 不可用');
        this.detector = new AD();
        if (this._cb.action) this.detector.onAction = this._cb.action;
        if (this._cb.baseline) this.detector.onBaselineReady = this._cb.baseline;
        if (this._cb.target) this.detector.setTargetAction(this._cb.target);
        this._playerLock = new MF.PlayerLock();
        this._playerLock.enabled = !!MF.usePlayerLock;
        if (this.onPlayerLost) this._playerLock.onPlayerLost = this.onPlayerLost;

        this.running = true;
        this._lastVideoTime = -1;
        this._loopAlive = true;
        if (!this._loopStarted) {
          this._loopStarted = true;
          this._loop();
        }
        console.log('[TasksPose] 多人检测已启动 mode=' + mode + ' delegate=' + this._delegate + ' numPoses=' + this.numPoses + ' model=' + this.model);
      } catch (e) {
        await this._degrade('初始化失败: ' + (e && e.message || e));
      }
    }

    stop() {
      if (this._fallback) return this._fallback.stop();
      this.running = false;
      this._loopAlive = false;
      cancelAnimationFrame(this._raf);
      this._stopWorker();
      if (this.landmarker) {
        try { this.landmarker.close(); } catch (e) {}
        this.landmarker = null;
      }
      Platform.camera.close();
      this.video = null;
      if (this.detector) this.detector.reset();
      if (this._playerLock) this._playerLock.reset();
    }

    _loop() {
      if (!this._loopAlive) return;
      this._loopTick++;

      if (this._mode === 'worker' && this._workerReady) {
        // 保险 3：运行时 watchdog —— Worker 卡死（连续 4s 无结果）→ 降级同步多人
        if (this._lastResultAt && (performance.now() - this._lastResultAt) > 4000) {
          console.warn('[TasksPose] Worker 4s 无结果，降级同步路径');
          this._fallbackReason = 'Worker 运行时超时(4s无结果)';
          this._fallbackCount++;
          this._stopWorker();
          this._mode = 'degrading'; // 空窗期：既不送帧也不走同步，等 landmarker 建好
          this._createLandmarkerSync()
            .then(() => { this._mode = 'sync'; this._lastResultAt = 0; })
            .catch(e => this._degrade('Worker降级同步失败: ' + (e && e.message || e)));
          this._raf = requestAnimationFrame(() => this._loop());
          return;
        }
        // 背压送帧：空闲 + 视频有新帧才送；送帧时取当前最新 video 帧
        if (this.running && !this._workerBusy && this.video && this.video.readyState >= 2
            && this.video.currentTime !== this._lastVideoTime) {
          this._lastVideoTime = this.video.currentTime;
          this._sendFrame();
        }
      } else if (this.running && this.landmarker && this.video && this.video.readyState >= 2
          && this.video.currentTime !== this._lastVideoTime) {
        // 同步路径：保持原样
        this._lastVideoTime = this.video.currentTime;
        const ts = performance.now();
        try {
          const result = this.landmarker.detectForVideo(this.video, ts);
          this._onResults(result, ts);
        } catch (e) {
          console.warn('[TasksPose] detectForVideo 错误:', e && e.message || e);
        }
      }
      this._raf = requestAnimationFrame(() => this._loop());
    }

    _onResults(result, ts) {
      // 观测：记录结果节奏（仅供 getPerfStatus，不参与识别逻辑）
      this._resultTimes.push(ts);
      if (this._resultTimes.length > 60) this._resultTimes.shift();
      // ⚠️ Tasks Vision 1.4.0 把多人骨架字段从 poseLandmarks 改名为 landmarks。
      // 兼容两种字段名，否则新版本下永远读到 undefined → 检测不到人。
      const list = result && (result.landmarks || result.poseLandmarks);
      if (!list || !list.length) { this.lastPeopleCount = 0; return; }
      this.lastPeopleCount = list.length;
      // ★ 2026-12-24 坏帧拦截：NaN 坐标会永久污染 EMA 平滑、布局尺子与 3D 根节点
      const people = list.map(pose => pose.map(p => ({
        x: 1 - p.x, y: p.y,
        z: Number.isFinite(p.z) ? p.z : 0,
        visibility: Number.isFinite(p.visibility) ? p.visibility : 0,
      }))).filter(pose => pose.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
      if (!people.length) return;
      let chosen;
      if (this._playerLock && MF.usePlayerLock) chosen = this._playerLock.pick(people);
      else chosen = people[0];
      if (!chosen) return;
      this.lastLandmarks = chosen;
      this.detector.feed(chosen, ts);
      if (this.onPose) this.onPose(chosen, ts);
    }

    /** 灰度观测快照：CDP 一行读取，供 A/B 对比（只读，不改状态） */
    getPerfStatus() {
      if (this._fallback) {
        const s = this._fallback.getPerfStatus ? this._fallback.getPerfStatus() : {};
        return Object.assign({}, s, { mode: 'sync-A', fallbackReason: this._fallbackReason, fallbackCount: this._fallbackCount });
      }
      const r = this._resultTimes;
      let frameHz = 0;
      if (r.length >= 2) {
        const span = (r[r.length - 1] - r[0]) / 1000;
        if (span > 0) frameHz = +((r.length - 1) / span).toFixed(1);
      }
      const inf = this._inferSamples.slice().sort((a, b) => a - b);
      return {
        mode: (this._mode === 'worker' && this._workerReady) ? 'worker' : 'sync',
        delegate: this._delegate || null,
        fallbackReason: this._fallbackReason,
        fallbackCount: this._fallbackCount,
        requestedWorker: this.useWorker,
        frameHz,
        inferMedianMs: inf.length ? +inf[Math.floor(inf.length / 2)].toFixed(2) : null,
        inferMaxMs: inf.length ? +inf[inf.length - 1].toFixed(2) : null,
        lastInferMs: this._inferMs || null,
        workerBusy: this._workerBusy,
      };
    }
  }

  MF.TasksPoseAdapter = TasksPoseAdapter;
})(typeof window !== 'undefined' ? window : globalThis);
