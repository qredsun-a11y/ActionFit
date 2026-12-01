# 体感大冒险 · 神州行 MotionFit - 实现计划 v2

## Task 1: 项目脚手架与入口页
- **Status**: `pending`
- **Priority**: high
- **Depends On**: None
- **Description**:
  - 创建 `index.html`（浏览器 Demo 入口），5 个 screen：home（首页含神州缩略地图）/ map（关卡地图）/ game / result / calendar
  - jsDelivr 引入 MediaPipe Pose / CameraUtils / DrawingUtils
  - 脚本加载顺序：platform.js → pose.js → storage.js → levels.js → game.js → main.js
  - 页面启动进入 home，其他 screen 默认隐藏
- **Acceptance Criteria Addressed**: AC-1（前置）
- **Test Requirements**:
  - `rule` TR-1.1: 打开 index.html 无 404；控制台脚本无 error；所有 screen DOM 存在
  - `rule` TR-1.2: MediaPipe 三个 CDN 资源均 200 OK
- **Notes**: 入口同时注释抖音小游戏目录结构说明（game.json + main.js 迁移到抖音目录时替换 platform.js 即可）

## Task 2: PlatformAdapter 抽象层 + BrowserPlatform 实现
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - `platform.js`：定义 `PlatformAdapter` 接口（camera / canvas / storage / persist）
  - BrowserPlatform：`getUserMedia` + HTMLCanvasElement API + localStorage
  - 统一导出 `window.MF.Platform`
  - 在接口处留 TODO：DouyinPlatform 替换（tt.createCamera / tt.createCanvas / tt.setStorage）
- **Acceptance Criteria Addressed**: AC-11
- **Test Requirements**:
  - `rule` TR-2.1: 核心游戏文件后续无 `localStorage` / `getUserMedia` 直接调用，均经 Platform
  - `rule` TR-2.2: BrowserPlatform 可成功打开摄像头 + 创建 canvas + 读写 storage
- **Notes**: 这是 v2 新增，保证抖音迁移零改动核心

## Task 3: PoseAdapter + MediaPipePoseAdapter
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 2
- **Description**:
  - `pose.js`：PoseAdapter 接口 init / start / stop / onPose(cb)
  - MediaPipePoseAdapter：初始化 MediaPipe Pose（modelComplexity=1, smoothLandmarks=true, minDetectionConfidence=0.5, minTrackingConfidence=0.5）
  - 内部 EMA 平滑 landmarks（α=0.6）
  - 提供 drawSkeleton(canvas, ctx) 绘制 33 点骨架
  - 镜像 x 坐标 + canvas 水平翻转保证显示直觉
  - 自动校准站立基线（首次骨架到达时）
  - 输出 `landmarks3d` 与图像尺寸
  - 统一挂 window.MF.Pose
- **Acceptance Criteria Addressed**: AC-1, AC-11
- **Test Requirements**:
  - `rule` TR-3.1: 连续 50 帧均返回 33 点骨架；骨架跟随移动
  - `rule` TR-3.2: drawSkeleton 调用后 canvas 有绘制内容
- **Notes**: DouyinPoseAdapter 预留接口注释（tfjs-lite BlazePose Tiny + tt.* 画布）

## Task 4: 8 种大动作识别算法
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 3
- **Description**:
  - 在 pose.js 内实现 ActionDetector 类
  - 输入：landmarks 33 点 + 站立基线
  - 8 种动作检测：
    - RUN: 骨盆 y 方差大 + 膝关节角交替 ~0.5s
    - JUMP: 骨盆 y 一阶差分 正→负 完整脉冲
    - WALK: 双脚交替抬升，幅度小于 run
    - SQUAT: 髋 y > 基线 + 肩髋距离 0.4
    - ARMSTRETCH: 手腕 y 与肩 y 差 < 0.1×躯干高 且 手腕远离躯干 0.3×躯干高
    - LEFTRASE / RIGHTRASE / BOTHRAISE: 同侧手腕 y < 肩 y - 0.2×躯干高
  - 防抖状态机：同动作持续 ≥ 300ms 才确认，切换重置
  - 对外 emit 'action' 事件，参数 { type, confidence, duration }
- **Acceptance Criteria Addressed**: AC-2, AC-12
- **Test Requirements**:
  - `rule` TR-4.1: 8 种动作每一种都能触发 'action' 事件
  - `rubric` TR-4.2: 准确率 1-5；锚点 1<50%、3≈70%、5>90%；阈值 ≥4（≥85%）；证据=人工 10×8 次
- **Notes**: 阈值可通过 MF.Pose.ActionDetector.THRESHOLDS 微调

## Task 5: 基础样式系统
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 深色主题 + 地理场景动态主色（通过 data-level-bg 变量切换）
  - 首页：神州缩略地图（10 个圆点从南到北排布）、stat-card、主按钮
  - 地图页：水平/垂直地图（用 SVG 或 canvas 绘制中国轮廓简化版，关卡点标记）、锁定灰点/通关金点/当前激活亮点
  - 游戏页：stage（视频 + 骨架 canvas + 游戏 canvas 三层叠）、hud、goal-bubble、action-indicator、任务列表
  - 结果页：地理知识卡片（emoji + 场景名 + 地貌气候描述 + 背景色）、星级、统计、按钮
  - 日历页：7×6 网格 + 上/下月 + 三种高亮
  - 响应式 ≥ 1280×720；小屏可滚动
- **Acceptance Criteria Addressed**: AC-13
- **Test Requirements**:
  - `rule` TR-5.1: 切换每个 screen 无溢出、无重叠
  - `rubric` TR-5.2: 地理氛围 1-5；锚点 1=黑白、3=基本配色、5=每关独特背景+沉浸；阈值 ≥4；证据=截图
- **Notes**: 中国地图简化版可用 SVG path 简化（不必精确）

## Task 6: 本地存储 storage.js
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 2
- **Description**:
  - 项目前缀 `mf.`
  - API（全部走 Platform.storage）：
    - Storage.dateKey(d) → YYYY-MM-DD
    - Storage.todayKey()
    - Storage.addDailyLevel(dateKey, levelId, score, stars)
    - Storage.getDaily(dateKey) → [] 关卡记录
    - Storage.getAllDaily() → { dateKey: [records] }
    - Storage.streak() → int 从今天向前连续天数
    - Storage.levelBest(levelId) → { score, stars } | null
    - Storage.setLevelBest(levelId, score, stars)
    - Storage.isLevelUnlocked(levelId) → bool（前置通关）
    - Storage.allLevelsCleared() → bool（全部地理关卡通关）
    - Storage.addDailyChallengePlay(dateKey, difficulty, score, stars)
    - Storage.getDailyChallenge(dateKey) → { difficulty, plays: [{score, stars}] } | null
  - 统一挂 window.MF.Storage
- **Acceptance Criteria Addressed**: AC-8, AC-9, AC-7（解锁依赖）
- **Test Requirements**:
  - `rule` TR-6.1: addDailyLevel 后 getDaily 可读；streak 正确
  - `rule` TR-6.2: 中断打卡后 streak 从 1 开始
  - `rule` TR-6.3: levelBest 正确覆盖最高分
- **Notes**: 解锁逻辑依赖 levels.js 的 unlockPrev 字段

## Task 7: 关卡数据 levels.js
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 动作常量：RUN, JUMP, WALK, SQUAT, ARMSTRETCH, LEFTRASE, RIGHTRASE, BOTHRAISE
  - Levels.list：首批 **6 关**，后续预留扩展到 10 关
  - 每关字段：id / name / emoji / difficulty (easy|normal|hard) / totalDuration / sequence [{ action, duration }] / bgColor / geoBlurb（地理知识卡文案） / season（spring|summer|autumn|winter） / geoCoord（地图相对坐标 [0-1, 0-1]） / unlockPrev（前置关卡 id）
  - **难度计算原则**（与用户确认：由动作切换频率 × 运动强度决定，与动作种类数无关）：
    - Easy：段时长 8~12s，低频切换（整关 ≤ 3 次切换），低强度动作为主
    - Normal：段时长 5~8s，中频切换（4~7 次），中强度组合
    - Hard：段时长 3~5s，高频切换（≥ 8 次），高强度 run+jump+squat 组合
  - 首批 6 关：海南椰林·夏(Easy) → 东海沿岸·春(Easy) → 江南水乡·春(Normal) → 桂林山水·秋(Normal) → 华北平原·秋(Hard) → 西北沙漠·夏(Hard)
  - 每关总时长 60~120s（Easy 60~80s, Normal 70~90s, Hard 90~120s）
  - 顺序按地理位置从南到北；unlockPrev 形成线性链
  - 统一挂 window.MF.Levels
- **Acceptance Criteria Addressed**: AC-4, AC-5, AC-6, AC-7
- **Test Requirements**:
  - `rule` TR-7.1: levels.list.length >= 6 且首 6 关覆盖 Easy/Normal/Hard 各 ≥ 1，季节覆盖夏/春/秋至少 3 种
  - `rule` TR-7.2: totalDuration === sequence duration 之和
  - `rule` TR-7.3: 每关有完整字段：emoji / bgColor / geoBlurb / season / geoCoord
  - `rule` TR-7.4: unlockPrev 形成线性链：第 1 关无前置，第 n 关前置为 n-1
  - `rule` TR-7.5: 难度符合定义——Hard 关卡段时长均 ≤ 5s 且切换次数 ≥ 8；Easy 关卡段时长 ≥ 8s 且切换次数 ≤ 3
- **Notes**: 后续 7~10 关追加 Hard 场景（内蒙古·夏、青藏高原·冬、长白山·冬、四川盆地·秋）

## Task 8: 每日挑战序列生成器
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 6, Task 7
- **Description**:
  - 在 `levels.js` 内新增 `DailyChallenge.generate(difficulty, seed)` 函数
  - 输入：difficulty（easy|normal|hard）+ 日期字符串作为 seed
  - 算法：
    - 基于 seed 的确定性伪随机（用 Mulberry32 或简单 hash 保证同日同难度序列固定、跨日变化）
    - 从 8 种动作库中按难度抽取动作组合
    - 组装 totalDuration = 90s 的 sequence（每段 3~10s，按难度调整）
  - 输出：**完整 level 对象**（与普通关卡字段完全一致：id='daily-' + dateKey + '-' + difficulty, name='🎲 每日挑战', emoji='🎯', difficulty, totalDuration=90, sequence, bgColor='#6366f1', geoBlurb=null, geoCoord=null, unlockPrev=null）
  - 保证：Game.loadLevel 拿到的是标准 level 对象，引擎内部无分支
  - 统一挂 `window.MF.Levels.generateDaily(difficulty, seed)`
- **Acceptance Criteria Addressed**: AC-15, AC-17, FR-C2~FR-C4, FR-C8
- **Test Requirements**:
  - `rule` TR-8.1: 同一日期 + 同一 difficulty → 生成完全相同的 level 对象（确定性）
  - `rule` TR-8.2: 不同日期 → sequence 不同（随机性）
  - `rule` TR-8.3: 输出对象字段与普通关卡完全相同（id/name/emoji/difficulty/totalDuration/sequence/bgColor 均存在）
  - `rule` TR-8.4: Game.loadLevel 接收该对象可直接进入游戏
- **Notes**: 这是方案 A 的核心——用数据一致性消除引擎差异

## Task 9: Game 引擎 game.js
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 3, Task 4, Task 6, Task 7, Task 8
- **Description**:
  - `Game` 类：loadLevel(levelObj) / start() / pause() / stop() / tick() / onAction(action)
  - loadLevel 接收**完整 level 对象**（不区分普通/每日挑战），内部无类型分支
  - 状态机：idle → countdown(3s) → playing → result
  - 时间线：按 level.sequence 推进，维护 segmentIndex、segmentElapsed
  - 动作命中：当前 segment.action === Pose 动作 且 ≥ 300ms → score += 10×combo（combo 连中 +1，断连重置）
  - 关卡结束：result = { score, stars, levelId, levelName, maxScore, geoBlurb, bgColor, emoji, isDaily }
    - stars 阈值：≥ 90% → 3★；≥ 70% → 2★；≥ 50% → 1★
    - isDaily 用于 UI 区分显示（引擎内部不据此分支）
  - 角色 Canvas 2D：圆头 + 方躯干 + 四肢，8 种动作对应 8 种姿态（run 摆动 / jump 腾空 / squat 低 / armstretch 平举 / left/right/both raise 抬手）
  - 命中特效：粒子爆炸 + 淡出
  - 统一挂 window.MF.Game
- **Acceptance Criteria Addressed**: AC-3, AC-13, AC-17
- **Test Requirements**:
  - `rule` TR-8.1: 状态机正确流转，segment 时间线推进无跳段
  - `rule` TR-8.2: 结束时 result 对象字段齐全且 score/stars 为有效数字
  - `rubric` TR-8.3: 角色动画与特效 1-5；阈值 ≥4；证据=截图+主观评估
- **Notes**: 角色小人用帧切换（每个姿态一张），后续可换骨骼动画

## Task 10: 主流程 main.js
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 5, Task 6, Task 7, Task 8, Task 9
- **Description**:
  - App 对象：switchScreen(name) / showHome() / showMap() / showGame(levelObj) / showResult(result) / showCalendar(year, month) / showDailySelect()
  - 首页：渲染 stat-card（streak/total/today）+ 神州缩略地图（简化 SVG 中国轮廓 + 10 个点）；根据 Storage.allLevelsCleared() 动态切换主按钮文案：未全通关 → "🎮 继续闯关"，全通关 → "🎲 每日挑战"
  - 地图页：渲染关卡地图（每个关卡点 emoji/名称/锁定→灰/通关→金/激活→亮），点击进入关卡，未解锁弹提示；已通关关卡可反复重玩
  - 每日挑战入口：全通关后首页主按钮 → 弹难度选择（Easy/Normal/Hard）→ Levels.generateDaily(difficulty, todayKey) → showGame(levelObj)
  - 游戏中：HUD / goal-bubble / action-indicator 实时更新；绑定退出按钮；进关卡 Pose.start → Game.start
  - 结果页：
    - 普通关卡：地理知识卡片（背景色 = level.bgColor，内容 = level.geoBlurb，emoji + 场景名 + 得分 + 星级）→ "再玩/下一关/回地图"
    - 每日挑战：主题卡片（🎲 + "每日挑战 · Easy/Normal/Hard" + 得分 + 星级）→ 展示历史最高分对比（如果已刷过）→ "再玩同一挑战/回首页"
    - 两者均调用 Storage.addDailyLevel（或 addDailyChallengePlay）+ setLevelBest
  - 生命周期：切换 screen 时 PoseEngine.start/stop；离开关卡必 stop
  - 统一挂 window.MF.App
- **Acceptance Criteria Addressed**: AC-3, AC-6, AC-7, AC-13, AC-15, AC-16
- **Test Requirements**:
  - `rule` TR-10.1: home → map → game → result → map 完整流程无 error
  - `rule` TR-10.2: 关卡间切换 PoseEngine 正确启停
  - `rule` TR-10.3: 未解锁关卡点击提示正确
  - `rule` TR-10.4: 全通关后首页主按钮变为"🎲 每日挑战"，三档难度可选择
  - `rule` TR-10.5: 已通关关卡重玩 → 结果页显示历史 best 对比；分数更新后 Storage.setLevelBest 被正确调用
- **Notes**: 地图简化版用 SVG path（无需精确中国地图）

## Task 11: 打卡日历
- **Status**: `pending`
- **Priority**: medium
- **Depends On**: Task 5, Task 6, Task 10
- **Description**:
  - renderCalendar(year, month)：7 列 × 6 行网格，当月 1 号星期几决定起始偏移
  - 每日格读取 Storage.getAllDaily() 标记：无→普通 / 1 关→淡黄 / ≥2 关或通关→亮绿
  - 上/下月按钮切换；今天高亮边框
  - 模块写在 main.js 内，作为 App.showCalendar 实现
- **Acceptance Criteria Addressed**: AC-10
- **Test Requirements**:
  - `rule` TR-10.1: 当月 1 号星期几与系统日历一致
  - `rule` TR-10.2: 颜色标记与 Storage 数据一致
- **Notes**: JS Date 月份 0-based，UI 显示 +1

## Task 12: 联调与自测
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 11
- **Description**:
  - 逐条跑通 AC-1 ~ AC-17
  - 微调动作阈值（run 敏感度、squat 深度等）
  - 检查控制台 error、FPS、内存
  - 记录 AC-12 rubric 分数（动作准确率）
  - 记录 AC-14 rubric 分数（启动性能）
  - 验证通关后：清空 Storage 模拟全通关 → 首页按钮切换 → 生成每日挑战 → 挑战计入打卡
- **Acceptance Criteria Addressed**: AC-1 ~ AC-17
- **Test Requirements**:
  - `rule` TR-12.1: 完整流程控制台无 error
  - `rubric` TR-12.2: 启动耗时 1-5；阈值 ≥4（≤5s）；证据=DevTools Performance
- **Notes**: 自测关闭 DevTools 避免影响 FPS

## Task 13: 启动说明（文档/注释）
- **Status**: `pending`
- **Priority**: low
- **Depends On**: Task 12
- **Description**:
  - 在 index.html 顶部或 js/main.js 注释中写启动说明：
    - 本地启动：`python -m http.server` 或 VSCode Live Server 打开 index.html
    - 浏览器需授权摄像头权限
    - 首次打开 MediaPipe CDN 需联网
    - 抖音小游戏迁移提示：替换 platform.js 为 DouyinPlatform（tt.* API）+ 接入 tfjs-lite pose 模型
- **Acceptance Criteria Addressed**: N/A
- **Test Requirements**:
  - `rule` TR-12.1: 按说明操作 2 分钟内成功启动并进入关卡
- **Notes**: 简短注释即可，不必独立 README
