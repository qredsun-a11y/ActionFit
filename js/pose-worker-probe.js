/**
 * pose-worker-probe.js —— 第一步可行性验证用最小 Worker（classic 模式，不接入业务）
 * 目标：确认 Tasks Vision 在 Web Worker 中能否初始化 GPU 并推理。
 *
 * 关键：必须用 classic Worker（不带 type:module）。
 *   - vision_bundle.js 是 IIFE，importScripts 后挂全局 Vision。
 *   - wasm 加载器 Rh() 检测 importScripts 存在 → 走同步加载，能正确设置 self.ModuleFactory。
 *   - module Worker 没有 importScripts → 走 document.createElement（Worker 无 document）→ "ModuleFactory not set"。
 * 路径全部由主线程通过 INIT 消息传入（绝对路径）。
 */
let landmarker = null;
let tsCounter = 0;

self.onmessage = async function (e) {
  const d = e.data || {};
  try {
    if (d.type === 'INIT') {
      importScripts(d.bundleUrl); // classic Worker 同步加载 IIFE → 全局 Vision
      const V = self.Vision;
      if (!V || !V.FilesetResolver || !V.PoseLandmarker) {
        throw new Error('Vision 全局未就绪: ' + Object.keys(self).filter(k => /vis/i.test(k)).join(','));
      }
      const fileset = await V.FilesetResolver.forVisionTasks(d.wasmPath);
      const makeOpts = delegate => ({
        baseOptions: { modelAssetPath: d.modelPath, delegate },
        runningMode: 'VIDEO',
        numPoses: d.numPoses || 3,
        minPoseDetectionConfidence: 0.5,
        minPosePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
      let delegate = 'GPU';
      try {
        landmarker = await V.PoseLandmarker.createFromOptions(fileset, makeOpts('GPU'));
      } catch (gpuErr) {
        delegate = 'CPU';
        landmarker = await V.PoseLandmarker.createFromOptions(fileset, makeOpts('CPU'));
      }
      self.postMessage({ type: 'READY', delegate, wasmPath: d.wasmPath });
      return;
    }
    if (d.type === 'FRAME') {
      if (!landmarker) throw new Error('landmarker 未初始化');
      tsCounter += 33; // VIDEO 模式要求时间戳严格递增
      const t0 = performance.now();
      const result = landmarker.detectForVideo(d.bitmap, tsCounter);
      const cost = performance.now() - t0;
      try { if (d.bitmap && d.bitmap.close) d.bitmap.close(); } catch (e) {}
      self.postMessage({
        type: 'RESULT',
        cost: +cost.toFixed(2),
        count: (result && result.landmarks) ? result.landmarks.length : 0,
      });
      return;
    }
    if (d.type === 'CLOSE') {
      if (landmarker) { try { landmarker.close(); } catch (e) {} }
      landmarker = null;
      self.postMessage({ type: 'CLOSED' });
      return;
    }
  } catch (err) {
    try { if (d.type === 'FRAME' && d.bitmap && d.bitmap.close) d.bitmap.close(); } catch (e) {}
    self.postMessage({ type: 'ERROR', stage: d.type || 'unknown', message: String(err && err.message || err) });
  }
};
