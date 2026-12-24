/**
 * avatar-glb.js —— ESM 模块：Soldier 精细 3D 角色（B 方案）
 * -----------------------------------------------------------
 * 加载 Soldier.glb（Mixamo 骨架），套蓝白分块贴图，用 MediaPipe 33 点骨架重定向驱动。
 * 独立于 UMD 版 three.min.js：本模块通过 importmap 使用 ESM THREE，渲染到 three-canvas。
 * 通过 MF.GLBAvatar 暴露；MF.useGLBAvatar 开关控制是否启用（默认 true）。
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/GLTFLoader.js';

const MF = (window.MF = window.MF || {});

// MediaPipe 关键点索引
const L = { NOSE:0, LS:11, RS:12, LE:13, RE:14, LW:15, RW:16, LH:23, RH:24, LK:25, RK:26, LA:27, RA:28 };

// 骨骼 → 驱动它的关键点 [起点, 终点]（多关键点用数组取中点）
// 映射关系：真人左右 → 模型左右（左对左，右对右）
// MediaPipe 已在 pose.js 中完成镜像处理（mirrorX = 1 - x），所以这里直接使用标准索引
const BONE_MAP = {
  mixamorigSpine:   [[L.LH,L.RH], [L.LS,L.RS]],
  mixamorigSpine1:  [[L.LH,L.RH], [L.LS,L.RS]],
  mixamorigSpine2:  [[L.LH,L.RH], [L.LS,L.RS]],
  // ★ 头颈不再由 landmark 重定向驱动（2026-12-20）：
  //   原映射 [肩中点 → 鼻尖] 会把「鼻尖比肩靠前」的深度差(z≈0.3)误当成头部前倾。
  //   真人站远(1.5~2m)时鼻尖/肩高度差缩小而深度差不变 → 前倾角反而变大 → 头越看越低。
  //   现在头颈保持 bind 正视姿态，默认俯仰由 HEAD_SWAP_CONFIG.rotationOffset.x 控制，
  //   随躯干(spine2)自然转动，不会被距离/深度噪声带偏。
  //   mixamorigNeck / mixamorigHead 已从本表移除；updateFromPose 会显式复位到 bind 局部旋转。
  // 上肢：实现左右镜像效果
  // 真人左臂动 → 模型右臂动，真人右臂动 → 模型左臂动
  // 这实现了与真人相对于镜头的镜像一致效果
  mixamorigLeftArm: [L.RS, L.RE],          // 用右肩右肘驱动模型左臂
  mixamorigLeftForeArm: [L.RE, L.RW],      // 用右肘右手关节驱动模型左前臂
  mixamorigRightArm: [L.LS, L.LE],         // 用左肩左肘驱动模型右臂
  mixamorigRightForeArm: [L.LE, L.LW],     // 用左肘左手关节驱动模型右前臂
  // 下肢：实现左右镜像效果
  // 真人左腿动 → 模型右腿动，真人右腿动 → 模型左腿动
  mixamorigLeftUpLeg: [L.RH, L.RK],
  mixamorigLeftLeg: [L.RK, L.RA],
  mixamorigRightUpLeg: [L.LH, L.LK],
  mixamorigRightLeg: [L.LK, L.LA],
};

// 坐标映射：MediaPipe 归一化 → 模型空间（Soldier.glb 实际面朝 -Z，即背对屏幕/相机在 +Z；
// 与旧注释「面朝 +Z」不符——镜像补偿在 pose.js mirrorX=1-x 上游完成）
// ★ ANCHOR_Y 是 landmark 点云的 y 轴"整体平移锚点"，骨骼驱动用 dir=终点-起点，
//   常数偏移会被抵消 → 改它不影响俯仰/朝向，只会让整个人物整体上移或下沉。
//   0.95 是让站立肩点(y≈0.3)映射到模型肩高(y≈1.8)的对齐值，勿为调头部俯仰而改。
const MAP = { SCALE: 3.0, ANCHOR_Y: 0.95, DEPTH: 0.35, MIRROR_X: false };

// ══════════════════════════════════════════════════════════════
//  头部替换配置（Step C）：路径/缩放/偏移/旋转全部抽离到此，便于对位微调。
//  对位调好后把 enableDebugGui 改回 false 即可关闭调试面板。
// ══════════════════════════════════════════════════════════════
const HEAD_SWAP_CONFIG = {
  // 原机甲本体（Soldier.glb）绕 Y 轴旋转：π = 面朝屏幕。修补原生模型「背对屏幕」的问题。
  // 注意：机甲转 180° 后，挂在其头骨下的新头会跟着转，故新头 rotationOffset.y 必须同步从
  // π 改为 0（否则新头相对身体再扭 180° = 又背对屏幕）。护颈几何挂 model 根、与尖刺一起整体旋转，无需改。
  modelRotationY: Math.PI,
  // 待机动画：用 body.glb 自带 Idle clip 让双臂自然垂下 + 呼吸起伏，告别 T-Pose 僵硬。
  // 与体感驱动共存：有 landmark 时暂停 mixer 由 pose 接管；pose 停止 idleDelayMs 后恢复待机。
  idleAnimation: { enabled: true, clip: 'Idle', idleDelayMs: 700, weight: 1.0, stripRootMotion: true },
  ambientBoost: true,   // 弱半球光增强环境层次（天顶冷蓝/地面暗蓝），避免待机暗部死黑
  // 【旧头盔/面罩裁剪：窄带 + 前后双段高度切割（2026-12-19 v10，恢复纯空间裁剪）】
  //   只在 |x| < narrowBandX(0.16) 且 vLocalPos.z > minMaskZ 的窄带内按高度切（不分颜色）：
  //     · 前胸凸出面罩区 z > frontMaskZ(0.05)：effectiveCutY = frontCutY(1.70) - x²*sideCurveFactor
  //       —— 用更低切割高度削平侧视图里胸口正前方平伸翘出的白面罩残余；
  //     · 头颈主体区 z ∈ [minMaskZ(-0.25), frontMaskZ]：effectiveCutY = neckCutHeight(1.77) - x²*sideCurveFactor
  //       —— 保住深蓝高领圈，同时把深度下限放宽到 -0.25 切掉脑后残留白弧线。
  //     vLocalPos.y > effectiveCutY → discard。
  //   手臂/肩甲 |x|≈0.5 远超窄带 → 完全不受影响。vertex 取蒙皮前 bind 世界坐标（不随 Idle 漂移）。
  maskCutBox: {
    enabled: true,
    narrowBandX: 0.16,    // 中轴窄带半宽，护臂/肩（|x|≈0.5 在带外），0.08~0.25
    neckCutHeight: 1.77,  // 头颈主体区切割高度，保住深蓝高领圈，1.72~1.85
    sideCurveFactor: 2.0, // 抛物线收拢系数：x 越大切割线越低，0~5
    minMaskZ: -0.25,      // 深度下限：放宽纳入脑后白弧线，-0.40~0.15
    frontMaskZ: 0.05,     // 前胸区 Z 分界：z 更大 = 前胸凸出面罩，用 frontCutY 削平
    frontCutY: 1.70,      // 前胸区切割高度：1.64 会切穿胸口白V护领出黑洞，1.70 实测安全且仍能削平翘起面罩
    // ★ 女性用「男性同款纯空间 shader 裁剪」去面罩（用户 2026-12-19 要求）：
    //   · femaleFrontMaskZOffset：把前胸分界从 0.05 推到 0.09，让盖脸蓝面罩（z≈0.11~0.13）归入
    //     前胸区、用 frontCutY=1.70 切掉——与男性削平白面罩完全同一套空间裁剪，无需几何剔除。
    //   · femaleNeckCutOffset=-0.13：头颈区仍压到 1.64，切掉旧面罩层（女性 0.94 缩放的几何差异）。
    femaleFrontMaskZOffset: 0.04,  // 女性 → frontMaskZ=0.09（男性仍 0.05）
    femaleNeckCutOffset: -0.13,    // 女性 → neckCutHeight=1.64（男性仍 1.77）
    femaleFrontCutOffset: 0,       // 女性 → frontCutY=1.70（与男性一致）
  },
  // 【女性下巴「口罩护甲」去除】只改 vanguard_Mesh 的索引，不动 shader / 胸甲 / 双臂 / 男性。
  // 蓝色围兜是多层面壳，降低 frontCutY 只会露出更深的蓝层并切穿白 V 领；
  // 这里按【女性缩放后的 bind 世界坐标空间盒 + UV 岛】一次性剔除围兜所有层。
  femaleVisorTrim: {
    // 女性裁剪完全照搬男性：关闭专属几何剔除（用户 2026-12-19 明确要求）。
    enabled: false,
    modelScale: 0.94,     // 女性整体缩放（_refreshGenderLook 里的 0.94）
    maxX: 0.13,           // 空间盒 |x|
    minY: 1.58, maxY: 1.78,
    minZ: 0.03, maxZ: 0.15,
    minUvV: 0.10,         // 白 V 领 UV v≈0.008~0.09，阈值 0.10 可完整保留
  },
  // 【新头后脑勺】：已内嵌进 GLB（new_head.glb / female_head.glb 自带 BackHeadShell primitive），
  //   不再有运行时椭球补全、也不再有 headBottomCutY 裁剪——两者均为历史方案，已废弃。
  //   两个头模型均为独立文件；female 文件缺失时自动回退 male。
  // ★ 按性别独立的 3D 头部模型（updateCharacterHead 读取）。female 若文件不存在自动回退 male。
  //   变换值沿用本项目真机校准结果：模型根已 modelRotationY=π，故头 rotationOffset.y=0（勿设π，
  //   否则头相对身体再转 180° 又背对屏幕）；scale 0.289 是与肩宽匹配的对位值，非通用 0.85。
  GENDER_HEAD_CONFIG: {
    male: {
      url: './assets/models/new_head.glb',
      scale: 0.289,
      positionOffset: { x: -0.003, y: 0.032, z: -0.065 },
      // ★ 2026-12-20 面部正视校正：0.12→0。头骨世界朝向已锁定 bind 竖直(见 updateFromPose ②.5)，
      //   脸俯仰现完全由本值线性决定：0°=平视（headless 实测 0→0°，每 +0.05rad 低头约2.9°）。
      //   原 +0.12 会让脸低头约7°；male/female 基准相同，统一取 0。
      rotationOffset: { x: 0, y: 0, z: 0 },
    },
    female: {
      // ★ 图生3D新生成的长发女性头像（源 head-no-neck.glb，A 方案去脖颈）。
      //   该头 node 绕 X+90°、底部切到下巴，坐标与机甲头不同，用机甲实测校准过的专用对位。
      url: './assets/models/female_head.glb?v=20261224a',
      // 2026-12-19 头部大小调到与男性类似：0.285 → 0.40（女性头模型本身偏小且 z 靠后，实测 0.40 观感接近男性 0.289）
      scale: 0.40,
      // 2026-12-19 头部下移微调：y 0.015 → 0.008（头部略降，下巴仍坐进高领，无盖脸/悬空）
      positionOffset: { x: -0.003, y: 0.008, z: -0.130 },
      // ★ 2026-12-20 面部正视校正：0.08→0（与 male 同值，实测两头模型朝向基准一致）
      rotationOffset: { x: 0, y: 0, z: 0 },
    },
  },
  // ★ 嘴角背光阴影填补（2026-12-20）：真人/headless 均见左嘴角到下唇一道灰黑带。
  //   经 A(贴图+光)/B(贴图+平光)/C(去贴图+光)/D(纯平肤色贴图+光) 四向对照确认：
  //   阴影不是贴图烘焙（纯平肤色贴图下阴影仍在），而是下唇/下巴几何在右上主方向光
  //   下的自阴影(Lambert)。修法：给带 map 的头皮肤材质加 emissiveMap=自身 map 的低强度
  //   自发光——亮皮肤补光多、暗发丝/眉/眼补光少，只抬嘴角暗带而不洗白五官。
  //   headless 实测 0.20 时暗带消失且肤色自然（0=无填补，>0.30 会过亮）。
  faceShadowFill: {
    intensity: 0.20,
    color: 0xffffff,
  },
  newHeadUrl: './assets/models/new_head.glb',   // 兼容旧脚本；实际以 GENDER_HEAD_CONFIG 为准
  // 旧头部网格隐藏关键词（小写匹配节点名/材质名）；
  // beard 为规格含词，visor 为本项目面罩网格（vanguard_visor）追加
  hideKeywords: ['head', 'helmet', 'hair', 'face', 'beard', 'mask', 'visor', 'jaw', 'chin', 'collar_front', 'mouthguard'],
  scale: 0.289,                                 // 0.27×1.07：机甲肩甲厚实，头回调放大 7% 让视觉重心回到面部（原 0.4→0.33→0.27→0.289）
  positionOffset: { x: -0.003, y: 0.032, z: -0.065 },  // y 0.032 让蓝高领包住脖子下端；z -0.065 把头坐进领圈正中（原 0.048/-0.02）
  rotationOffset: { x: 0, y: 0, z: 0 },   // ★ 2026-12-20 面部正视：头骨世界锁定后 0=平视；y=0 直视镜头（兼容旧脚本用）
  enableDebugGui: false,   // 上线固化：默认隐藏右上角 lil-gui，避免遮挡动作目标感应圈
  // 颈部融合：粗脖内衬填护颈空洞/消漏光 + 机械颈环/护颊块遮尖刺。
  // 【世界坐标】挂模型根（非 head 骨骼，避免骨骼 bind 旋转导致定位偏差）。
  neck: {
    enabled: false,   // 机甲转正后此内衬翻到背面、顶端顶在新脸下巴前，默认关；如需补正面脖子再开
    radius: 0.078, height: 0.26, y: 1.79, z: 0.05,   // 世界 y 1.66~1.92，填满下巴到护颈
    color: 0x54453c,                            // 深冷褐灰：模拟衣领内侧 AO，头「坐实」
  },
  collarRing: {
    // 细深蓝机械颈环：低位贴护颈根部（y=1.74），仅作机甲装饰线，不参与遮尖刺。
    // 教训：上移+加粗会变成「游泳圈」横在胸前，远比尖刺突兀。
    enabled: false,   // 转正后翻到背面消失，默认关；正面高领是机甲自带，无需此装饰
    radius: 0.115, tube: 0.014, y: 1.74, z: 0.06,
    color: 0x1b3259,
  },
  spikeCaps: {                                  // 护颈同色圆角护肩块：盖两侧穿模尖刺，融入护颈
    enabled: false,   // 转正后尖刺随身体翻到背面，正面无遮挡需求，默认关
    // 尖刺真实屏幕反推 x≈±0.12（诊断 localToWorld 对蒙皮网格含 bind 变换，偏差达 0.07）
    x: 0.12, y: 1.80, z: 0.10,
    size: { w: 0.10, h: 0.09, d: 0.11 },
    color: 0xd8e0ea,                            // 护颈白：遮挡物融入而非外接异物
  },
  enableShadow: true,                           // 头部真实投影到脖子/胸甲，消除悬浮感
};
MF.HEAD_SWAP_CONFIG = HEAD_SWAP_CONFIG;   // 调试出口：QA/对位脚本经 CDP 驱动同一份配置

const GLBAvatar = {
  _ready: false, _loading: false, _failed: false,
  _renderer: null, _scene: null, _camera: null,
  _model: null, _bones: {}, _rest: {}, _boneOrder: [],
  _canvas: null, _gender: 'male', _visible: false, _raf: null,
  _baseScale: 1, _modelBox: null, _modelCenter: null, _lastT: 0,
  // 立绘头部贴片（方案2：用 2D 立绘头替换 GLB 面罩，身体保持 3D）
  _headSprite: null, _visorMesh: null, _headTexMale: null, _headTexFemale: null,
  _headSpriteLocalPos: null, _headSpriteScale: null,   // bind pose 下测量的缓存（测量与创建分离）
  // 头部替换（new_head.glb 模块化挂接）：配置见文件顶部 HEAD_SWAP_CONFIG
  _newHead: null, _newHeadLoading: false, _headSwapMounted: false,
  // ★ 按性别切换头部：GLTF 模板缓存 Map<url, scene>，旧头引用，当前性别/配置，竞态序号
  _headCache: null, _currentHeadMesh: null, _currentHeadGender: null,
  _activeHeadCfg: null, _headLoadToken: 0, _guiCtrls: null,
  _targetHeadBone: null, _headGui: null, _headSwapNamesDumped: false,
  // 根节点跟随与 bind 姿态对齐（见 updateFromPose）
  _baseModelPos: null, _rootRef: null, _rootSmooth: null, _armOffset: null, _lastHipRaw: null,
  _rootCalm: 0,
  // ★ 下蹲腿部 IK（2026-12-24）：站立时缓存脚踝世界位置与腿长，下蹲时脚钉地、膝朝前弯，
  //   防止纯方向驱动把「真人折叠的大腿」拉长到模型原长 → 膝横向外展跨中线、脚穿地。
  _legRest: null,
  // 游戏层垂直偏移（跳跃/下蹲整体上下平移），见 setVerticalOffset
  _verticalOffset: 0,
  // 骨骼旋转平滑：3D 渲染用 MediaPipe 原始关键点（未 EMA 平滑），逐帧抖动会
  // 直接传导到骨骼旋转 → 单腿抬起时双腿都抖。这里缓存每根骨骼的目标局部四元数，
  // 用 slerp 向新目标插值，滤掉高频抖动（首字母直接赋值，避免从 bind 慢转）。
  _boneSmoothQ: {},
  BONE_SMOOTH: 0.35,      // 骨骼旋转 slerp 系数（越小越稳，0.35≈滤掉大部分逐帧抖动且跟手）
  // ★ 手臂专用更稳参数（2026-12-22）：真人右臂上举时 MediaPipe 腕/肘误检跳变会使
  //   模型手臂「乱动」（fixture 实测前臂帧间最大跳变 69.4°）。手臂只做视觉同步，
  //   略强的平滑不影响判定，且不动腿/根参数以保持下蹲、跳跃、踏步的跟手性。
  ARM_LM_SMOOTH: 0.20,     // 手臂关键点(11~16) EMA 系数
  ARM_DIR_DEADZONE_DEG: 3.5, // 手臂骨骼方向死区(°)
  ARM_BONE_SMOOTH: 0.22,   // 手臂骨骼旋转 slerp 系数
  // 🔧 根治静止乱动（2026-12-15）：3D 用的是 MediaPipe 原始帧（带静止噪声）。
  //    单靠输出四元数 slerp 压不住「真人不动、腿仍微抖」。改为在入口对 landmark
  //    做时间平滑（EMA）+ 对骨骼方向加死区（变化小于阈值时保持上一帧）。
  _lmSmooth: null,
  LM_SMOOTH: 0.35,        // landmark 位置 EMA 系数（越小越稳；0.35 静止抖动几乎滤净）
  _boneDir: {},           // 每根骨骼上一帧的目标方向（用于死区）
  DIR_DEADZONE_DEG: 2.0,  // 方向变化小于此角度(°)时视为静止噪声，保持上一帧方向
  // 根节点跟随参数：原地玩法下角色应基本居中，只跟真人重心做小范围平移。
  // 增益 <1 抑制绝对位置映射；死区吃掉检测抖动；强平滑进一步去抖；限幅防止偶发跳变甩飞。
  ROOT_GAIN: 0.10,        // x 方向髋位移映射比例（小幅重心跟随）
  // ★ 下蹲/跳跃修复（2026-12-21 二修）：y 方向【必须】跟随真人髋的大幅升降。
  //   骨骼方向驱动只看 [髋→肩]/[髋→膝→踝] 的方向 —— 真人下蹲时肩髋同步下降、方向不变，
  //   所以上身骨骼不会自己下沉；真人髋的绝对高度只能靠根节点 model.position.y 传递。
  //   上一轮把 ROOT_Y_GAIN=0 防漂浮，代价是髋/上身永不下沉（只剩腿弯曲="双腿收起来"）。
  //   正解：y 用【大死区】过滤站立微抖（防漂浮），只有超过死区的大幅位移（蹲/跳）才驱动根 y。
ROOT_Y_GAIN: 0.85,      // y 方向髋位移增益（hip 已是模型空间，不要再乘 MAP.SCALE）
    ROOT_Y_DEADZONE: 0.08,  // y 专用死区（模型空间）：站立呼吸/微抖 <0.08 锁死脚底；蹲/跳 >0.08 才跟随
    ROOT_Y_MAX: 0.35,       // y 专用限幅（米）：下移约 0.34m（身高 2.04m 的 17%），下蹲明显但不穿地
  ROOT_DEADZONE: 0.04,    // x 方向 hip 位移死区（抑制呼吸/检测微抖）
  ROOT_SMOOTH: 0.08,      // EMA 平滑系数（原 0.65 几乎不滤抖）
  ROOT_MAX: 0.12,         // x 方向相对基准的最大偏移（米）
  ROOT_REF_DRIFT: 0.02,   // 参考 hip 每帧向当前 hip 缓慢漂移（弹簧回中，长期静止时角色回中央）
  ROOT_JUMP_FREEZE: 0.05, // 归一化 hip 帧间跳变超过此值视为检测跳变/换人，冻结跟随（防瞬移甩飞）
  ROOT_CALM_STREAK: 8,    // 连续 N 帧 hip 稳定才标定跟随基准（避开首帧未收敛/跳变帧）
  // ★ 运动门控自适应滤波（2026-12-24）：真机实测 12.7~16.7Hz（≈70ms/帧），按帧固定 α 的时间常数
  //   被放大约 4 倍（ROOT_SMOOTH=0.08 → τ=0.84s；手臂两级联到 90% ≈1.4s），表现为「动作幅度小 + 延迟」。
  //   静止（gate=0）时完全沿用上面的原强平滑/死区，杜绝站立乱动；连续 2 帧检测到肢体运动才切换到
  //   按 dt 自适应的短 τ + 小死区，门控快降不拖尾，避免孤立关键点噪声跳变灌入快跟通道。
  //   根增益/限幅与下蹲 IK 完全不动，保住已验收的下蹲腿型与奖励点/模型脚对位。
  MOTION_GATE: true,
  MOTION_CONFIRM: 2,          // 连续 N 帧超阈才开门（滤孤立跳变）
  MOTION_LO: 0.003,           // 运动量下界（12 肢体关键点逐帧归一化位移均值）
  MOTION_HI: 0.013,           // 运动量上界
  MOTION_GATE_UP: 0.6,        // 开门平滑
  MOTION_GATE_DOWN: 1.0,      // 快降不拖尾：静止立刻回到原强滤
  ARM_LM_TAU: 0.05,           // 快跟时间常数(s)：手臂 landmark / 骨骼 / 根
  LM_TAU: 0.07,
  ARM_BONE_TAU: 0.05,
  BONE_TAU: 0.07,
  ROOT_TAU: 0.10,
  ARM_DIR_DEADZONE_FAST: 1.0, // 快跟死区(°) / 根死区(m)
  DIR_DEADZONE_FAST: 0.8,
  ROOT_DEADZONE_FAST: 0.02,
  ROOT_Y_DEADZONE_FAST: 0.04,
  _motionGate: 0, _motionHot: 0, _lastMotionLm: null, _lastMotionRaw: null, _lastPoseMs: 0,

  /** 时间常数自适应插值系数：gate=0 时严格返回原 stillAlpha，gate=1 时 α=1-exp(-dt/τ) */
  _dtAlpha(dt, tau, stillAlpha) {
    return stillAlpha + (1 - Math.exp(-dt / tau) - stillAlpha) * this._motionGate;
  },

  isReady() { return this._ready; },
  isFailed() { return this._failed; },

  /** 从 2D 立绘裁出头部生成贴图（方案2：立绘头贴片）
   *  立绘 706×1399，头部（含头发/脸/下巴）大致在 x:23%~77%, y:0~15.6%。
   *  🔧 0.175→0.145（2026-12-16）：原裁图底部带进立绘自己的衣领+肩甲，和 3D 护肩
   *     叠成两层肩甲很违和；收紧到下巴略下，只保留头部。
   *  🔧 0.145→0.156 + 抠围巾（2026-12-16 主美修下巴）：0.145 平切线正好切断下巴
   *     圆弧，造成「下巴缺口」。立绘中下巴底缘约在 y=15.5%（肤色圆弧收窄到 0），
   *     但 14.8% 起围巾灰蓝像素混入。处理：裁到 15.6% 取全下巴圆弧，再逐像素保留
   *     暖肤色(r>140 且 r-b>40)，把围巾/灰蓝像素 alpha 归零 —— 下巴补全且不带围巾。
   */
  _makeHeadTexture(gender) {
    const img = MF.App && MF.App.game && MF.App.game._avatarImgs && MF.App.game._avatarImgs[gender];
    if (!img || !img.naturalWidth) return null;
    try {
      const c = document.createElement('canvas');
      const sx = Math.round(img.naturalWidth * 0.23), sy = 0;
      const sw = Math.round(img.naturalWidth * 0.54), sh = Math.round(img.naturalHeight * 0.156);
      c.width = sw; c.height = sh;
      const g = c.getContext('2d');
      g.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      // 🔧 抠围巾（两段式，2026-12-16 主美二次清理）：
      //   ① 中段 50%~85%：下颌两侧围巾灰蓝残留（诊断 y=120~142，11~37 px/行）。
      //      只删灰蓝像素——b>=r-10 且 b>70 且非暖肤色且非深色，保留皮肤/嘴唇/五官/头发。
      //   ② 底部 15%（y>85%）：围巾主体混入区（原图 y≈207~218），只保留暖肤色。
      //      肤色判定：r>150 且 r-b>55 且 r>=g-15，把围巾过渡色（r-b≈50）也滤掉。
      const sw2 = sw;
      // —— 中段选择性抠灰蓝 ——
      const my0 = Math.round(sh * 0.50), my1 = Math.round(sh * 0.85);
      const midId = g.getImageData(0, my0, sw2, my1 - my0);
      const md = midId.data;
      for (let i = 0; i < md.length; i += 4) {
        const r = md[i], gg = md[i + 1], b = md[i + 2], a = md[i + 3];
        if (a < 40) continue;
        const warmSkin = (r > 150) && (r - b > 55) && (r >= gg - 15);
        const isDark = (r < 80) && (gg < 80) && (b < 100);
        const grayBlue = (!warmSkin && !isDark) && (b >= r - 10) && (b > 70) && (Math.abs(r - gg) < 50);
        if (grayBlue) md[i + 3] = 0;
      }
      g.putImageData(midId, 0, my0);
      // —— 底部保留暖肤色 ——
      const y0 = Math.round(sh * 0.85);
      const id = g.getImageData(0, y0, sw, sh - y0);
      const d = id.data;
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i], gg = d[i + 1], b = d[i + 2];
        const warmSkin = (r > 150) && (r - b > 55) && (r >= gg - 15);
        if (!warmSkin) d[i + 3] = 0;
      }
      g.putImageData(id, 0, y0);
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.premultiplyAlpha = false;
      return tex;
    } catch (e) { console.warn('[GLBAvatar] 头部裁切失败:', e.message); return null; }
  },

  /** 生成蓝白分块纹理（CanvasTexture） */
  _makeTexture(variant) {
    const c = document.createElement('canvas');
    c.width = 512; c.height = 512;
    const g = c.getContext('2d');
    const female = variant === 'female';
    const DEEP = female ? '#2f5fc4' : '#1b3a86';
    const LIGHT = female ? '#a8c8ff' : '#86b0f5';
    const BASE = '#dfe6f2';
    g.fillStyle = BASE; g.fillRect(0,0,512,512);
    g.fillStyle = DEEP;
    g.fillRect(0,0,512,110); g.fillRect(0,300,512,90);
    g.fillRect(0,0,90,512); g.fillRect(422,0,90,512);
    g.fillStyle = LIGHT;
    g.fillRect(120,140,272,90); g.fillRect(120,250,120,40);
    if (female) { // 粉色点缀区分男女
      g.fillStyle = '#f0a8c0'; g.fillRect(120,140,60,90);
    }
    g.strokeStyle = '#ffffff'; g.lineWidth = 6;
    [110,300,390].forEach(y=>{ g.beginPath(); g.moveTo(0,y); g.lineTo(512,y); g.stroke(); });
    [90,422].forEach(x=>{ g.beginPath(); g.moveTo(x,0); g.lineTo(x,512); g.stroke(); });
    g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 2;
    for(let i=0;i<512;i+=64){ g.beginPath(); g.moveTo(i,0); g.lineTo(i,512); g.stroke(); }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  },

  _refreshGenderLook() {
    const female = this._gender === 'female';
    const tex = female ? this._texFemale : this._texMale;
    this._bodyMats.forEach(m => { m.map = tex; m.color.set(0xffffff); m.needsUpdate = true; });
    if (this._visorMat) { this._visorMat.color.set(female ? 0x2f5fc4 : 0x1b3a86); this._visorMat.needsUpdate = true; }
    this._refreshHeadSpriteTex();   // 方案2：头部贴片随性别切换
    // ⚠️ 必须保留模型归一化缩放：不能直接用 0.94/1.0 覆盖，否则 Soldier 会变成原始尺寸。
    if (this._model) { this._model.scale.setScalar(this._baseScale * (female ? 0.94 : 1.0)); }
    // ★ 女性专属：替换 body 索引剔除下巴蓝色围兜；男性恢复原始索引（双臂/胸甲零改动）
    if (this._bodyMesh && this._bodyIndexMale && this._bodyIndexFemale) {
      this._bodyMesh.geometry.setIndex(female ? this._bodyIndexFemale : this._bodyIndexMale);
    }
    // 同步女性专属的头颈 / 前胸高度（男性不变）
    if (this._syncMaskBoxUniforms) this._syncMaskBoxUniforms();
  },

  /** 初始化：创建渲染器、加载模型 */
  init(canvas, gender) {
    if (gender) this._gender = gender === 'female' ? 'female' : 'male';
    if (this._ready) { this._attachCanvas(canvas); return Promise.resolve(true); }
    if (this._loading) return this._loadPromise;
    if (!canvas) return Promise.resolve(false);
    this._loading = true;
    this._canvas = canvas;
    this._loadPromise = this._doLoad(canvas);
    return this._loadPromise;
  },

  _attachCanvas(canvas) {
    if (this._canvas === canvas) return;
    // 复用已有 renderer 时切换 canvas 较复杂；通常 canvas 固定为 three-canvas，忽略
  },

  _doLoad(canvas) {
    return new Promise(resolve => {
      try {
        this._renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
        this._renderer.setClearColor(0x000000, 0);
        this._renderer.shadowMap.enabled = true;
        this._renderer.shadowMap.type = THREE.PCFShadowMap;   // 软件渲染(swiftshader)下 PCFSoft 会拖死主线程
        this._renderer.localClippingEnabled = true;   // 材质级裁剪：只切 body 头盔，不切新头/护颈
        this._scene = new THREE.Scene();
        this._camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
        this._camera.position.set(0, 1.1, 3.4);
        this._camera.lookAt(0, 1.0, 0);
        // 冷蓝紫环境底光：柔和填充暗部，增强黄昏夜景的立体明暗对比（原 0xffffff/1.2 过平，压暗偏冷）
        this._scene.add(new THREE.AmbientLight(0x7082a8, 0.45));
        // 弱半球光：天顶冷蓝 / 地面暗蓝，给待机角色柔和的冷暖过渡，避免暗部死黑（强度低，不破坏已对位明暗）
        if (HEAD_SWAP_CONFIG.ambientBoost) {
          const hemi = new THREE.HemisphereLight(0xbcd4ff, 0x1a2340, 0.4);
          this._scene.add(hemi);
        }
        const key = new THREE.DirectionalLight(0xffffff, 2.0); key.position.set(2,4,5);
        if (HEAD_SWAP_CONFIG.enableShadow) {
          key.castShadow = true;
          key.shadow.mapSize.set(512, 512);   // 1024² 在 swiftshader 下会拖死 headless
          const sc = key.shadow.camera;
          sc.left = -1.5; sc.right = 1.5; sc.top = 2.5; sc.bottom = -0.5; sc.near = 0.5; sc.far = 12;
          key.shadow.bias = -0.0005; key.shadow.normalBias = 0.02;   // bias 收紧，减少下巴/领口接触阴影的 peter-panning
        }
        this._scene.add(key);
        const rim = new THREE.DirectionalLight(0x86b0f5, 1.2); rim.position.set(-3,2,-3); this._scene.add(rim);
        // 月光暖橙轮廓光：角色右后上方，勾出发丝/肩甲/手臂右侧边缘，呼应背景橙色月亮
        const warmRim = new THREE.DirectionalLight(0xff9b42, 1.6); warmRim.position.set(3,4,-3); this._scene.add(warmRim);
      } catch (e) {
        console.warn('[GLBAvatar] WebGL 初始化失败:', e.message);
        this._failed = true; this._loading = false; resolve(false); return;
      }

      this._loadNewHead();   // ★ 并行加载 new_head.glb（与 body 谁先完成均安全）
      new GLTFLoader().load('./assets/models/Soldier.glb', gltf => {
        const model = gltf.scene;
        this._applyTexturesTo(model);
        // 归一化高度到 2.0，脚底对齐 y=0
        const box = new THREE.Box3().setFromObject(model);
        const size = box.getSize(new THREE.Vector3());
        const s = 2.0 / size.y;
        this._baseScale = s;
        model.scale.setScalar(s);
        model.rotation.y = HEAD_SWAP_CONFIG.modelRotationY;   // ★ 原机甲本体转向（π=面朝屏幕）
        model.updateMatrixWorld(true);
        const box2 = new THREE.Box3().setFromObject(model);
        const center = box2.getCenter(new THREE.Vector3());
        model.position.x -= center.x;
        model.position.z -= center.z;
        model.position.y -= box2.min.y;
        model.updateMatrixWorld(true);
        // 归一化后的原始位置：根节点跟随以此为基准，reset 也回到这里。
        this._baseModelPos = model.position.clone();
        this._model = model;
        this._scene.add(model);
        // ★ 步骤A方式1：逐条打印 body 所有可见 Mesh 名称，确认白色 V 面罩是否独立子网格。
        // 若为独立网格，_hideOldHeadMeshes 会按 hideKeywords 直接 visible=false；
        // 若合并进 vanguard_Mesh（本项目实际情况），则由 _applyHelmetClip 的 shader 高度裁剪兜底。
        model.traverse(o => { if (o.isMesh && o.visible) console.log('Visible Mesh:', o.name || '(unnamed)'); });
        this._applyHelmetClip(model);   // ★ 材质裁剪：切掉 body 原生头盔（转正后挡脸）
        this._prepareFemaleVisorTrim(model); // ★ 女性专属：剔除下巴蓝色围兜多层壳（男性索引不变）
        this._initIdleAnimation(gltf);  // ★ 待机动画：Idle clip 让双臂垂下 + 呼吸起伏
        // 用 bind pose 的包围盒做取景：竖屏舞台必须按肩宽/臂展算距离，否则 T-pose 双臂会被裁掉。
        this._modelBox = new THREE.Box3().setFromObject(model);
        this._modelCenter = this._modelBox.getCenter(new THREE.Vector3());
        // 建立骨骼表 + 记录 bind pose
        this._bones = {};
        model.traverse(o => { if (o.isBone) this._bones[o.name] = o; });
        this._recordRest();
        this._refreshGenderLook();
        this._armOffset = this._calcBindOffset();
        this._setupHeadSprite();   // 方案2：立绘头部贴片（图未就绪时会在渲染循环重试）
        this._initHeadSwap(model); // ★ Step A/B：隐藏旧头网格 + 挂接 new_head.glb
        this._ready = true; this._loading = false;
        this._startLoop();
        resolve(true);
      }, undefined, err => {
        console.warn('[GLBAvatar] 模型加载失败:', err && (err.message || err));
        this._failed = true; this._loading = false; resolve(false);
      });
    });
  },

  _applyTexturesTo(model) {
    const texM = this._makeTexture('male');
    const texF = this._makeTexture('female');
    this._texMale = texM; this._texFemale = texF;
    this._bodyMats = [];
    model.traverse(o => {
      if (!o.isMesh || !o.material) return;
      // 角色所有 Mesh 都投射/接收阴影：下巴在脖子及高领内侧形成自然接触阴影，肩甲/手臂互相投影
      o.castShadow = true; o.receiveShadow = true;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach(m => {
        const name = (m.name || '').toLowerCase();
        // ★ 机甲所有材质（含 visor）不透明渲染：transparent=true 会触发深度排序，
        // 领口切割边缘出现半透明锯齿毛刺；强制不透明 + 写深度，配合 shader discard 得到干净硬边。
        m.transparent = false; m.depthWrite = true;
        if (name.includes('visor')) {
          this._visorMat = m; m.metalness = 0.6; m.roughness = 0.25;
          this._visorMesh = o;   // 保留引用，方案2 用立绘头部贴片替换时隐藏它
        }
        else {
          this._bodyMats.push(m); m.metalness = 0.22; m.roughness = 0.5;
        }
        m.needsUpdate = true;
      });
    });
  },

  /**
   * 删除 body 原生头盔/面罩三角面：body 是单一合并网格 vanguard_Mesh，面罩与躯干焊死，
   * 无法按节点隐藏。改用【删除 index 三角面】——按 bind pose 静态世界坐标判定，动画怎么动都不复现。
   * （先前用材质 clippingPlanes 不可靠：它按蒙皮后世界坐标求值，Idle 动画让面罩顶点 Y 漂移→时隐时现。）
   * 不删顶点（保留 skinIndex/skinWeight 映射），只重建 index，安全。新头独立网格不受影响。
   */
  _applyHelmetClip(model) {
    // 2026-12-18：唯一裁剪 = X 窄带 + Z 深度下限 + 抛物线高度（不分颜色；全域切割会切掉双臂）
    this._injectNeckCutShader(model);
  },

  /**
   * 女性下巴「口罩护甲」去除（2026-12-19）：
   * body.glb 的 vanguard_Mesh 里，蓝色围兜是多层封闭壳；降低 frontCutY 只会露出更深蓝层，
   * 且会切穿胸口白 V 领。这里按【bind 世界坐标空间盒 + UV 岛】一次性剔除围兜所有层。
   * 白 V 领 UV v≈0.008~0.09，围兜 UV v>0.10 → 阈值 0.10 能完整保住胸甲内衬。
   * 只替换 vanguard_Mesh 的 index；男性索引原样保留，双臂/肩甲/胸甲几何零改动。
   */
  _prepareFemaleVisorTrim(model) {
    this._bodyMesh = null; this._bodyIndexMale = null; this._bodyIndexFemale = null;
    const cfg = HEAD_SWAP_CONFIG.femaleVisorTrim;
    if (!cfg || !cfg.enabled) return;
    let body = null;
    model.traverse(o => { if (o.name === 'vanguard_Mesh') body = o; });
    if (!body || !body.geometry || !body.geometry.index || !body.geometry.attributes.uv) return;
    const g = body.geometry, idx = g.index, pos = g.attributes.position, uv = g.attributes.uv;
    body.updateWorldMatrix(true, false);
    // 女性模型整体缩放到 0.94，bind 世界坐标同比缩小；用比例换算到女性空间，
    // 避免改动 model.scale 造成首帧闪烁。
    const curScale = this._model ? (this._model.scale.x || 1) : 1;
    const k = (this._baseScale * cfg.modelScale) / curScale;
    const v = new THREE.Vector3();
    const bind = (i) => {
      v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(body.matrixWorld);
      return [v.x * k, v.y * k, v.z * k];
    };
    const trim = new Set();
    for (let f = 0; f < idx.count / 3; f++) {
      const a = idx.getX(f * 3), b = idx.getX(f * 3 + 1), c = idx.getX(f * 3 + 2);
      const va = bind(a), vb = bind(b), vc = bind(c);
      const cx = (va[0] + vb[0] + vc[0]) / 3;
      const cy = (va[1] + vb[1] + vc[1]) / 3;
      const cz = (va[2] + vb[2] + vc[2]) / 3;
      const uvV = (uv.getY(a) + uv.getY(b) + uv.getY(c)) / 3;
      if (Math.abs(cx) < cfg.maxX && cy > cfg.minY && cy < cfg.maxY &&
          cz > cfg.minZ && cz < cfg.maxZ && uvV > cfg.minUvV) trim.add(f);
    }
    if (!trim.size) return;
    const orig = Array.from(idx.array);
    const kept = [];
    for (let f = 0; f < orig.length / 3; f++) {
      if (trim.has(f)) continue;
      kept.push(orig[f * 3], orig[f * 3 + 1], orig[f * 3 + 2]);
    }
    this._bodyMesh = body;
    this._bodyIndexMale = orig;
    this._bodyIndexFemale = kept;
    console.log('[GLBAvatar] 女性下巴围兜剔除面数:', trim.size, '/', orig.length / 3);
  },

  /**
   * 旧头盔裁剪 shader（2026-12-19 v10）：X 窄带 + 前后双段高度抛物线，纯空间、无颜色判据。
   * 只在 |x| < narrowBandX(0.16) 且 z > minMaskZ 内切：
   *   前胸凸出面罩 z > frontMaskZ → 用更低的 frontCutY 削平翘起的白面罩；
   *   头颈主体 z ∈ [minMaskZ, frontMaskZ] → 用 neckCutHeight 保住深蓝高领、切脑后白弧线。
   * 手臂/肩甲 |x|≈0.5 在带外 → 完全不受影响。
   * 顶点取【蒙皮前 bind 世界坐标】vLocalPos=(modelMatrix*position).xyz —— 静态、不随 Idle 漂移。
   * customProgramCacheKey v11 防浏览器复用旧程序（v11 = 双段高度切割 + 根 y 补偿，下蹲不露原头）。
   */
  _injectNeckCutShader(model) {
    const box = HEAD_SWAP_CONFIG.maskCutBox;
    // 6 个纯空间 uniform：窄带半宽 / 头颈高度 / 抛物线系数 / 深度下限 / 前胸Z分界 / 前胸高度
    if (!this._maskCutUniforms) {
      this._maskCutUniforms = {
        narrowBandX: { value: box.narrowBandX },
        neckCutHeight: { value: box.neckCutHeight },
        sideCurveFactor: { value: box.sideCurveFactor },
        minMaskZ: { value: box.minMaskZ != null ? box.minMaskZ : -0.25 },
        frontMaskZ: { value: box.frontMaskZ != null ? box.frontMaskZ : 0.05 },
        frontCutY: { value: box.frontCutY != null ? box.frontCutY : 1.70 },
        // ★ 根 y 补偿（2026-12-21 二修）：下蹲/跳跃时 model.position.y 会大幅升降，
        //   modelMatrix*transformed 含该平移 → 头部顶点高度相对 cutY 变化 → 机甲原头
        //   在下蹲时"重新长出"。shader 里减去 uRootY 使裁剪坐标恒定；每帧由 updateFromPose 同步。
        rootY: { value: 0 },
      };
    }
    const U = this._maskCutUniforms;
    const syncBox = () => {
      const b = HEAD_SWAP_CONFIG.maskCutBox;
      // 关闭时把窄带设为 0（|x|<0 恒不成立），等效不切
      U.narrowBandX.value = (b && b.enabled) ? b.narrowBandX : 0;
      // ★ 女性下巴「口罩护甲」：女性模型缩小 0.94，同一头颈切割线会漏掉蓝色围兜；
      //   仅女性把头颈高度下移 0.13（→1.64），男性保持 1.77 不动。
      U.neckCutHeight.value = b
        ? b.neckCutHeight + (this._gender === 'female' ? (b.femaleNeckCutOffset || 0) : 0)
        : 1.77;
      U.sideCurveFactor.value = b ? b.sideCurveFactor : 2.0;
      U.minMaskZ.value = (b && b.minMaskZ != null) ? b.minMaskZ : -0.25;
      // ★ 女性把前胸分界推到 0.09（+0.04）：盖脸蓝面罩归入前胸区用 frontCutY 切掉。
      U.frontMaskZ.value = b
        ? (b.frontMaskZ != null ? b.frontMaskZ : 0.05) + (this._gender === 'female' ? (b.femaleFrontMaskZOffset || 0) : 0)
        : 0.05;
      // ★ 女性前胸白面罩：沿用男性同款空间裁剪，仅把高度下移 0.04 削平红框白色 V 面罩。
      U.frontCutY.value = b ? b.frontCutY + (this._gender === 'female' ? (b.femaleFrontCutOffset || 0) : 0) : 1.70;
    };
    syncBox();
    this._syncMaskBoxUniforms = syncBox;   // GUI 滑块复用（保留旧名兼容）
    let injected = 0;
    model.traverse(o => {
      if (!o.isMesh || !o.material) return;
      for (let p = o; p; p = p.parent) if (p.name === 'NewHeadGLB') return;  // 只裁 body
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach(m => {
        if (m.userData && m.userData.__neckCut) return;
        m.userData = m.userData || {}; m.userData.__neckCut = true;
        const prev = m.onBeforeCompile;
        m.onBeforeCompile = (shader, renderer) => {
          if (prev) prev(shader, renderer);
          shader.uniforms.uNarrowBandX = U.narrowBandX;
          shader.uniforms.uNeckCutHeight = U.neckCutHeight;
          shader.uniforms.uSideCurveFactor = U.sideCurveFactor;
          shader.uniforms.uMinMaskZ = U.minMaskZ;
          shader.uniforms.uFrontMaskZ = U.frontMaskZ;
          shader.uniforms.uFrontCutY = U.frontCutY;
          shader.uniforms.uRootY = U.rootY;
          // vertex：bind 世界坐标（静态），减去根 y 平移使裁剪坐标与下蹲/跳跃无关
          shader.vertexShader = 'varying vec3 vLocalPos;\n' + shader.vertexShader;
          shader.vertexShader = shader.vertexShader.replace(
            '#include <begin_vertex>',
            '#include <begin_vertex>\n vLocalPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\n vLocalPos.y -= uRootY;'
          );
          shader.vertexShader = 'uniform float uRootY;\n' + shader.vertexShader;
          // fragment 声明区：窄带半宽 / 头颈高度 / 抛物线系数 / 深度下限 / 前胸Z分界 / 前胸高度 + varying
          shader.fragmentShader = 'uniform float uNarrowBandX;\n'
            + 'uniform float uNeckCutHeight;\n'
            + 'uniform float uSideCurveFactor;\n'
            + 'uniform float uMinMaskZ;\n'
            + 'uniform float uFrontMaskZ;\n'
            + 'uniform float uFrontCutY;\n'
            + 'varying vec3 vLocalPos;\n' + shader.fragmentShader;
          // main 开头：窄带内的前后双段高度切割（无颜色判断）
          //   前胸凸出区 z>frontMaskZ 用更低的 frontCutY 削平翘起白面罩；
          //   头颈主体区用 neckCutHeight 保住深蓝高领。
          shader.fragmentShader = shader.fragmentShader.replace(
            'void main() {',
            'void main() {\n'
            + ' if (abs(vLocalPos.x) < uNarrowBandX && vLocalPos.z > uMinMaskZ) {\n'
            + '   float bandY = (vLocalPos.z > uFrontMaskZ) ? uFrontCutY : uNeckCutHeight;\n'
            + '   float effectiveCutY = bandY - (vLocalPos.x * vLocalPos.x) * uSideCurveFactor;\n'
            + '   if (vLocalPos.y > effectiveCutY) discard;\n'
            + ' }'
          );
        };
        // 【恢复 V10】纯空间裁剪，无颜色判据（已移除 v9 误伤白胸甲的灰白细线色度清理块）
        // v11：加入 uRootY 根 y 补偿（下蹲时机甲原头不再重新露出）；强制重编译避免复用 v10 程序。
        m.customProgramCacheKey = () => 'neckcut-v11';
        m.needsUpdate = true;
        injected++;
      });
    });
    console.log('[GLBAvatar] 窄带+前后双段裁剪注入材质数:', injected,
      box.enabled ? '窄带±'+box.narrowBandX+' 头颈Y'+box.neckCutHeight+' 前胸Y'+box.frontCutY+'@Z>'+box.frontMaskZ+' 收拢'+box.sideCurveFactor+' 深度下限Z>'+box.minMaskZ : 'OFF',
      '（纯空间，无颜色判据；|x|≈0.5 的双臂/肩甲在带外不受影响）');
  },

  /**
   * 待机动画初始化：用 body.glb 自带 Idle clip 让角色待机时双臂自然垂下 + 呼吸起伏。
   * 与体感驱动共存策略：mixer 作为「待机基底」始终存在；updateFromPose 收到 landmark 时
   * 暂停 mixer（pose 直接写 bone.quaternion 接管），pose 停止 idleDelayMs 后恢复 mixer。
   * 二者不会同帧写骨骼：tick 里根据 _poseActive 决定谁更新。
   */
  _initIdleAnimation(gltf) {
    const cfg = HEAD_SWAP_CONFIG.idleAnimation;
    this._mixer = null; this._idleAction = null; this._poseActive = false; this._lastPoseAt = 0;
    if (!cfg || !cfg.enabled || !gltf.animations || !gltf.animations.length) return;
    let clip = gltf.animations.find(a => a.name === cfg.clip)
      || gltf.animations.find(a => /idle/i.test(a.name))
      || gltf.animations[0];
    if (!clip) return;
    // 剥离位移轨道：Mixamo Idle 的 hips.position track 带 root motion，会让整个模型
    // 下沉/侧移 → 偏出取景、裁剪平面切不到下移的头盔。只保留 quaternion 旋转轨道。
    if (cfg.stripRootMotion && clip.tracks) {
      const rotTracks = clip.tracks.filter(tr => !/\.position$/.test(tr.name));
      if (rotTracks.length) clip = new THREE.AnimationClip(clip.name, clip.duration, rotTracks);
    }
    this._mixer = new THREE.AnimationMixer(gltf.scene);
    const action = this._mixer.clipAction(clip);
    action.setLoop(THREE.LoopRepeat, Infinity);
    action.clampWhenFinished = false;
    action.play();
    this._idleAction = action;
    this._idleWeight = cfg.weight != null ? cfg.weight : 1.0;
    this._idleDelay = cfg.idleDelayMs != null ? cfg.idleDelayMs : 700;
    console.log('[GLBAvatar] 待机动画:', clip.name, '轨道数', clip.tracks.length);
  },

  /* ══════════════════════════════════════════════════════════════
   *  头部替换（Step A/B）：隐藏旧头网格 + 挂接外部 new_head.glb
   *  配置见文件顶部 HEAD_SWAP_CONFIG。异步顺序安全：new_head 与 body
   *  谁先加载完成均可，_tryMountNewHead 幂等挂接（只挂一次）。
   * ══════════════════════════════════════════════════════════════ */

  /** Step A：隐藏旧头部网格 + 一次性节点名调试输出 + 找挂点骨骼 */
  _initHeadSwap(model) {
    // 开发环境一次性打印 Mesh/Bone 名称（便于排查命名），仅 localhost/127.0.0.1/file
    if (!this._headSwapNamesDumped) {
      this._headSwapNamesDumped = true;
      const isDev = location.protocol === 'file:' ||
        /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
      if (isDev) {
        const meshes = [], bones = [];
        model.traverse(o => {
          if (o.isMesh) meshes.push(o.name || '(unnamed)');
          if (o.isBone) bones.push(o.name || '(unnamed)');
        });
        console.log('[GLBAvatar] 模型节点名 —— Mesh:', meshes, '| Bone:', bones);
      }
    }
    this._hideOldHeadMeshes(model);
    this._targetHeadBone = this._findHeadBone(model);
    if (this._targetHeadBone) {
      console.log('[GLBAvatar] 头部挂点骨骼:', this._targetHeadBone.name);
    } else {
      console.warn('[GLBAvatar] 未找到 head/neck 骨骼，新头部将挂到模型根（静态兜底）');
    }
    this._tryMountNewHead();
  },

  /** Step A：按关键词隐藏旧头部网格；合并网格（头未分离）兜底 alphaTest 抠图 */
  _hideOldHeadMeshes(model) {
    const kws = HEAD_SWAP_CONFIG.hideKeywords.map(s => String(s).toLowerCase());
    let hidden = 0;
    model.traverse(o => {
      if (!o.isMesh) return;
      const name = (o.name || '').toLowerCase();
      const matNames = (Array.isArray(o.material) ? o.material : [o.material])
        .filter(Boolean).map(m => (m.name || '').toLowerCase()).join(' ');
      if (kws.some(k => name.includes(k) || matNames.includes(k))) {
        o.visible = false;
        hidden++;
      }
    });
    // 兼容兜底：单一合并网格（关键词无命中）→ alphaTest=0.5 对透明贴图抠图隐藏
    if (hidden === 0) {
      model.traverse(o => {
        if (!o.isMesh) return;
        (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => {
          if (m) { m.alphaTest = 0.5; m.needsUpdate = true; }
        });
      });
      console.log('[GLBAvatar] 旧头未独立分网格，已启用 alphaTest=0.5 合并网格抠图兜底');
    }
    return hidden;
  },

  /** Step A：找挂点骨骼 —— name 含 head 优先（排除 HeadTop/Head_End 末端骨），neck 兜底 */
  _findHeadBone(model) {
    let head = null, neck = null;
    model.traverse(o => {
      if (!o.isBone) return;
      const n = (o.name || '').toLowerCase();
      if (!head && n.includes('head') && !n.includes('headtop') && !n.includes('head_end')) head = o;
      else if (!neck && n.includes('neck')) neck = o;
    });
    return head || neck || null;
  },

  /**
   * Step B 兼容入口：按当前性别加载/切换 3D 头部（实际逻辑在 updateCharacterHead）。
   */
  _loadNewHead() {
    this.updateCharacterHead(this._gender);
  },

  /**
   * ★ 独立头部替换函数（2026-12-18）：按性别动态替换 3D 头部模型。
   * - 先移除 targetHeadBone 上已挂载的旧头（currentHeadMesh），绝不男女头重叠；
   * - 用 Map 缓存已加载 GLTF 场景模板，切换性别时 clone()，不重复发网络请求；
   * - 按 GENDER_HEAD_CONFIG[gender] 的 scale/positionOffset/rotationOffset 应用变换；
   * - token 序号防竞态：快速连点性别时只有最后一次请求能挂载。
   * - female 文件缺失时自动回退 male 模型（保证不出现无头角色）。
   */
  updateCharacterHead(gender) {
    const g = (gender === 'female') ? 'female' : 'male';
    const table = HEAD_SWAP_CONFIG.GENDER_HEAD_CONFIG || {};
    const cfg = table[g] || table.male || {
      url: HEAD_SWAP_CONFIG.newHeadUrl,
      scale: HEAD_SWAP_CONFIG.scale,
      positionOffset: HEAD_SWAP_CONFIG.positionOffset,
      rotationOffset: HEAD_SWAP_CONFIG.rotationOffset,
    };
    const token = ++this._headLoadToken;
    this._activeHeadCfg = cfg;
    this._newHeadLoading = true;
    if (!this._headCache) this._headCache = new Map();
    const mount = (scene, url) => {
      if (token !== this._headLoadToken) return;   // 竞态：已有更新的切换请求
      if (!this._headCache.has(url)) this._headCache.set(url, scene);
      const head = scene.clone(true);
      head.name = 'NewHeadGLB';
      head.traverse(o => {
        if (!o.isMesh) return;
        o.castShadow = true; o.receiveShadow = true;
        const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
        mats.forEach(m => {
          if (!m) return;
          if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
          if (m.emissiveMap) m.emissiveMap.colorSpace = THREE.SRGBColorSpace;
          if (m.clippingPlanes && m.clippingPlanes.length) { m.clippingPlanes = null; m.needsUpdate = true; }
          // ★ 嘴角背光阴影填补：只对有基础贴图的皮肤材质（头发/眉/眼同图，暗处自发光天然小），
          //   emissiveMap=自身 map，低强度补光抬亮下唇/下巴的几何自阴影，不改贴图本身。
          //   见 HEAD_SWAP_CONFIG.faceShadowFill；不作用于 BackHeadShell 等无贴图 primitive。
          if (m.map && HEAD_SWAP_CONFIG.faceShadowFill && HEAD_SWAP_CONFIG.faceShadowFill.intensity > 0) {
            const fill = HEAD_SWAP_CONFIG.faceShadowFill;
            m.emissiveMap = m.map;
            m.emissiveMap.colorSpace = THREE.SRGBColorSpace;
            if (m.emissive && m.emissive.setHex) m.emissive.setHex(fill.color != null ? fill.color : 0xffffff);
            m.emissiveIntensity = fill.intensity;
          }
          // ★ 双面渲染：法线朝内的后脑/发丝背面正常显示（头已坐进领圈，无需任何 discard 裁剪）
          m.side = THREE.DoubleSide;
          m.needsUpdate = true;
        });
      });
      // ★ 后脑勺已内嵌进 GLB（new_head.glb / female_head.glb 自带 BackHeadShell primitive），
      //   不再需要运行时椭球补全。
      // ★ 清理旧头：从父节点移除，避免男女头重叠
      if (this._currentHeadMesh && this._currentHeadMesh.parent) {
        this._currentHeadMesh.parent.remove(this._currentHeadMesh);
      }
      this._currentHeadMesh = head;
      this._newHead = head;                 // 兼容旧字段/QA 脚本
      this._headSwapMounted = false;        // 触发重新挂载
      this._currentHeadGender = g;
      this._newHeadLoading = false;
      this._rebindGuiToActiveCfg();
      this._tryMountNewHead();              // body 未就绪时内部直接 return，body 就绪会再调
      console.log('[GLBAvatar] 头部已切换 →', g, url);
    };
    const cached = this._headCache.get(cfg.url);
    if (cached) { mount(cached, cfg.url); return; }
    new GLTFLoader().load(cfg.url, gltf => mount(gltf.scene, cfg.url), undefined, err => {
      if (token !== this._headLoadToken) return;
      if (g === 'female' && table.male) {
        console.warn('[GLBAvatar] female_head.glb 缺失/加载失败 → 回退 male 头部:', err && (err.message || err));
        const m = table.male;
        this._activeHeadCfg = m;
        const mCached = this._headCache.get(m.url);
        if (mCached) { mount(mCached, m.url); }
        else new GLTFLoader().load(m.url, g2 => mount(g2.scene, m.url), undefined, e2 => {
          this._newHeadLoading = false;
          console.warn('[GLBAvatar] 回退 male 头部也失败（身体不受影响）:', e2 && (e2.message || e2));
        });
      } else {
        this._newHeadLoading = false;
        console.warn('[GLBAvatar] 头部模型加载失败（身体不受影响）:', err && (err.message || err));
      }
    });
  },

  /**
   * 幂等挂接：body 与当前头均就绪才挂到头骨；骨骼优先，模型根兜底。
   * 允许性别切换重复调用：若当前头已在目标父节点上则跳过。
   */
  _tryMountNewHead() {
    if (!this._newHead || !this._model) return;
    const bone = this._targetHeadBone || this._findHeadBone(this._model) || this._model;
    this._targetHeadBone = bone;
    if (this._newHead.parent === bone && this._headSwapMounted) return;
    bone.add(this._newHead);
    this._headSwapMounted = true;
    this._applyHeadSwapTransform();
    // 隐藏本项目程序化头件（头球/发帽/耳朵/脖颈），避免与新头「双头」
    [this._headSprite, this._hairMesh, this._neckMesh].forEach(m => { if (m) m.visible = false; });
    const headBone = this._bones['mixamorigHead'];
    if (headBone) headBone.traverse(o => {
      if (o.name === 'AvatarEarL' || o.name === 'AvatarEarR') o.visible = false;
    });
    if (this._visorMesh) this._visorMesh.visible = false;
    this._buildNeckCollar();        // 粗脖内衬（填漏光/AO）；机械颈环已按需求移除
    console.log('[GLBAvatar] 新头部已挂载 →', bone ? bone.name : 'model（无骨骼兜底）');
    if (HEAD_SWAP_CONFIG.enableDebugGui) this._setupHeadSwapGui();
  },

  /** GUI 控制器在性别切换后重新绑定到当前性别的配置对象（scale/位置/旋转）。 */
  _rebindGuiToActiveCfg() {
    const refs = this._guiCtrls, cfg = this._activeHeadCfg;
    if (!refs || !cfg) return;
    if (refs.scale) refs.scale.object = cfg;
    (refs.pos || []).forEach(c => { c.object = cfg.positionOffset; c.updateDisplay(); });
    (refs.rot || []).forEach(c => { c.object = cfg.rotationOffset; c.updateDisplay(); });
    if (refs.scale) refs.scale.updateDisplay();
  },

  /**
   * 颈部融合：在【模型根】下挂 ①深冷褐灰粗脖内衬（填满白色护颈圈空洞、消两侧漏光，
   * 兼作衣领内侧 AO）②深蓝机械颈环 Torus ③左右护颊块（盖住穿模尖刺）。
   * 关键：挂模型根而非 head 骨骼——head 骨骼 bind 姿态自带旋转，用骨骼局部坐标
   * 配世界坐标会对不上；挂模型根后配置值可直接按【世界坐标】理解，除以根缩放即可。
   * 脖子连身体不跟头转，也更符合真实颈部。
   */
  _buildNeckCollar() {
    if (this._neckCollarDone || !this._model) return;
    this._neckCollarDone = true;   // 幂等守卫（各件可独立 enabled）
    const host = this._model;
    const ws = host.getWorldScale(new THREE.Vector3());
    const wp = host.getWorldPosition(new THREE.Vector3());
    const c = HEAD_SWAP_CONFIG;
    // 配置坐标是世界坐标 → 转成模型根局部（考虑根位置/缩放）
    const place = (m, wx, wy, wz) => {
      m.scale.set(1/ws.x, 1/ws.y, 1/ws.z);
      m.position.set((wx-wp.x)/ws.x, (wy-wp.y)/ws.y, (wz-wp.z)/ws.z);
      m.castShadow = true; m.receiveShadow = true;
      host.add(m);
      return m;
    };
    // ① 粗脖内衬：上细下略粗的圆柱，填护颈圈内部空洞（世界 y≈1.66~1.92）
    const n = c.neck;
    if (n && n.enabled) {
      const neckGeo = new THREE.CylinderGeometry(n.radius * 0.92, n.radius, n.height, 20, 1, false);
      const neckMat = new THREE.MeshStandardMaterial({ color: n.color, roughness: 0.85, metalness: 0.05 });
      this._neckLiner = place(new THREE.Mesh(neckGeo, neckMat), 0, n.y, n.z != null ? n.z : 0.05);
    }
    // ② 机械颈环：Torus 水平套在护颈外围
    const r = c.collarRing;
    if (r && r.enabled) {
      const ringGeo = new THREE.TorusGeometry(r.radius, r.tube, 10, 28);
      const ringMat = new THREE.MeshStandardMaterial({ color: r.color, roughness: 0.35, metalness: 0.6 });
      this._collarRing = place(new THREE.Mesh(ringGeo, ringMat), 0, r.y, r.z != null ? r.z : 0.05);
      this._collarRing.rotation.x = Math.PI / 2;   // Torus 默认在 XY 平面，转成水平 XZ
    }
    // ③ 左右护颈同色圆角护肩块：盖两侧穿模尖刺。用 Sphere 压扁成贴合护颈的弧面，
    //    颜色同护颈白（融入而非外接异物）；方块硬边会让遮挡物显得很假。
    const s = c.spikeCaps;
    if (s && s.enabled) {
      const capMat = new THREE.MeshStandardMaterial({ color: s.color, roughness: 0.55, metalness: 0.05 });
      this._spikeCaps = [1, -1].map(sign => {
        const capGeo = new THREE.SphereGeometry(1, 16, 12);
        const cap = place(new THREE.Mesh(capGeo, capMat), sign * s.x, s.y, s.z);
        // place() 已设 scale=1/ws，这里再叠尺寸（世界单位 → 局部）
        cap.scale.multiply(new THREE.Vector3(s.size.w / 2, s.size.h / 2, s.size.d / 2));
        return cap;
      });
    }
  },

  /** 配置 → 变换：挂到骨骼下需除以骨骼世界缩放（≈0.01），配置值按世界单位理解 */
  _applyHeadSwapTransform() {
    const h = this._newHead;
    if (!h) return;
    // ★ 按当前性别的头部配置变换（female/male 可各自微调）；未切换时用全局兼容。
    const c = this._activeHeadCfg || HEAD_SWAP_CONFIG;
    const ws = this._targetHeadBone
      ? this._targetHeadBone.getWorldScale(new THREE.Vector3())
      : new THREE.Vector3(1, 1, 1);
    h.scale.set(c.scale / ws.x, c.scale / ws.y, c.scale / ws.z);
    h.position.set(
      c.positionOffset.x / ws.x,
      c.positionOffset.y / ws.y,
      c.positionOffset.z / ws.z
    );
    h.rotation.set(c.rotationOffset.x, c.rotationOffset.y, c.rotationOffset.z);
  },

  /** Step C：lil-gui 调试面板（页面右上角滑杆实时对位；调好后 enableDebugGui=false） */
  async _setupHeadSwapGui() {
    if (this._headGui) return;
    try {
      const mod = await import('../vendor/lil-gui/lil-gui.esm.min.js');
      const GUI = mod.GUI || mod.default;
      const gui = new GUI({ title: '新头部对位' });
      // 固定右上角（规格要求），避免被舞台容器布局影响
      gui.domElement.style.position = 'fixed';
      gui.domElement.style.top = '10px';
      gui.domElement.style.right = '10px';
      gui.domElement.style.zIndex = '100000';
      this._headGui = gui;
      const c = this._activeHeadCfg || HEAD_SWAP_CONFIG;   // 绑定当前性别配置
      const apply = () => this._applyHeadSwapTransform();
      this._guiCtrls = { scale: null, pos: [], rot: [] };
      this._guiCtrls.scale = gui.add(c, 'scale', 0.01, 5, 0.01).name('缩放').onChange(apply);
      const fp = gui.addFolder('位置偏移');
      ['x','y','z'].forEach(k => this._guiCtrls.pos.push(fp.add(c.positionOffset, k, -1, 1, 0.001).name(k).onChange(apply)));
      const fr = gui.addFolder('旋转偏移 (rad)');
      ['x','y','z'].forEach(k => this._guiCtrls.rot.push(fr.add(c.rotationOffset, k, -Math.PI, Math.PI, 0.01).name(k).onChange(apply)));
      // ★ 旧头盔裁剪：窄带 + 前后双段高度（纯空间，护臂护胸甲）。maskCutBox 属全局配置。
      if (HEAD_SWAP_CONFIG.maskCutBox) {
        const fb = gui.addFolder('旧头盔裁剪 (前后双段)');
        const b = HEAD_SWAP_CONFIG.maskCutBox;
        const live = () => {
          if (this._syncMaskBoxUniforms) this._syncMaskBoxUniforms();
          if (this._renderer && this._scene && this._camera) this._renderer.render(this._scene, this._camera);
        };
        fb.add(b, 'enabled').name('启用裁剪').onChange(live);
        fb.add(b, 'narrowBandX', 0.08, 0.25, 0.001).name('窄带半宽X').onChange(live);
        fb.add(b, 'neckCutHeight', 1.72, 1.85, 0.001).name('头颈切割高度').onChange(live);
        fb.add(b, 'sideCurveFactor', 0.0, 5.0, 0.01).name('抛物线收拢').onChange(live);
        fb.add(b, 'minMaskZ', -0.40, 0.15, 0.001).name('深度下限Z').onChange(live);
        fb.add(b, 'frontMaskZ', -0.10, 0.25, 0.001).name('前胸区分界Z').onChange(live);
        fb.add(b, 'frontCutY', 1.45, 1.80, 0.001).name('前胸切割高度').onChange(live);
      }
    } catch (e) {
      console.warn('[GLBAvatar] lil-gui 调试面板加载失败（不影响渲染）:', e && e.message);
    }
  },

  /** 方案2：用立绘头部贴片(Sprite)替换 GLB 面罩，身体保持 3D 不动 */
  _setupHeadSprite() {
    if (this._headSwapMounted) return;   // 新头已挂接：不再建程序化头，防双头
    // 2026-12-16 路线A：3D 头型不需要 visor 包围盒定位，直接用 head 骨骼固定偏移
    if (!this._model || !this._bones['mixamorigHead']) return;
    // 两张头部贴图按需生成（立绘图片由 game.initAvatarImages 预加载）
    if (!this._headTexMale) this._headTexMale = this._make3DHeadTexture('male');
    if (!this._headTexFemale) this._headTexFemale = this._make3DHeadTexture('female');
    // 立绘可能还没加载完（异步），此时不建 mesh；_refreshGenderLook 会在图到位后重试
    if (!this._headTexMale && !this._headTexFemale) return;
    if (!this._headSprite) {
      // ═══ 3D 头型（2026-12-16 路线A）═══
      // 替换原 PlaneGeometry 2D 贴片：球体变形 Q 版头型 + 立绘贴图。
      // depthTest:true + renderOrder:2 → 铠甲(0)先画、脖颈(1)再画、头(2)最后，
      // 铠甲高领自然遮挡脖颈底部，头盔被头型几何体覆盖（球体半径 > 头盔轮廓）。
      const geom = this._make3DHeadGeometry();
      const mat = new THREE.MeshBasicMaterial({
        map: this._headTexMale,
        side: THREE.FrontSide,
        depthTest: false, depthWrite: false   // 置顶渲染盖住铠甲头盔
      });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.name = 'AvatarHeadMesh';
      mesh.renderOrder = 999;
      this._bones['mixamorigHead'].add(mesh);

      // 缩放补偿骨骼世界缩放（≈0.01）
      const ws = this._bones['mixamorigHead'].getWorldScale(new THREE.Vector3());
      mesh.scale.set(1 / ws.x, 1 / ws.y, 1 / ws.z);
      // 定位：下巴贴到脖颈顶端，2026-12-16 上抬 0.027 露出脖子过渡段
      mesh.position.set(0, 0.230 / ws.y, 0);
      this._headSprite = mesh;   // 复用原字段名保持兼容
      if (this._visorMesh) this._visorMesh.visible = false;   // 隐藏原面罩

      // ═══ 独立发帽（2026-12-16）：盖住头顶/后脑/鬓角 ═══
      const hair = this._makeHairCapMesh();
      hair.scale.set(1 / ws.x, 1 / ws.y, 1 / ws.z);
      hair.position.copy(mesh.position);
      hair.rotation.x = -0.32;   // 后仰 ~18°：前缘抬到额头高度，后缘盖住后脑
      this._bones['mixamorigHead'].add(hair);
      this._hairMesh = hair;

      // ═══ 3D 耳朵（2026-12-16）：侧面正中偏后位置 ═══
      [1, -1].forEach(s => {
        const ear = this._makeEarMesh(s);
        ear.scale.set(1 / ws.x, 1 / ws.y, 1 / ws.z);
        // 耳朵位于头部侧面正中偏后（y 跟随头球中心高度 0.225，x=±0.155 贴头球表面，z=-0.03 偏后）
        ear.position.set(s * 0.155 / ws.x, 0.225 / ws.y, -0.03 / ws.z);
        this._bones['mixamorigHead'].add(ear);
      });

      // 🔧 3D 脖子（2026-12-16 主美重做版）：立绘下巴到机甲护肩之间补一段专业脖颈。
      //    见 _makeNeckGeometry：椭圆截面 + 上细下粗 + 侧面起伏 + 底端斜切入领口 + 顶端下巴收口。
      //    ① 顶端停在下巴底部，下巴由 renderOrder 更高的贴片盖住，不被脖颈遮挡；
      //    ② depthTest=false + renderOrder=997 让脖颈盖过原 3D 灰护颈，消除「灰柱+白甲」断层。
      //    世界尺寸换算到骨骼局部要除以 head 骨骼世界缩放（≈0.01）。
      try {
        const neckH = 0.095;   // 世界高度：略深，底段插入领口被遮挡，露出上 2/3
        const neckGeo = this._makeNeckGeometry(neckH);
        // 2026-12-16 领口遮挡关系：depthTest:true 让机甲高领自然遮挡脖子底部，
        //   消除「贴图压在胸口」的贴纸感。renderOrder:1 → 铠甲(0)先画、
        //   脖颈再画（被领口深度遮挡）、头贴片(999)最后画始终最前。
        //   polygonOffset 微推前避免与铠甲 z-fighting。
        const neckMat = new THREE.MeshBasicMaterial({
          vertexColors: true, side: THREE.FrontSide,
          depthTest: true, depthWrite: true,
          polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
        });
        const neck = new THREE.Mesh(neckGeo, neckMat);
        neck.name = 'AvatarNeckMesh';
        neck.renderOrder = 1;
        const nws = this._bones['mixamorigHead'].getWorldScale(new THREE.Vector3());
        neck.scale.set(1 / nws.x, 1 / nws.y, 1 / nws.z);
        // 顶端贴 head 原点(下巴底部)并随头贴片同步上移，向下延伸。
        // 2026-12-16 z 后退 0.025：脖颈圆柱前缘不超出下巴尖，消除「白胡子」穿模。
        neck.position.set(0, (-neckH / 2 + 0.058) / nws.y, -0.025 / nws.z);
        this._bones['mixamorigHead'].add(neck);
        this._neckMesh = neck;
      } catch (e) { console.warn('[GLBAvatar] 3D脖子创建失败:', e.message); }
    }
    this._refreshHeadSpriteTex();
  },

  /**
   * 🔧 生成专业脖颈几何体（2026-12-16 主美重做版，v2 下巴圆顶）。
   * 相比早期 CylinderGeometry 圆柱，增加五点解剖特征：
   *   ① 椭圆截面（前后扁、左右宽 flat=0.78）；
   *   ② 上细下粗锥度（topR→botR），脖根自然展开到肩；
   *   ③ 侧面胸锁乳突肌轻微起伏（muscle bulge）；
   *   ④ 底端斜切入领口（front bevel，前缘下探藏进胸甲领口，修掉平切白甲问题）；
   *   ⑤ 顶端圆顶收口（dome cap，v2）：顶端半径快速收拢 + 顶面向上隆起，
   *      让下巴圆润坐在球冠上，消除「平盘托下巴」硬接缝。
   * 高度按 P2 比例：约头高的 28%，短粗美型，匹配 Q 版大头立绘。
   * 几何体尺寸即世界单位，由调用方除以骨骼世界缩放换算到局部。
   * @param {number} H 世界高度（默认 P2 的 0.072）
   */
  _makeNeckGeometry(H = 0.095) {
    // 2026-12-16 主美修正：收窄至下巴宽 60%，圆柱体体积感，底端收拢插入领口
    //   下巴宽 ≈ 0.25 世界单位 → 脖颈直径 ≈ 0.15（topR≈0.075）
    //   中段微鼓（胸锁乳突肌）+ 底端收拢（领口收束）
    const topR = 0.072, midR = 0.082, botR = 0.073;
    const flat = 0.78;                     // z/x 比：前后扁，圆柱体自然比例
    const tilt = 0.018;                    // 底端前缘下探量
    const subs = 0.06;                     // 侧面肌肉起伏幅度
    const radialSeg = 32, heightSeg = 22;
    const verts = [], cols = [], idx = [];
    // 五段顶点色：下颌投影(暗) → 正常肤(中) → 受光(亮) → 过渡(中) → 领口AO(暗)
    const cShadow = new THREE.Color(0x7a5540);   // 下颌投影 / 领口深阴影
    const cSkin   = new THREE.Color(0xe8b896);   // 正常肤色
    const cLit    = new THREE.Color(0xf5d0b0);   // 受光亮部

    for (let j = 0; j <= heightSeg; j++) {
      const v = j / heightSeg;             // 0 顶 → 1 底
      // 半径剖面：中段微鼓（体积感），底端收拢（插进领口）
      let r;
      if (v < 0.35) r = topR + (midR - topR) * Math.sin((v / 0.35) * Math.PI * 0.5);
      else r = midR + (botR - midR) * Math.pow((v - 0.35) / 0.65, 1.6);
      // 顶端圆顶收口：半径略收拢 + 顶面隆起（下巴坐上去圆润）
      let domeY = 0;
      if (v < 0.14) {
        const w = (0.14 - v) / 0.14;
        r *= 1 - 0.22 * w * w;             // 适度收拢保持圆润
        domeY = 0.012 * w * w;
      }

      for (let i = 0; i <= radialSeg; i++) {
        const th = (i / radialSeg) * Math.PI * 2;
        const cs = Math.cos(th), sn = Math.sin(th);
        const muscle = 1 + subs * Math.cos(2 * th) * Math.sin(Math.PI * v);
        const x = r * cs * muscle;
        const z = r * flat * sn * muscle;
        let y = (0.5 - v) * H + domeY;
        // 底端前缘(z<0 朝相机侧)下探，斜切入胸甲领口
        if (v > 0.7) {
          const t = (v - 0.7) / 0.3;
          y -= t * t * tilt * Math.max(0, -sn);
        }
        verts.push(x, y, z);
        // —— 顶点色五段渐变 ——
        let c;
        if (v < 0.18) {
          // 下颌投影：顶部深褐阴影快速过渡到正常肤色
          const t = v / 0.18;
          c = cShadow.clone().lerp(cSkin, t * t);
        } else if (v < 0.42) {
          // 过渡到受光亮部
          const t = (v - 0.18) / 0.24;
          c = cSkin.clone().lerp(cLit, t);
        } else if (v < 0.72) {
          // 受光区渐回正常
          const t = (v - 0.42) / 0.30;
          c = cLit.clone().lerp(cSkin, t);
        } else {
          // 领口内侧 AO：底部加深暗部，制造「插进领口」的缝隙阴影
          const t = (v - 0.72) / 0.28;
          c = cSkin.clone().lerp(cShadow, t * t);
        }
        // 侧面稍暗塑造圆柱体体积；喉结正面微亮
        const sideShade = 1 - 0.14 * Math.abs(cs);
        const throatHi   = 1 + 0.05 * Math.max(0, sn) * Math.max(0, 1 - v / 0.5);
        c.multiplyScalar(sideShade * throatHi);
        cols.push(c.r, c.g, c.b);
      }
    }
    const row = radialSeg + 1;
    for (let j = 0; j < heightSeg; j++) {
      for (let i = 0; i < radialSeg; i++) {
        const a = j * row + i, b = a + 1, c = a + row, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  },

  /** ══════════════════════════════════════════════════════════════
   *  3D 头型几何体（2026-12-16 路线A：程序化几何 + 立绘贴图）
   *  Q 版球体变形：宽额、窄下巴、微扁脸；自定义 UV 正面→脸、背面→发。
   * ══════════════════════════════════════════════════════════════ */
  _make3DHeadGeometry() {
    const r = 0.145;
    const geo = new THREE.SphereGeometry(r, 40, 28);
    const pos = geo.attributes.position;
    const uv = geo.attributes.uv;

    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);

      // Q 版头型微调
      x *= 1.10;   // 加宽
      y *= 0.96;   // 略扁
      z *= 0.86;   // 前后压扁（脸微平）

      // 下巴收窄（底部区域）
      if (y < -0.03) {
        const t = Math.min(1, (-y - 0.03) / 0.10);
        x *= 1 - 0.22 * t;
        z *= 1 - 0.15 * t;
      }
      // 额头/头顶饱满（上部区域）
      if (y > 0.05) {
        const t = Math.min(1, (y - 0.05) / 0.09);
        x *= 1 + 0.06 * t;
        z *= 1 + 0.05 * t;
      }
      // 脸面微平（正面 z>0）
      if (z > 0) z *= 0.93;
      // 下巴底部微圆（极底端 x 再收）
      if (y < -0.10) {
        const t = Math.min(1, (-y - 0.10) / 0.045);
        x *= 1 - 0.15 * t;
      }

      pos.setXYZ(i, x, y, z);

      // ── 自定义 UV ──
      // CanvasTexture flipY=true：canvas y=0(顶部) → v=1，y=h(底部) → v=0。
      // 立绘脸 canvas y=faceY(顶部=头发) 对应 v≈0.67，y=faceY+faceH(底部=下巴) 对应 v≈0.33。
      // 球体 ny=1(头顶) 需映射到 v≈0.67+（头发区），ny=-1(下巴) 到 v≈0.33-（下巴区）。
      // → faceV = 0.5 + ny * scale（V 轴与 ny 同向，因为 flipY 已翻转一次）
      const len = Math.sqrt(x * x + y * y + z * z) || 1;
      const nx = x / len, ny = y / len, nz = z / len;
      const faceU = 0.5 + nx * 0.62;
      const faceV = 0.5 + ny * 0.62;
      const hairU = 0.5 + nx * 0.15;
      const hairV = 0.5 + ny * 0.15;
      const blend = Math.max(0, Math.min(1, (-nz + 0.2) / 1.2));
      uv.setXY(i, faceU * blend + hairU * (1 - blend), faceV * blend + hairV * (1 - blend));
    }

    geo.computeVertexNormals();
    return geo;
  },

  /** ══════════════════════════════════════════════════════════════
   *  3D 头部贴图（512×512 合成：发色底 + 立绘脸面 + 围巾清理）
   * ══════════════════════════════════════════════════════════════ */
  _make3DHeadTexture(gender) {
    const img = MF.App && MF.App.game && MF.App.game._avatarImgs && MF.App.game._avatarImgs[gender];
    if (!img || !img.naturalWidth) return null;
    try {
      const S = 512;
      const c = document.createElement('canvas');
      c.width = S; c.height = S;
      const g = c.getContext('2d');

      // ── 发色底 ──
      g.fillStyle = '#2a2d4a';
      g.fillRect(0, 0, S, S);
      // 头顶高光
      const hg = g.createRadialGradient(S * 0.5, S * 0.18, 0, S * 0.5, S * 0.18, S * 0.55);
      hg.addColorStop(0, '#42456a');
      hg.addColorStop(1, '#2a2d4a');
      g.fillStyle = hg;
      g.fillRect(0, 0, S, S);

      // ── 立绘面部 ──
      // 与 _makeHeadTexture 相同的裁剪参数
      const sx = Math.round(img.naturalWidth * 0.23), sy = 0;
      const sw = Math.round(img.naturalWidth * 0.54), sh = Math.round(img.naturalHeight * 0.156);

      // 先在临时 canvas 上处理围巾
      const tmp = document.createElement('canvas');
      tmp.width = sw; tmp.height = sh;
      const tg = tmp.getContext('2d');
      tg.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      // 围巾清理（与 _makeHeadTexture 两段式一致）
      const my0 = Math.round(sh * 0.50), my1 = Math.round(sh * 0.85);
      const midId = tg.getImageData(0, my0, sw, my1 - my0);
      const md = midId.data;
      for (let i = 0; i < md.length; i += 4) {
        const r = md[i], gg = md[i + 1], b = md[i + 2], a = md[i + 3];
        if (a < 40) continue;
        const warmSkin = (r > 150) && (r - b > 55) && (r >= gg - 15);
        const isDark = (r < 80) && (gg < 80) && (b < 100);
        const grayBlue = (!warmSkin && !isDark) && (b >= r - 10) && (b > 70) && (Math.abs(r - gg) < 50);
        if (grayBlue) md[i + 3] = 0;
      }
      tg.putImageData(midId, 0, my0);
      const y0 = Math.round(sh * 0.85);
      const id = tg.getImageData(0, y0, sw, sh - y0);
      const d = id.data;
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i], gg = d[i + 1], b = d[i + 2];
        const warmSkin = (r > 150) && (r - b > 55) && (r >= gg - 15);
        if (!warmSkin) d[i + 3] = 0;
      }
      tg.putImageData(id, 0, y0);

      // 将脸画到主 canvas 的正面位置
      const faceW = S * 0.58;
      const faceH = faceW * (sh / sw);
      const faceX = (S - faceW) / 2;
      const faceY = (S - faceH) / 2;

      // ── 像素级后处理（2026-12-16）：去白边 + 去死高光 + 羽化 ──
      const fImg = tg.getImageData(0, 0, sw, sh);
      const fd = fImg.data;
      for (let i = 0; i < fd.length; i += 4) {
        const r = fd[i], gg = fd[i + 1], b = fd[i + 2], a = fd[i + 3];
        if (a < 10) continue;
        // ① 去白色描边：近白像素(r,g,b 均>200 且彼此接近) → alpha=0
        if (r > 200 && gg > 200 && b > 200 && Math.abs(r - gg) < 25 && Math.abs(gg - b) < 25) {
          fd[i + 3] = 0;
        }
        // ② 去死板高光：高亮纯白斑点（r,g,b 均>235）→ 压暗到肤色邻近值
        else if (r > 235 && gg > 235 && b > 235) {
          fd[i] = Math.min(r, 215); fd[i + 1] = Math.min(gg, 195); fd[i + 2] = Math.min(b, 175);
        }
      }
      tg.putImageData(fImg, 0, 0);

      // ③ 边缘羽化：脸图四周 12px 渐变透明，过渡到发色底
      const feather = 12;
      const edgeData = tg.getImageData(0, 0, sw, sh);
      const ed = edgeData.data;
      for (let y = 0; y < sh; y++) {
        for (let x = 0; x < sw; x++) {
          const i = (y * sw + x) * 4;
          if (ed[i + 3] < 10) continue;
          const distEdge = Math.min(x, y, sw - 1 - x, sh - 1 - y);
          if (distEdge < feather) {
            const f = distEdge / feather;   // 0 边缘 → 1 内部
            ed[i + 3] = Math.round(ed[i + 3] * f);
          }
        }
      }
      tg.putImageData(edgeData, 0, 0);

      g.drawImage(tmp, 0, 0, sw, sh, faceX, faceY, faceW, faceH);

      // ── 擦除立绘耳朵（2026-12-16）：两侧耳区用发色覆盖，由 3D 耳朵替代 ──
      const earW = faceW * 0.13, earH = faceH * 0.55;
      const earY = faceY + faceH * 0.22;
      g.fillStyle = '#2a2d4a';
      g.fillRect(faceX - 4, earY, earW + 8, earH);                    // 左耳区
      g.fillRect(faceX + faceW - earW - 4, earY, earW + 8, earH);     // 右耳区

      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.premultiplyAlpha = false;
      return tex;
    } catch (e) { console.warn('[GLBAvatar] 3D头贴图生成失败:', e.message); return null; }
  },

  /** ══════════════════════════════════════════════════════════════
   *  独立发帽网格（2026-12-16）：不再把头发画在球体贴图上。
   *  半球壳 + 渐变色，覆盖头顶/后脑/鬓角，产生真实体积感。
   * ══════════════════════════════════════════════════════════════ */
  _makeHairCapMesh() {
    // 头球半径 0.145 × 最宽 1.10 ≈ 0.16；发帽 0.156 紧贴头皮消除「头盔」感
    const r = 0.156;
    // 只取上半球 + 后脑延伸（theta: 0~0.72π ≈ 覆盖头顶到后脑中部）
    const geo = new THREE.SphereGeometry(r, 36, 20, 0, Math.PI * 2, 0, Math.PI * 0.52);
    // 顶点色渐变：顶部稍亮（高光），侧面/底部深色
    const pos = geo.attributes.position;
    const cols = new Float32Array(pos.count * 3);
    const cTop = new THREE.Color(0x4a4d72);   // 顶部微亮（发丝高光）
    const cMid = new THREE.Color(0x2a2d4a);   // 主色
    const cBot = new THREE.Color(0x1a1d32);   // 底部深色（鬓角/后颈）
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const t = Math.max(0, Math.min(1, y / r));   // 0 底部 → 1 顶部
      const c = t > 0.5
        ? cMid.clone().lerp(cTop, (t - 0.5) * 2)
        : cBot.clone().lerp(cMid, t * 2);
      cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    geo.computeVertexNormals();

    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true, side: THREE.DoubleSide,
      depthTest: false, depthWrite: false   // 与头同层置顶
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'AvatarHairMesh';
    mesh.renderOrder = 998;   // 在头(999)之下、脖颈(1)之上
    return mesh;
  },

  /** 3D 耳朵（2026-12-16）：椭球体置于头部侧面正中偏后，替代立绘贴纸耳朵 */
  _makeEarMesh(side) {
    const geo = new THREE.SphereGeometry(0.032, 10, 8);
    geo.scale(0.45, 1.15, 0.65);   // 扁平椭圆耳形
    const mat = new THREE.MeshBasicMaterial({
      color: 0xdfb494, side: THREE.FrontSide,
      depthTest: false, depthWrite: false
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'AvatarEar' + (side > 0 ? 'R' : 'L');
    mesh.renderOrder = 997;
    return mesh;
  },

  /** 按当前性别更新头部贴片贴图 */
  _refreshHeadSpriteTex() {
    if (this._headSwapMounted) return;   // 新头已挂接：保持程序化头隐藏，防性别切换时被重新显示
    if (!this._headSprite) return;
    const tex = this._gender === 'female' ? this._headTexFemale : this._headTexMale;
    if (tex && this._headSprite.material.map !== tex) {
      this._headSprite.material.map = tex;
      this._headSprite.material.needsUpdate = true;
    }
    this._headSprite.visible = !!tex;
    if (this._visorMesh) this._visorMesh.visible = !tex;   // 无贴图时回退显示原面罩
  },

  /** 记录 bind pose：每根骨骼的世界四元数 + 指向子骨骼的世界方向 */
  _recordRest() {
    this._rest = {}; this._boneOrder = [];
    const tmpP = new THREE.Vector3(), tmpC = new THREE.Vector3();
    const visit = (bone) => {
      this._boneOrder.push(bone.name);
      const q = bone.getWorldQuaternion(new THREE.Quaternion()).clone();
      bone.getWorldPosition(tmpP);
      const child = bone.children.find(c => c.isBone);
      let dir = new THREE.Vector3(0,1,0), len = 0;
      if (child) {
        child.getWorldPosition(tmpC);
        const v = tmpC.clone().sub(tmpP);
        len = v.length();
        if (len > 1e-8) dir = v.divideScalar(len);
      }
      // quat/dir/len 是世界空间 bind pose；localQuat 用于 reset 恢复局部旋转。
      this._rest[bone.name] = { quat: q, dir, len, localQuat: bone.quaternion.clone() };
      bone.children.forEach(c => { if (c.isBone) visit(c); });
    };
    const root = this._bones['mixamorigHips'];
    if (root) visit(root);
  },

  setGender(g) {
    this._gender = g === 'female' ? 'female' : 'male';
    // ★ 性别切换时同步替换 3D 头部模型（updateCharacterHead 内部清旧头+按性别配置挂载）
    if (this._ready) this.updateCharacterHead(this._gender);
    if (this._ready) {
      this._refreshGenderLook();
      // 缩放变化会改变肩关节世界坐标，重算固定对齐偏移。
      this._rootRef = null; this._rootSmooth = null; this._lastHipRaw = null; this._rootCalm = 0;
      this._legRest = null;
      this._boneSmoothQ = {};
      this._lmSmooth = null; this._boneDir = {};
      this._armOffset = this._calcBindOffset();
    }
  },

  setVisible(v) {
    this._visible = !!v;
    if (this._canvas) this._canvas.style.display = this._visible ? 'block' : 'none';
  },

  /**
   * ★ 游戏层垂直偏移（2026-12-21）
   * 跳跃 / 下蹲时把整个角色上下平移：
   *   - 跳跃：角色整体上抛再落下（玩家要求「跳要有上下变化」）
   *   - 下蹲：角色整体下沉，脚部保持原位（玩家要求「脚不动，身体下蹲」）
   *
   * ★ 实现要点：偏移量必须在 updateFromPose 的根节点跟随【之后】叠加。
   *   updateFromPose 每帧都会 `model.position.copy(this._rootSmooth)`，
   *   若在它之前改 model.position 会被直接覆盖 → 表现为「改了没反应」。
   *   所以这里只存偏移，由 updateFromPose 在最后统一应用。
   *
   * @param {number} dy 世界坐标 Y 偏移（正 = 向上）
   */
  setVerticalOffset(dy) {
    this._verticalOffset = dy || 0;
  },

  getVerticalOffset() {
    return this._verticalOffset || 0;
  },

  resize(w, h) {
    if (!this._renderer || !w || !h) return;
    this._renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));   // ★ 步骤C：抗锯齿增强，高 DPI 取到 2，边缘更细腻
    this._renderer.setSize(w, h, false);
    this._camera.aspect = w / h;

    // 竖屏舞台下 T-pose 的臂展比身高更容易被裁，按「高度 + 宽度」双约束取景。
    if (this._modelBox && this._modelCenter) {
      const size = this._modelBox.getSize(new THREE.Vector3());
      const tan = Math.tan(THREE.MathUtils.degToRad(this._camera.fov) / 2);
      const fitH = size.y / (2 * tan);
      const fitW = size.x / (2 * tan * this._camera.aspect);
      const dist = Math.max(fitH, fitW) * 1.18;
      const c = this._modelCenter;
      this._camera.position.set(c.x, c.y, c.z + dist);
      this._camera.lookAt(c.x, c.y, c.z);
    }
    this._camera.updateProjectionMatrix();
  },

  /** 回到标准站立姿态（骨骼 bind + 原点位 + Idle 待机动画，供离开活动区域等场景调用） */
  standBy() { return this.reset(); },

  reset() {
    if (!this._ready) return;
    Object.keys(this._bones).forEach(n => {
      const r = this._rest[n];
      // 恢复的是局部 bind 旋转，不能把世界四元数直接塞给 bone.quaternion。
      if (r && r.localQuat) this._bones[n].quaternion.copy(r.localQuat);
    });
    // 根节点与对齐基准一并复位，下一次 updateFromPose 重新标定。
    this._rootRef = null; this._rootSmooth = null; this._lastHipRaw = null; this._rootCalm = 0;
    this._legRest = null;
    this._boneSmoothQ = {};   // 骨骼平滑缓存一并清空，重置后首帧直接落位
    this._lmSmooth = null; this._boneDir = {};  // 输入平滑 + 方向死区状态一并清空
    this._motionGate = 0; this._motionHot = 0;  // 运动门控状态一并清空
    this._lastMotionLm = null; this._lastMotionRaw = null; this._lastPoseMs = 0;
    if (this._baseModelPos) this._model.position.copy(this._baseModelPos);
    // ★ 头盔裁剪的 uRootY 补偿也要清零，否则下蹲后出框会残留旧根 y 偏移
    if (this._maskCutUniforms && this._maskCutUniforms.rootY) {
      this._maskCutUniforms.rootY.value = 0;
    }
    this._model.updateMatrixWorld(true);
    this._armOffset = this._calcBindOffset();
    // 重置后无 pose 输入，恢复待机动画（骨骼已回 bind pose，mixer 从这里重新混合）
    if (this._mixer) {
      this._poseActive = false; this._lastPoseAt = 0;
      if (this._idleAction) {
        this._idleAction.stop();
        this._idleAction.reset();
        this._idleAction.play();
        this._mixer.update(0);   // 立即落位到站立首帧，不留一帧 T-pose/旧动作
      }
    }
  },

  /** MediaPipe 归一化关键点 → 模型空间 3D 点 */
  _toPoints(lm) {
    const P = {};
    for (let i = 0; i < lm.length; i++) {
      const q = lm[i];
      if (!q) continue;
      const x = (MAP.MIRROR_X ? (q.x - 0.5) * -1 : (q.x - 0.5)) * MAP.SCALE;
      const y = (MAP.ANCHOR_Y - q.y) * MAP.SCALE;
      const z = -(q.z || 0) * MAP.SCALE * MAP.DEPTH;
      P[i] = new THREE.Vector3(x, y, z);
    }
    return P;
  },

  _point(P, idx) {
    if (Array.isArray(idx)) {
      let v = null, n = 0;
      idx.forEach(i => { if (P[i]) { v = v ? v.add(P[i]) : P[i].clone(); n++; } });
      return n ? v.divideScalar(n) : null;
    }
    return P[idx] || null;
  },

  /**
   * 用 bind pose + 标准站立 landmark 计算固定对齐偏移。
   * 不用首帧标定：首帧用户姿态任意，会把偏移算歪、把肩顶高。
   * 标准肩点：镜像后 x≈0.43/0.57、y≈0.35 → 映射为 (-0.21,1.80,0)/(0.21,1.80,0)。
   */
  _calcBindOffset() {
    const ls = this._bones['mixamorigLeftArm'];
    const rs = this._bones['mixamorigRightArm'];
    if (!ls || !rs || !this._model) return new THREE.Vector3();
    this._model.updateMatrixWorld(true);
    const lsW = ls.getWorldPosition(new THREE.Vector3());
    const rsW = rs.getWorldPosition(new THREE.Vector3());
    const canonLS = new THREE.Vector3(-0.21, 1.80, 0);
    const canonRS = new THREE.Vector3( 0.21, 1.80, 0);
    return lsW.clone().sub(canonLS).add(rsW.clone().sub(canonRS)).multiplyScalar(0.5);
  },

  /** 站立稳定帧缓存双脚踝世界位置、腿长与脚掌朝向（下蹲 IK 的地面锚） */
  _cacheLegRest() {
    const b = this._bones;
    if (!b) return;
    this._model.updateMatrixWorld(true);
    const wp = (n) => b[n] ? b[n].getWorldPosition(new THREE.Vector3()) : null;
    const rest = {};
    for (const s of ['Left', 'Right']) {
      const H = wp('mixamorig' + s + 'UpLeg');
      const K = wp('mixamorig' + s + 'Leg');
      const A = wp('mixamorig' + s + 'Foot');
      const fb = b['mixamorig' + s + 'Foot'];
      if (!H || !K || !A || !fb) return;
      rest[s] = {
        ankle: A.clone(),
        L1: H.distanceTo(K),
        L2: K.distanceTo(A),
        footQuat: fb.getWorldQuaternion(new THREE.Quaternion()),
      };
    }
    this._legRest = rest;
  },

  /**
   * 下蹲两骨 IK：脚踝钉在站立基准，膝朝模型前方(+Z，朝向相机)弯曲。
   * 纯方向驱动会把「真人折叠变短的大腿」拉长到模型原长，导致膝横向外展跨中线、
   * 踝下沉穿地；本方法在髋明显下降时接管腿部方向，实现「双脚不动、上身下移」。
   */
  _legIKDir(side) {
    const rest = this._legRest && this._legRest[side];
    const H = this._bones['mixamorig' + side + 'UpLeg'];
    if (!rest || !H) return null;
    const hw = H.getWorldPosition(new THREE.Vector3());
    // 脚底锚定：只随根水平平移，不随根 y 升降（脚钉地）
    const A = rest.ankle.clone();
    if (this._rootRef && this._rootRef.modelPos) {
      A.x += this._model.position.x - this._rootRef.modelPos.x;
    }
    const L1 = rest.L1, L2 = rest.L2;
    const v = A.clone().sub(hw);
    const dRaw = v.length();
    if (dRaw < 1e-4) return null;
    const d = THREE.MathUtils.clamp(dRaw, Math.abs(L1 - L2) + 0.02, L1 + L2 - 0.02);
    const u = v.divideScalar(dRaw);
    // 弯曲平面：以侧向(±X)为主、前方(+Z)为辅 —— 真人下蹲是膝向两侧外展的马步，
    // 若几乎纯朝 +Z，正面透视会把屈膝压扁、看起来仍像站立。略带前向避免膝盖反折。
    const sideSign = side === 'Left' ? 1 : -1;
    const poleRaw = new THREE.Vector3(sideSign * 0.55, 0, 0.85);
    const pole = poleRaw.clone().addScaledVector(u, -poleRaw.dot(u));
    if (pole.lengthSq() < 1e-4) pole.set(0, 1, 0).addScaledVector(u, -u.y);
    pole.normalize();
    const a = (L1 * L1 - L2 * L2 + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, L1 * L1 - a * a));
    const K = hw.clone().addScaledVector(u, a).addScaledVector(pole, h);
    return {
      thigh: K.clone().sub(hw).normalize(),
      shin: A.clone().sub(K).normalize(),
    };
  },

  /** 骨架重定向：先对齐坐标系与根节点，再逐骨骼把 bind 方向旋到目标方向 */
  updateFromPose(lm) {
    if (!this._ready || !lm || lm.length < 29) return;
    // ★ 2026-12-24 坏帧拦截 + 历史污染自愈：
    //   NaN 坐标一旦进入 _lmSmooth / _rootSmooth / model.position，会让整个 3D 角色
    //   从画面消失（WebGL 仍在渲染，但矩阵全为 NaN）。此处直接丢弃坏帧；
    //   若历史状态已被污染（例如 reload 前遗留），自动 reset 复位后重新标定。
    for (let i = 0; i < lm.length; i++) {
      const q = lm[i];
      if (q && (!Number.isFinite(q.x) || !Number.isFinite(q.y) ||
                (q.z !== undefined && !Number.isFinite(q.z)))) return;
    }
    const mp = this._model && this._model.position;
    const rs = this._rootSmooth;
    if ((rs && (!Number.isFinite(rs.x) || !Number.isFinite(rs.y) || !Number.isFinite(rs.z))) ||
        (mp && (!Number.isFinite(mp.x) || !Number.isFinite(mp.y) || !Number.isFinite(mp.z)))) {
      this.reset();
    }
    // 体感接管：标记 pose 活跃并暂停待机 mixer（避免同帧抢写骨骼）；
    // pose 停止超过 idleDelay 后由渲染循环恢复 mixer（见 _startLoop tick）。
    if (this._mixer) {
      if (!this._poseActive && this._idleAction) { this._idleAction.stop(); }
      this._poseActive = true;
      this._lastPoseAt = performance.now();
    }
    // ⓪.0 运动门控：连续 2 帧肢体运动超阈才放行快跟；静止/孤立噪声跳变继续用原强滤。
    //    同一推理帧被多次 rAF 喂入（lm 引用不变）时保持门控，不误升也不误降。
    const poseNow = performance.now();
    const poseDt = this._lastPoseMs
      ? THREE.MathUtils.clamp((poseNow - this._lastPoseMs) / 1000, 0.01, 0.25)
      : 1 / 14;
    this._lastPoseMs = poseNow;
    if (this.MOTION_GATE) {
      if (lm !== this._lastMotionLm) {
        this._lastMotionLm = lm;
        const prev = this._lastMotionRaw;
        const keys = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
        let motion = 0;
        if (prev) {
          let sum = 0;
          for (const k of keys) {
            const q = lm[k], p0 = prev[k];
            if (q && p0) sum += Math.hypot(q.x - p0.x, q.y - p0.y);
          }
          motion = sum / keys.length;
        }
        this._lastMotionRaw = lm.map(q => q ? { x: q.x, y: q.y } : null);
        const rawGate = THREE.MathUtils.clamp(
          (motion - this.MOTION_LO) / (this.MOTION_HI - this.MOTION_LO), 0, 1);
        this._motionHot = rawGate > 0.2 ? this._motionHot + 1 : 0;
        const targetGate = this._motionHot >= this.MOTION_CONFIRM ? rawGate : 0;
        const ga = targetGate > this._motionGate ? this.MOTION_GATE_UP : this.MOTION_GATE_DOWN;
        this._motionGate += (targetGate - this._motionGate) * ga;
      }
    } else {
      this._motionGate = 0;
    }

    // ⓪ 输入级平滑：3D 用原始帧，静止时 MediaPipe 每帧仍有微抖。
    //    先对 landmark 做 EMA，从源头滤噪；根节点跳变检测仍用原始 lm（见下）。
    if (!this._lmSmooth || this._lmSmooth.length !== lm.length) {
      this._lmSmooth = lm.map(p => p ? { x: p.x, y: p.y, z: p.z, visibility: p.visibility } : null);
    } else {
      for (let i = 0; i < lm.length; i++) {
        const q = lm[i], s = this._lmSmooth[i];
        if (!q) continue;
        if (!s) { this._lmSmooth[i] = { x: q.x, y: q.y, z: q.z, visibility: q.visibility }; continue; }
        const a = (i >= 11 && i <= 16)
          ? this._dtAlpha(poseDt, this.ARM_LM_TAU, this.ARM_LM_SMOOTH)
          : this._dtAlpha(poseDt, this.LM_TAU, this.LM_SMOOTH);
        s.x += (q.x - s.x) * a;
        s.y += (q.y - s.y) * a;
        s.z += (q.z - s.z) * a;
        s.visibility = q.visibility;
      }
    }
    let P = this._toPoints(this._lmSmooth);

    // ① 固定 bind 对齐偏移：把 landmark 坐标系平移到模型骨架，避免肩/臂整体挂低。
    //    偏移由 bind pose + 标准站立姿态算出，不用首帧标定（首帧姿态任意会算歪）。
    if (this._armOffset) {
      const aligned = {};
      Object.keys(P).forEach(i => { aligned[i] = P[i].clone().add(this._armOffset); });
      P = aligned;
    }

    // ② 根节点跟随：髋中点相对基准的小幅位移驱动 model.position。
    //    原地触碰玩法下角色应基本居中，只跟真人重心做小范围平移；
    //    用「跳变冻结 + 稳定帧标定 + 死区 + 小增益 + 强平滑 + 限幅」消除飘忽。
    const hip = this._point(P, [L.LH, L.RH]);
    let rootFrozen = false;   // 跳变帧：跳过根移动与旋转，保持上一帧姿态
    if (hip) {
      // 归一化 hip 帧间位移识别检测跳变（多人换人/框抖动），真人不可能一帧跨半个画面。
      const rawHip = (lm[23] && lm[24])
        ? new THREE.Vector2((lm[23].x + lm[24].x) / 2, (lm[23].y + lm[24].y) / 2)
        : null;
      const jumped = rawHip && this._lastHipRaw
        && rawHip.distanceTo(this._lastHipRaw) > this.ROOT_JUMP_FREEZE;
      if (rawHip) {
        if (!this._lastHipRaw) this._lastHipRaw = rawHip.clone();
        else this._lastHipRaw.copy(rawHip);
      }
      if (jumped) rootFrozen = true;

      // 稳定帧标定：连续 N 帧 hip 无跳变才锁定基准，避开首帧未收敛/换人瞬移。
      if (!this._rootRef && !jumped) {
        this._rootCalm = (this._rootCalm || 0) + 1;
        if (this._rootCalm >= this.ROOT_CALM_STREAK) {
          this._rootRef = {
            hip: hip.clone(),
            modelPos: (this._baseModelPos || this._model.position).clone(),
          };
          this._rootSmooth = this._rootRef.modelPos.clone();
          this._cacheLegRest();
        }
      } else if (!this._rootRef && jumped) {
        this._rootCalm = 0;
      }

      if (this._rootRef && !jumped) {
        // 髋相对基准的位移（模型空间）；x/y 用各自死区+增益+限幅。
        //   x：小死区 + 小增益（ROOT_GAIN=0.10），只跟重心小幅左右平移。
        //   y：大死区（ROOT_Y_DEADZONE=0.08）过滤站立微抖防漂浮；
        //      超过死区的大幅位移（真人下蹲/跳跃）才按 ROOT_Y_GAIN 驱动根节点升降，
        //      让髋/上身真实下沉或上抬（这正是骨骼方向驱动丢失的绝对高度信息）。
        const d = hip.clone().sub(this._rootRef.hip);
        const dzX = this.ROOT_DEADZONE + (this.ROOT_DEADZONE_FAST - this.ROOT_DEADZONE) * this._motionGate;
        const dzY = this.ROOT_Y_DEADZONE + (this.ROOT_Y_DEADZONE_FAST - this.ROOT_Y_DEADZONE) * this._motionGate;
        if (Math.abs(d.x) < dzX) d.x = 0;
        if (Math.abs(d.y) < dzY) d.y = 0;
        d.x = THREE.MathUtils.clamp(d.x * MAP.SCALE * this.ROOT_GAIN, -this.ROOT_MAX, this.ROOT_MAX);
        // ★ 2026-12-22：hip 已由 _toPoints 乘过 MAP.SCALE（模型空间），这里不能再乘一次。
        //   旧代码 d.y*MAP.SCALE*GAIN 使有效增益 ×3（0.85→2.55），下蹲打满 ROOT_Y_MAX 限幅、
        //   脚底几乎蹲穿地。去掉后有效增益=ROOT_Y_GAIN，下移约 0.34m（身高 17%）。
        d.y = THREE.MathUtils.clamp(d.y * this.ROOT_Y_GAIN, -this.ROOT_Y_MAX, this.ROOT_Y_MAX);
        const target = this._rootRef.modelPos.clone().add(d);
        this._rootSmooth.lerp(target, this._dtAlpha(poseDt, this.ROOT_TAU, this.ROOT_SMOOTH));
        this._model.position.copy(this._rootSmooth);
        // ★ 同步裁剪 shader 的根 y 补偿：让机甲头裁剪坐标不受下蹲/跳跃升降影响。
        if (this._maskCutUniforms && this._maskCutUniforms.rootY) {
          this._maskCutUniforms.rootY.value = this._model.position.y;
        }
      }
      this._model.updateMatrixWorld(true);
      if (rootFrozen) return;   // 跳变帧不更新骨骼旋转
    }

    // ②.4 游戏层垂直偏移（跳跃 / 下蹲）。
    //     ★ 必须在此处、根节点跟随【之后】叠加：
    //       ② 里每帧会 `model.position.copy(this._rootSmooth)`，
    //       在它之前改 position 会被覆盖 → 表现为「设了偏移但角色不动」。
    //     ★ 偏移量独立于 rootSmooth，不污染根跟随基准：
    //       松手/落地时只清零偏移，根跟随的平滑与限幅不受干扰。
    if (this._verticalOffset) {
      this._model.position.y += this._verticalOffset;
    }

    // ②.5 头颈解耦（2026-12-20）：头颈已从 BONE_MAP 移除，不再跟随鼻尖深度。
    //     ★ 关键：不能只复位局部 localQuat —— 父骨骼 spine2 仍被真人骨架驱动而前倾，
    //       局部复位后头骨世界朝向 = 父前倾 ⊗ bind局部，仍会跟着低头约14°（实测）。
    //       改为锁定【世界朝向】= bind 世界四元数：local = parentWorld⁻¹ ⊗ bindWorld。
    //       这样无论躯干怎么随真人动，头骨世界方向恒定，脸保持平视（俯仰仅由头模型 rotationOffset.x 决定）。
    //       处理顺序 neck → head：先锁 neck 世界，head 的父(neck)才是正确基准。
    for (const hn of ['mixamorigNeck', 'mixamorigHead']) {
      const hb = this._bones[hn], hr = this._rest[hn];
      if (hb && hr && hr.quat) {
        const parentQ = hb.parent
          ? hb.parent.getWorldQuaternion(new THREE.Quaternion())
          : new THREE.Quaternion();
        hb.quaternion.copy(parentQ.invert().multiply(hr.quat));
        hb.updateMatrixWorld(true);
      }
    }

    // ③ 旋转重定向：bind 方向旋到目标方向。
    //    上肢保留方向驱动（IK 会把上臂转角过大、肩甲被顶高）；
    //    下肢下蹲时叠加脚底锚定两骨 IK，修复膝跨中线/脚穿地（见 _legIKDir）。
    //    仅当真人髋明显下降时启用，走/跑/跳跃 w=0，保持原方向驱动零回归。
    let legIK = 0;
    if (this._legRest && this._rootRef && hip) {
      const down = this._rootRef.hip.y - hip.y;
      const w = THREE.MathUtils.clamp((down - 0.06) / 0.14, 0, 1);
      this._legIKWeight = (this._legIKWeight || 0) + (w - (this._legIKWeight || 0)) * 0.45;
      legIK = this._legIKWeight;
    } else {
      this._legIKWeight = 0;
    }
    const LEG_IK_BONES = {
      mixamorigLeftUpLeg: ['Left', 'thigh'], mixamorigLeftLeg: ['Left', 'shin'],
      mixamorigRightUpLeg: ['Right', 'thigh'], mixamorigRightLeg: ['Right', 'shin'],
    };
    this._boneOrder.forEach(name => {
      const map = BONE_MAP[name];
      const bone = this._bones[name];
      const rest = this._rest[name];
      if (!map || !bone || !rest) return;
      const s = this._point(P, map[0]);
      const e = this._point(P, map[1]);
      if (!s || !e) return;
      const dir = e.clone().sub(s);
      if (dir.lengthSq() < 1e-8) return;
      dir.normalize();
      const ikSpec = legIK > 0.01 ? LEG_IK_BONES[name] : null;
      if (ikSpec) {
        const ik = this._legIKDir(ikSpec[0]);
        if (ik) dir.lerp(ik[ikSpec[1]], legIK).normalize();
      }
      // 🔧 方向死区：与上一帧方向夹角小于阈值时视为静止噪声，沿用上一帧方向，
      //    彻底消除「真人不动、骨骼仍随 landmark 微抖乱转」。真人大动作不会被锁住。
      const isArm = name.indexOf('Arm') >= 0;
      const dzStill = isArm ? this.ARM_DIR_DEADZONE_DEG : this.DIR_DEADZONE_DEG;
      const dzFast = isArm ? this.ARM_DIR_DEADZONE_FAST : this.DIR_DEADZONE_FAST;
      const deadzone = dzStill + (dzFast - dzStill) * this._motionGate;
      const smooth = this._dtAlpha(poseDt,
        isArm ? this.ARM_BONE_TAU : this.BONE_TAU,
        isArm ? this.ARM_BONE_SMOOTH : this.BONE_SMOOTH);
      const prevDir = this._boneDir[name];
      if (prevDir) {
        const cosA = THREE.MathUtils.clamp(dir.dot(prevDir), -1, 1);
        const angDeg = Math.acos(cosA) * 180 / Math.PI;
        if (angDeg < deadzone) {
          dir.copy(prevDir);
        } else {
          this._boneDir[name] = dir.clone();
        }
      } else {
        this._boneDir[name] = dir.clone();
      }
      // 世界目标四元数 = (bind方向→目标方向) 的旋转  compose bind世界四元数
      const delta = new THREE.Quaternion().setFromUnitVectors(rest.dir, dir);
      const targetQ = delta.multiply(rest.quat);
      // 转局部 = 父当前世界四元数的逆 × 目标世界四元数
      const parentQ = bone.parent
        ? bone.parent.getWorldQuaternion(new THREE.Quaternion())
        : new THREE.Quaternion();
      const localTarget = parentQ.invert().multiply(targetQ);
      // 骨骼旋转 slerp 平滑：首帧直接落位，之后向目标插值滤掉原始关键点抖动。
      const prev = this._boneSmoothQ[name];
      if (prev) {
        bone.quaternion.copy(prev).slerp(localTarget, smooth);
      } else {
        bone.quaternion.copy(localTarget);
      }
      this._boneSmoothQ[name] = bone.quaternion.clone();
      bone.updateMatrixWorld(true);
    });

    // ③.6 脚掌贴地：下蹲时锁脚骨世界朝向 = 站立基准，避免脚尖随小腿前倾翘起
    if (legIK > 0.01 && this._legRest) {
      for (const s of ['Left', 'Right']) {
        const fb = this._bones['mixamorig' + s + 'Foot'];
        const fr = this._legRest[s];
        if (!fb || !fr || !fb.parent) continue;
        const parentQ = fb.parent.getWorldQuaternion(new THREE.Quaternion());
        const localRest = parentQ.invert().multiply(fr.footQuat);
        fb.quaternion.slerp(localRest, legIK);
        fb.updateMatrixWorld(true);
      }
    }
  },

  /**
   * ★ 站立基准投影（2026-12-21 新增）
   * 返回模型【根节点/脚底】在屏幕上的归一化坐标。
   *
   * ★ 用途：跳/蹲类奖励点的锚点。
   *   模型的根节点在 normalize 时被对齐到「脚底贴地」(model.position.y -= box2.min.y)，
   *   根节点跟随只跟真人的重心做【小幅平移】(ROOT_GAIN=0.10 / ROOT_MAX=0.12)，
   *   骨骼姿态变化（抬腿/下蹲）不会让根节点乱跑。
   *   所以它是一个稳定的「地面参照」：
   *     - 蹲下时身体相对根下沉 → 髋相对根的间距缩短 → 低点可命中 ✓
   *     - 跳起时身体相对根上升 → 鼻尖相对根的间距拉长 → 高点可命中 ✓
   *   （若锚在躯干中心，两者同步升降 → 相对距离恒定 → 永远碰不到）
   *
   * @returns {{x:number,y:number}|null}
   */
  rootScreen() {
    if (!this._ready || !this._camera || !this._model) return null;
    this._model.updateMatrixWorld(true);
    // 根节点世界坐标 = 模型原点（脚底对齐后 y≈0）
    const world = this._model.getWorldPosition(new THREE.Vector3());
    const p = world.project(this._camera);
    return { x: (p.x + 1) / 2, y: (1 - p.y) / 2 };
  },

  /**
   * ★ 固定站立基准投影（2026-12-21 二修）
   * rootScreen() 随根 y 升降而移动（下蹲/跳跃时下沉/上抬）。若 jump/squat 奖励点
   * 锚在 rootScreen()，则锚点与判定关节（髋/鼻尖）同步升降 → 相对距离恒定 → 死锁。
   * 本方法返回【站立基准】modelPos 的投影（不随蹲/跳移动），作为稳定的地面参照：
   *   - 下蹲：髋相对固定基准下沉 → 低点可命中 ✓
   *   - 跳跃：鼻尖相对固定基准上抬 → 高点可命中 ✓
   * 无基准时退回 rootScreen()。
   */
  rootScreenBase() {
    if (!this._ready || !this._camera || !this._model) return null;
    const base = (this._rootRef && this._rootRef.modelPos) || this._baseModelPos;
    if (!base) return this.rootScreen();
    const p = base.clone().project(this._camera);
    return { x: (p.x + 1) / 2, y: (1 - p.y) / 2 };
  },

  /**
   * 把某个 MediaPipe 关节对应的 3D 角色骨骼位置投影到屏幕归一化坐标 (0~1)。
   * 奖励点用它与角色对齐 —— 角色移动时点位跟着走。
   * @returns {{x:number,y:number}|null}
   */
  landmarkScreen(lmIndex) {
    if (!this._ready || !this._camera || !this._model) return null;
    // 关节 → 骨骼。骨骼原点即关节位置。
    // ★ 2026-12-22 镜像修复：必须与 BONE_MAP 的左右交叉映射一致——
    //   BONE_MAP 用真人左腕(15/LW)驱动模型右臂、真人右腕(16/RW)驱动模型左臂，
    //   所以 landmarkScreen(15) 必须投影到 mixamorigRightHand（模型右腕），
    //   否则 _joint(15) 取到「没动的那只手」，单手举奖励点左右颠倒。
    const BONE_OF = {
      11: 'mixamorigRightArm', 12: 'mixamorigLeftArm',
      15: 'mixamorigRightHand', 16: 'mixamorigLeftHand',
      13: 'mixamorigRightForeArm', 14: 'mixamorigLeftForeArm',
      23: 'mixamorigRightUpLeg', 24: 'mixamorigLeftUpLeg',
      27: 'mixamorigRightFoot', 28: 'mixamorigLeftFoot',
      25: 'mixamorigRightLeg', 26: 'mixamorigLeftLeg',
    };
    let world;
    if (lmIndex === 0) {
      // 鼻尖：头部骨骼原点 + 向上偏移
      const head = this._bones['mixamorigHead'];
      if (!head) return null;
      world = head.getWorldPosition(new THREE.Vector3());
      world.y += 0.18;
    } else if (lmIndex === 'hipMid') {
      const l = this._bones['mixamorigLeftUpLeg'], r = this._bones['mixamorigRightUpLeg'];
      if (!l || !r) return null;
      world = l.getWorldPosition(new THREE.Vector3()).add(r.getWorldPosition(new THREE.Vector3())).multiplyScalar(0.5);
    } else if (lmIndex === 'shoulderMid') {
      const l = this._bones['mixamorigLeftArm'], r = this._bones['mixamorigRightArm'];
      if (!l || !r) return null;
      world = l.getWorldPosition(new THREE.Vector3()).add(r.getWorldPosition(new THREE.Vector3())).multiplyScalar(0.5);
    } else {
      const b = this._bones[BONE_OF[lmIndex]];
      if (!b) return null;
      world = b.getWorldPosition(new THREE.Vector3());
    }
    this._model.updateMatrixWorld(true);
    const p = world.project(this._camera);   // NDC [-1,1]
    return { x: (p.x + 1) / 2, y: (1 - p.y) / 2 };
  },

  /**
   * ★ 纯上举目标落点（2026-12-24）：按模型自身臂长推算「手臂竖直上举时手腕的屏幕位置」。
   * 与 landmarkScreen() 同源投影，但只取骨骼长度与固定上举方向，不受当前手臂姿态影响：
   *   - 点位随相机取景/模型大小自适应，消除固定屏幕常量的跨机型漂移；
   *   - 奖励区正对「纯上举」手腕，玩家抬手即命中，无需上举后再向前划。
   * @param {'L'|'R'} side 屏幕侧：L=屏幕左（真人左臂→模型右臂），R=屏幕右
   * @returns {{x:number,y:number,span:number}|null} span=上举臂展的屏幕归一化投影长度
   */
  raisedHandScreen(side) {
    if (!this._ready || !this._camera || !this._model) return null;
    const isL = side === 'L';
    const arm = this._bones[isL ? 'mixamorigRightArm' : 'mixamorigLeftArm'];
    const fore = this._bones[isL ? 'mixamorigRightForeArm' : 'mixamorigLeftForeArm'];
    const hand = this._bones[isL ? 'mixamorigRightHand' : 'mixamorigLeftHand'];
    if (!arm || !fore || !hand) return null;
    this._model.updateMatrixWorld(true);
    const s = arm.getWorldPosition(new THREE.Vector3());
    const e = fore.getWorldPosition(new THREE.Vector3());
    const w = hand.getWorldPosition(new THREE.Vector3());
    const len = s.distanceTo(e) + e.distanceTo(w);
    if (!(len > 0.01)) return null;
    // 纯上举略向外倾 ~12°，与真机「手臂上举」姿态一致；0.92 补偿肘微屈
    const dir = new THREE.Vector3(isL ? -0.20 : 0.20, 0.98, 0).normalize();
    const tip = s.clone().addScaledVector(dir, len * 0.92);
    const ps = s.clone().project(this._camera);
    const pt = tip.clone().project(this._camera);
    const out = {
      x: (pt.x + 1) / 2,
      y: (1 - pt.y) / 2,
      span: Math.hypot((pt.x - ps.x) / 2, (pt.y - ps.y) / 2),
    };
    return (Number.isFinite(out.x) && Number.isFinite(out.y) && Number.isFinite(out.span) && out.span > 0)
      ? out : null;
  },

  _startLoop() {
    if (this._raf) return;
    let retryTick = 0;
    let lastMixerT = 0;
    const tick = (t) => {
      this._raf = requestAnimationFrame(tick);
      if (!this._visible || !this._renderer) return;
      // 立绘异步加载：face mesh 未建成时每 30 帧重试一次，图片到位后自动挂上
      if (!this._headSprite && (++retryTick % 30 === 0)) this._setupHeadSprite();
      // 待机动画：pose 停止超过 idleDelay 后恢复 mixer，让双臂垂下+呼吸起伏。
      // 只在 pose 不活跃时更新，杜绝与体感驱动同帧抢骨骼。
      if (this._mixer) {
        const now = t || performance.now();
        const dt = lastMixerT ? Math.min((now - lastMixerT) / 1000, 0.1) : 0;
        lastMixerT = now;
        if (this._poseActive && this._lastPoseAt && now - this._lastPoseAt > this._idleDelay) {
          this._poseActive = false;
          if (this._idleAction) this._idleAction.play();
        }
        if (!this._poseActive) this._mixer.update(dt);
      }
      this._renderer.render(this._scene, this._camera);
    };
    this._raf = requestAnimationFrame(tick);
  },
};

MF.GLBAvatar = GLBAvatar;
if (MF.useGLBAvatar === undefined) MF.useGLBAvatar = true;
window.dispatchEvent(new CustomEvent('glbavatar-loaded'));
