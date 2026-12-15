/**
 * tasks-pose-bridge.js —— ESM 桥接：把 MediaPipe Tasks Vision 挂到全局
 * -----------------------------------------------------------
 * 背景：pose.js 是普通 script（IIFE），而 @mediapipe/tasks-vision 只提供 ESM。
 * 本模块用 importmap 别名加载 vision_bundle.mjs，再把所需类挂到 MF.TasksVision，
 * 供 pose.js 里的 TasksPoseAdapter 使用。
 *
 * 加载失败不应影响旧链路：全部吞掉异常，只把 ok 置 false。
 */
(function () {
  'use strict';
  const MF = (typeof window !== 'undefined' ? window : globalThis).MF =
    (typeof window !== 'undefined' ? window : globalThis).MF || {};
  MF.TasksVision = MF.TasksVision || { ok: false, ready: false, error: null };

  const WASM_PATH = './vendor/mediapipe/tasks-vision/wasm';
  const MODEL_PATH = {
    lite: './vendor/mediapipe/tasks-vision/models/pose_landmarker_lite.task',
    full: './vendor/mediapipe/tasks-vision/models/pose_landmarker_full.task',
  };

  import('./tasks-vision-entry.mjs')
    .then(async mod => {
      MF.TasksVision.FilesetResolver = mod.FilesetResolver;
      MF.TasksVision.PoseLandmarker = mod.PoseLandmarker;
      MF.TasksVision.DrawingUtils = mod.DrawingUtils;
      MF.TasksVision.wasmPath = WASM_PATH;
      MF.TasksVision.modelPath = MODEL_PATH;
      // 预先解析 wasm fileset（I/O 在后台完成，不阻塞首屏）
      try {
        MF.TasksVision.fileset = await mod.FilesetResolver.forVisionTasks(WASM_PATH);
      } catch (e) {
        MF.TasksVision.error = 'fileset: ' + String(e && e.message || e);
      }
      MF.TasksVision.ok = true;
      MF.TasksVision.ready = true;
    })
    .catch(err => {
      MF.TasksVision.error = String(err && err.message || err);
      console.warn('[TasksVision] ESM 加载失败，将回退 legacy pose：', MF.TasksVision.error);
    });
})();
