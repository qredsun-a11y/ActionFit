# QA 验证脚本

真机联调与动作识别的自动化验证脚本集合。**全部脚本基于 Node.js（无第三方依赖）**，
通过 Chrome DevTools Protocol（CDP）驱动浏览器：本地 headless Chrome 或真机 Chrome。

## 快速开始

```bash
# 1) 单元测试（无需浏览器，纯合成信号，最快）
node tools/qa/test-gait-detect.cjs     # 走/跑判定 → 期望 失败 0 / 32
node tools/qa/test-jump-detect.cjs     # jump 判定 → 期望 失败 0 / 10

# 2) headless 浏览器回归（需本地 Chrome 已开 --remote-debugging-port）
node tools/qa/verify-actions-refactor.cjs   # 动作单一数据源 → 期望 SUMMARY pass=12 fail=0
node tools/qa/verify-hit-criterion.cjs      # 命中口径对比 → 期望 SUMMARY pass=8 fail=0

# 3) 真机验证（需手机 + adb）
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
| **全身入镜** | 站到摄像头前 **1.5~2m，头到脚踝完整在画**（见下方「全身入镜是硬要求」） |
| 页面已打开 | Chrome 中已打开 `https://192.168.101.10:8443` |

> ⚠️ **adb forward 会自掉**：adb 连接重置后转发失效，所有脚本会报 `fetch failed`。
> 出现该现象先重建转发，不必怀疑代码。

### 全身入镜是硬要求

`verify-all-actions-v5.cjs` 内置**全身入镜硬校验**，不满足直接 `exit 3` 中止：

- 髋/膝/踝 6 个关键点可见度**均需 ≥ 0.5**
- 踝关键点 `y ≤ 1.0`（未出画）

**为什么不做「仅上半身入镜」的放宽**：仅上半身入镜时踝可见度会塌到 0.02~0.05、关键点 y 达 1.4~2.3（出画），
此时走/跑/跳的**腿部特征全部失真** —— 抬腿幅度、左右交替步频、髋部极值都测不准，
跑出来的结论没有意义。宁可让测试明确失败，也不产出误导性数据。

### headless（步骤 2）

本地 Chrome 需以 `--remote-debugging-port=9222` 启动。
**注意本机 IPv4 bind 会被系统拒绝**（`bind() returned an error: 0x271D`），
脚本默认连 `http://[::1]:9222`，用环境变量 `CDP_BASE` 可覆盖。

## 脚本清单

| 脚本 | 类型 | 用途 | 期望结果 |
|---|---|---|---|
| `test-gait-detect.cjs` | 单元 | 走/跑判定：真机实测标定值、距离/帧率/噪声鲁棒性、交叉误判、静止 | 失败 0 / 32 |
| `test-jump-detect.cjs` | 单元 | jump 判定：13~25fps × 0.6~1.1s 周期、幅度边界、不跳反例 | 失败 0 / 10 |
| `verify-actions-refactor.cjs` | headless | 动作单一数据源：模块常量一致性、UI 渲染、语音映射、无 JS 错误 | pass=12 fail=0 |
| `verify-hit-criterion.cjs` | headless | 命中口径对比：得分变化 vs onAction（吃宝石是否被误报） | pass=8 fail=0 |
| `verify-all-actions-v5.cjs` | 真机 | 八动作全面验证：语音播报 + `onAction` 口径 + 全身入镜硬校验 + 链路活性检查 | pass=8 total=8 |
| `reload-phone.cjs` | 真机 | 重载真机页面（**含 `Network.clearBrowserCache`**） | CHECK 打印已加载特性 |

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

### 八动作真机验证（v5）

**必须屏蔽 `MF.App._startLevel`**：
`goGame` 是 `_enterCalibrate` 内部的局部 `const`，改 `MF.App.goGame` **无效**。
关卡 3-2-1 倒计时是异步的（骨架匹配成功后 0.6s 才启动），会把冻结的
`game.state='idle'` 重新置为 COUNTDOWN → 关卡照常推进 65s → 通关 → 结算 →
回首页 → `_stopPoseIfRunning()` 停掉摄像头 → 从第 4 个动作起采样冻结。

同时必须屏蔽阻塞式 `window.alert`（一个弹窗就会冻结页面主线程，CDP 全部超时）。
