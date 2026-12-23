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

  // ★ 点位偏移的参考体型（tools/qa/verify-point-layout.cjs 的 GEO，torsoH≈0.133）。
  //   真人体型/站距会变，dx/dy/rx/ry 必须按 torsoH 等比缩放，否则固定屏幕偏移
  //   只在单一距离成立（2026-12-21 真机：torsoH=0.221 时 5/8 动作够不到点）。
  const REF_TORSO_H = 0.133;
  const SCALE_MIN = 0.7, SCALE_MAX = 2.8;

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
    // ── 单手举类（2026-12-22 改 model 锚，向模型中心/手腕收拢）────────────
    //   昨天真机同步采集的模型投影：模型躯干中心 (0.499,0.429)，单手举时
    //   手腕落在 dx≈-0.164/+0.135、dy≈-0.115/-0.177；站立时 dy≈+0.034。
    //   旧真人系点被 scale≈1.7 放大到 dy=-0.36（模型头顶上方）→ 视觉与判定脱节。
    //   新点贴合模型手腕且 ry 收紧保证站立不误触（昨天 4 动作 still 全零误触）。
    { id: 'leftUpper',  group: 'leftUpper',  anchor: 'model', joint: J.LW,   dx: -0.150, dy: -0.140, rx: 0.075, ry: 0.055, label: '左上点' },
    { id: 'rightUpper', group: 'rightUpper', anchor: 'model', joint: J.RW,   dx:  0.140, dy: -0.175, rx: 0.075, ry: 0.050, label: '右上点' },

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

    // ── 下蹲类：髋下降 0.14 后的位置。锚「地面」→ 脚不动、髋下沉才够得到 ──
    // ★ ry 0.055→0.070（2026-12-21 二修）：真人下蹲实测产品口径 minDist=1.17 差一点够不到，
    //   放宽到 0.070 后下蹲 0.92 命中、站立 2.87 仍不误触（真机数据核算，安全边界充足）。
    { id: 'lowCenter',  group: 'low',        anchor: 'ground', joint: 'hipMid', dx: 0,   dy: -0.094, rx: 0.075, ry: 0.070, label: '低点' },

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
    _layout: null,             // { torsoBase, groundBase, scale, ankleMid, zoneCenter, zoneOffset }
    _zoneInside: true,         // 最近一帧双脚踝是否在活动区域内（供 draw 上色）
    _zoneDir: null,            // 出框时应移动方向 { x, y, text }（供 draw 画箭头）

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
      // 先按校准基线锁定 scale（此刻 beginPhase 尚未触发，_scale 还是默认值 1）
      this.setBodyScale();
      const torsoBase = this._torsoBase(lm);
      const groundBase = this._groundBase(lm);
      const la = this._joint(J.LA, lm), ra = this._joint(J.RA, lm);
      const ankleMid = (la && ra)
        ? { x: (la.x + ra.x) / 2, y: (la.y + ra.y) / 2 }
        : (la || ra || null);
      if (!torsoBase || !groundBase || !ankleMid) return false;
      const modelTorsoBase = this._modelTorsoBase() || torsoBase;
      this._layout = {
        torsoBase: { x: torsoBase.x, y: torsoBase.y },
        groundBase: { x: groundBase.x, y: groundBase.y },
        modelTorsoBase: { x: modelTorsoBase.x, y: modelTorsoBase.y },
        scale: this._scale || 1,
        ankleMid: { x: ankleMid.x, y: ankleMid.y },
        zoneCenter: null,       // 惰性：等 3D 模型 ready 后锁定为模型脚底站立基准
        zoneOffset: null,       // zoneCenter - ankleMid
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
      if (!lm || !lm[J.LH] || !lm[J.RH]) return null;
      return { x: (lm[J.LH].x + lm[J.RH].x) / 2, y: (lm[J.LH].y + lm[J.RH].y) / 2 };
    }
    if (index === 'shoulderMid') {
      if (!lm || !lm[J.LS] || !lm[J.RS]) return null;
      return { x: (lm[J.LS].x + lm[J.RS].x) / 2, y: (lm[J.LS].y + lm[J.RS].y) / 2 };
    }
    return lm ? lm[index] || null : null;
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
      const sh = a.landmarkScreen('shoulderMid'), hp = a.landmarkScreen('hipMid');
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
          const s = a.landmarkScreen(key);
          if (s) return s;
        }
      }
      return this._joint(key, lm);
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
      // ★ 固定布局：有 _layout 时锚点读校准锁定值，八动作期间绝对不动；
      //   无 _layout（未校准/离线 fixture）时回退到逐帧计算，保持旧行为兼容。
      const lay = this._layout;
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
      return { x: base.x + p.dx * sp, y: base.y + p.dy * sp, s: sp };
    },

    _inside(p, lm) {
      const pos = this._pointPos(p, lm);
      const joint = this._midJoint(lm, p.joint, p);
      if (!pos || !joint) return false;
      // 半径用与点位相同的实际缩放系数：归一化距离与体型无关，「站着不命中」判据保持成立。
      const s = pos.s || 1;
      const dx = (joint.x - pos.x) / (p.rx * s);
      const dy = (joint.y - pos.y) / (p.ry * s);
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

    // ===== 浮空暖金能量晶体（纯 Canvas 2D 矢量绘制，无外部图片依赖）=====
    // 四层结构：① 判定边界（暗晕+呼吸虚线） ② 八面体菱形晶体 ③ 十字星芒+环绕微光
    //          ④ 命中/读秒充能态强化。所有几何仅由 (x,y,rx,ry) 与时间 t 推导，
    //             不触碰任何判定半径、锚点或碰撞算法。

    _drawSenseBoundary(ctx, rx, ry, t, hot, cooldownRatio) {
      // 第一层 1：柔和径向暗晕（覆盖完整 (rx, ry) 判定区）
      ctx.save();
      ctx.translate(0, 0);
      ctx.scale(Math.max(rx, 1), Math.max(ry, 1));
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      g.addColorStop(0, 'rgba(251,191,36,0.22)');
      g.addColorStop(1, 'rgba(251,191,36,0.0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(0, 0, 1, 0, Math.PI * 2); ctx.fill();
      ctx.restore();

      // 第一层 2：外围感应虚线环（1.5px 淡金虚线，相位缓慢流动）
      ctx.save();
      ctx.lineWidth = hot ? 2.5 : 1.5;
      ctx.setLineDash(hot ? [] : [8, 6]);
      ctx.lineDashOffset = -t * 18;
      ctx.strokeStyle = hot ? 'rgba(254,240,138,0.95)' : 'rgba(253,224,71,0.55)';
      ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);

      // 第四层 3：激活态向外扩散的金色能量波纹
      if (hot) {
        const p = (t * 1.2) % 1;
        ctx.globalAlpha = (1 - p) * 0.75;
        ctx.strokeStyle = '#FDE047';
        ctx.lineWidth = 2.5 * (1 - p) + 0.5;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx * (1 + 0.35 * p), ry * (1 + 0.35 * p), 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      // 冷却读秒弧（保留信息，换暖金色）
      if (cooldownRatio > 0) {
        ctx.strokeStyle = 'rgba(253,224,71,0.9)';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * cooldownRatio);
        ctx.stroke();
      }
      ctx.restore();
    },

    _drawCrystalGem(ctx, R, t, hot) {
      // 第二层 2：八面体菱形宝石（上尖/下尖/左宽/右宽，四切面折光）
      const cw = R * 0.86, ch = R * 1.12;
      const faces = hot
        ? ['#FFFFFF', '#FEF08A', '#FDE047', '#FBBF24']
        : ['#FEF08A', '#FBBF24', '#F59E0B', '#D97706'];
      const quads = [
        [0, -ch, -cw, 0, 0, 0],   // 左上（受光）
        [0, -ch, cw, 0, 0, 0],    // 右上（次亮）
        [0, 0, -cw, 0, 0, ch],    // 左下（过渡）
        [0, 0, cw, 0, 0, ch],     // 右下（背光）
      ];
      quads.forEach((q, i) => {
        ctx.fillStyle = faces[i];
        ctx.beginPath();
        ctx.moveTo(q[0], q[1]); ctx.lineTo(q[2], q[3]); ctx.lineTo(q[4], q[5]);
        ctx.closePath(); ctx.fill();
      });
      // 深琥珀褐色外描边锚点（亮雪地/黄沙漠上保住轮廓）
      ctx.strokeStyle = 'rgba(120,53,15,0.85)';
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(0, -ch); ctx.lineTo(cw, 0); ctx.lineTo(0, ch); ctx.lineTo(-cw, 0);
      ctx.closePath(); ctx.stroke();
      // 垂直中心高光棱线
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(0, -ch * 0.92); ctx.lineTo(0, ch * 0.92); ctx.stroke();
      return { cw, ch };
    },

    _drawSparkle(ctx, R, blur) {
      // 第三层 1：纯白四芒星高光 + 强暖金外发光
      const inner = R * 0.22;
      ctx.save();
      ctx.shadowColor = 'rgba(251,191,36,0.95)';
      ctx.shadowBlur = blur;
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.moveTo(0, -R);
      ctx.quadraticCurveTo(inner * 0.4, -inner * 0.4, R, 0);
      ctx.quadraticCurveTo(inner * 0.4, inner * 0.4, 0, R);
      ctx.quadraticCurveTo(-inner * 0.4, inner * 0.4, -R, 0);
      ctx.quadraticCurveTo(-inner * 0.4, -inner * 0.4, 0, -R);
      ctx.closePath(); ctx.fill();
      ctx.restore();
    },

    _drawOrbitSparks(ctx, R, t, hot) {
      // 第三层 2：3~4 颗沿轨道公转的金色微光粒子（纯白内芯 + 金色外发光）
      const orbit = R * 1.35;
      const speed = hot ? 2.4 : 1.2;
      ctx.save();
      ctx.shadowColor = 'rgba(251,191,36,0.95)';
      ctx.shadowBlur = 8;
      for (let i = 0; i < 4; i++) {
        const a = t * speed + i * Math.PI / 2;
        const px = Math.cos(a) * orbit, py = Math.sin(a) * orbit * 0.72;
        const r = 2 + (i % 2) * 0.8;
        ctx.fillStyle = '#FBBF24';
        ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.fill();
        ctx.shadowBlur = 0;
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath(); ctx.arc(px, py, r * 0.5, 0, Math.PI * 2); ctx.fill();
        ctx.shadowBlur = 8;
      }
      ctx.restore();
    },

    _drawEnergyCrystal(ctx, x, y, rx, ry, t, opt) {
      const hot = !!(opt && opt.hot);
      const dim = !!(opt && opt.dim);
      const cooldownRatio = (opt && opt.cooldownRatio) || 0;
      ctx.save();
      ctx.translate(x, y);
      ctx.globalAlpha = dim ? 0.36 : 1;

      // 第一层：判定边界指示（完整 rx, ry）
      this._drawSenseBoundary(ctx, rx, ry, t, hot, cooldownRatio);

      // 第二层：核心悬浮暖金八面体晶体
      const crystalR = clamp(Math.min(rx, ry) * 0.42, 18, 36);
      const cy = Math.sin(t * (hot ? 7 : 3.5)) * 4;   // 上下悬浮呼吸（激活态 2×）
      ctx.save();
      ctx.translate(0, cy);
      this._drawCrystalGem(ctx, crystalR, t, hot);

      // 第三层：十字星芒 + 环绕微光粒子
      const twinkle = 0.78 + 0.28 * Math.sin(t * (hot ? 14 : 6) + 1.1);
      this._drawSparkle(ctx, crystalR * 0.48 * twinkle, hot ? 24 : 18);
      this._drawOrbitSparks(ctx, crystalR, t, hot);
      ctx.restore();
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
        ctx.fillStyle = inside ? 'rgba(224,242,254,0.9)' : 'rgba(254,226,226,0.95)';
        ctx.font = '13px system-ui';
        ctx.textAlign = 'center';
        ctx.fillText(inside ? '活动区域' : '请回到活动区域！', zx, zy - ry - 10);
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
      POINTS.forEach(p => {
        const isActive = group.required.indexOf(p.id) >= 0;
        const pos = this._pointPos(p, lm);
        if (!pos) return;
        const x = pos.x * w, y = pos.y * h;
        const sc = pos.s || 1;
        const rx = p.rx * w * sc, ry = p.ry * h * sc;
        const s = this._state[p.id];
        const hot = isActive && (!s.armed || s.inside);
        let cooldownRatio = 0;
        if (isActive && !s.armed && s.cooldownUntil > this._now) {
          const total = this._cooldownFor(this._activeGroup, this._activeAction);
          cooldownRatio = clamp((s.cooldownUntil - this._now) / total, 0, 1);
        }
        this._drawEnergyCrystal(ctx, x, y, rx, ry, t, {
          hot, dim: !isActive, cooldownRatio,
        });
        if (isActive) {
          ctx.save();
          ctx.font = '600 12px system-ui';
          ctx.textAlign = 'center';
          ctx.lineWidth = 3;
          ctx.lineJoin = 'round';
          ctx.strokeStyle = 'rgba(3,7,18,0.85)';
          ctx.strokeText(p.label, x, y - ry - 9);
          ctx.fillStyle = hot ? '#FFFBEB' : '#FEF08A';
          ctx.fillText(p.label, x, y - ry - 9);
          ctx.restore();
        }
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
