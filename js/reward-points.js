/**
 * reward-points.js —— 纯真人骨架 · 奖励区域散花玩法
 * -----------------------------------------------------------
 * 本分支相对 master 的玩法改造（2026-12-25）：
 *   1. 完全移除 3D 模型 / 仿射映射 / 模型站位锁定依赖，点位与判定均锚定真人 33 骨架点；
 *   2. 奖励区域基准在每段首帧稳定骨架锁定一次（方案 A），段内锚点/躯干高/半径冻结，
 *      只按双脚中点的平滑位移整体平移；所有偏移与半径以锁定帧躯干高 torsoH 为单位；
 *   3. 沿用既有 8 动作 → 7 组点位 + 椭圆归一距 + cooldown/window 判定，
 *      新增「动作到位连续保持 200ms」防抖；
 *   4. 命中后奖励区域以暖金光点「天女散花」形式消散（区域 1s 淡出 + 粒子重力飘落），
 *      随后间隔 0.5s 重新出现并再次检测，循环至阶段结束。
 *
 * 只负责：点位几何、保持判定、散花状态机与粒子、事件回调、绘制；计分由 game.js 接管。
 * 离线校验：node tools/qa/verify-petal-reward.cjs（零浏览器零真人）
 */
(function (global) {
  'use strict';

  const MF = global.MF = global.MF || {};
  const A = (MF.Actions && MF.Actions.ACTION) || {
    WALK: 'walk', RUN: 'run', JUMP: 'jump', SQUAT: 'squat',
    ARMSTRETCH: 'armstretch', LEFTRASE: 'leftraise',
    RIGHTRASE: 'rightraise', BOTHRAISE: 'bothraise',
  };

  // MediaPipe 33 点关键索引（与 pose.js 镜像后的骨架同源）
  const J = {
    NOSE: 0, LS: 11, RS: 12, LE: 13, RE: 14, LW: 15, RW: 16,
    LH: 23, RH: 24, LK: 25, RK: 26, LA: 27, RA: 28,
  };

  // ── 玩法时序常量 ───────────────────────────────────────────────
  const HOLD_SEC = 0.20;          // 动作到位需连续保持 200ms（走/跳/蹲等稳妥动作）
  const QUICK_HOLD_SEC = 0.12;    // 快跑与三式上举：高位/短促动作放宽到 120ms，站立不会误触
  const FADE_SEC = 1.00;          // 天女散花：区域淡出 + 光点飘落持续 1s
  const REAPPEAR_SEC = 0.50;      // 消失后间隔 0.5s 再次出现
  const PETAL_GRAVITY = 520;      // 光点重力加速度 (px/s²)
  const PETAL_COUNT = 36;         // 单次散花光点数
  const ZONE_RX = 0.16, ZONE_RY = 0.22;  // 出框保护椭圆（归一化屏幕尺寸；放宽以容纳原地跑跳的脚踝位移）
  const TH_MIN = 0.12, TH_MAX = 0.45;    // 躯干高合理区间（防异常帧）
  const REF_TORSO_H = 0.256;      // 真机站立参考躯干高（fixture 实测 0.206~0.263）
  const SCALE_MIN = 0.7, SCALE_MAX = 1.6;

  const finitePt = p => (p && Number.isFinite(p.x) && Number.isFinite(p.y)) ? p : null;
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function lerp(a, b, t) { return a + (b - a) * t; }

  /**
   * 点位定义 —— 全部为【纯真人骨架系】
   * dx / dy / rx / ry 的单位均为「当前站立躯干高 torsoH」，按体型等比缩放。
   *   anchor: 'torso'      躯干中心（肩中点与髋中点的中间），每帧实时计算
   *           'shoulderL'  真人左肩（镜像后屏幕左），每帧实时计算
   *           'shoulderR'  真人右肩（镜像后屏幕右），每帧实时计算
   *           'ground'     稳定地面基准：x 每帧跟随双踝中点，y 仅在稳定站立时缓慢跟随
   *   joint:  判定关节（MediaPipe 索引或 'hipMid'）
   *
   * 设计原则：点位 = 动作做完时关节该在的目标位，不是「关节现在在哪」。
   * 站着时关节远离目标（归一距 > 1），做对动作才命中。参数由 8 组真机 fixture
   * 离线标定（tools/qa/verify-petal-reward.cjs），站立 0 误触、8 动作均可触发。
   */
  const POINTS = [
    // 单臂上举：锚对应肩点，按【肘】判定整条手臂举过头顶（与双臂上举同口径）；
    // 只判手腕会让「手臂没举起来、仅甩腕」误触发，改肘后站立归一距仍 >2.2，零误触
    { id: 'leftUpper',  group: 'leftUpper',  anchor: 'shoulderL', joint: J.LE, dx: -0.35, dy: -0.45, rx: 0.44, ry: 0.44, label: '左上点', side: 'L' },
    { id: 'rightUpper', group: 'rightUpper', anchor: 'shoulderR', joint: J.RE, dx:  0.35, dy: -0.45, rx: 0.44, ry: 0.44, label: '右上点', side: 'R' },

    // 双手举：锚对应肩点，按双肘判定上举到位（肘举过肩上方，避免只抬手腕误触）；
    // 真机肘位高于/散于历史标定点（归一距中位 1.525），半径 0.36→0.44、dy 上移 0.06th、
    // 双肘同步窗 0.50→0.70s，站立肘仍在圈外（零误触，8 组 fixture 已回放验证）
    { id: 'bothLeftUp',  group: 'bothUpper', anchor: 'shoulderL', joint: J.LE, dx: -0.22, dy: -0.48, rx: 0.44, ry: 0.44, label: '双左肘点' },
    { id: 'bothRightUp', group: 'bothUpper', anchor: 'shoulderR', joint: J.RE, dx:  0.22, dy: -0.46, rx: 0.44, ry: 0.44, label: '双右肘点' },

    // 展臂平举：腕向体侧外伸到 ±1.48th（站立仅 ±0.78th，不误触）；
    // dy 对齐肩线（肩相对 torsoBase=-0.507th），避免旧值 -0.20 让圈相对站立姿势明显偏下
    { id: 'leftSide',  group: 'sidePair', anchor: 'torso', joint: J.LW, dx: -1.48, dy: -0.40, rx: 0.46, ry: 0.46, label: '左侧点' },
    { id: 'rightSide', group: 'sidePair', anchor: 'torso', joint: J.RW, dx:  1.48, dy: -0.38, rx: 0.46, ry: 0.46, label: '右侧点' },

    // 抬脚：x 锚对应踝（每帧实时跟随脚的水平移动），y = 当前站立脚高 - 抬升量；
    // 命中判定按「相对实时双脚较低者的抬升量」，与段内锁定/躯干起伏完全解耦，站立零误触；
    // 走/跑各自的抬升区间、圈高与节奏参数见 FOOT_TUNING
    { id: 'leftFoot',  group: 'foot', anchor: 'footL', joint: J.LA, dx: 0, dy: 1.58, rx: 0.28, ry: 0.40, label: '左脚点', footLift: 0.52 },
    { id: 'rightFoot', group: 'foot', anchor: 'footR', joint: J.RA, dx: 0, dy: 1.58, rx: 0.28, ry: 0.40, label: '右脚点', footLift: 0.52 },

    // 下蹲：锚地面，髋下沉到地面上方 0.52th ±0.38th（命中髋高 [0.14, 0.90]th）；
    // 真机含胸深蹲最低约 0.89th，旧值 -0.40±0.30（上限 0.70th）会漏判；站立髋高 1.42th 仍远离
    { id: 'lowCenter', group: 'low', anchor: 'ground', joint: 'hipMid', dx: 0, dy: -0.52, rx: 0.32, ry: 0.38, label: '低点' },

    // 跳跃：锚【实时站立鼻尖】_ref.noseStandY 向上 (headLift + ry)th，
    // 圈下沿恒在站立鼻尖上方 headLift*th，站立微起伏/校准低头都不会误触，必须真跳；
    // 视觉与判定同源（同一 clamp 后 pos）；另要求双脚离地 ≥0.10*footTh，
    // 杜绝抬头/伸颈/踮脚把鼻尖抬高却未起跳的误触
    { id: 'highCenter', group: 'high', anchor: 'ground', joint: J.NOSE, dx: 0, dy: -3.12, rx: 0.45, ry: 0.12, label: '高点', headLift: 0.30 },
  ];

  const GROUPS = {
    leftUpper:  { actions: [A.LEFTRASE],   required: ['leftUpper'],  cooldown: 0.35 },
    rightUpper: { actions: [A.RIGHTRASE],  required: ['rightUpper'], cooldown: 0.35 },
    sidePair:   { actions: [A.ARMSTRETCH], required: ['leftSide','rightSide'], cooldown: 0.50, window: 0.50 },
    bothUpper:  { actions: [A.BOTHRAISE],  required: ['bothLeftUp','bothRightUp'], cooldown: 0.50, window: 0.70 },
    foot:       { actions: [A.WALK, A.RUN], required: ['leftFoot','rightFoot'], cooldown: 0.90, window: 1.8 },
    low:        { actions: [A.SQUAT],      required: ['lowCenter'],  cooldown: 0.80 },
    high:       { actions: [A.JUMP],       required: ['highCenter'], cooldown: 0.70 },
  };

  /** 走 / 跑奖励分档（真机 fixture 标定：左右脚交替间隔 走中位 0.91s / 跑中位 0.23s）
   *  · 幅度不能作分界：走也有大量高抬腿帧，maxLift 过高/过低都会截断有效抬脚，故两档上限同为 0.95；
   *  · 真正区分是「交替节奏窗口」：走 1.8s 容纳平稳交替，跑 0.8s 必须快速交替；
   *  · minLift~maxLift 与视觉圈 [footLift-ry, footLift+ry] 严格一致，看到的圈 = 判定的圈。
   */
  const FOOT_TUNING = {
    [A.WALK]: { minLift: 0.18, maxLift: 0.95, footLift: 0.565, ry: 0.385, window: 1.8, cooldown: 0.90, fade: 1.00, reappear: 0.50 },
    [A.RUN]:  { minLift: 0.22, maxLift: 0.95, footLift: 0.585, ry: 0.365, window: 0.8, cooldown: 0.50, fade: 0.60, reappear: 0.25 },
  };
  function footTuning(action) {
    return FOOT_TUNING[action] || FOOT_TUNING[A.WALK];
  }

  // 这些动作关节停留时间短（跑的抬脚、跳跃顶点、上举的高位碰圈、双臂平举双腕同步），到位保持放宽到 120ms
  const QUICK_HOLD_ACTIONS = [A.RUN, A.JUMP, A.ARMSTRETCH, A.LEFTRASE, A.RIGHTRASE, A.BOTHRAISE];

  const MISS_HINT = {
    [A.LEFTRASE]:   '把左臂举过头顶，让手肘碰到发光区域',
    [A.RIGHTRASE]:  '把右臂举过头顶，让手肘碰到发光区域',
    [A.ARMSTRETCH]: '两只手同时碰到两边的区域',
    [A.BOTHRAISE]:  '两只手同时举到上方的区域',
    [A.WALK]:       '脚抬高一点，踩到发光的区域',
    [A.RUN]:        '加快节奏，脚踩到发光的区域',
    [A.SQUAT]:      '蹲低一点，碰到下方的区域',
    [A.JUMP]:       '跳起来，碰到上方的区域',
  };

  function freshPointState() {
    return { inside: false, held: false, holdSince: null, triggered: false, armed: true, cooldownUntil: 0, lastHitAt: 0 };
  }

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
    _testTime: null,          // 离线 fixture 回放时注入的秒级时钟
    _scale: 1,
    _bodyH: null,
    _aspect: 1,               // 画布高/宽比，用于竖屏奖励圈宽高比补偿
    _phaseHits: 0,
    _phaseExpected: 0,
    _lastRewardAt: 0,
    _lastMissAt: 0,
    _lastWrongAt: 0,
    _totalHits: 0,
    _lastLm: null,

    // 每帧跟随的真人骨架基准（全部归一化屏幕坐标）
    _ref: null,               // { torsoH, torsoBase, shoulderMid, hipMid, shoulderL, shoulderR, ankleMid, groundX, groundY, headStandH }
    // 校准站立基准：lockLayout() 时保存的站立态快照，作为所有段内锁定的唯一基准来源，
    // 保证换段瞬间即使处于下蹲/跳跃/抬臂姿态，也不会用当下姿态污染奖励区几何。
    _standRef: null,
    // 段内锁定基准（方案 A）：段开始/稳定站立帧标定一次，段内冻结锚点与躯干高，
    // 只跟随真人整体位移；避免抬臂/肩点抖动和 torsoH 波动带着奖励圈漂移。
    _phaseLock: null,
    _phaseLockPending: false,
    _shiftX: 0,
    _shiftY: 0,
    _zoneLayout: null,        // 出框保护用的校准站位 { ankleMid }
    _zoneInside: true,
    _zoneDir: null,

    // 散花状态机与光点粒子
    _cycle: null,             // { group, phase:'shown'|'fading'|'hidden', start:sec }
    _petals: [],

    _timeSec() {
      if (this._testTime != null) return this._testTime;
      return (typeof performance !== 'undefined' && performance.now)
        ? performance.now() / 1000 : Date.now() / 1000;
    },

    setCanvas(canvas) {
      this._canvas = canvas || null;
      this._ctx = canvas ? canvas.getContext('2d') : null;
    },

    reset() {
      this._state = {};
      POINTS.forEach(p => { this._state[p.id] = freshPointState(); });
      this._activeGroup = null;
      this._activeAction = null;
      this._scale = 1;
      this._bodyH = null;
      this._phaseHits = 0;
      this._phaseExpected = 0;
      this._lastRewardAt = 0;
      this._lastMissAt = 0;
      this._lastWrongAt = 0;
      this._totalHits = 0;
      this._lastLm = null;
      this._ref = null;
      this._refLm = null;
      this._standRef = null;
      this._phaseLock = null;
      this._phaseLockPending = false;
      this._shiftX = 0;
      this._shiftY = 0;
      this._zoneLayout = null;
      this._zoneInside = true;
      this._zoneDir = null;
      this._cycle = null;
      this._petals.length = 0;
    },

    /**
     * 校准站位：锁定出框保护椭圆的中心（真人双踝中点），
     * 并保存「校准站立基准」_standRef，供每段 beginPhase() 直接初始化段内锁定。
     * 这样换段瞬间无论玩家处于下蹲/跳跃/抬臂何种姿态，奖励区都不会按当下姿态计算。
     */
    lockLayout(lm) {
      const ankle = this._joint('ankleMid', lm);
      if (!ankle) return false;
      this._zoneLayout = { ankleMid: { x: ankle.x, y: ankle.y } };
      this._zoneInside = true;
      this._zoneDir = null;
      this.setBodyScale();   // 取校准站立基线（detector.baseline.torsoHeight）
      this._phaseLock = null;
      this._phaseLockPending = false;
      this._shiftX = 0;
      this._shiftY = 0;
      const fresh = this._updateRefs(lm, true);
      this._standRef = this._snapshotRef(fresh || this._ref);
      return true;
    },

    /** 兼容旧调用：设置站立基线躯干高（用于本阶段缩放的初值） */
    setBodyScale(torsoH) {
      let th = torsoH;
      if (!(th > 0) && MF.App && MF.App.pose && MF.App.pose.detector && MF.App.pose.detector.baseline) {
        th = MF.App.pose.detector.baseline.torsoHeight;
      }
      this._bodyH = th > 0 ? th : null;
      this._scale = th > 0 ? clamp(th / REF_TORSO_H, SCALE_MIN, SCALE_MAX) : 1;
      return this._scale;
    },

    /**
     * 每帧更新真人骨架基准：
     * - torsoH 取肩髋纵向距，限制在站立基线的 ±25% 内并做平滑 → 蹲/跳时不抖动
     * - 躯干/肩点/双踝中点每帧实时取当前骨架 → 区域每帧跟随真人移动
     * - groundY（地面垂直基准）仅在「稳定站立」时低速跟随 → 保证跳/蹲判定不死锁
     * - headStandH（站立鼻尖距地面高度）同样仅在稳定站立时更新
     */
    _updateRefs(lm, force) {
      if (!lm || !lm.length) return null;
      // 同一帧骨架只平滑一次（_pointPos/_inside 每帧会调用多次）
      if (!force && lm === this._refLm && this._ref) return this._ref;
      const ankleMid = this._joint('ankleMid', lm);
      if (!ankleMid) return null;
      // 段内锁定模式：锚点与躯干高冻结，只跟随整体平移，杜绝局部动作抖动带跑奖励圈
      if (!force && this._phaseLock) return this._lockedRef(lm, ankleMid);
      const sh = this._joint('shoulderMid', lm);
      const hip = this._joint('hipMid', lm);
      const la = this._joint(J.LA, lm), ra = this._joint(J.RA, lm);
      const nose = this._joint(J.NOSE, lm);
      const sl = this._joint(J.LS, lm), sr = this._joint(J.RS, lm);
      if (!sh || !hip || !sl || !sr) return null;
      const torsoBase = { x: (sh.x + hip.x) / 2, y: (sh.y + hip.y) / 2 };
      const rawTh = hip.y - sh.y;
      const baseline = this._bodyH || (this._ref && this._ref.torsoH) || REF_TORSO_H;
      const th = clamp(Number.isFinite(rawTh) && rawTh > 0 ? rawTh : baseline, TH_MIN, TH_MAX);
      const boundedTh = clamp(th, baseline * 0.75, baseline * 1.25);

      const old = this._ref;
      const sm = (nowVal, prevVal, a) => {
        if (force || !old || prevVal == null) return nowVal;
        if (typeof nowVal === 'object') {
          return { x: lerp(prevVal.x, nowVal.x, a), y: lerp(prevVal.y, nowVal.y, a) };
        }
        return lerp(prevVal, nowVal, a);
      };
      // 躯干与肩点做轻量 EMA 平滑：消除单帧检测抖动，保证 200ms 保持判定稳定，
      // 同时每帧持续跟随真人整体移动（无校准锁定）。
      const SMOOTH = 0.45;
      // force（校准站立基准 / 稳定站立帧标定）恒用校准站立躯干高，
      // 绝不取当下蹲/跳姿态被压缩的 hip.y - sh.y
      const torsoH = force ? clamp(baseline, TH_MIN, TH_MAX) : sm(boundedTh, old && old.torsoH, 0.35);
      const torsoBaseS = sm(torsoBase, old && old.torsoBase, SMOOTH);
      const shoulderLS = sm(sl, old && old.shoulderL, SMOOTH);
      const shoulderRS = sm(sr, old && old.shoulderR, SMOOTH);
      const shoulderMidS = sm(sh, old && old.shoulderMid, SMOOTH);
      const hipMidS = sm(hip, old && old.hipMid, SMOOTH);
      // 稳定站立判据：踝贴地（接近既有地面 y）且髋处于正常站立高度，未明显下蹲
      const groundY0 = (force || !old) ? ankleMid.y : old.groundY;
      // 站立判据一律以校准站立基线为尺子，避免下蹲压小 torsoH 后把蹲姿误判成站立
      const nearGround = Math.abs(ankleMid.y - groundY0) < 0.18 * baseline;
      const notSquatting = (hip.y - sh.y) > 0.88 * baseline;
      const stableStand = nearGround && notSquatting;
      const groundY = (force || !old)
        ? ankleMid.y
        : (stableStand ? lerp(old.groundY, ankleMid.y, 0.04) : old.groundY);
      const groundX = sm(ankleMid.x, old && old.groundX, SMOOTH);
      const headH = nose ? clamp((groundY - nose.y) / torsoH, 1.8, 4.0) : 2.9;
      const headStandH = (force || !old)
        ? headH
        : (stableStand && nose ? lerp(old.headStandH, headH, 0.02) : old.headStandH || 2.9);
      // 站立鼻尖 y：跳跃圈以此为准向下倒推（圈下沿恒在站立鼻尖上方 headLift*th），
      // 稳定站立时低速跟随，消除「校准低头 / 游戏抬头」造成的站立误触
      const noseStandY = (force || !old)
        ? (nose ? nose.y : groundY0 - headStandH * baseline)
        : (stableStand && nose ? lerp(old.noseStandY != null ? old.noseStandY : nose.y, nose.y, 0.04)
          : (old.noseStandY != null ? old.noseStandY : (nose ? nose.y : groundY - headStandH * torsoH)));
      // 脚部用阶段内固定的站立基线躯干高（不随实时 torsoH 抖动）；
      // 抬升量在 _inside/_pointPos 中按「实时双脚较低者 - 该脚踝」计算，
      // 与段内锁定/躯干起伏完全解耦，站立脚恒为 0。
      const footTh = clamp(this._bodyH || baseline, TH_MIN, TH_MAX);

      this._ref = {
        torsoH,
        torsoBase: torsoBaseS,
        torsoRaw: torsoBase,
        shoulderMid: shoulderMidS,
        shoulderL: shoulderLS,
        shoulderR: shoulderRS,
        hipMid: hipMidS,
        ankleMid,
        ankleL: finitePt(la),
        ankleR: finitePt(ra),
        groundX,
        groundY,
        headStandH,
        noseStandY,
        footTh,
      };
      this._scale = clamp(torsoH / REF_TORSO_H, SCALE_MIN, SCALE_MAX);
      this._refLm = lm;
      // 仅稳定站立帧才标定段内锁定基准；下蹲/跳跃/抬臂姿态一律不标定，
      // 避免把蹲姿的地面、肩点和压缩躯干高写进整段奖励区
      if (this._phaseLockPending && !force && stableStand) {
        const fresh = this._updateRefs(lm, true);
        this._phaseLock = this._snapshotRef(fresh || this._ref);
        this._phaseLockPending = false;
        this._shiftX = 0;
        this._shiftY = 0;
      }
      return this._ref;
    },

    /** 提取可平移的骨架基准快照（点坐标做浅拷贝，避免后续被实时帧污染） */
    _snapshotRef(ref) {
      const s = Object.assign({}, ref);
      const pts = ['torsoBase','torsoRaw','shoulderMid','shoulderL','shoulderR','hipMid','ankleMid','ankleL','ankleR','groundX'];
      pts.forEach(k => { if (s[k] && typeof s[k] === 'object') s[k] = { x: s[k].x, y: s[k].y }; });
      return s;
    },

    /** 段内锁定基准 + 整体位移：只跟双脚中点的平滑位移，不跟肩/躯干高变化 */
    _lockedRef(lm, ankleMid) {
      const lock = this._phaseLock;
      const tx = ankleMid.x - lock.ankleMid.x;
      const ty = ankleMid.y - lock.ankleMid.y;
      // 站立判据用校准站立基线，而非段内锁定的 torsoH，防止下蹲时被误判为站立
      const standTh = this._bodyH || lock.torsoH;
      const nearGround = Math.abs(ty - this._shiftY) < 0.18 * standTh;
      const hip = this._joint('hipMid', lm), sh = this._joint('shoulderMid', lm);
      // 真机含胸下蹲时肩髋纵向距仅降到 ~0.89 standTh，单靠 torso 比例会误判为站立；
      // 叠加「髋到地面高度比」判据（下蹲 ~0.32、站立 ~1.0），确保下蹲期间冻结跟随
      const standHg = (lock.hipMid && lock.ankleMid) ? (lock.ankleMid.y - lock.hipMid.y) : 0;
      const curHg = (hip && ankleMid) ? (ankleMid.y - hip.y) : 0;
      const heightRatio = standHg > 0 ? curHg / standHg : 1;
      const notSquatting = (hip && sh)
        ? ((hip.y - sh.y) > 0.88 * standTh && heightRatio > 0.86)
        : true;
      // 水平与垂直位移都只在稳定站立时跟随，下蹲/跳跃时冻结：
      // 下蹲时双脚常前后挪动，若水平继续跟随会把「手臂伸展」等锚定躯干的圈整体带偏
      if (nearGround && notSquatting) {
        this._shiftX = lerp(this._shiftX, tx, 0.45);
        this._shiftY = lerp(this._shiftY, ty, 0.04);
      }
      // 死区：微小抖动不平移圈
      const dx = Math.abs(this._shiftX) < 0.008 ? 0 : this._shiftX;
      const dy = Math.abs(this._shiftY) < 0.008 ? 0 : this._shiftY;
      const s = this._snapshotRef(lock);
      const pts = ['torsoBase','torsoRaw','shoulderMid','shoulderL','shoulderR','hipMid','ankleMid','ankleL','ankleR','groundX'];
      pts.forEach(k => { if (s[k] && typeof s[k] === 'object') { s[k].x += dx; s[k].y += dy; } });
      s.groundY = lock.groundY + dy;
      // 稳定站立时跟随真实鼻尖，下蹲/跳跃时冻结：保证跳跃圈始终相对站立鼻尖定位
      const nose = this._joint(J.NOSE, lm);
      const baseNoseY = lock.noseStandY != null ? lock.noseStandY : (nose ? nose.y : s.groundY - 2.9 * lock.torsoH);
      s.noseStandY = (nearGround && notSquatting && nose)
        ? lerp(baseNoseY, nose.y, 0.04) + dy : baseNoseY + dy;
      this._ref = s;
      this._scale = clamp(lock.torsoH / REF_TORSO_H, SCALE_MIN, SCALE_MAX);
      this._refLm = lm;
      return this._ref;
    },

    /** 返回关节坐标（真人镜像骨架系） */
    _joint(index, lm) {
      if (!lm) return null;
      if (index === 'hipMid') {
        const a = finitePt(lm[J.LH]), b = finitePt(lm[J.RH]);
        return (a && b) ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : null;
      }
      if (index === 'shoulderMid') {
        const a = finitePt(lm[J.LS]), b = finitePt(lm[J.RS]);
        return (a && b) ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : null;
      }
      if (index === 'ankleMid') {
        const a = finitePt(lm[J.LA]), b = finitePt(lm[J.RA]);
        return (a && b) ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : (a || b || null);
      }
      return finitePt(lm[index]);
    },

    /** 锚点基准（每帧跟随当前真人骨架） */
    _anchorOf(p, ref) {
      if (p.anchor === 'shoulderL') return ref.shoulderL;
      if (p.anchor === 'shoulderR') return ref.shoulderR;
      if (p.anchor === 'ground') return { x: ref.groundX, y: ref.groundY };
      if (p.anchor === 'footL' || p.anchor === 'footR') {
        // 脚部区域：x 实时跟随对应踝关节，y 锚躯干基准 → 抬脚高度判定、水平无漂移
        const ankle = p.anchor === 'footL' ? ref.ankleL : ref.ankleR;
        return { x: (ankle || ref.ankleMid).x, y: ref.torsoRaw.y };
      }
      return ref.torsoBase;
    },

    /** 单个奖励区域的实际几何（归一化屏幕坐标；s = 当前躯干高） */
    _pointPos(p, lm) {
      const ref = this._updateRefs(lm);
      if (!ref) return null;
      const base = this._anchorOf(p, ref);
      const isFoot = p.footLift != null;
      const tune = isFoot ? footTuning(this._activeAction) : null;
      const th = isFoot ? ref.footTh : ref.torsoH;
      let dy = p.dy;
      if (p.headLift != null) {
        // 高点：圈下沿恒在「站立鼻尖 - headLift*th」，即必须真跳抬升 headLift*th 才进圈；
        // 以实时跟随的 noseStandY 为基准，校准低头/游戏抬头不会让站立鼻尖误触
        dy = (ref.noseStandY - base.y) / th - (p.headLift + p.ry);
      } else if (isFoot) {
        // 脚点：用实时站立脚高（当前双脚较低者）推导，与判定同源；
        // 视觉圈 [footLift-ry, footLift+ry] 严格等于抬升判定区间 [minLift, maxLift]
        const la = this._joint(J.LA, lm), ra = this._joint(J.RA, lm);
        const standY = (la && ra) ? Math.max(la.y, ra.y) : ref.groundY;
        dy = (standY - base.y) / th - tune.footLift;
      }
      const rawX = base.x + p.dx * th;
      const rawY = base.y + dy * th;
      // 竖屏宽高比补偿：rx/ry 同乘归一化躯干高，绘制时分别乘 w/h，
      // 导致横向半径被压扁成竖长椭圆；按画布高/宽比放大 rx（上限 1.45 防相邻圈重叠）
      const rxAspect = clamp(this._aspect || 1, 1, 1.45);
      const ryPx = (isFoot ? tune.ry : p.ry) * th;
      // 跳跃高点圈贴屏幕顶部：仅留极小上沿边距，避免夹取把圈压低到站立鼻尖附近
      const yMin = p.headLift != null ? 0.004 + ryPx * 0.35 : 0.02;
      const yMax = p.headLift != null ? 0.98 - ryPx : 0.98;
      return {
        x: clamp(rawX, 0.02, 0.98),
        y: clamp(rawY, yMin, yMax),
        s: th,
        rx: p.rx * th * rxAspect,
        ry: ryPx,
      };
    },

    /** 关节是否进入椭圆（归一距 ≤ 1）；脚点按实时双脚高度差判定 */
    _inside(p, lm) {
      const ref = this._updateRefs(lm);
      if (!ref) return false;
      const joint = this._joint(p.joint, lm);
      if (!joint) return false;
      if (p.footLift != null) {
        const la = this._joint(J.LA, lm), ra = this._joint(J.RA, lm);
        if (!la || !ra) return false;
        // 抬升量 = 当前双脚较低者 - 该脚踝（躯干项自动抵消）；
        // 与段内锁定基准完全解耦，站立脚恒为 0，身体起伏/取景缩放不会误触
        const lift = (Math.max(la.y, ra.y) - joint.y) / ref.footTh;
        const tune = footTuning(this._activeAction);
        return lift >= tune.minLift && lift <= tune.maxLift;
      }
      // 跳跃：鼻尖相对站立基准抬升 headLift*th，且双脚必须真正离地 ≥0.12*footTh；
      // 仅抬头/伸颈/踮脚把鼻子抬高而脚未离地时一律不得分
      if (p.headLift != null) {
        const lift = (ref.noseStandY - joint.y) / ref.torsoH;
        if (lift < p.headLift) return false;
        const la = this._joint(J.LA, lm), ra = this._joint(J.RA, lm);
        if (!la || !ra) return false;
        const footLift = (ref.groundY - Math.max(la.y, ra.y)) / ref.footTh;
        if (footLift < 0.12) return false;
      }
      const pos = this._pointPos(p, lm);
      if (!pos) return false;
      const dx = (joint.x - pos.x) / pos.rx;
      const dy = (joint.y - pos.y) / pos.ry;
      return dx * dx + dy * dy <= 1;
    },

    // ── 出框保护（与奖励区域独立，保持校准站位判定）────────────────
    zoneDelta(lm) {
      const safe = { dx: 0, dy: 0, inside: true };
      const lay = this._zoneLayout;
      if (!lay || !lay.ankleMid || !lm || !lm.length) return safe;
      const mid = this._joint('ankleMid', lm);
      if (!mid) return safe;
      const dx = mid.x - lay.ankleMid.x;
      const dy = mid.y - lay.ankleMid.y;
      const inside = (dx * dx) / (ZONE_RX * ZONE_RX) + (dy * dy) / (ZONE_RY * ZONE_RY) <= 1;
      if (!inside) {
        const len = Math.hypot(dx, dy) || 1;
        const ax = Math.abs(dx) / ZONE_RX, ay = Math.abs(dy) / ZONE_RY;
        const text = ax >= ay
          ? (dx < 0 ? '请往右移一点，回到活动区域' : '请往左移一点，回到活动区域')
          : (dy > 0 ? '请往后退一点，回到活动区域' : '请往前走一点，回到活动区域');
        this._zoneDir = { x: -dx / len, y: -dy / len, text };
      } else {
        this._zoneDir = null;
      }
      return { dx, dy, inside };
    },

    inZone(lm) { return this.zoneDelta(lm).inside; },

    // ── 阶段控制 ────────────────────────────────────────────────
    beginPhase(action, durationSec, torsoH) {
      this.setBodyScale(torsoH);
      // 段内锁定基准：直接沿用校准站立基准 _standRef，段内冻结锚点/躯干高/半径。
      // 若尚无 _standRef（未走 lockLayout），则退化为「首个稳定站立帧」标定。
      this._phaseLock = this._standRef ? this._snapshotRef(this._standRef) : null;
      this._phaseLockPending = !this._phaseLock;
      this._refLm = null;   // 清同帧短路缓存，保证首帧重算并标定
      this._shiftX = 0;
      this._shiftY = 0;
      this._activeAction = action || null;
      this._activeGroup = null;
      Object.keys(GROUPS).forEach(k => {
        if (GROUPS[k].actions.indexOf(action) >= 0) this._activeGroup = k;
      });
      this._phaseHits = 0;
      this._lastRewardAt = this._now || 0;
      this._lastMissAt = 0;
      const cd = this._activeGroup ? this._cooldownFor(this._activeGroup, this._activeAction) : 1;
      // 每次命中都要经历散花淡出 + 间隔，期望次数按完整周期估算
      const t = this._cycleTiming(this._activeAction);
      const cycleSec = t.fade + t.reappear + cd;
      this._phaseExpected = durationSec ? Math.max(1, Math.floor(durationSec / cycleSec)) : 0;
      this._resetGroupState();
      this._cycle = this._activeGroup
        ? { group: this._activeGroup, phase: 'shown', start: this._now || 0 }
        : null;
      this._petals.length = 0;
    },

    _resetGroupState() {
      POINTS.forEach(p => {
        this._state[p.id] = freshPointState();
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
        const cd = group ? this._cooldownFor(group, seg.action) : 1;
        const t = this._cycleTiming(seg.action);
        return sum + Math.max(1, Math.floor((seg.duration || 1) / (t.fade + t.reappear + cd)));
      }, 0);
    },

    _cycleTiming(action) {
      if (action === A.WALK || action === A.RUN) {
        const t = footTuning(action);
        return { fade: t.fade, reappear: t.reappear };
      }
      return { fade: FADE_SEC, reappear: REAPPEAR_SEC };
    },

    _cooldownFor(groupKey, action) {
      if (groupKey === 'foot') return footTuning(action).cooldown;
      return GROUPS[groupKey].cooldown;
    },

    _windowFor(groupKey, action) {
      if (groupKey === 'foot') return footTuning(action).window;
      return GROUPS[groupKey].window || 0.25;
    },

    _emit(info) {
      this._phaseHits += 1;
      this._totalHits += 1;
      this._lastRewardAt = this._now;
      if (this.onReward) this.onReward(info);
    },

    /** 触发天女散花：区域进入 1s 淡出，同时生成暖金光点粒子 */
    _startScatter(lm, ps) {
      const now = this._now;
      this._cycle = { group: this._activeGroup, phase: 'fading', start: now };
      const boxes = ps.map(p => this._pointPos(p, lm)).filter(Boolean);
      if (!boxes.length) return;
      // 多点组合时围绕所有命中区域的联合包围盒散花
      const minX = Math.min.apply(null, boxes.map(b => b.x - b.rx));
      const maxX = Math.max.apply(null, boxes.map(b => b.x + b.rx));
      const minY = Math.min.apply(null, boxes.map(b => b.y - b.ry));
      const maxY = Math.max.apply(null, boxes.map(b => b.y + b.ry));
      const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
      const rx = (maxX - minX) / 2, ry = (maxY - minY) / 2;
      for (let i = 0; i < PETAL_COUNT; i++) {
        const ang = Math.random() * Math.PI * 2;
        const rad = Math.sqrt(Math.random());
        const px = cx + Math.cos(ang) * rx * rad;
        const py = cy + Math.sin(ang) * ry * rad;
        const spd = 55 + Math.random() * 170;
        this._petals.push({
          x: px, y: py,
          vx: Math.cos(ang) * spd + (Math.random() - 0.5) * 45,
          vy: Math.sin(ang) * spd * 0.55 - (65 + Math.random() * 130),
          r: 1.4 + Math.random() * 2.8,
          born: now,
          life: this._cycleTiming(this._activeAction).fade,
          tone: i % 3,   // 0 香槟金 / 1 暖金 / 2 亮金白
        });
      }
    },

    /** 每帧更新：200ms 保持判定 + 散花状态机 + 未命中提示 */
    update(lm, action, dt) {
      this._now = this._timeSec();
      if (lm && lm.length) this._lastLm = lm;
      // 玩家整体移出出框保护椭圆后，回到框内以校准站立基准重新锁定；
      // 绝不能因为当下处于下蹲姿态就等「稳定站立帧」再标定，否则下蹲→上举换段
      // 会按下蹲姿势绘制奖励圈（锚点/躯干高/半径全被蹲姿污染）。
      if (lm && lm.length && this._phaseLock && !this.inZone(lm)) {
        this._phaseLock = this._standRef ? this._snapshotRef(this._standRef) : null;
        this._phaseLockPending = !this._phaseLock;
        this._shiftX = 0;
        this._shiftY = 0;
      }
      this._updateRefs(lm);
      // 清理飘落完毕的光点
      this._petals = this._petals.filter(pt => this._now - pt.born < pt.life);
      if (!lm || !lm.length || !this._activeGroup) return;
      if (action && action !== this._activeAction) this._activeAction = action;

      const group = GROUPS[this._activeGroup];
      const required = group.required;

      // ── 散花状态机：shown → fading → hidden → shown（跑段周期更短）──
      if (!this._cycle || this._cycle.group !== this._activeGroup) {
        this._cycle = { group: this._activeGroup, phase: 'shown', start: this._now };
      }
      const cyc = this._cycle;
      const fade = this._cycleTiming(this._activeAction).fade;
      const reappear = this._cycleTiming(this._activeAction).reappear;
      if (cyc.phase === 'fading' && this._now - cyc.start >= fade) {
        cyc.phase = 'hidden';
        cyc.start = this._now;
      } else if (cyc.phase === 'hidden' && this._now - cyc.start >= reappear) {
        cyc.phase = 'shown';
        cyc.start = this._now;
        this._resetGroupState();
        this._lastRewardAt = this._now;
      }
      if (cyc.phase !== 'shown') return;

      // ── 沿用现有动作到位判定 + 连续保持 ──────────────────
      const pending = [];
      POINTS.forEach(p => {
        const s = this._state[p.id];
        const isActive = required.indexOf(p.id) >= 0;
        const inside = isActive ? this._inside(p, lm) : false;

        if (inside) {
          if (s.holdSince == null) s.holdSince = this._now;
          // 跳跃腾空窗口常仅 1~2 帧，已用「鼻尖抬升 + 双脚离地」双条件防误触，单帧到位即命中；
          // 快跑抬脚、三式上举与双臂平举双腕同步停留更短，放宽到 120ms；其余 200ms
          const holdSec = this._activeAction === A.JUMP ? 0
            : (QUICK_HOLD_ACTIONS.indexOf(this._activeAction) >= 0 ? QUICK_HOLD_SEC : HOLD_SEC);
          s.held = (this._now - s.holdSince) >= holdSec;
        } else {
          s.holdSince = null;
          s.held = false;
        }

        if (!s.held && this._now >= s.cooldownUntil) s.armed = true;
        if (s.held && !s.triggered && s.armed) {
          s.armed = false;
          s.triggered = true;
          s.lastHitAt = this._now;
          pending.push(p.id);
        }
        if (!s.held) s.triggered = false;
        s.inside = inside;
      });

      if (pending.length) {
        let emitted = false;
        if (required.length === 1) {
          const p = POINTS.find(x => x.id === pending[0]);
          const pos = this._pointPos(p, lm) || { x: 0.5, y: 0.5 };
          this._emit({ action: this._activeAction, point: p.id, label: p.label, x: pos.x, y: pos.y, count: 1 });
          this._state[p.id].cooldownUntil = this._now + this._cooldownFor(this._activeGroup, this._activeAction);
          emitted = true;
        } else {
          const times = required.map(id => this._state[id].lastHitAt);
          const window = this._windowFor(this._activeGroup, this._activeAction);
          if (times.every(t => t > 0) && Math.max.apply(null, times) - Math.min.apply(null, times) <= window) {
            const ps = POINTS.filter(x => required.indexOf(x.id) >= 0);
            const boxes = ps.map(x => this._pointPos(x, lm)).filter(Boolean);
            this._emit({
              action: this._activeAction,
              point: ps.map(x => x.id).join('+'),
              label: ps.map(x => x.label).join('+'),
              x: boxes.length ? boxes.reduce((a, b) => a + b.x, 0) / boxes.length : 0.5,
              y: boxes.length ? boxes.reduce((a, b) => a + b.y, 0) / boxes.length : 0.5,
              count: ps.length,
            });
            required.forEach(id => { this._state[id].cooldownUntil = this._now + this._cooldownFor(this._activeGroup, this._activeAction); });
            emitted = true;
          }
        }
        if (emitted) {
          const ps = POINTS.filter(p => required.indexOf(p.id) >= 0);
          this._startScatter(lm, ps);
          return;
        }
      }

      // 未命中提示：2.5s 无奖励，4s 节流
      if (this._now - this._lastRewardAt > 2.5 && this._now - this._lastMissAt > 4) {
        this._lastMissAt = this._now;
        if (this.onMiss) this.onMiss(this._activeAction, MISS_HINT[this._activeAction] || '碰到发光的区域');
      }

      // 错误触碰：5s 节流
      if (this._now - this._lastWrongAt > 5) {
        const wrong = POINTS.find(p => required.indexOf(p.id) < 0 && this._inside(p, lm));
        if (wrong) {
          this._lastWrongAt = this._now;
          if (this.onWrongPoint) this.onWrongPoint(this._activeAction);
        }
      }
    },

    // ===== 暖金流光罗盘能量阵（Canvas 2D 矢量，纯绘制）=====
    _drawCompassArray(ctx, x, y, rx, ry, t, opt) {
      const hot = !!(opt && opt.hot);
      const compact = !!(opt && opt.compact);
      const fade = (opt && opt.fade) != null ? opt.fade : 1;
      const cooldownRatio = (opt && opt.cooldownRatio) || 0;
      const R = Math.min(rx, ry);
      const k = clamp(R / 34, 0.55, 1.15);
      const spin = hot ? 2.5 : 1;
      const outerA = t * 0.6 * spin;
      const innerA = -t * 0.3 * spin;
      const anchorW = compact ? 2.2 : 5 * k;
      const mainW = compact ? 1.8 : 2.5 * k;
      const blur = compact ? 3 : (hot ? 20 : 14 * k);

      ctx.save();
      ctx.globalAlpha = clamp(fade, 0, 1);
      ctx.translate(x, y);

      // ① 琥珀锚边 + 暖金琉璃底盘
      ctx.strokeStyle = 'rgba(120,53,15,0.7)';
      ctx.lineWidth = anchorW;
      ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();

      ctx.save();
      ctx.scale(Math.max(rx, 1), Math.max(ry, 1));
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      g.addColorStop(0, hot ? 'rgba(254,240,138,0.36)' : 'rgba(251,191,36,0.28)');
      g.addColorStop(1, hot ? 'rgba(245,158,11,0.06)' : 'rgba(245,158,11,0.04)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(0, 0, 1, 0, Math.PI * 2); ctx.fill();
      ctx.restore();

      // ② 外圈四象限旋转流光轨
      ctx.save();
      ctx.shadowColor = 'rgba(251,191,36,0.85)';
      ctx.shadowBlur = blur;
      ctx.strokeStyle = hot ? '#FEF08A' : '#FBBF24';
      ctx.lineWidth = mainW;
      ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();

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

      // ③ 双叠八角星几何阵 + 四方位菱形刻度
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
      const ds = compact ? 2.6 : 4.2 * k;
      ctx.fillStyle = hot ? '#FFFFFF' : '#FDE047';
      [[0, -ry], [rx, 0], [0, ry], [-rx, 0]].forEach(d => {
        const px = d[0], py = d[1];
        ctx.beginPath();
        ctx.moveTo(px, py - ds);
        ctx.lineTo(px + ds * 0.72, py);
        ctx.lineTo(px, py + ds);
        ctx.lineTo(px - ds * 0.72, py);
        ctx.closePath(); ctx.fill();
      });

      // ④ 中心呼吸光核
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

      // 冷却读秒弧
      if (cooldownRatio > 0) {
        ctx.strokeStyle = 'rgba(253,224,71,0.9)';
        ctx.lineWidth = compact ? 2 : 2.8 * k;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * cooldownRatio);
        ctx.stroke();
      }
      ctx.restore();
    },

    /** 绘制散花光点：初速外扩 + 重力飘落 + 淡出 */
    _drawPetals(ctx, w, h) {
      const TONES = ['#FFF7D6', '#FDE047', '#FBBF24'];
      for (let i = 0; i < this._petals.length; i++) {
        const pt = this._petals[i];
        const age = this._now - pt.born;
        const alpha = clamp(1 - age / pt.life, 0, 1);
        if (alpha <= 0) continue;
        const px = (pt.x * w) + pt.vx * age;
        const py = (pt.y * h) + pt.vy * age + 0.5 * PETAL_GRAVITY * age * age;
        const r = pt.r * (0.6 + 0.4 * alpha);
        ctx.save();
        ctx.globalAlpha = alpha * 0.9;
        // 柔和暖金光晕（双层圆，避免移动端 shadowBlur 高开销）
        ctx.fillStyle = 'rgba(251,191,36,' + (0.22 * alpha).toFixed(3) + ')';
        ctx.beginPath(); ctx.arc(px, py, r * 2.6, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = TONES[pt.tone];
        ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
    },

    /** 绘制到独立 reward-canvas（镜像真人画面与骨架之上） */
    draw(canvas, w, h) {
      if (!canvas || !(w > 0) || !(h > 0)) return;
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      this._aspect = h / w;
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, w, h);
      this._now = this._timeSec();

      // 出框保护椭圆：中心为校准站位的真人双踝中点（不依赖 3D 模型）
      if (this._zoneLayout && this._zoneLayout.ankleMid) {
        const c = this._zoneLayout.ankleMid;
        const zx = c.x * w, zy = c.y * h;
        const rx = ZONE_RX * w, ry = ZONE_RY * h;
        const inside = this._zoneInside;
        ctx.save();
        ctx.strokeStyle = inside ? 'rgba(34,211,238,0.85)' : 'rgba(248,113,113,0.95)';
        ctx.fillStyle = inside ? 'rgba(34,211,238,0.06)' : 'rgba(248,113,113,0.10)';
        ctx.lineWidth = inside ? 2 : 3;
        ctx.setLineDash(inside ? [10, 8] : [6, 5]);
        ctx.beginPath(); ctx.ellipse(zx, zy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill(); ctx.stroke();
        ctx.setLineDash([]);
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

      // 奖励区域：按散花状态机淡出 / 隐藏 / 重现
      const lm = this._lastLm
        || (MF.Game && MF.Game._skeleton)
        || (MF.App && MF.App.pose && MF.App.pose.lastLandmarks)
        || null;
      if (this._activeGroup && lm) {
        const group = GROUPS[this._activeGroup];
        const cyc = this._cycle;
        const fade = (!cyc || cyc.phase === 'shown') ? 1
          : cyc.phase === 'fading' ? clamp(1 - (this._now - cyc.start) / this._cycleTiming(this._activeAction).fade, 0, 1)
          : 0;
        if (fade > 0.01) {
          const t = this._now;
          const placed = [];
          POINTS.forEach(p => {
            if (group.required.indexOf(p.id) < 0) return;
            const pos = this._pointPos(p, lm);
            if (!pos) return;
            placed.push({ p, x: pos.x * w, y: pos.y * h, rx: pos.rx * w, ry: pos.ry * h });
          });
          placed.forEach((q, idx) => {
            const s = this._state[q.p.id];
            const hot = !s.armed || s.inside;
            const compact = placed.some((o, j) => j !== idx &&
              Math.hypot(o.x - q.x, o.y - q.y) < (q.rx + o.rx) * 0.65);
            let cooldownRatio = 0;
            if (!s.armed && s.cooldownUntil > this._now) {
              const total = this._cooldownFor(this._activeGroup, this._activeAction);
              cooldownRatio = clamp((s.cooldownUntil - this._now) / total, 0, 1);
            }
            this._drawCompassArray(ctx, q.x, q.y, q.rx, q.ry, t, {
              hot, compact, fade, cooldownRatio,
            });
          });
        }
      }

      this._drawPetals(ctx, w, h);
    },
  };

  MF.RewardPoints = RewardPoints;
  if (MF.usePointRewards === undefined) MF.usePointRewards = true;
  RewardPoints.reset();
})(typeof window !== 'undefined' ? window : globalThis);
