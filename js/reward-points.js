/**
 * reward-points.js —— 动作触碰点位奖励玩法（新玩法）
 * -----------------------------------------------------------
 * 独立于旧“轨道前进拾取”逻辑：奖励点锚定在 MediaPipe landmark 上，
 * 玩家做出当前阶段动作并让对应身体部位触碰点位即得分。
 * 只负责：点位定义、命中判定、事件回调、点位绘制；计分由 game.js 接管。
 */
(function (global) {
  'use strict';

  const MF = global.MF = global.MF || {};
  const A = (MF.Actions && MF.Actions.ACTION) || {
    WALK: 'walk', RUN: 'run', JUMP: 'jump', SQUAT: 'squat',
    ARMSTRETCH: 'armstretch', LEFTRASE: 'leftraise',
    RIGHTRASE: 'rightraise', BOTHRAISE: 'bothraise',
  };

  // MediaPipe 关键点索引
  const J = {
    NOSE: 0, LS: 11, RS: 12, LE: 13, RE: 14, LW: 15, RW: 16,
    LH: 23, RH: 24, LK: 25, RK: 26, LA: 27, RA: 28,
  };

  /** ★ 2026-12-24 有限坐标校验：MediaPipe 偶发 NaN/Infinity 帧，禁止污染布局与判定 */
  const finitePt = p => (p && Number.isFinite(p.x) && Number.isFinite(p.y)) ? p : null;

  // ★ 点位偏移的参考体型（tools/qa/verify-point-layout.cjs 的 GEO，torsoH≈0.133）。
  //   真人体型/站距会变，dx/dy/rx/ry 必须按 torsoH 等比缩放，否则固定屏幕偏移
  //   只在单一距离成立（2026-12-21 真机：torsoH=0.221 时 5/8 动作够不到点）。
  const REF_TORSO_H = 0.133;
  const SCALE_MIN = 0.7, SCALE_MAX = 2.8;
  // ★ 单臂上举锚参考臂展（540×1080 舞台取景下 GLBAvatar.raisedHandScreen().span）
  const REF_ARM_SPAN = 0.104;

  // ★ 活动区域（2026-12-21 矩形 → 2026-12-22 模型站位椭圆）
  //   判定仍在真人骨架系（真人双踝中点贴地、不受踏步/下蹲/跳跃影响），
  //   仅把椭圆的【绘制中心】按校准时锁定的偏移平移到模型脚底站立基准，
  //   使画面上的椭圆正好套住 3D 角色站位，且视觉与判定严格同源。
  //   出框 → 暂停（模型回待机 + 时间线冻结 + 方向语音），回框 → 自动恢复。
  const ZONE_RX = 0.12, ZONE_RY = 0.10;

  /**
   * ★ 点位锚定原则（2026-12-21 重设计）
   * ---------------------------------------------------------------------------
   * 锚点（anchor）与判定关节（joint）必须分离：
   *   - anchor：躯干基准（肩中点与髋中点的中间 = 身体中心）。
   *     躯干基准不随手臂/腿部的动作摆动，只随角色整体位移（模型 position）变化。
   *     → 走路时腿在动，脚部点位不会跟着腿跑 ✓
   *     → 跳跃/下蹲时角色整体上下移动，点位整体跟随 ✓
   *   - joint：动作末端（手腕 / 脚踝 / 髋 / 鼻尖），玩家必须真的把手脚
   *     伸到点位才判定命中。
   *
   * ★ 点位位置 = 【动作做完时手脚该在的目标位】，不是「手现在在哪」。
   *   站着时手脚不在目标位 → 站着不命中；做对动作才命中。这才有玩法。
   *
   * 旧设计（anchor=joint=同一根骨骼，如 leftFoot 锚左踝）有两个致命问题：
   *   ① 走一步脚踝一动，点位跟着腿跑，等于点贴在脚上，没有位置感；
   *   ② 锚点与判定点重合，数学上恒在命中椭圆内 → 无需动作就得分。
   *
   * ★ 镜像（2026-12-22 两套坐标系，勿混用）：
   *   pose.js 已做 x→1-x，真人左臂在屏幕左；BONE_MAP 把真人左腕交叉驱动到模型右臂，
   *   landmarkScreen() 亦已同步交叉映射。成对点位统一「左负右正」。
   *   - anchor:'torso' / 'ground' → 真人骨架系，dx/dy/rx/ry 按 torsoH 缩放（脚组 P5 等）。
   *   - anchor:'model' → 3D 模型投影系（定尺、不随体型缩放），点位与判定关节都取
   *     landmarkScreen()，保证「画面上点所在位置 == 模型手腕能碰到的位置」。
   *   ★ 2026-12-22 真机反馈「单手举/双手举都触不到奖励区域，需向模型中心移动」：
   *     旧版上举点锚在真人系并按 scale≈1.6~1.9 放大，画到屏幕上比模型手腕偏外
   *     (双手举 0.08~0.17)、且单手举被顶到模型头顶上方 dy≈-0.36（手腕仅到 -0.12~-0.18），
   *     「点随人体尺寸走」与「模型定尺」互斥。改用 model 锚后四点上举点贴近模型手腕、
   *     整体更靠近模型中心，跨体型稳定（tools/qa/eval-arm-model-points.cjs 全过）。
   *
   * 坐标系：dx/dy 是相对躯干基准的归一化偏移，rx/ry 是命中半径。
   * ★ torso 锚点的数值是【参考体型 torsoH=0.133 下】的相对量；运行时由 setBodyScale()
   *   按当前站立躯干高缩放偏移与半径。ground / model 锚点保持定尺。
   * 所有数值由真机采集的真实几何 + 人体比例推导，
   * 校验脚本：tools/qa/verify-point-layout.cjs（离线，零浏览器零真人）。
   */
  const POINTS = [
    // ── 单手举类（2026-12-24 改为「模型纯上举落点」自适应锚）────────────
    //   旧版锚在躯干中心 + 固定屏幕常量 dx/dy，点偏向「上举后再向前划」的手腕位置：
    //   纯上举时模型手腕更靠内/更高，落在椭圆外；且屏幕常量随取景跨机型漂移。
    //   现改由 GLBAvatar.raisedHandScreen(side) 按模型自身臂长推算纯上举手腕目标，
    //   rx/ry 按投影臂展等比缩放（REF_ARM_SPAN=0.104）→ 抬手即命中，无需前划。
    //   dx/dy 是相对该目标的小偏移；模型未就绪时回退到参考取景等效坐标。
    { id: 'leftUpper',  group: 'leftUpper',  anchor: 'model', joint: J.LW, dx: 0, dy: 0.006, rx: 0.085, ry: 0.060, label: '左上点', side: 'L' },
    { id: 'rightUpper', group: 'rightUpper', anchor: 'model', joint: J.RW, dx: 0, dy: 0.006, rx: 0.085, ry: 0.060, label: '右上点', side: 'R' },

    // ── 双手举类：模型投影系定点，双侧点向模型中心收拢 ──────────────────
    //   动作帧模型手腕相对躯干中心 dx=-0.121 / +0.091、dy=-0.238 / -0.215；
    //   旧真人系点在 dx=-0.198 / +0.264（右侧比手腕外扩 0.174）→ 触不到。
    //   eval-arm-model-points.cjs：四点动作 minDist 0.04~0.22、站立 ≥1.33、对侧 ≥2.55。
    { id: 'bothLeftUp',  group: 'bothUpper', anchor: 'model', joint: J.LW,   dx: -0.150, dy: -0.200, rx: 0.075, ry: 0.050, label: '双左上点' },
    { id: 'bothRightUp', group: 'bothUpper', anchor: 'model', joint: J.RW,   dx:  0.100, dy: -0.210, rx: 0.075, ry: 0.050, label: '双右上点' },

    // ── 展臂类：腕平举到体侧外。必须够外，否则站着（手贴身）就已命中 ──
    { id: 'leftSide',   group: 'sidePair',   anchor: 'torso', joint: J.LW,   dx: -0.200, dy: -0.054, rx: 0.070, ry: 0.060, label: '左侧点' },
    { id: 'rightSide',  group: 'sidePair',   anchor: 'torso', joint: J.RW,   dx:  0.185, dy: -0.054, rx: 0.070, ry: 0.060, label: '右侧点' },

    // ── 脚部类：踝上提 ~0.19 的位置（原地走/跑抬脚幅度） ───────────────
    // ★ 2026-12-22 修正：切到真人骨架系（dx 符号由模型坐标系转为真人镜像坐标系）
    //   真人左踝在屏幕左侧 → 左脚点 dx 取负，右脚点 dx 取正
    //   两脚点间距 ~45px（模型投影 24px），站立不误触，抬脚扫过才能命中
    // ★ 2026-12-22 二次调整：按真机站立段与模型小腿中线的实测水平偏移（平均偏右 ~24px/5px），
    //   两点向左收（左脚 -0.030→-0.050，右脚 +0.041→+0.030），视觉贴合小腿正面。
    // ★ 2026-12-23 三次调整：右脚点再左移到 +0.016。
    //   口径：把「模型脚落点」与「判定椭圆」放到同一归一化空间比较
    //   （tools/qa/eval-foot-point-align.cjs，真机 8 组会话离线复算）：
    //     模型脚落点相对椭圆中心的归一化距离 n = hypot(ndx, ndy)，≤1 表示在圈内。
    //   旧值 dx=+0.030 时，右脚点在 walk/jump/leftraise/bothraise 4 个站位
    //   ndx 达 -1.24（模型脚落在椭圆左侧外圈），玩家看到模型脚却不踩得到点。
    //   受约束搜索（dxR-dxL ≥ 2*rx 保证两椭圆不重叠，且 P5 判定链十一档全过）：
    //     dx=+0.016 → 8 站位 |ndx| ≤ 0.80（全部落进椭圆），走 12 / 跑 16、
    //     站立误触 0、串台 0%、间距 50.7px。
    //   verify-foot-plan.cjs --only=P5 十一档全过；verify-foot-point-geometry.cjs 全过。
    { id: 'leftFoot',   group: 'foot',       anchor: 'torso', joint: J.LA,   dx: -0.050, dy:  0.192, rx: 0.030, ry: 0.055, label: '左脚点' },
    { id: 'rightFoot',  group: 'foot',       anchor: 'torso', joint: J.RA,   dx:  0.016, dy:  0.192, rx: 0.030, ry: 0.055, label: '右脚点' },

    // ── 下蹲类：锚「地面」→ 脚不动、髋下沉才够得到 ──
    // ★ ry 0.055→0.070（2026-12-21 二修）：真人下蹲实测产品口径 minDist=1.17 差一点够不到，
    //   放宽到 0.070 后下蹲 0.92 命中、站立 2.87 仍不误触（真机数据核算，安全边界充足）。
    // ★ 2026-12-24 三修（真人下蹲截图）：下蹲时 3D 模型脚底已贴地不动（相对站立基准仅差 0.0035），
    //   但旧低点画在真人髋最低处（ground-0.094=0.726），比下蹲模型髋(0.5365)低 0.19 屏高，
    //   罗盘落在两脚之间而非髋部 → 视觉脱节。上移到 dy=-0.145（y=0.675）、ry 0.070→0.075：
    //   真人下蹲 hip≈0.714~0.738 距中心 0.52~0.84 仍命中；站立 hip=0.52 距中心 2.07 不误触；
    //   离线多档布局校验站立/下蹲分离度 1.22 / 0.74（留足防误触余量）。
    { id: 'lowCenter',  group: 'low',        anchor: 'ground', joint: 'hipMid', dx: 0,   dy: -0.145, rx: 0.075, ry: 0.075, label: '低点' },

    // ── 跳跃类：鼻尖上升 0.13 后的位置（头顶上方）。锚「地面」→ 跳起才够得到 ──
    { id: 'highCenter', group: 'high',       anchor: 'ground', joint: J.NOSE, dx: 0,   dy: -0.572, rx: 0.075, ry: 0.060, label: '高点' },
  ];

  const GROUPS = {
    leftUpper:  { actions: [A.LEFTRASE],   required: ['leftUpper'],  cooldown: 0.35 },
    rightUpper: { actions: [A.RIGHTRASE],  required: ['rightUpper'], cooldown: 0.35 },
    sidePair:   { actions: [A.ARMSTRETCH], required: ['leftSide','rightSide'], cooldown: 0.50, window: 0.20 },
    // ★ 2026-12-22：window 0.20→0.50。真人双手举起有先后（昨天 fixture 实测
    //   两手腕进圈相差 0.289s），0.20s 会让先进入的点一直停留无法 re-arm → 永不得分。
    bothUpper:  { actions: [A.BOTHRAISE],  required: ['bothLeftUp','bothRightUp'], cooldown: 0.50, window: 0.50 },
    foot:       { actions: [A.WALK, A.RUN], required: ['leftFoot','rightFoot'], cooldown: 0.90, window: 1.2 },
    low:        { actions: [A.SQUAT],      required: ['lowCenter'],  cooldown: 0.80 },
    high:       { actions: [A.JUMP],       required: ['highCenter'], cooldown: 0.70 },
  };

  const MISS_HINT = {
    [A.LEFTRASE]:   '把左手举到发光的点上',
    [A.RIGHTRASE]:  '右手碰到右上方的点',
    [A.ARMSTRETCH]: '两只手同时碰到两边的点',
    [A.BOTHRAISE]:  '两只手同时举到上方的点',
    [A.WALK]:       '脚抬高一点，踩到发光的点',
    [A.RUN]:        '加快节奏，脚踩到发光的点',
    [A.SQUAT]:      '蹲低一点，碰到下方的点',
    [A.JUMP]:       '跳起来，碰到上方的点',
  };

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  // ★ 真人骨架 → 3D 模型投影的仿射映射（方案 B，2026-12-24）
  //   真机校准帧实测：真人骨架比模型约大 1.7 倍、整体偏右 ~0.03、脚底低 ~0.10 屏高。
  //   点位若按真人系画，相对 3D 模型会「偏上/偏右/脚下面」。
  //   校准时冻结 T=(ax,ay,tx,ty)，对点中心与判定关节施加同一变换、半径同乘 (ax,ay)，
  //   → 归一距严格不变（判定零回归），但视觉与模型逐像素对齐。
  const IDENTITY_AFFINE = { ax: 1, ay: 1, tx: 0, ty: 0 };

  const RewardPoints = {
    onReward: null,
    onMiss: null,
    onWrongPoint: null,

    _canvas: null,
    _ctx: null,
    _state: {},
    _activeGroup: null,
    _activeAction: null,
    _now: 0,
    _scale: 1,                 // 当前阶段点位缩放系数（按站立躯干高锁定）
    _bodyH: null,              // 本阶段采用的躯干高（null=未取到，退化为 1）
    _phaseHits: 0,
    _phaseExpected: 0,
    _lastRewardAt: 0,
    _lastMissAt: 0,
    _lastWrongAt: 0,
    _bursts: [],
    _totalHits: 0,

    // ★ 固定布局（2026-12-21）：校准站位锁定的锚点 + scale，八动作全程不变。
    _layout: null,             // { torsoBase, groundBase, scale, ankleMid, zoneCenter, zoneOffset, affine, calLm }
    _zoneInside: true,         // 最近一帧双脚踝是否在活动区域内（供 draw 上色）
    _zoneDir: null,            // 出框时应移动方向 { x, y, text }（供 draw 画箭头）

    /** 当前生效的真人→模型仿射映射（未锁定/未校准时恒等，判定与旧版一致） */
    _affine() {
      this._ensureAffine();
      return (this._layout && this._layout.affine) || IDENTITY_AFFINE;
    },
    _applyAffine(q) {
      if (!q) return null;
      const T = this._affine();
      return { x: T.ax * q.x + T.tx, y: T.ay * q.y + T.ty };
    },

    /**
     * 用校准帧真人骨架与同帧 3D 模型投影拟合 T=(ax,ay,tx,ty)。
     * - ax：模型双肩投影宽 / 真人双肩宽（肩不随手臂摆动，比腕宽稳）
     * - ay：(模型躯干中心→脚底) / (真人躯干中心→脚底)
     * - tx,ty：地面锚对齐（真人双踝中点 → 模型 rootScreenBase）
     * 任一量不可得或病态时退化为恒等，绝不引入 NaN。
     */
    _fitAffine(lm) {
      const a = MF.GLBAvatar;
      if (!a || typeof a.landmarkScreen !== 'function' || !a.isReady || !a.isReady()) return IDENTITY_AFFINE;
      const hG = this._joint(J.LA, lm), hR = this._joint(J.RA, lm);
      const hSL = this._joint(J.LS, lm), hSR = this._joint(J.RS, lm);
      const hSh = this._joint('shoulderMid', lm), hHp = this._joint('hipMid', lm);
      if (!hG || !hR || !hSL || !hSR || !hSh || !hHp) return IDENTITY_AFFINE;
      const hGround = { x: (hG.x + hR.x) / 2, y: (hG.y + hR.y) / 2 };
      const hTorso = { x: (hSh.x + hHp.x) / 2, y: (hSh.y + hHp.y) / 2 };
      const mSL = finitePt(a.landmarkScreen(J.LS)), mSR = finitePt(a.landmarkScreen(J.RS));
      const mSh = finitePt(a.landmarkScreen('shoulderMid')), mHp = finitePt(a.landmarkScreen('hipMid'));
      if (!mSL || !mSR || !mSh || !mHp) return IDENTITY_AFFINE;
      const mTorso = { x: (mSh.x + mHp.x) / 2, y: (mSh.y + mHp.y) / 2 };
      const mG = (a._rootRef && typeof a.rootScreenBase === 'function')
        ? finitePt(a.rootScreenBase()) : null;
      if (!mG) return IDENTITY_AFFINE;
      // ★ 水平地面锚取模型双踝中点（而非 rootScreenBase 的 x=0.5 中线）：
      //   模型 root 恒定 0.5，而双踝中点会随站姿略偏；用双踝中点可消除脚点水平残留偏移。
      //   垂直地面锚仍用 rootScreenBase()（脚底），保持下蹲/跳跃与实拍贴合不变。
      const mAnkleL = finitePt(a.landmarkScreen(J.LA)), mAnkleR = finitePt(a.landmarkScreen(J.RA));
      const mGX = (mAnkleL && mAnkleR) ? (mAnkleL.x + mAnkleR.x) / 2 : mG.x;
      const hShW = Math.abs(hSL.x - hSR.x), mShW = Math.abs(mSL.x - mSR.x);
      const hSpan = hGround.y - hTorso.y, mSpan = mG.y - mTorso.y;
      if (!(hShW > 0.01) || !(hSpan > 0.01) || !(mShW > 0.01) || !(mSpan > 0.01)) return IDENTITY_AFFINE;
      const ax = clamp(mShW / hShW, 0.5, 1.5);
      const ay = clamp(mSpan / hSpan, 0.5, 1.5);
      const T = { ax, ay, tx: mGX - ax * hGround.x, ty: mG.y - ay * hGround.y };
      return (Number.isFinite(T.tx) && Number.isFinite(T.ty)) ? T : IDENTITY_AFFINE;
    },

    /** 模型首次 ready 且 _rootRef 稳定后冻结仿射映射，八动作期间绝对不动 */
    _ensureAffine() {
      const lay = this._layout;
      if (!lay || lay.affine || !lay.calLm) return;
      const a = MF.GLBAvatar;
      if (!a || !a.isReady || !a.isReady() || !a._rootRef) return;
      lay.affine = this._fitAffine(lay.calLm);
    },

    setCanvas(canvas) {
      this._canvas = canvas || null;
      this._ctx = canvas ? canvas.getContext('2d') : null;
    },

    reset() {
      this._state = {};
      this._activeGroup = null;
      this._activeAction = null;
      this._scale = 1;
      this._bodyH = null;
      this._layout = null;
      this._zoneInside = true;
      this._zoneDir = null;
      this._phaseHits = 0;
      this._phaseExpected = 0;
      this._lastRewardAt = 0;
      this._lastMissAt = 0;
      this._lastWrongAt = 0;
      this._bursts.length = 0;
      this._totalHits = 0;
      POINTS.forEach(p => {
        this._state[p.id] = { inside: false, armed: true, cooldownUntil: 0, lastHitAt: 0 };
      });
    },

    /**
     * 按站立躯干高锁定本阶段点位缩放系数。
     * ★ 必须在阶段开始时锁定，不能逐帧重算：下蹲/跳跃时 torsoH 本身在变，
     *   若 s 跟着变会让点位漂移，重演「锚躯干导致死锁」的坑。
     * torsoH 省略时读校准基线；都取不到则退化为 1（保持旧行为）。
     */
    setBodyScale(torsoH) {
      let th = torsoH;
      if (!(th > 0) && MF.App && MF.App.pose && MF.App.pose.detector && MF.App.pose.detector.baseline) {
        th = MF.App.pose.detector.baseline.torsoHeight;
      }
      this._bodyH = th > 0 ? th : null;
      this._scale = th > 0
        ? Math.max(SCALE_MIN, Math.min(SCALE_MAX, th / REF_TORSO_H))
        : 1;
      return this._scale;
    },

    /**
     * ★ 校准站位时锁定完整布局（2026-12-21）
     * 用校准成功那一帧的真人骨架，冻结：躯干基准、地面基准、点位缩放、双脚踝站位。
     * 之后 _pointPos() 全程读这份冻结值 → 八个动作期间奖励点绝对不动。
     * 判定关节仍用每帧真实骨架（见 _joint），所以「点固定、人去够点」成立。
     * @param {Array} lm 校准成功帧的 33 点 skeleton
     */
    lockLayout(lm) {
      if (!lm || !lm.length) return false;
      // ★ 2026-12-24 有限数校验：MediaPipe 偶发 NaN 帧，若锁进 _layout，
      //   之后所有点位/活动区计算全变 NaN（奖励点消失、活动区恒判"外"）。
      //   校准帧要求整帧有限，宁可拒收等下一帧，也不锁半残缺骨架。
      for (let i = 0; i < lm.length; i++) {
        const q = lm[i];
        if (q && (!Number.isFinite(q.x) || !Number.isFinite(q.y) ||
                  (q.z !== undefined && !Number.isFinite(q.z)))) return false;
      }
      // 先按校准基线锁定 scale（此刻 beginPhase 尚未触发，_scale 还是默认值 1）
      this.setBodyScale();
      const torsoBase = this._torsoBase(lm);
      const groundBase = this._groundBase(lm);
      const la = this._joint(J.LA, lm), ra = this._joint(J.RA, lm);
      const ankleMid = (la && ra)
        ? { x: (la.x + ra.x) / 2, y: (la.y + ra.y) / 2 }
        : (la || ra || null);
      if (!finitePt(torsoBase) || !finitePt(groundBase) || !finitePt(ankleMid)) return false;
      const mBase = this._modelTorsoBase();
      if (mBase && !finitePt(mBase)) return false;
      const modelTorsoBase = mBase || torsoBase;
      // ★ 脚点水平补偿：真人躯干中心与双踝中点本就不重合（站姿/检测偏差），
      //   再叠加 foot 组 dx 中点 -0.017，方案 B 对齐躯干后会让脚点相对双踝偏左 ~16px。
      //   从校准帧导出补偿量，使脚点中心 = T(真人双踝中点) = 模型双踝中点，
      //   判定关节与视觉同源居中；POINTS 常量零改动。
      const footPts = POINTS.filter(p => p.group === 'foot');
      const footDxMid = footPts.length ? footPts.reduce((s, p) => s + p.dx, 0) / footPts.length : 0;
      const footDx = (ankleMid.x - torsoBase.x) - footDxMid * (this._scale || 1);
      this._layout = {
        torsoBase: { x: torsoBase.x, y: torsoBase.y },
        groundBase: { x: groundBase.x, y: groundBase.y },
        modelTorsoBase: { x: modelTorsoBase.x, y: modelTorsoBase.y },
        scale: this._scale || 1,
        ankleMid: { x: ankleMid.x, y: ankleMid.y },
        footDx: Number.isFinite(footDx) ? footDx : 0,
        zoneCenter: null,       // 惰性：等 3D 模型 ready 后锁定为模型脚底站立基准
        zoneOffset: null,       // zoneCenter - ankleMid
        calLm: lm.map(q => q ? { x: q.x, y: q.y, z: q.z, visibility: q.visibility } : null),
        affine: null,           // 惰性：模型 ready 后由 _ensureAffine() 冻结真人→模型映射
      };
      this._zoneInside = true;
      this._zoneDir = null;
      this._ensureZoneCenter();
      return true;
    },

    /**
     * ★ 椭圆中心惰性锁定（2026-12-22）
     * _startLevel 中 lockLayout() 早于 _initAvatar3D()，此刻模型可能未 ready；
     * 首次 ready 时把 zoneCenter 锁定为 rootScreenBase()（站立基准，不随蹲/跳移动），
     * zoneOffset 一并冻结，之后画面椭圆与判定偏移都绝对不动。
     * 判定等价于「真人双踝中点相对 ankleMid 的椭圆距离」，与偏移无关，故零判定回归风险。
     */
    _ensureZoneCenter() {
      this._ensureAffine();
      const lay = this._layout;
      if (!lay || !lay.ankleMid || lay.zoneCenter) return;
      const a = MF.GLBAvatar;
      // 必须等 _rootRef 标定完成（站立基准稳定）再锁，避免锁到模型刚就绪时的收敛中间值
      const base = (a && typeof a.rootScreenBase === 'function' && a.isReady && a.isReady() && a._rootRef)
        ? a.rootScreenBase() : null;
      if (!base || !(base.x > 0 && base.y > 0)) return;
      lay.zoneCenter = { x: base.x, y: base.y };
      lay.zoneOffset = { x: base.x - lay.ankleMid.x, y: base.y - lay.ankleMid.y };
    },

    /**
     * ★ 双脚踝相对活动椭圆中心的偏移与判定（2026-12-22 椭圆）
     * 判定仍用贴地的真人双踝中点（不受踏步/下蹲/跳跃影响），与锁定的真人校准踝点比：
     *   (dx/ZONE_RX)² + (dy/ZONE_RY)² <= 1 视为在区域内。
     * 由于 zoneCenter = ankleMid + zoneOffset，dx/dy 与相对 ankleMid 完全等价，
     * 所以平移绘制中心不会改变任何既有判定结果。
     * 无布局 / 骨架瞬时丢失返回 inside=true，避免校准前或抖动误暂停。
     */
    zoneDelta(lm) {
      this._ensureZoneCenter();
      const lay = this._layout;
      const safe = { dx: 0, dy: 0, inside: true };
      if (!lay || !lay.ankleMid) return safe;
      if (!lm || !lm.length) return safe;
      const la = this._joint(J.LA, lm), ra = this._joint(J.RA, lm);
      if (!la && !ra) return safe;
      const mid = (la && ra) ? { x: (la.x + ra.x) / 2, y: (la.y + ra.y) / 2 } : (la || ra);
      // 真人踝点映射到模型系 = mid + zoneOffset，减 zoneCenter 后 offset 抵消，
      // 等价于直接相对真人校准踝点 ankleMid 求偏移（判定结果与旧矩形口径完全一致）。
      const dx = mid.x - lay.ankleMid.x;
      const dy = mid.y - lay.ankleMid.y;
      const inside = (dx * dx) / (ZONE_RX * ZONE_RX) + (dy * dy) / (ZONE_RY * ZONE_RY) <= 1;
      if (!inside) {
        // 指向「应移动方向」= 偏离的反方向（屏幕坐标：dy>0 偏下=离摄像头近，应后退=屏幕向上）
        const len = Math.hypot(dx, dy) || 1;
        const ax = Math.abs(dx) / ZONE_RX, ay = Math.abs(dy) / ZONE_RY;
        let text;
        if (ax >= ay) text = dx < 0 ? '请往右移一点，回到活动区域' : '请往左移一点，回到活动区域';
        else text = dy > 0 ? '请往后退一点，回到活动区域' : '请往前走一点，回到活动区域';
        this._zoneDir = { x: -dx / len, y: -dy / len, text };
      } else {
        this._zoneDir = null;
      }
      return { dx, dy, inside };
    },

    /** 兼容旧调用：双脚踝是否仍在活动区域内 */
    inZone(lm) {
      return this.zoneDelta(lm).inside;
    },

    /** 开始一个关卡阶段：只点亮该动作对应的点位 */
    beginPhase(action, durationSec, torsoH) {
      this.setBodyScale(torsoH);
      this._activeAction = action || null;
      this._activeGroup = null;
      Object.keys(GROUPS).forEach(k => {
        if (GROUPS[k].actions.indexOf(action) >= 0) this._activeGroup = k;
      });
      this._phaseHits = 0;
      this._lastRewardAt = this._now || 0;
      this._lastMissAt = 0;
      const cd = this._activeGroup ? this._cooldownFor(this._activeGroup, action) : 1;
      // ★ 2026-12-22 脚组期望重标定：walk 11/21=52% → 实际命中数不匹配
      //   cd 用通用值，期望改为「约等于实际命中次数」
      let exp = durationSec ? Math.max(1, Math.floor(durationSec / cd)) : 0;
      if (this._activeGroup === 'foot') {
        // 脚组：walk 约 11 hit / 19.7s → interval ~1.8s；run 约 16 hit / 20.1s → interval ~1.3s
        //   按窗口 cd 计算：walk exp = floor(19.7/0.9)=21 太高，实际 11；run floor(20.1/0.45)=44，实际 16
        //   用“平均间隔”近似：walk 1.8s / run 1.3s
        const avgInterval = action === A.WALK ? 1.8 : (action === A.RUN ? 1.3 : cd);
        exp = Math.max(1, Math.floor(durationSec / avgInterval));
      }
      this._phaseExpected = exp;
      POINTS.forEach(p => {
        const s = this._state[p.id];
        s.inside = false;
        s.armed = true;
        s.cooldownUntil = 0;
      });
    },

    finishPhase() {
      const stats = {
        action: this._activeAction,
        hits: this._phaseHits,
        expected: this._phaseExpected,
        perfect: this._phaseExpected > 0 && this._phaseHits >= this._phaseExpected,
      };
      this._phaseHits = 0;
      return stats;
    },

    getTotalHits() { return this._totalHits; },
    getPhaseHits() { return this._phaseHits; },
    getExpectedTotal(level) {
      if (!level || !level.sequence) return 0;
      return level.sequence.reduce((sum, seg) => {
        let group = null;
        Object.keys(GROUPS).forEach(k => {
          if (GROUPS[k].actions.indexOf(seg.action) >= 0) group = k;
        });
        const cd = group ? GROUPS[group].cooldown : 1;
        return sum + Math.max(1, Math.floor((seg.duration || 1) / cd));
      }, 0);
    },

    _cooldownFor(groupKey, action) {
      if (groupKey === 'foot' && action === A.RUN) return 0.45;
      return GROUPS[groupKey].cooldown;
    },

    /**
     * 取关节的归一化坐标 (0~1)。
     * ★ 2026-12-22 统一为【真人原始骨架系】（与 2026-12-21 脚组 P5 同源），
     *   所有动作判定与 3D 模型解耦：模型只做视觉同步，命中只看真人。
     *   原因：模型是定尺投影（相机固定取景），而点位 dx/dy 按 torsoH/REF_TORSO_H
     *   缩放（0.7~2.8）；「点随人体尺寸走」与「关节定尺」互斥，跨站距必失配。
     *   昨天真机 fixture 全量离线复算（tools/qa/verify-all-fixtures-systems.cjs）：
     *     真人系 7/8 动作命中、站立 0 误触；模型投影系（含镜像交叉）单手举 0 命中。
     *   ★ pose.js 已做 x→1-x 镜像，真人左腕(15)在屏幕左 ⇒ 成对点 dx「左负右正」。
     */
  _joint(index, lm) {
    if (index === 'hipMid') {
      if (!lm) return null;
      const a = finitePt(lm[J.LH]), b = finitePt(lm[J.RH]);
      return (a && b) ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : null;
    }
    if (index === 'shoulderMid') {
      if (!lm) return null;
      const a = finitePt(lm[J.LS]), b = finitePt(lm[J.RS]);
      return (a && b) ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : null;
    }
    return lm ? finitePt(lm[index]) : null;
  },

    /**
     * ★ 躯干基准（2026-12-21 新增）
     * 点位的锚点 = 肩中点与髋中点的中间，即身体中心。
     * 躯干基准不随手臂/腿部的动作摆动，只随角色整体位移（模型 position）变化。
     *   - 走路：腿在动，躯干中心基本不动 → 脚部点位不会跟着腿跑 ✓
     *   - 跳跃/下蹲：模型整体上下移动 → 点位整体跟随 ✓
     * 取不到肩或髋时退化为另一端，保证至少有基准可用。
     */
    _torsoBase(lm) {
      const sh = this._joint('shoulderMid', lm);
      const hip = this._joint('hipMid', lm);
      if (sh && hip) return { x: (sh.x + hip.x) / 2, y: (sh.y + hip.y) / 2 };
      return sh || hip || null;
    },

    /**
     * ★ 地面基准（2026-12-21 新增）
     * 角色「脚底/根节点」的屏幕投影 = 稳定的地面参照。
     *
     * ★ 为什么跳/蹲的点位必须锚「地面」而不是锚「躯干」：
     *   跳跃时角色整体上移，鼻尖与躯干基准同步上移 →
     *   两者相对距离恒定 → 高点永远碰不到（死锁）。
     *   同理下蹲时髋与躯干基准同步下沉 → 低点也永远碰不到。
     *   锚在根节点上：根节点不随骨骼姿态乱跑，
     *   头/髋相对根发生真实位移 → 距离缩短 → 正确命中。
     *
     * ★ 2026-12-21 修正：与判定源统一，【一律用真人双踝中点】，不再用 3D 根节点投影。
     *   真人做对动作时踝点稳定贴地 → 地面基准稳定 → 跳/蹲判定成立；
     *   且与真人骨架的髋/鼻尖在同一坐标系，避免投影几何错配。
     */
    _groundBase(lm) {
      const la = this._joint(J.LA, lm);
      const ra = this._joint(J.RA, lm);
      if (la && ra) return { x: (la.x + ra.x) / 2, y: (la.y + ra.y) / 2 };
      return la || ra || null;
    },

    /** 模型投影系躯干中心（定尺，与 landmarkScreen 同源；模型未 ready 时返回 null） */
    _modelTorsoBase() {
      const a = MF.GLBAvatar;
      if (!a || typeof a.landmarkScreen !== 'function' || !a.isReady || !a.isReady()) return null;
      const sh = finitePt(a.landmarkScreen('shoulderMid'));
      const hp = finitePt(a.landmarkScreen('hipMid'));
      return (sh && hp) ? { x: (sh.x + hp.x) / 2, y: (sh.y + hp.y) / 2 } : (sh || hp || null);
    },

    /**
     * 取判定关节坐标。anchor:'model' 的点必须与 landmarkScreen() 同源，
     * 否则「画在模型手上的点」却用真人骨架判定，视觉与命中脱节。
     */
    _midJoint(lm, key, p) {
      if (p && p.anchor === 'model') {
        const a = MF.GLBAvatar;
        if (a && typeof a.landmarkScreen === 'function' && a.isReady && a.isReady()) {
          const s = finitePt(a.landmarkScreen(key));
          if (s) return s;
        }
      }
      // 非 model 锚：真人关节同步施加仿射映射，与 _pointPos 的映射同源 → 判定等价
      return this._applyAffine(this._joint(key, lm));
    },

    /**
     * 单个点位的实际缩放系数：ground / model 锚保持 1（定尺）；torso 锚按 _scale 缩放，
     * 但要收窄到「点仍在画面内」的上限，避免把点顶出屏幕后靠 clamp 造成
     * 「关节与点重合 → 站着就命中 / 做动作反而够不到」。
     */
    _pointScale(p, base, forcedScale) {
      if (p.anchor === 'ground' || p.anchor === 'model') return 1;
      let s = forcedScale || this._scale || 1;
      if (p.dx > 0) s = Math.min(s, (0.98 - base.x) / p.dx);
      else if (p.dx < 0) s = Math.min(s, (0.02 - base.x) / p.dx);
      if (p.dy > 0) s = Math.min(s, (0.98 - base.y) / p.dy);
      else if (p.dy < 0) s = Math.min(s, (0.02 - base.y) / p.dy);
      return Math.max(0.4, s);
    },

    _pointPos(p, lm) {
      // 摄像头刚启动尚未吐出首帧骨架时 lastLandmarks 可能为 null，直接返回避免抛错打断渲染。
      if (!lm) return null;
      const lay = this._layout;
      // ★ 单臂上举：锚「模型纯上举手腕目标」，随模型投影臂展等比缩放。
      //   目标由骨骼长度推算、不随当前手臂姿态变化，因此点位固定、手臂去够点。
      if (p.anchor === 'model' && p.side) {
        const a = MF.GLBAvatar;
        const rh = (a && typeof a.raisedHandScreen === 'function' && a.isReady && a.isReady())
          ? a.raisedHandScreen(p.side) : null;
        if (rh && finitePt(rh) && Number.isFinite(rh.span) && rh.span > 0) {
          const sp = clamp(rh.span / REF_ARM_SPAN, 0.7, 1.4);
          return { x: rh.x + (p.dx || 0) * sp, y: rh.y + (p.dy || 0) * sp, s: sp };
        }
        // 模型未就绪：退回参考取景下的等效躯干相对坐标（离线 fixture / 校准前不炸）
        const fb = this._modelTorsoBase() || (lay && lay.modelTorsoBase) || this._torsoBase(lm);
        if (!fb) return null;
        const fx = p.side === 'L' ? -0.135 : 0.132;
        return { x: fb.x + fx + (p.dx || 0), y: fb.y - 0.148 + (p.dy || 0), s: 1 };
      }
      // ★ 固定布局：有 _layout 时锚点读校准锁定值，八动作期间绝对不动；
      //   无 _layout（未校准/离线 fixture）时回退到逐帧计算，保持旧行为兼容。
      // ★ model 锚点必须逐帧跟随【当前帧模型躯干中心】，不能用 lockLayout 锁定的静态值：
      //   模型根 y 随重心/下蹲浮动（ROOT_Y_GAIN=0.60），动作帧躯干中心可漂移 ~0.04，
      //   锁死基准会让手腕相对点上下错位（ry=0.05 时直接够不到）。
      //   点与判定关节都取 landmarkScreen 同源，跟随躯干中心后相对关系恒定。
      const base = p.anchor === 'model'
        ? (this._modelTorsoBase() || (lay && lay.modelTorsoBase) || this._torsoBase(lm))
        : lay
          ? (p.anchor === 'ground' ? lay.groundBase : lay.torsoBase)
          : (p.anchor === 'ground' ? this._groundBase(lm) : this._torsoBase(lm));
      if (!base) return null;
      // 固定布局时 scale 也用锁定的值，避免阶段间重算导致点位漂移。
      const sp = lay ? this._pointScale(p, base, lay.scale) : this._pointScale(p, base);
      const footC = (p.group === 'foot' && lay && Number.isFinite(lay.footDx)) ? lay.footDx : 0;
      const raw = { x: base.x + p.dx * sp + footC, y: base.y + p.dy * sp };
      // torso / ground 锚由真人系映射到模型系；model 锚本就在模型系，不重复变换。
      const q = (p.anchor === 'model') ? raw : (this._applyAffine(raw) || raw);
      return { x: q.x, y: q.y, s: sp };
    },

    _inside(p, lm) {
      const pos = this._pointPos(p, lm);
      const joint = this._midJoint(lm, p.joint, p);
      if (!pos || !joint) return false;
      // 半径用与点位相同的实际缩放系数：归一化距离与体型无关，「站着不命中」判据保持成立。
      // ★ 仿射映射后半径同步乘 (ax,ay)，与 joint-pos 的同变换抵消 → 归一距严格等价。
      const s = pos.s || 1;
      const T = this._affine();
      const ax = (p.anchor === 'model') ? 1 : T.ax;
      const ay = (p.anchor === 'model') ? 1 : T.ay;
      const dx = (joint.x - pos.x) / (p.rx * s * ax);
      const dy = (joint.y - pos.y) / (p.ry * s * ay);
      return dx * dx + dy * dy <= 1;
    },

    _emit(info) {
      this._phaseHits += 1;
      this._totalHits += 1;
      this._lastRewardAt = this._now;
      this._bursts.push({ x: info.x, y: info.y, t: this._now, point: info.point });
      if (this.onReward) this.onReward(info);
    },

    /** 每帧更新：检测触碰、冷却、未命中提示 */
    update(lm, action, dt) {
      this._now = (typeof performance !== 'undefined' && performance.now)
        ? performance.now() / 1000 : Date.now() / 1000;
      // 缓存本帧骨架，供 draw() 使用（保证绘制与判定同源）
      if (lm && lm.length) this._lastLm = lm;
      if (!lm || !lm.length || !this._activeGroup) return;
      if (action && action !== this._activeAction) this._activeAction = action;

      const group = GROUPS[this._activeGroup];
      const required = group.required;
      const pending = [];

      POINTS.forEach(p => {
        const s = this._state[p.id];
        const isActive = required.indexOf(p.id) >= 0;
        const inside = isActive ? this._inside(p, lm) : false;

        if (!inside && this._now >= s.cooldownUntil) s.armed = true;
        if (inside && !s.inside && s.armed) {
          s.armed = false;
          s.lastHitAt = this._now;
          pending.push(p.id);
        }
        s.inside = inside;
      });

      if (pending.length) {
        if (required.length === 1) {
          const p = POINTS.find(x => x.id === pending[0]);
          const pos = this._pointPos(p, lm) || { x: 0.5, y: 0.5 };
          this._emit({ action: this._activeAction, point: p.id, label: p.label, x: pos.x, y: pos.y, count: 1 });
          this._state[p.id].cooldownUntil = this._now + this._cooldownFor(this._activeGroup, this._activeAction);
        } else {
          const times = required.map(id => this._state[id].lastHitAt);
          const window = group.window || 0.25;
          if (times.every(t => t > 0) && Math.max.apply(null, times) - Math.min.apply(null, times) <= window) {
            const ps = POINTS.filter(x => required.indexOf(x.id) >= 0);
            this._emit({
              action: this._activeAction,
              point: ps.map(x => x.id).join('+'),
              label: ps.map(x => x.label).join('+'),
              x: ps.reduce((a, x) => a + (this._pointPos(x, lm) || { x: 0.5 }).x, 0) / ps.length,
              y: ps.reduce((a, x) => a + (this._pointPos(x, lm) || { y: 0.5 }).y, 0) / ps.length,
              count: ps.length,
            });
            required.forEach(id => { this._state[id].cooldownUntil = this._now + this._cooldownFor(this._activeGroup, this._activeAction); });
          }
        }
      }

      // 未命中提示：当前阶段 2.5 秒没有奖励，按动作提示一次，4 秒节流。
      if (this._now - this._lastRewardAt > 2.5 && this._now - this._lastMissAt > 4) {
        this._lastMissAt = this._now;
        if (this.onMiss) this.onMiss(this._activeAction, MISS_HINT[this._activeAction] || '碰到发光的点');
      }

      // 错误触碰：碰到非当前点位，5 秒节流。
      if (this._now - this._lastWrongAt > 5) {
        const wrong = POINTS.find(p => required.indexOf(p.id) < 0 && this._inside(p, lm));
        if (wrong) {
          this._lastWrongAt = this._now;
          if (this.onWrongPoint) this.onWrongPoint(this._activeAction);
        }
      }

      // 清理爆点
      this._bursts = this._bursts.filter(b => this._now - b.t < 0.5);
    },

    // ===== 新中式流光罗盘能量阵（纯 Canvas 2D 矢量绘制，无外部图片依赖）=====
    // 四层：① 琥珀锚边 + 琉璃渐变底盘 ② 外圈主环 + 四象限旋转流光轨
    //      ③ 双叠八角星几何阵 + 四方位菱形刻度 ④ 中心呼吸光核 + 命中态强化
    // 几何等价于标准圆罗盘经 translate + scale(rx/baseR, ry/baseR) 仿射映射到判定椭圆；
    // 但路径直接用 (rx,ry) 构造、线宽保持屏幕空间恒定 —— 脚点 rx:ry≈0.29，
    // 裸 scale 会让描边沿两轴 3.4× 畸变，破坏「线条大气利落、贴合不变形」。
    _drawCompassArray(ctx, x, y, rx, ry, t, opt) {
      const hot = !!(opt && opt.hot);
      const compact = !!(opt && opt.compact);
      const cooldownRatio = (opt && opt.cooldownRatio) || 0;
      const R = Math.min(rx, ry);
      const k = clamp(R / 34, 0.55, 1.15);
      const spin = hot ? 2.5 : 1;
      const outerA = t * 0.6 * spin;              // 顺时针
      const innerA = -t * 0.3 * spin;             // 逆时针
      const anchorW = compact ? 2.2 : 5 * k;
      const mainW = compact ? 1.8 : 2.5 * k;
      const blur = compact ? 3 : (hot ? 20 : 14 * k);

      ctx.save();
      ctx.translate(x, y);

      // ── 第一层：暖金琉璃底盘光晕 ──
      // 1. 深琥珀褐色对比度锚边（沿外边界）
      ctx.strokeStyle = 'rgba(120,53,15,0.7)';
      ctx.lineWidth = anchorW;
      ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();

      // 2. 琉璃径向渐变底色（覆盖完整 (rx,ry) 判定区，通透不挡后方角色）
      ctx.save();
      ctx.scale(Math.max(rx, 1), Math.max(ry, 1));
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      g.addColorStop(0, hot ? 'rgba(254,240,138,0.36)' : 'rgba(251,191,36,0.28)');
      g.addColorStop(1, hot ? 'rgba(245,158,11,0.06)' : 'rgba(245,158,11,0.04)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(0, 0, 1, 0, Math.PI * 2); ctx.fill();
      ctx.restore();

      // ── 第二层：外圈旋转「四象限断续流光轨」 ──
      ctx.save();
      ctx.shadowColor = 'rgba(251,191,36,0.85)';
      ctx.shadowBlur = blur;
      ctx.strokeStyle = hot ? '#FEF08A' : '#FBBF24';
      ctx.lineWidth = mainW;
      ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();

      // 外侧 1.06 倍半径处 4 段 55° 对称圆弧（紧邻点位省略，防两环桥接）
      if (!compact) {
        const arcSpan = 55 * Math.PI / 180;
        const f = 1.06;
        ctx.lineCap = 'round';
        for (let i = 0; i < 4; i++) {
          const a0 = outerA + i * Math.PI / 2;
          ctx.strokeStyle = hot ? '#FFFFFF' : '#FBBF24';
          ctx.lineWidth = 1.8 * k;
          ctx.beginPath(); ctx.ellipse(0, 0, rx * f, ry * f, 0, a0, a0 + arcSpan); ctx.stroke();
          if (i === 0 || i === 2) {
            ctx.strokeStyle = hot ? '#FFFFFF' : '#FEF9C3';
            ctx.lineWidth = 1.5 * k;
            ctx.beginPath();
            ctx.ellipse(0, 0, rx * f, ry * f, 0, a0 + arcSpan * 0.18, a0 + arcSpan * 0.82);
            ctx.stroke();
          }
        }
        ctx.lineCap = 'butt';
      }

      // ── 第三层：内圈「双叠八角星几何阵」 ──
      const sf = 0.68;
      ctx.strokeStyle = hot ? 'rgba(254,240,138,0.85)' : 'rgba(253,224,71,0.6)';
      ctx.lineWidth = compact ? 1.1 : 1.5 * k;
      for (let q = 0; q < 2; q++) {
        const rot = innerA + q * Math.PI / 4;
        ctx.beginPath();
        for (let j = 0; j < 4; j++) {
          const a = rot + j * Math.PI / 2;
          const px = Math.cos(a) * rx * sf, py = Math.sin(a) * ry * sf;
          if (j === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.closePath(); ctx.stroke();
      }

      // 四方位菱形刻度（东西南北锚点）
      const ds = compact ? 2.6 : 4.2 * k;
      ctx.fillStyle = hot ? '#FFFFFF' : '#FDE047';
      const dirs = [[0, -ry], [rx, 0], [0, ry], [-rx, 0]];
      dirs.forEach(d => {
        const px = d[0], py = d[1];
        ctx.beginPath();
        ctx.moveTo(px, py - ds);
        ctx.lineTo(px + ds * 0.72, py);
        ctx.lineTo(px, py + ds);
        ctx.lineTo(px - ds * 0.72, py);
        ctx.closePath(); ctx.fill();
      });

      // ── 第四层：中心阴阳聚能点 + 命中态扩散波纹 ──
      const breath = 0.75 + 0.25 * Math.sin(t * (hot ? 10 : 4));
      const coreR = compact ? 3 : 4;
      ctx.save();
      ctx.shadowColor = 'rgba(251,191,36,0.95)';
      ctx.shadowBlur = compact ? 5 : (hot ? 18 : 12);
      ctx.fillStyle = hot ? '#FFFFFF' : '#FEF9C3';
      ctx.beginPath(); ctx.arc(0, 0, coreR, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      ctx.strokeStyle = hot ? 'rgba(255,255,255,0.9)' : 'rgba(254,240,138,0.7)';
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.arc(0, 0, coreR + 4 * breath, 0, Math.PI * 2); ctx.stroke();

      if (hot) {
        const p = (t * 1.2) % 1;
        ctx.save();
        ctx.globalAlpha = (1 - p) * 0.8;
        ctx.strokeStyle = '#FEF08A';
        ctx.lineWidth = 2.5 * (1 - p) + 0.5;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx * (1 + 0.32 * p), ry * (1 + 0.32 * p), 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // 冷却读秒弧（保留信息，换暖金色）
      if (cooldownRatio > 0) {
        ctx.strokeStyle = 'rgba(253,224,71,0.9)';
        ctx.lineWidth = compact ? 2 : 2.8 * k;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * cooldownRatio);
        ctx.stroke();
      }
      ctx.restore();
    },

    /** 绘制到独立 reward-canvas，层级高于 3D 角色 */
    draw(canvas, w, h) {
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      canvas.width = w; canvas.height = h;
      ctx.clearRect(0, 0, w, h);

      // ★ 活动区域椭圆（2026-12-22）：中心锁定在 3D 模型脚底站立基准，
      //   判定仍等价于真人双踝相对校准站位的椭圆距离。不依赖 activeGroup，暂停时也持续显示。
      this._ensureZoneCenter();
      if (this._layout && this._layout.ankleMid) {
        const c = this._layout.zoneCenter || this._layout.ankleMid;
        const zx = c.x * w, zy = c.y * h;
        const rx = ZONE_RX * w, ry = ZONE_RY * h;
        const inside = this._zoneInside;
        ctx.save();
        ctx.strokeStyle = inside ? 'rgba(34,211,238,0.85)' : 'rgba(248,113,113,0.95)';
        ctx.fillStyle = inside ? 'rgba(34,211,238,0.06)' : 'rgba(248,113,113,0.10)';
        ctx.lineWidth = inside ? 2 : 3;
        ctx.setLineDash(inside ? [10, 8] : [6, 5]);
        ctx.beginPath();
        ctx.ellipse(zx, zy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill(); ctx.stroke();
        ctx.setLineDash([]);
        // ★ 2026-12-24：活动区文案已去除，仅保留椭圆与出框方向箭头（语音仍播报引导）
        // 出框时画一个指向「应移动方向」的箭头，与方向语音一致
        if (!inside && this._zoneDir) {
          const d = this._zoneDir;
          const x1 = zx + d.x * rx * 0.18, y1 = zy + d.y * ry * 0.18;
          const x2 = zx + d.x * rx * 0.62, y2 = zy + d.y * ry * 0.62;
          ctx.strokeStyle = 'rgba(254,226,226,0.95)';
          ctx.lineWidth = 3;
          ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
          const ang = Math.atan2(y2 - y1, x2 - x1), hs = 10;
          ctx.beginPath();
          ctx.moveTo(x2, y2);
          ctx.lineTo(x2 - hs * Math.cos(ang - 0.5), y2 - hs * Math.sin(ang - 0.5));
          ctx.moveTo(x2, y2);
          ctx.lineTo(x2 - hs * Math.cos(ang + 0.5), y2 - hs * Math.sin(ang + 0.5));
          ctx.stroke();
        }
        ctx.restore();
      }

      if (!this._activeGroup) return;

      // ★ 与 update() 用同一份骨架数据源，避免「画的位置」与「判定的位置」不一致。
      //   优先用本模块缓存的上一帧骨架（update 写入），
      //   回退到 Game._skeleton / pose.lastLandmarks。
      const lm = this._lastLm
        || (MF.Game && MF.Game._skeleton)
        || (MF.App && MF.App.pose && MF.App.pose.lastLandmarks)
        || null;
      if (!lm) return;

      const t = (typeof performance !== 'undefined' && performance.now)
        ? performance.now() * 0.001 : Date.now() * 0.001;
      const group = GROUPS[this._activeGroup];
      // ★ 只展示当前动作所需的奖励区域，其余点位一律不画（不再同时铺满全屏）
      const placed = [];
      POINTS.forEach(p => {
        if (group.required.indexOf(p.id) < 0) return;
        const pos = this._pointPos(p, lm);
        if (!pos) return;
        const sc = pos.s || 1;
        const T = this._affine();
        const ax = (p.anchor === 'model') ? 1 : T.ax;
        const ay = (p.anchor === 'model') ? 1 : T.ay;
        placed.push({ p, x: pos.x * w, y: pos.y * h, rx: p.rx * w * sc * ax, ry: p.ry * h * sc * ay });
      });
      placed.forEach((q, idx) => {
        const p = q.p;
        const s = this._state[p.id];
        const hot = !s.armed || s.inside;
        // 紧邻点位（脚点两环净距仅 5.3px）收敛锚边与外轨，防相互桥接
        const compact = placed.some((o, j) => j !== idx &&
          Math.hypot(o.x - q.x, o.y - q.y) < q.rx + o.rx + 14);
        let cooldownRatio = 0;
        if (!s.armed && s.cooldownUntil > this._now) {
          const total = this._cooldownFor(this._activeGroup, this._activeAction);
          cooldownRatio = clamp((s.cooldownUntil - this._now) / total, 0, 1);
        }
        this._drawCompassArray(ctx, q.x, q.y, q.rx, q.ry, t, {
          hot, compact, cooldownRatio,
        });
        // ★ 2026-12-24：奖励点不再绘制文字标签（p.label 仅保留给回调/计分）
      });

      this._bursts.forEach(b => {
        const age = this._now - b.t;
        const x = b.x * w, y = b.y * h;
        const r = 12 + age * 90;
        ctx.save();
        ctx.globalAlpha = Math.max(0, 1 - age / 0.5);
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      });
    },
  };

  MF.RewardPoints = RewardPoints;
  if (MF.usePointRewards === undefined) MF.usePointRewards = true;
  RewardPoints.reset();
})(typeof window !== 'undefined' ? window : globalThis);
