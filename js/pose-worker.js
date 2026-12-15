/**
 * pose-worker.js —— 姿态推理 Worker（正式版，classic Worker）
 * ============================================================
 * 职责单一：加载 Tasks Vision PoseLandmarker，接收主线程送来的 ImageBitmap，
 * 同步推理后把「多人关键点原始数组」回传主线程。不做主角锁定、不做镜像、
 * 不做动作检测——这些全部留在主线程，保证识别链路不变。
 *
 * 不镜像：现有 TasksPoseAdapter._onResults() 接收原始 detectForVideo 结果，
 * 并在内部做 x:1-x 镜像。Worker 回传原始坐标，接入时 _onResults 零改动，
 * 避免双重镜像导致左右反转。
 *
 * 为什么 classic Worker（不带 type:module）：
 *   - vision_bundle.js 是 IIFE，importScripts 后挂全局 Vision。
 *   - wasm 加载器 Rh() 检测 importScripts 存在 → 走同步加载，正确设置 self.ModuleFactory。
 *   - module Worker 无 importScripts → 走 document.createElement（Worker 无 document）→ "ModuleFactory not set"。
 *
 * 消息协议（与主线程 TasksPoseAdapter 约定）：
 *   主线程 → Worker:
 *     { type:'INIT', bundleUrl, wasmPath, modelPath, numPoses, minConfidence }
 *     { type:'FRAME', bitmap:ImageBitmap, ts:number, seq:number }
 *     { type:'CLOSE' }
 *   Worker → 主线程:
 *     { type:'READY', delegate:'GPU'|'CPU', numPoses }
 *     { type:'RESULT', seq, ts, people:[[{x,y,z,visibility}×33],...], inferMs }
 *       （people 为原始坐标，与 detectForVideo 的 landmarks 一致；镜像由主线程做）
 *     { type:'ERROR', stage, seq?, message }
 *     { type:'CLOSED' }
 *
 * 背压说明：同步 detectForVideo 执行期间 Worker 事件循环被占住，后续 FRAME
 * 会在消息队列排队、onmessage 看不到它们。因此「只处理最新帧」由主线程控制
 * （空闲才送帧 + 送帧时取最新 video 帧），本 Worker 收到一帧就处理一帧。
 */

let landmarker = null;
let lastTs = -1; // VIDEO 模式时间戳必须严格递增

const fail = (stage, err, seq) => {
  self.postMessage({
    type: 'ERROR', stage,
    seq: (typeof seq === 'number') ? seq : null,
    message: String(err && err.message || err),
  });
};

self.onmessage = async function (e) {
  const d = e.data || {};
  try {
    if (d.type === 'INIT') {
      if (landmarker) throw new Error('landmarker 已初始化，重复 INIT');
      importScripts(d.bundleUrl); // 同步加载 IIFE → 全局 Vision
      const V = self.Vision;
      if (!V || !V.FilesetResolver || !V.PoseLandmarker) {
        throw new Error('Vision 全局未就绪: ' + Object.keys(self).filter(k => /vis/i.test(k)).join(','));
      }
      const fileset = await V.FilesetResolver.forVisionTasks(d.wasmPath);
      const mc = d.minConfidence || 0.5;
      const makeOpts = delegate => ({
        baseOptions: { modelAssetPath: d.modelPath, delegate },
        runningMode: 'VIDEO',
        numPoses: d.numPoses || 3,
        minPoseDetectionConfidence: mc,
        minPosePresenceConfidence: mc,
        minTrackingConfidence: mc,
      });
      let delegate = 'GPU';
      try {
        landmarker = await V.PoseLandmarker.createFromOptions(fileset, makeOpts('GPU'));
      } catch (gpuErr) {
        delegate = 'CPU';
        landmarker = await V.PoseLandmarker.createFromOptions(fileset, makeOpts('CPU'));
      }
      self.postMessage({ type: 'READY', delegate, numPoses: d.numPoses || 3 });
      return;
    }

    if (d.type === 'FRAME') {
      if (!landmarker) throw new Error('landmarker 未初始化');
      const bitmap = d.bitmap;
      if (!bitmap) { fail('FRAME', new Error('bitmap 缺失'), d.seq); return; }

      // 时间戳：用主线程传入的真实 ts，并保证严格递增（VIDEO 模式硬要求）
      let ts = (typeof d.ts === 'number' && isFinite(d.ts)) ? d.ts : performance.now();
      if (ts <= lastTs) ts = lastTs + 1;
      lastTs = ts;

      const t0 = performance.now();
      try {
        const result = landmarker.detectForVideo(bitmap, ts);
        const inferMs = performance.now() - t0;
        // Tasks Vision 1.4.x：多人字段为 landmarks；兼容旧版 poseLandmarks。
        const raw = result && (result.landmarks || result.poseLandmarks);
        // 原始坐标回传：镜像由主线程 _onResults 完成，避免双重镜像左右反转。
        const people = (raw && raw.length)
          ? raw.map(pose => pose.map(p => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility })))
          : [];
        self.postMessage({
          type: 'RESULT',
          seq: (typeof d.seq === 'number') ? d.seq : null,
          ts, people,
          inferMs: +inferMs.toFixed(2),
        });
      } finally {
        try { bitmap.close(); } catch (e) {} // transfer 后由 Worker 持有，用完即释放
      }
      return;
    }

    if (d.type === 'CLOSE') {
      if (landmarker) { try { landmarker.close(); } catch (e) {} }
      landmarker = null;
      lastTs = -1;
      self.postMessage({ type: 'CLOSED' });
      return;
    }

    fail('UNKNOWN', new Error('未知消息类型: ' + d.type), d.seq);
  } catch (err) {
    // FRAME 异常时也要释放 bitmap，避免内存泄漏
    if (d.type === 'FRAME' && d.bitmap) { try { d.bitmap.close(); } catch (e) {} }
    fail(d.type || 'unknown', err, d.seq);
  }
};
