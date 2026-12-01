# 体感大冒险 · 神州行 MotionFit - 产品需求文档 (PRD) v2

## Overview
- **Summary**: 一款体感冒险闯关游戏，以**中国地理**为闯关主题——从南到北、从东到西游历 10 个代表性地貌气候场景，玩家通过摄像头捕获的肢体大动作（原地跑、跳、蹲、伸展、抬手等）驱动游戏角色，完成每个地域关卡的运动任务。风格类似 MovePlay / Just Dance。
- **Purpose**: 让居家运动充满趣味与人文感，通过"神州行闯关"的叙事激发用户**持续运动的动力**，同时在游戏中领略中国各地自然风貌与气候特征。
- **Target Users**: 希望在家中进行轻度到中度体能锻炼的普通用户；喜欢玩体感/节奏游戏的年轻用户；对中国地理文化感兴趣的泛家庭用户。

## Goals
- G1: 用户 3 分钟内完成首次启动并进入第一关
- G2: 8 种肢体大动作识别准确率 ≥ 85%（光照充足、全身入镜）
- G3: 至少 10 个中国地理场景关卡，覆盖 3 个难度等级
- G4: 每日打卡 + 连续天数激励机制，打卡日历可查看当月记录
- G5: 每个关卡 60~180 秒，有计时、计分、进度、结果反馈
- G6: 核心游戏逻辑**与平台 API 解耦**，可在浏览器（MediaPipe Pose）与抖音小游戏（tt.* + 轻量 pose 模型）之间切换
- G7: 全部关卡通关后，用户仍有可参与的**每日挑战**模式，持续为打卡日历提供填充内容

## Non-Goals
- 不做专业健身指导或医学建议
- 不做多人对战、云端排行榜、用户社区
- 不做 3D 真实感场景（Canvas 2D 扁平插画风格）
- 不在首版中开放抖音小游戏 API 封装（Demo 阶段浏览器先行）

## Background & Context
- **地理主题**: 中国疆域辽阔，从热带海岛（海南）到寒带雪原（长白山），从东海之滨到青藏高原，跨越 5 个温度带、4 大高原、3 大平原、主要气候类型全覆盖，天然适合关卡叙事
- **抖音小游戏**: 平台有 `tt.createCamera()`、`tt.createCanvas()`、`tt.createFaceDetector()`，但目前无原生全身 pose API；需配合轻量 TF.js pose 模型或等待官方开放
- **浏览器 Demo**: MediaPipe Pose 通过 CDN 可零构建接入，是快速验证产品逻辑的最佳环境
- **类似产品参考**: MovePlay、Just Dance、Keep AI 训练、B 站健身跟练

## 难度定义（核心原则）

难度由 **动作切换频率 × 运动强度系数** 决定，**与动作种类数量无关**：

| 难度 | 动作段时长 | 典型切换频率 | 动作强度系数 | 设计意图 |
|---|---|---|---|---|
| **Easy** | 8~12 秒/段 | 低频（整关 ≤ 3 次切换） | 低（walk / armstretch / leftrase / rightraise） | 热身/入门，适应节奏 |
| **Normal** | 5~8 秒/段 | 中频（整关 4~7 次切换） | 中（run / walk / armstretch 组合） | 日常训练，有节奏变化 |
| **Hard** | 3~5 秒/段 | 高频（整关 ≥ 8 次切换） | 高（run + jump + squat 高强度组合） | 强化训练，心肺挑战 |

> 高强度动作：run、jump、squat；低强度：walk、armstretch、leftrase、rightraise、bothraise（但 bothraise 持续抬高手臂也算中高强度）

## 中国地理·四季神州行关卡规划（10 关）

关卡沿 **地理从南到北** + **季节四季轮转** 两个维度交织，每关有独特地貌、气候、季节氛围与适配的运动节奏：

| # | 关卡 | 地理特征 | 气候 | 季节 | 动作组合（段） | 难度 | 首批 |
|---|---|---|---|---|---|---|---|
| 1 | 🌴 海南椰林·仲夏 | 热带海岛、椰树沙滩、碧海蓝天 | 热带季风 · 全年暖热 | 夏 | armstretch(10s) → walk(10s) → leftrase(10s) → walk(10s) | Easy | ✅ |
| 2 | 🏞️ 桂林山水·清秋 | 喀斯特峰林、漓江竹筏、桂花飘香 | 亚热带季风 · 温润多雾 | 秋 | walk(8s) → armstretch(6s) → rightraise(8s) → walk(8s) → bothraise(6s) | Normal | ✅ |
| 3 | 🌊 东海沿岸·春晓 | 渔港灯塔、旭日东升、海鸥 | 亚热带海洋 · 春寒料峭 | 春 | walk(10s) → leftrase(8s) → rightraise(8s) → walk(10s) | Easy | ✅ |
| 4 | 🏯 江南水乡·烟雨 | 古镇河道、小桥流水、梅雨季 | 亚热带季风 · 阴雨绵绵 | 春 | run(6s) → armstretch(6s) → run(6s) → left/right raise 交替(4s×2) → walk(6s) → armstretch(6s) | Normal | ✅ |
| 5 | 🌾 华北平原·秋收 | 广阔农田、麦浪金黄、打谷场 | 温带季风 · 秋高气爽 | 秋 | run(5s) → jump(4s) → run(5s) → walk(6s) → jump(4s) → run(5s) → walk(6s) → bothraise(4s) | Hard | ✅ |
| 6 | 🏜️ 西北沙漠·炎夏 | 戈壁沙丘、胡杨、绿洲 | 温带大陆 · 极端干旱 | 夏 | squat(4s) → run(4s) → squat(4s) → rightraise(4s) → run(4s) → squat(4s) → bothraise(4s) → run(4s) → squat(4s) | Hard | ✅ |
| 7 | 🐎 内蒙古草原·盛夏 | 一望无际、策马扬鞭、星空 | 温带大陆 · 干燥多风 | 夏 | run(5s) → jump(4s) → leftrase(5s) → run(5s) → jump(4s) → rightraise(5s) → run(5s) → bothraise(4s) | Hard | — |
| 8 | 🏔️ 青藏高原·寒霜 | 雪峰连绵、高海拔、转山 | 高原山地 · 严寒缺氧 | 冬 | bothraise(5s) → squat(4s) → walk(6s) → jump(4s) → bothraise(5s) → squat(4s) → walk(6s) | Hard | — |
| 9 | ❄️ 长白山雪原·隆冬 | 林海雪原、天池、雾凇 | 温带季风 · 严寒积雪 | 冬 | run(4s) → squat(4s) → bothraise(4s) → run(4s) → squat(4s) → jump(4s) → run(4s) → bothraise(4s) → walk(6s) | Hard | — |
| 10 | 🌋 四川盆地·阴雨 | 丘陵环绕、天府之国、茶馆 | 亚热带季风 · 多阴雨 | 秋 | squat(6s) → armstretch(6s) → run(6s) → squat(6s) → bothraise(4s) → armstretch(6s) → run(6s) | Normal | — |

**首批 Demo：前 6 关**（覆盖 Easy/Normal/Hard 三档，地理+季节兼具）
**后续扩展**：7~10 关（追加 Hard 场景 + Normal 平衡）

> 每关 **60~120 秒**（Easy 偏短 60~80s，Normal 70~90s，Hard 90~120s），确保有效运动时长

## Functional Requirements

### 动作识别层
- **FR-P1**: 平台抽象层 `PoseAdapter` 对外暴露统一接口 `init() / start() / stop() / onPose(cb)`
- **FR-P2**: Demo 默认实现 `MediaPipePoseAdapter`（浏览器环境），后续可添加 `DouyinPoseAdapter`（tt.* + TF.js Lite BlazePose Tiny）
- **FR-P3**: 镜像显示摄像头画面，用户直觉左右一致
- **FR-P4**: 骨架可视化叠加 Canvas，便于确认识别状态
- **FR-A1~FR-A8**: 8 种大动作检测与防抖（≥ 300ms 稳定触发）
  - RUN（原地跑） / JUMP（跳跃） / WALK（原地走） / SQUAT（蹲）
  - ARMSTRETCH（手臂水平伸展） / LEFTRASE / RIGHTRASE / BOTHRAISE

### 游戏核心层
- **FR-G1**: 首页——Logo、连续打卡、累计通关、今日完成、神州闯关地图缩略、开始按钮
- **FR-G2**: 关卡地图页——**中国地图风格的关卡选择**（10 个标记点从南到北排布），每个标记点显示已通关/锁定状态
- **FR-G3**: 游戏中 HUD——关卡名（含 emoji 地理图标）、进度气泡、当前目标动作、得分、退出
- **FR-G4**: 任务驱动——按关卡时间线依次要求不同动作，识别正确则角色同步动画 + 加分 + 进度推进；连中 combo 倍率
- **FR-G5**: 结果页——得分、星级（0~3）、通关的地理场景卡片（显示地理知识小贴士）、再玩/下一关/回地图

### 地理主题
- **FR-M1**: 每关有独特的**背景配色与装饰**（椰林=蓝绿、草原=黄绿、雪原=蓝白、沙漠=黄橙……）
- **FR-M2**: 每关通关后展示**地理知识卡片**（1~2 句话介绍该地地貌/气候）
- **FR-M3**: 神州行地图——已通关的地点点亮，未通关的显示灰色
- **FR-M4**: 关卡解锁顺序：按地理位置从南到北推进（1→10），前一关通关解锁下一关

### 打卡与激励
- **FR-D1**: 完成任意关卡自动记录当日打卡（localStorage，键前缀 `mf.`）
- **FR-D2**: 连续打卡天数（streak），中断从 1 重新计数
- **FR-D3**: 打卡日历——按月网格展示，区分未打卡 / 部分完成 / 全部完成
- **FR-D4**: 首页显示今日已完成关卡数

### 通关后继续机制（每日挑战模式）
- **FR-C1**: 全部地理关卡通关后，首页主按钮从"继续闯关"变为 **🎲 每日挑战**，神州地图缩略仍可进入已通关关卡反复刷最高分
- **FR-C2**: 每日挑战由系统**基于当日日期种子随机生成**动作序列，总时长固定 90 秒，用户可选择 Easy / Normal / Hard 三档难度
- **FR-C3**: 每日动作序列**每日不同且当日固定**（同一日期种子生成同一序列，第二天自动变化），避免重复单调
- **FR-C4**: 每日挑战的动作生成规则：
  - Easy 档：单动作或 8~10s 段，从已解锁动作库中抽 2~3 种，允许同动作重复出现
  - Normal 档：2~3 动作组合 5~8s 段，抽 3~5 种
  - Hard 档：高频 3~5s 段切换，抽 4~6 种，优先高强度动作（run / jump / squat）
- **FR-C5**: 每日挑战完成后同样计入当日打卡（与地理关卡打卡分开计数但日历显示合并），连续打卡 streak 同样有效
- **FR-C6**: 每日挑战的"当日已参与"状态存储于 localStorage（键 `mf.daily-challenge.YYYY-MM-DD`），防止同一天重复获取新序列，但允许反复玩同一序列刷最高分
- **FR-C7**: 已通关地理关卡可反复重玩刷最高分，结果页保留该关卡历史 best score 对比，激励精进
- **FR-C8**: 每日挑战关卡在**数据结构上与普通关卡完全一致**（id / sequence / duration 等字段相同），Game 引擎无需区分即可跑通

### 平台适配
- **FR-X1**: `PlatformAdapter` 抽象层——提供 camera、canvas、storage、persist 接口
- **FR-X2**: Demo 默认实现 `BrowserPlatform`（getUserMedia + HTML Canvas + localStorage）
- **FR-X3**: 预留 `DouyinPlatform` 适配接口（tt.createCamera + tt.createCanvas + tt.setStorage），迁移时只需替换 adapter

## Non-Functional Requirements
- **NFR-1**: 首次加载（含 MediaPipe CDN）≤ 5 秒
- **NFR-2**: 姿态识别帧率 ≥ 15 FPS（中端笔记本 CPU）
- **NFR-3**: 动作识别响应延迟 ≤ 300 ms
- **NFR-4**: localStorage 数据跨会话持久化
- **NFR-5**: 代码库可被 `node / Live Server` 直接启动验证（Demo 阶段）
- **NFR-6**: 适配抖音小游戏 API 时，核心逻辑零改动即可运行

## Constraints
- **Technical**: Demo 运行于 Chrome/Edge，不支持 IE11；抖音小游戏需官方接入权限
- **Technical**: MediaPipe Pose 通过 jsDelivr CDN 引入；抖音小游戏姿态识别暂未确定方案（待官方开放或接入 TF.js Lite）
- **Business**: Demo 不使用付费素材或 API；地理知识卡片内容需准确简洁

## Assumptions
- Demo 用户使用最新版 Chrome/Edge，允许摄像头权限
- 光照充足（> 200 lux）、全身入镜、身体无障碍
- 抖音小游戏迁移时平台侧已提供 pose 识别能力或可通过 tfjs-lite 实现

## Acceptance Criteria

### AC-1: 摄像头 + 骨架启动
- **Type**: `rule`
- **Given**: 用户首次访问并允许摄像头权限
- **When**: 进入任意关卡
- **Then**: 2 秒内显示镜像视频 + 骨架点
- **Pass Condition**: 无报错、骨架跟随人体实时移动
- **Evidence**: 控制台无 error + 骨架跟随手/头/肩移动

### AC-2: 8 种动作识别可触发
- **Type**: `rule`
- **Given**: 骨架正常显示
- **When**: 用户依次执行 8 种动作（各 ≥ 1 次）
- **Then**: 每种动作都被识别并提示
- **Pass Condition**: 8 种动作至少各被识别 1 次
- **Evidence**: 动作指示器文字与用户动作匹配

### AC-3: 关卡完整通关流程
- **Type**: `rule`
- **Given**: 用户进入任意关卡
- **When**: 按提示执行动作直至关卡结束
- **Then**: 自动跳转结果页，展示得分、星级、地理知识卡片
- **Pass Condition**: 无 JS 报错、数据非 0、地理知识卡片正确显示
- **Evidence**: 控制台无 error + 截图结果页

### AC-4: 6 关 × 3 难度 + 四季分布
- **Type**: `rule`
- **Given**: 关卡地图页
- **When**: 浏览全部关卡点
- **Then**: 至少 6 个关卡点；Easy/Normal/Hard 各 ≥ 1 且覆盖至少 2 个难度；季节至少覆盖夏/秋/春/冬中的 3 种；10 关规划每难度 ≥ 2
- **Pass Condition**: Demo 首批 6 关满足上述分布；完整 10 关每难度 ≥ 2
- **Evidence**: DOM 节点数统计 + levels.js 配置字段检查

### AC-5: 关卡数据驱动
- **Type**: `rule`
- **Given**: 开发者修改 `levels.js`
- **When**: 仅修改该文件（新增/改名/改时长）
- **Then**: 刷新后关卡地图正确反映变化
- **Pass Condition**: 改名字→刷新→卡片名改变
- **Evidence**: 编辑 levels.js 后刷新验证

### AC-6: 地理主题正确呈现
- **Type**: `rule`
- **Given**: 用户完成第 1 关（海南椰林）
- **When**: 查看结果页地理知识卡片
- **Then**: 显示海南的地貌/气候描述 + 蓝色背景
- **Pass Condition**: 关卡配色与知识卡片内容与该场景对应
- **Evidence**: 截图验证

### AC-7: 神州行地图关卡解锁
- **Type**: `rule`
- **Given**: 用户未通关前 1 关
- **When**: 点击第 2 关（桂林）
- **Then**: 提示"通关前一关解锁"
- **Pass Condition**: 未通关前置时无法进入后续关卡
- **Evidence**: 点击后弹出提示 + 不进入游戏

### AC-8: 每日打卡自动记录
- **Type**: `rule`
- **Given**: 用户当日首次完成关卡
- **When**: 查看首页 / 日历
- **Then**: 今日已完成计数 +1、日历当日高亮
- **Pass Condition**: localStorage 存在当日记录
- **Evidence**: DevTools 查看 key `mf.daily.YYYY-MM-DD`

### AC-9: 连续打卡天数统计
- **Type**: `rule`
- **Given**: 用户连续多日完成关卡
- **When**: 打开首页
- **Then**: streak 值等于连续自然日数量，中断重置
- **Pass Condition**: streak 计算正确
- **Evidence**: 手动写入前几天记录后验证

### AC-10: 打卡日历按月展示
- **Type**: `rule`
- **Given**: 用户进入日历页
- **When**: 浏览当前月并切换
- **Then**: 7×6 网格正确填充日期，高亮标记与记录对应
- **Pass Condition**: 1 号星期几与真实日历一致
- **Evidence**: 对比系统日历

### AC-11: 平台适配层存在
- **Type**: `rule`
- **Given**: 代码库
- **When**: 查找 PlatformAdapter 接口
- **Then**: 存在 browser adapter 实现，核心游戏逻辑（Game/PoseEngine）仅依赖 adapter 接口
- **Pass Condition**: grep 核心逻辑文件无 `localStorage` / `getUserMedia` 直接引用
- **Evidence**: 代码审查

### AC-12: 动作识别准确率（Rubric）
- **Type**: `rubric`
- **Dimension**: 动作识别准确率
- **Scale**: 1-5
- **Anchors**: 1 = < 50%；3 ≈ 70% 偶有误判；5 = > 90% 稳定准确
- **Pass Threshold**: ≥ 4（≥ 85%）
- **Evidence**: 人工测试 8 种动作各 10 次，统计成功识别次数

### AC-13: 视觉与氛围（Rubric）
- **Type**: `rubric`
- **Dimension**: 视觉氛围与地理沉浸感
- **Scale**: 1-5
- **Anchors**: 1 = 黑白简陋；3 = 基本配色但地理感弱；5 = 每关独特背景 + 角色有对应动作动画 + 命中有正反馈 + 地理知识卡片
- **Pass Threshold**: ≥ 4
- **Evidence**: 每关截图主观评估

### AC-14: 启动性能（Rubric）
- **Type**: `rubric`
- **Dimension**: 首关卡启动耗时
- **Scale**: 1-5
- **Anchors**: 1 = > 12s；3 = 5~8s；5 = < 3s
- **Pass Threshold**: ≥ 4（≤ 5s）
- **Evidence**: Chrome DevTools Performance 录像

### AC-15: 每日挑战机制（通关后持续打卡）
- **Type**: `rule`
- **Given**: 用户已通关全部地理关卡
- **When**: 返回首页
- **Then**: 主按钮显示"🎲 每日挑战"，点击后生成一个 90 秒的随机动作组合关
- **Pass Condition**: 生成的挑战关卡数据结构与普通关卡一致、当日同难度序列固定、次日自动变化、完成后正确计入打卡与 streak
- **Evidence**: 通关全部关卡后，按日期种子生成序列，跨日对比序列不同；完成后查 localStorage 当日记录

### AC-16: 已通关关卡重玩
- **Type**: `rule`
- **Given**: 用户已通关关卡 A
- **When**: 从神州地图点击 A 重玩并获得更高分
- **Then**: 结果页展示"新纪录"对比文案，历史 best score 被覆盖
- **Pass Condition**: Storage.levelBest(A) 被更新为更高分
- **Evidence**: 重玩前记录 best，重玩后对比变化

### AC-17: 游戏引擎对两种关卡零差异
- **Type**: `rule`
- **Given**: 代码库
- **When**: 核心 Game 引擎加载普通关卡 vs 每日挑战关
- **Then**: 引擎内部无分支判断（如 if level.type === 'daily'），两种关卡走完全相同的执行路径
- **Pass Condition**: Game.loadLevel 参数只依赖 level 对象字段，不依赖 level 来源
- **Evidence**: grep Game 类源码无非普通/挑战分支判断

## Open Questions
- [ ] 抖音小游戏官方 pose API 开放时间（当前未知，Demo 先行）
- [x] ~~关卡解锁顺序是否必须 1→N 线性？~~ → 采用地理位置线性解锁（1→10），已通关关卡可自由重玩
- [x] ~~全部通关后如何继续打卡？~~ → 采用方案 A：每日随机挑战关（日期种子生成 90 秒随机序列，Easy/Normal/Hard 三档，与地理关卡同结构），已通关关卡可反复刷最高分
- [ ] 动作识别是否需要用户自定义校准（默认：首次骨架自动校准站立基线）

---

## 实现策略变更说明（相对于 v1）

v1 假设"普通浏览器 + MovePlay 风格 + 无地理主题"，v2 的关键调整：

| 维度 | v1 | v2 |
|---|---|---|
| 平台 | 普通浏览器 | 抖音小游戏（Demo 浏览器先行） |
| 动作识别 | MediaPipe Pose 直接用 | 抽象 PoseAdapter，浏览器用 MediaPipe，抖音待定 |
| 存储 | localStorage 直接用 | 抽象 PlatformAdapter |
| 关卡主题 | 运动类型驱动 | 中国地理驱动（10 场景） |
| 关卡数量 | 6 关 | 首批 6 关，规划 10 关 |
| 解锁顺序 | 自定义 unlockBy | 地理位置线性（1→10） |
| 结果页 | 得分/星级 | 得分/星级 + 地理知识卡片 |
| 首页 | 简单统计 | 神州行地图缩略 + 地理氛围 |

v2 对实现的主要影响：
1. 需要多写一层 adapter 抽象（PlatformAdapter / PoseAdapter）
2. 关卡数据增加地理元信息（emoji、bgColor、geoBlurb、geoCoord）
3. 地图页面替代简单关卡网格
4. 技术实现整体向后兼容——浏览器 Demo 是抖音小游戏的功能原型
