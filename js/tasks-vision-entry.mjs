// ESM 入口：从本地 vendor 加载 Tasks Vision，避免把 bundle 路径写死在桥接脚本里
export { FilesetResolver, PoseLandmarker, DrawingUtils } from '../vendor/mediapipe/tasks-vision/vision_bundle.mjs';
