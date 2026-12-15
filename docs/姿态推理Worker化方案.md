# 姿态推理 Worker 化方案

> **⚠️ 最终结论（2026-12-15 真机 A/B）：Worker 化方案失败，不建议启用。**
> 对照组 `?multi=1` 稳定 frameHz 15.9；实验组 `?multi=1&worker=1` 仅 8.6、推理中位 103ms（同步为 ~58ms）。
> 跨线程传帧 + Worker 独立 GPU context 的开销吃掉了主线程解放的收益；排除 GLB 竞争（停 GLB 渲染后帧率无回升）。
> 开关默认关，保留作实验，不要开。要提升稳定性应换方向：降模型/降分辨率/跳帧/回退单人 A 的异步 send()。
>
> 状态：可行性验证 PASS（Worker 能跑），但**端到端性能失败**；adapter 已接入但默认关闭
> 日期：2026-12-15
> 关联实测脚本：`.screenshots/.tmp/measure-perf-competition.cjs`、`.screenshots/.tmp/measure-inference-cost.cjs`、`.screenshots/.tmp/verify-worker-pose.cjs`

---

## 一、背景与结论

### 1.1 问题

引入 Soldier GLB + 多人姿态检测后，动作识别稳定性下降。原怀疑是 GLB 渲染抢占主线程所致。经三层量化测量，结论如下：

| 竞争项 | 实测开销 | 占 16.7ms 帧预算 |
|---|---|---|
| GLB 渲染 + 骨骼重定向（49 骨骼）+ 奖励点投影 | 0.17 ms/帧 | ~1% |
| 多人检测 numPoses 3→1 的差异 | +2.8 ms | ~5% |
| `detectForVideo` 同步推理本身 | **~58 ms/次（约 17fps）** | **绝对大头** |

**根因**：`TasksPoseAdapter` 用的 `detectForVideo()` 是同步阻塞调用，一次约 58ms，直接占住主线程 rAF。动作检测里的时间阈值（`debounceMs=300`、`gaitMinFrames=12`、翻转间隔中位数、3 秒步态窗口）都按稳定帧节奏标定；17fps 下窗口内样本数不足，判定自然抖动。

**结论**：锅不在 GLB，也不在人数，而在同步推理占主线程。降 pixelRatio、合并 rAF、numPoses 3→1 都是小头（收益 <5%）。

### 1.2 为什么是 Worker 化

关键点：`detectForVideo` 的问题不是"API 同步"，而是"58ms 的推理计算占在主线程"。单纯用 Promise 包一层没用——旧 `send()` 方案看起来更稳，是因为节奏由 `onResults` 回调对齐了，计算仍在主线程。

**只有把计算本体搬到另一个线程，才能把这 58ms 从主线程移走。**

收益本质：不是提速（总推理耗时不变，手机仍要算 58ms），而是**解除主线程阻塞**——渲染、骨架驱动、动作检测、UI 拿到稳定帧节奏，从而恢复识别稳定性。多核设备收益明显，单核低端机提升有限。

---

## 二、可行性验证（已 PASS）

### 2.1 验证内容

最小 Worker（`js/pose-worker-probe.js`）独立加载 Tasks Vision，送合成帧，测 Worker 内推理耗时。全程不碰业务代码，不需要真人出镜。

### 2.2 结果

| 项 | 结果 |
|---|---|
| Worker 里初始化 landmarker | 成功，`delegate=GPU` |
| 推理执行 | 20 帧全成功、零错误 |
| 耗时 | 中位 71.2ms / 最小 44.7ms（首帧冷启 689ms 拉高均值） |

Worker 里 71ms 与主线程 58ms 同量级（略高属正常：跨线程传帧 + 独立 GPU context 初始化）。

### 2.3 关键坑：必须 classic Worker

**不能用 module Worker**（`new Worker(url, {type:'module'})`），会报 `ModuleFactory not set.`

根因：`vision_bundle.mjs` 的 wasm 加载器 `Rh()` 在无 `importScripts` 时走 `document.createElement('script')`，Worker 里没有 document → wasm 加载器未设置 `self.ModuleFactory`。

**正确做法**：classic Worker（`new Worker(url)`）+ `importScripts('vision_bundle.js')`。
- `vendor/mediapipe/tasks-vision/vision_bundle.js` 是 IIFE，加载后挂全局 `Vision`（`Vision.PoseLandmarker` / `Vision.FilesetResolver`）。
- `importScripts` 存在使 `Rh()` 走同步加载路径，能正确设置 ModuleFactory。

vendor 里两份 bundle 都在：
- `vision_bundle.js`（IIFE，classic Worker 用）
- `vision_bundle.mjs`（ESM，主页面现有路径用）

---

## 三、架构设计

```
主线程                                Worker 线程（classic）
──────                                ──────────────────────
video 帧
  │ createImageBitmap(video) <2ms
  ├─ postMessage(bitmap, [bitmap]) ──> 收 ImageBitmap
  │                                     detectForVideo(bitmap, ts) ~71ms（已隔离）
  │ <──── postMessage(people) ────────  回传多人关键点（原始坐标）
  │
  ├─ 镜像 x:1-x          （留主线程，在 _onResults 内）
  ├─ PlayerLock.pick()   （留主线程）
  ├─ detector.feed()     （留主线程）
  └─ 渲染 / UI           （不再被阻塞）
```

**边界原则**：Worker 只做推理，回传**原始坐标**。镜像 `x:1-x` 必须留在主线程——现有 `TasksPoseAdapter._onResults()` 接收的是 `detectForVideo` 原始结果、并在内部做镜像；若 Worker 也镜像会造成双重镜像、左右反转。Worker 回传原始坐标可让 `_onResults` 零改动接入。多人锁定、动作检测、奖励点判定同样留在主线程。

**背压位置**：同步 `detectForVideo` 执行期间 Worker 事件循环被占住，后续 FRAME 消息排队、onmessage 看不到它们。因此「只处理最新帧」由**主线程侧**实现（空闲才送帧 + 送帧时取最新 video 帧），Worker 收到一帧处理一帧。

**送帧节奏**：主线程只在空闲时送帧，且每次送当前最新 video 帧，避免延迟累积。代价是可能跳帧——A/B 阶段要专门看走路/跑步（flipHz 步频）的识别率是否受影响。

---

## 四、灰度开关方案

### 4.1 开关定义（沿用现有 `?multi=1` 模式）

`main.js` 的 `init()` 里，紧跟现有 `wantMulti` 判断，加独立开关：

```js
const wantWorker = (MF.useWorkerPose === true)
  || /[?&]worker=1(?:&|$)/.test(location.search);
```

- 默认**关**：不带参数就是当前同步路径，行为零变化。
- 两个入口：URL `?worker=1`（真机 A/B 用）、`MF.useWorkerPose=true`（代码强制）。
- 与 `?multi=1` 正交：只在 `TasksPoseAdapter` 内部生效；单人 A 方案自动忽略。

### 4.2 插入点（改动集中一处）

`main.js` 只传参，不分流：

```js
this.pose = new MF.TasksPoseAdapter({ useWorker: wantWorker });
```

真正的分流在 `TasksPoseAdapter.start()` 内部：`useWorker` 为真 → Worker 路径；否则保持现有同步 `createFromOptions` 路径原样不动。

A 方案、GLB、奖励点、game、UI 全部零改动，风险面收敛到一个类。

### 4.3 三层回退保险

| 层 | 检查 | 失败动作 |
|---|---|---|
| 能力探测 | `typeof Worker`、`createImageBitmap` 支持 | 记 `fallbackReason`，用同步路径 |
| 初始化 | Worker `READY` 消息 + 8 秒超时；GPU 起不来内部已回退 CPU | 超时/报错 → terminate Worker，用同步路径 |
| 运行时 | 连续 12 帧没收到 Worker 结果（Worker 卡死） | 自动降级同步，记录回退事件 |

回退就地切换，不抛错、不中断游戏——延续"B 支持不了就回退 A"的现有设计哲学。`stop()` 统一 terminate Worker，避免残留。

### 4.4 观测状态

`TasksPoseAdapter` 挂只读快照，CDP 一行读取：

```js
pose.getPerfStatus()
// { mode:'worker'|'sync', fallbackReason:null|'...',
//   frameHz: 实测回调帧率, inferMedianMs: 推理中位耗时,
//   fallbackCount: 运行时回退次数, delegate:'GPU'|'CPU' }
```

A/B 分组：
- `?multi=1` → 对照组（同步，现状）
- `?multi=1&worker=1` → 实验组（Worker）

用同一验证脚本读 `getPerfStatus()` + 动作识别命中率，比主观手感客观。

---

## 五、落地顺序

1. ~~把 probe 升级成正式 `pose-worker.js`~~ **已完成**：`js/pose-worker.js` 就绪（统一消息协议 `seq` 配对、原始坐标回传、真实时间戳、`inferMs` 观测、bitmap 用完即释放）。背压由主线程侧实现，见第三节。
2. `TasksPoseAdapter` 加 `useWorker` 分支 + `getPerfStatus()`，**同步路径原样保留**。
3. 真机 A/B：`?multi=1` vs `?multi=1&worker=1`，对比识别命中率与帧节奏稳定性；重点验证走/跑步频判定未受跳帧影响。
4. 达标后把默认值翻成开；旧同步路径继续留作回退，不删除。

---

## 六、风险与待定项

- **跳帧对步频的影响**：背压"只处理最新帧"可能漏掉翻转瞬间，walk/run 判定依赖 `flipHz`。A/B 必须专项验证，若劣化则改为"最多缓存 1 帧"或降低送帧频率但保证均匀。
- **Worker 独立 GPU context 的额外开销**：实测 Worker 内 71ms 略高于主线程 58ms；若低端机上差距进一步扩大，需评估是否抵消了主线程解放的收益。
- **阈值重标定**：帧率从 ~17fps 回到平稳后，`debounceMs=300`、`gaitMinFrames=12` 等时间阈值的窗口样本数变了，含义也变。切换 Worker 后要重新观察这些阈值，必要时重标。
- **`createImageBitmap(video)` 兼容性**：主流 Android Chrome 支持；老 WebView 若不支持，能力探测层会回退同步。
- **单人 A 方案**：Worker 化只针对多人 B 方案。如果最终产品走单人路线，本方案不适用，应另评（legacy `send()` 本身就是异步回调）。

---

## 七、关联文件

| 文件 | 角色 |
|---|---|
| `js/pose-worker.js` | 正式 Worker（classic），已就绪待接入；统一协议、原始坐标回传、观测完备 |
| `js/pose-worker-probe.js` | 验证用最小 Worker，已验证 PASS（保留作回归基线） |
| `js/tasks-pose-adapter.js` | 待改：加 `useWorker` 分支、`getPerfStatus()`、同步路径保留 |
| `js/main.js` | 待改：`init()` 加开关，构造 adapter 时传 `useWorker` |
| `vendor/mediapipe/tasks-vision/vision_bundle.js` | classic Worker 用的 IIFE bundle（已存在） |
| `.screenshots/.tmp/verify-worker-pose.cjs` | 验证驱动脚本（本地临时，不入库） |
