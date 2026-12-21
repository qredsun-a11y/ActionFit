# QA 验证脚本

真机联调与动作识别的自动化验证脚本集合。**全部脚本基于 Node.js（无第三方依赖）**，
通过 Chrome DevTools Protocol（CDP）驱动浏览器：本地 headless Chrome 或真机 Chrome。

## 快速开始

```bash
# 1) 单元测试（无需浏览器，纯合成信号，最快）
node tools/qa/test-gait-detect.cjs     # 走/跑判定 → 期望 失败 0 / 32
node tools/qa/test-jump-detect.cjs     # jump 判定 → 期望 失败 0 / 10

# 2) 离线重放（无需浏览器、无需真人，用入库的真实骨架 fixture）
node tools/qa/replay-detector.cjs --expect=none   # 全量重放 → 期望 SUMMARY pass=24 fail=0
node tools/qa/verify-gait-replay.cjs              # 多帧时间轴自洽 → 期望 SUMMARY pass=7 fail=0
node tools/qa/verify-jump-target-gate.cjs        # 跳跃 target 门控裁定 → 期望 pass=7 fail=0

# 2b) 全关卡计分链路离线通关（无需浏览器/真人，虚拟时钟驱动真实 game.js）
node tools/qa/verify-all-levels-scoring.cjs      # 10 关全跑 → 期望 120 项 PASS / 0 FAIL
node tools/qa/verify-game-scoring.cjs            # 计分单元测试 → 期望 pass=27 fail=0

# 3) headless 浏览器回归（脚本会自启 Chrome，无需手动准备）
node tools/qa/verify-actions-refactor.cjs   # 动作单一数据源 → 期望 SUMMARY pass=12 fail=0
node tools/qa/verify-hit-criterion.cjs      # 命中口径对比 → 期望 SUMMARY pass=8 fail=0
node tools/qa/verify-pose-link.cjs          # 推理链路自检（假摄像头）→ 期望 SUMMARY pass=11 fail=0

# 4) 真机验证（需手机 + adb，仅在确有必要时占用真人）
node tools/qa/reload-phone.cjs                    # 重载真机页面（清缓存）
node tools/qa/verify-all-actions-v5.cjs [秒数]    # 八动作真机全面验证
```

## 前置条件

### 真机（步骤 3）

| 条件 | 命令 / 说明 |
|---|---|
| adb 设备在线 | `adb devices` 应列出 `192.168.101.9:5555  device` |
| CDP 端口转发 | `adb forward --remove-all && adb forward tcp:19222 localabstract:chrome_devtools_remote` |
| 手机已解锁 | `adb shell dumpsys power \| grep mWakefulness` → `Awake`（PIN 锁需手动解锁） |
| **Chrome 在前台** | `adb shell dumpsys window \| grep mCurrentFocus` 必须显示 `com.android.chrome`，不能是 MIUI 桌面 |
| **全身入镜** | 站到摄像头前 **1.5~2m，头到脚踝完整在画**（见下方「全身入镜是硬要求」） |
| 页面已打开 | Chrome 中已打开 `https://192.168.101.10:8443` |

> ⚠️ **adb forward 会自掉**：adb 连接重置后转发失效，所有脚本会报 `fetch failed`。
> 出现该现象先重建转发，不必怀疑代码。

> ⚠️ **Chrome 在后台拿不到摄像头**（真机踩过）：Android Chrome 的后台标签页里
> `getUserMedia` 会**永久挂起** —— 症状是「校准页显示了但 `pose.running` 一直 false、
> `pose.start()` 永不 settle」，基线永远校准不上。
> 排查：`adb shell dumpsys window | grep mCurrentFocus`，若是 `com.miui.home` 就是这个原因；
> 修复：`adb shell monkey -p com.android.chrome -c android.intent.category.LAUNCHER 1`
> 再用 CDP `Page.bringToFront` 激活游戏标签页。

### 全身入镜是硬要求

`verify-all-actions-v5.cjs` 内置**全身入镜硬校验**，不满足直接 `exit 3` 中止：

- 髋/膝/踝 6 个关键点可见度**均需 ≥ 0.5**
- 踝关键点 `y ≤ 1.0`（未出画）

**为什么不做「仅上半身入镜」的放宽**：仅上半身入镜时踝可见度会塌到 0.02~0.05、关键点 y 达 1.4~2.3（出画），
此时走/跑/跳的**腿部特征全部失真** —— 抬腿幅度、左右交替步频、髋部极值都测不准，
跑出来的结论没有意义。宁可让测试明确失败，也不产出误导性数据。

### headless（步骤 3）

**所有 headless 脚本都自带自举，不需要手动准备任何东西。**
`verify-pose-link.cjs` / `capture-landmarks.cjs` / `verify-actions-refactor.cjs` /
`verify-hit-criterion.cjs` 都调用共享模块 `cdp-boot.cjs`：

1. 检查 `http://127.0.0.1:8765/index.html` 是否可达，不可达则用 `python -m http.server` 自启；
2. 检查 CDP 端口，不可达则用 `--headless=new` 拉起一个临时 Chrome
   （带 `--use-fake-device-for-media-stream` 假摄像头、`--use-angle=swiftshader` 软件渲染）；
3. 跑完自动清理临时进程。

> **为什么必须自举**：后台任务起的长驻 Chrome **会被会话回收**（exit 127 是被回收的退出码，
> 不是启动失败），靠外部常驻实例的脚本在会话切换后必然 `FATAL fetch failed`。
> 自举 + 自清理是唯一稳定的做法。

**手动开 Chrome 时**（要复用到别的脚本）：

```bash
"/c/Program Files/Google/Chrome/Application/chrome.exe" \
  --headless=new --remote-debugging-port=9222 --remote-allow-origins=* \
  --user-data-dir="$TMP/chrome-cdp" --no-first-run --no-default-browser-check \
  --enable-unsafe-swiftshader --use-angle=swiftshader \
  --use-fake-device-for-media-stream --use-fake-ui-for-media-stream \
  --ignore-certificate-errors
```

连接地址：脚本默认连 `http://[::1]:9222`，用 `CDP_BASE` 覆盖。
> 2026-12-05 实测：headless 模式下 `http://127.0.0.1:9222` **也能连通**，
> 两个地址都可作为 CDP_BASE（老笔记里的「IPv4 bind 被拒」在 headless 下不复现）。

> ⚠️ **长驻 Chrome 不要接管道**（`| head`）：BrokenPipe 会让进程自杀，
> 表现为「日志停在第 5 条请求后退出」，且退出码被误读成 127。
> 输出重定向到文件即可（`> .tmp/chrome.log 2>&1`）。

## 无人化验证体系（不要频繁占用真人）

真机一次要占用真人几分钟，而判定逻辑改动往往只值一次回归。按「代价从低到高」分四层：

| 层 | 手段 | 需要真人？ | 能覆盖什么 | 不能覆盖什么 |
|---|---|---|---|---|
| L1 | `test-gait-detect` / `test-jump-detect` 单元测试 | 否 | 判定逻辑本身的数学正确性 | 真实骨架分布 |
| L2 | `replay-detector.cjs` 离线重放 | 否 | **真实 MediaPipe 骨架**喂进判定器的行为（静止不误触发、基线校准、多帧步态） | 真人动作的分布真实性（需真机采集） |
| L3 | `verify-pose-link.cjs` headless 假摄像头 | 否 | 推理链路是否活着（onResults/send 是否增长）、wasm 能否初始化 | 画面内容 |
| L4 | `verify-all-actions-v5.cjs` 真机 | **是** | 八动作端到端、真实取景 | — |

**判据：能不动真人就不动真人。**
L2/L3 覆盖不了的（动态动作的真实手感、真实取景），才排 L4。

### L2 fixture 是怎么来的

```
真人照片 ──capture-landmarks.cjs──→ 静态 landmarks fixture（入库，~3KB）
                                        │
真人动作 ──capture-gait-fixture.cjs→ 多帧序列 fixture（frames[{t,p}] + gold）
                                        │
                                        └──replay-detector.cjs──→ 判定轨迹（纯 Node）
```

**静态 fixture**（`capture-landmarks.cjs`）
- 用 MediaPipe **IMAGE 模式**从静态图抽 33 个关键点，
  按运行时的镜像规则（`x → 1-x`）落盘，并打印与真机同口径的**取景体检**
  （踝 y ≤ 0.98、躯干高 0.10~0.45、关键点可见度 ≥ 0.25）。
- **图片不入库**，只有 landmark fixture 入库（`tools/qa/fixtures/*.json`）。
- 现存 fixture：`stand-a` / `stand-flip`（镜像）/ `stand-far`（缩小 0.62，模拟站远）/
  `stand-shift`（平移，模拟站偏）—— 覆盖静止场景的取景鲁棒性。

**多帧序列 fixture**（`capture-gait-fixture.cjs`，真机）
- 逐帧记录**镜像后**的 33 点 + **真机 `performance.now()` 真实时间戳**。
  时间戳是关键：真机帧率在 13~25fps 波动，按帧序号均匀分配时间会让步频算错。
- 采集流程：重载页面 → 校准 → 全身入镜硬校验 → **静止段 3 秒**（语音「请站好不动」，
  同时 `detector.reset()` 重校基线）→ **静止段守卫**（抬腿量≈0 且无误判，否则 exit 3）
  → 语音「开始采集，<动作>」+ 倒数 3 秒 → 动作段 10 秒 → 语音「采集结束」。
- 同时落盘 `gold` = 真机当时实测的 `flipHz`/`avgLiftNorm`/判定计数 + **真机基线** +
  **动作段时间范围** —— 离线重放**必须复现 gold**，否则说明重放链与真机不等价。
- 采完立即在同进程离线重放并打印对照表。

**已采集（2026-12-06，真机 8443）**：

| fixture | 真机 flipHz | 重放 flipHz | 差 | 真机 avgLiftNorm | 重放 | 差 |
|---|---|---|---|---|---|---|
| `gait-walk` | 1.4586 | 1.458 | 0.001 | 0.1158 | 0.1158 | 0.0000 |
| `gait-run` | 3.0139 | 3.012 | 0.002 | 0.3952 | 0.3952 | 0.0000 |
| `gait-jump` | 0.6717 | 0.672 | 0.000 | 0.1552 | 0.1552 | 0.0000 |

→ **重放链与真机完全等价**，走/跑/跳的阈值回归从此零真人。

```bash
# 采集静态 fixture（素材路径任意，注意 .tmp/capture-src/ 已 gitignore）
node tools/qa/capture-landmarks.cjs <图片路径> stand-x [--flip] [--scale=0.62] [--shift=0.10,0.05]

# 采集多帧序列（真机，需 Chrome 在前台 + 全身入镜）
node tools/qa/capture-gait-fixture.cjs walk 10      # 也支持 run / jump

# 离线重放（纯 Node，毫秒级，不需要浏览器也不需要真人）
node tools/qa/replay-detector.cjs --expect=none
```

> 静态 fixture 只能覆盖「静止不误触发」。
> walk/run/jump 本质是**时间序列判定**（踝交替 / 髋部升降），
> 单帧序列喂进去永远不可能命中 —— 必须用多帧序列 fixture。

## 脚本清单

| 脚本 | 类型 | 用途 | 期望结果 |
|---|---|---|---|
| `cdp-boot.cjs` | 工具 | **共享自举模块**：`ensure()` 自起 HTTP 服务 + 临时 headless Chrome，`connect()` 返回最小 CDP 客户端，`cleanup()` 清理进程。被下面所有 headless 脚本复用 | — |
| `test-gait-detect.cjs` | 单元 | 走/跑判定：真机实测标定值、距离/帧率/噪声鲁棒性、交叉误判、静止 | 失败 0 / 32 |
| `test-jump-detect.cjs` | 单元 | jump 判定：13~25fps × 0.6~1.1s 周期、幅度边界、不跳反例 | 失败 0 / 10 |
| `replay-detector.cjs` | 离线 | 真实骨架 fixture 重放判定（纯 Node，零浏览器零真人） | pass=12 fail=0（4 份站立 fixture） |
| `synth-gait.cjs` | 工具 | 运动学合成步态序列（左右踝交替 + 帧率抖动）—— **仅供链路自洽，非真人数据** | — |
| `verify-gait-replay.cjs` | 离线 | 多帧重放链的**时间轴自洽性**：真实时间戳 vs 压缩时间戳对照 | pass=7 fail=0 |
| `verify-jump-target-gate.cjs` | 离线 | 跳跃段 squat/walk 混串是否为真缺陷：同一份真机数据 A/B 切换 targetAction | pass=7 fail=0（门控后 squat/walk=0） |
| `verify-all-levels-scoring.cjs` | 离线 | **全 10 关计分链路通关**：虚拟时钟驱动真实 game.js 逐段命中→结算，分数对账 + combo 满分 | 120 项 PASS / 0 FAIL（10 关 × 12 项） |
| `verify-game-scoring.cjs` | 离线 | 计分链路单元测试（同段去重、combo 封顶、stop 不改状态、完成率封顶） | pass=27 fail=0 |
| `verify-point-layout.cjs` | 离线 | 奖励点布局多档校验：`--torsoH=0.133,0.221,0.35`；torso 锚点按躯干高缩放、ground 锚点保持原尺寸，验证站立不命中/动作可命中/分离度；含 bothraise 独立分开点位 | 三档全通过 |
| `verify-point-rewards-live.cjs` | 真机 | 八动作奖励点检查：逐动作点亮点位 + 手动驱动 update/draw，记录 hits/expected/关节到点距离/缩放系数 | pass=8 total=8 |
| `capture-gait-fixture.cjs` | 真机 | 采集多帧步态序列（`walk\|run\|jump`）→ 紧凑 fixture + 真机金标准，采完立即离线对账 | 帧数 ≥30 且重放与金标准一致 |
| `capture-landmarks.cjs` | 采集 | 图片 → MediaPipe IMAGE 模式 → landmark fixture（含取景体检） | 33 landmarks + 取景 PASS |
| `verify-actions-refactor.cjs` | headless | 动作单一数据源：模块常量一致性、UI 渲染、语音映射、无 JS 错误 | pass=12 fail=0 |
| `verify-hit-criterion.cjs` | headless | 命中口径对比：得分变化 vs onAction（吃宝石是否被误报） | pass=8 fail=0 |
| `verify-pose-link.cjs` | headless | 推理链路自检（假摄像头）：pose.start / 有帧 / onResults 增长 / 无异常 | pass=11 fail=0 |
| `verify-fixA.cjs` | headless | 兔子几何四档验证（远距零回归 + 3 档近距 head/四肢随 grow 放大 + **头颈衔接 neckGap** + **黄金比例 body/head 比** + **前臂短袖 frac** + **黄金头身比 0.653 定档** + **耳朵倒伏收起张角≥45°**），截图 `.screenshots/.tmp/fixA-*.png`（游戏内真实构图） | 39 项 PASS / 0 FAIL |
| `verify-avatar-merge.cjs` | headless | **静态合批视觉回归 A/B**：量化帽子/头世界包围盒，抓矩阵烘焙导致的部件飞离 | 3 项 PASS / 0 FAIL（合批矩阵已改用局部 `m.matrix`） |
| `capture-avatar-showcase.cjs` | headless | **全身立绘展示图**：隐藏 HUD/摄像头/2D 层、干净背景、拉近相机，输出 `.screenshots/.tmp/avatar-showcase.png`（gitignored）；同时在 `PREP` 打印 `neckGap/grow` | 耳朵/脚底完整入镜，neckGap≈0.02 |
| `verify-all-actions-v5.cjs` | 真机 | 八动作全面验证：语音播报 + `onAction` 口径 + 全身入镜硬校验 + 链路活性检查 | pass=8 total=8 |
| `reload-phone.cjs` | 真机 | 重载真机页面（**含 `Network.clearBrowserCache`**） | CHECK 打印已加载特性 |
| `verify-navigation-and-video.cjs` | 真机 | 返回入口 + 视频搬移幂等 + y 驱动静态配置（ROOT_Y_GAIN>0/大死区/rootScreenBase）+ 返回实测 | 12 项 PASS / 0 FAIL |
| `verify-retry-flow-e2e.cjs` | 真机 | "再试一次"端到端：两轮 进关卡→校准，验证第二轮无 TypeError（旧代码 cal-video 占位消失崩溃）、video/canvas/onPose 都正常 | 12 项 PASS / 0 FAIL |
| `verify-squat-fix.cjs` | 真机 | 下蹲/跳跃体感修复（合成骨架，不占真人）：站立微抖脚底锁死、下蹲髋/上身下沉、跳跃鼻尖上抬、地面锚固定+低点可命中 | 7 项 PASS / 0 FAIL |
| `verify-foot-anchor.cjs` | 真机 | ⚠️ 旧判据（ROOT_Y_GAIN=0 脚底零漂移），已被二修取代；静态配置看 `verify-navigation-and-video`，动态看 `verify-squat-fix` | 历史脚本，勿用于当前判据 |

## 关键实现要点

### 走/跑判定（`pose.js`）

```
avgLiftNorm = 踝抬升 / 躯干高（3s 窗口均值，左右腿取高者）
flipHz      = 左右踝交替翻转频率（最近 5 个翻转间隔的中位数）
stepping    = lastFlipAgeMs < 1600 && avgLiftNorm > 0.025
fast        = flipHz >= 2.05        // 主判据
high        = avgLiftNorm >= 0.28   // 仅兜底
```

WALK 刻意**不被** `fast` 挡住：关卡 1~5 关有大量 walk 段，玩家走偏快仍应判走；
真正的跑靠抬腿幅度 ≥0.28 把 walk 排除在 run 之外。

> 用「窗口计数 / 窗口长度」估步频会在 13fps 下把步长量化成 0.33Hz，
> 阈值附近判定抖动 —— 必须用中位数间隔。

### jump 判定（`pose.js`）

髋部极值追踪 + **顶点锁定** + 时间锁存：
上升中更新 `_hipPeakY`，回落后顶点锁定、落差跨帧累积（`_hipDescent`），
`riseAmt > torsoH×0.2 && dropAmt > torsoH×0.15` 才触发，命中后锁存 700ms。

> 「真机命中 15 次」不足以证明实现正确（可能来自噪声偶然满足条件），
> 必须配合可控合成测试做逻辑层验证。

**「跳跃段混 squat/walk」是自由判定假象，不是缺陷**（`verify-jump-target-gate.cjs`）：
真机采集 fixture 时 `targetAction=null`，判定顺序里 squat 分支在 jump 之前，
把跳跃中的屈膝/抬腿帧判成 squat×14/walk×4；真实关卡 jump 段会 `setTargetAction('jump')`，
`want()` 门控掉 squat/walk/run 分支，同一份数据重放出来是 jump×74 / squat=0 / walk=0，
最长连续 jump 段 670ms（防抖门槛 300ms）。改判定逻辑后跑该脚本零真人复核。

### 八动作真机验证（v5）

**必须屏蔽 `MF.App._startLevel`**：
`goGame` 是 `_enterCalibrate` 内部的局部 `const`，改 `MF.App.goGame` **无效**。
关卡 3-2-1 倒计时是异步的（骨架匹配成功后 0.6s 才启动），会把冻结的
`game.state='idle'` 重新置为 COUNTDOWN → 关卡照常推进 65s → 通关 → 结算 →
回首页 → `_stopPoseIfRunning()` 停掉摄像头 → 从第 4 个动作起采样冻结。

同时必须屏蔽阻塞式 `window.alert`（一个弹窗就会冻结页面主线程，CDP 全部超时）。
