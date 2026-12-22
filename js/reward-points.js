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

  // ★ 活动区域（2026-12-21）：校准站位为中心，双脚踝必须留在框内。
  //   出框 → 暂停（模型回待机 + 时间线冻结 + 语音），回框 → 自动恢复。
  //   目的：真人整体走位会让「真人骨架坐标」与「已固定点位」错位，用看门保证判定前提成立。
  const ZONE_HALF_X = 0.12, ZONE_HALF_Y = 0.10;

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
   * ★ 镜像：模型已改为与真人对镜（真人左臂 → 模型右臂），
   *   故「模型左侧」= 屏幕 x 偏大的一侧（实测 LS x=0.570 > RS x=0.392）。
   *   下面模型左半边的点位 dx 取【正】，右半边取【负】。
   *
   * 坐标系：dx/dy 是相对躯干基准的归一化偏移，rx/ry 是命中半径。
   * ★ 这些数值是【参考体型 torsoH=0.133 下】的相对量；运行时由 setBodyScale()
   *   按当前站立躯干高缩放【torso 锚点】的偏移与半径，保证不同站距下判定一致。
   *   ground 锚点（跳/蹲）保持原尺寸：真机两档已验证可命中，放大会把高点顶出画面。
   * 所有数值由真机采集的真实几何 + 人体比例推导，
   * 校验脚本：tools/qa/verify-point-layout.cjs（离线，零浏览器零真人）。
   */
  const POINTS = [
    // ── 单手举类：腕举到头顶略上方，靠近中线 ──────────────────────────
    { id: 'leftUpper',  group: 'leftUpper',  anchor: 'torso', joint: J.LW,   dx:  0.028, dy: -0.171, rx: 0.065, ry: 0.060, label: '左上点' },
    { id: 'rightUpper', group: 'rightUpper', anchor: 'torso', joint: J.RW,   dx: -0.028, dy: -0.171, rx: 0.065, ry: 0.060, label: '右上点' },

    // ── 双手举类（2026-12-21）：独立点位，用坐标捕获反推真机手腕实际位置定标。
    //    坐标捕获实测双手举过头那一帧手腕在参考体型 base±0.12 / dy≈-0.085
    //    （左手 dx=0.114/dy=-0.085、右手 dx=-0.129/dy=-0.080）。
    //    ★ 之前 dx=±0.170/dy=-0.171 是错的：手腕没那么外、也没那么高，
    //      点被顶到手腕上方 0.086 → 永远够不到（产品口径 minDist 1.4）。
    //    点位贴到手腕可达位置 dx=±0.12/dy=-0.09，半径略放宽容忍左右不对称。
    //    单手举点位保持不变，互不影响。
    // ★ ry 必须收紧到 0.028：双手举过头时手腕相对站立位纵向只抬高 ~0.044、横向几乎不动，
    //   ry=0.070 时站立就命中（距离 0.70）；ry=0.028 时站立 1.73/1.12 不误触、举手 0.19/0.35 命中。
    { id: 'bothLeftUp',  group: 'bothUpper', anchor: 'torso', joint: J.LW,   dx:  0.120, dy: -0.090, rx: 0.080, ry: 0.028, label: '双左上点' },
    { id: 'bothRightUp', group: 'bothUpper', anchor: 'torso', joint: J.RW,   dx: -0.120, dy: -0.090, rx: 0.080, ry: 0.028, label: '双右上点' },

    // ── 展臂类：腕平举到体侧外。必须够外，否则站着（手贴身）就已命中 ──
    { id: 'leftSide',   group: 'sidePair',   anchor: 'torso', joint: J.LW,   dx:  0.200, dy: -0.054, rx: 0.070, ry: 0.060, label: '左侧点' },
    { id: 'rightSide',  group: 'sidePair',   anchor: 'torso', joint: J.RW,   dx: -0.185, dy: -0.054, rx: 0.070, ry: 0.060, label: '右侧点' },

    // ── 脚部类：踝上提 ~0.19 的位置（原地走/跑抬脚幅度） ───────────────
    // ★ 2026-12-22 修正：切到真人骨架系（dx 符号由模型坐标系转为真人镜像坐标系）
    //   真人左踝在屏幕左侧 → 左脚点 dx 取负，右脚点 dx 取正
    //   两脚点间距 ~45px（模型投影 24px），站立不误触，抬脚扫过才能命中
    { id: 'leftFoot',   group: 'foot',       anchor: 'torso', joint: J.LA,   dx: -0.050, dy:  0.192, rx: 0.030, ry: 0.055, label: '左脚点' },
    { id: 'rightFoot',  group: 'foot',       anchor: 'torso', joint: J.RA,   dx:  0.021, dy:  0.192, rx: 0.030, ry: 0.055, label: '右脚点' },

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
    bothUpper:  { actions: [A.BOTHRAISE],  required: ['bothLeftUp','bothRightUp'], cooldown: 0.50, window: 0.20 },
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
    _layout: null,             // { torsoBase, groundBase, scale, ankleMid }
    _zoneInside: true,         // 最近一帧双脚踝是否在活动区域内（供 draw 上色）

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
      this._layout = {
        torsoBase: { x: torsoBase.x, y: torsoBase.y },
        groundBase: { x: groundBase.x, y: groundBase.y },
        scale: this._scale || 1,
        ankleMid: { x: ankleMid.x, y: ankleMid.y },
      };
      this._zoneInside = true;
      return true;
    },

    /**
     * ★ 双脚踝是否仍在活动区域内（2026-12-21）
     * 判定用真人骨架双踝中点，与 lockLayout 锁定的站位比。
     * 横向 |dx|<=ZONE_HALF_X 且纵向 |dy|<=ZONE_HALF_Y 视为在区域内。
     * 无布局（未锁定）时恒为 true，避免校准前误暂停。
     */
    inZone(lm) {
      const lay = this._layout;
      if (!lay || !lay.ankleMid) return true;
      if (!lm || !lm.length) return true;  // 骨架瞬时丢失不算离开（防止一帧抖动误暂停）
      const la = this._joint(J.LA, lm), ra = this._joint(J.RA, lm);
      if (!la && !ra) return true;
      const mid = (la && ra) ? { x: (la.x + ra.x) / 2, y: (la.y + ra.y) / 2 } : (la || ra);
      const dx = mid.x - lay.ankleMid.x;
      const dy = mid.y - lay.ankleMid.y;
      return Math.abs(dx) <= ZONE_HALF_X && Math.abs(dy) <= ZONE_HALF_Y;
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
     * 脚部（foot group）专用：走真人原始骨架；
     * 其它 7 组继续走 3D 模型投影，保持现有手感。
     *   - 脚部：模型投影双踝只隔 24px，判定椭圆 52px → 必然重叠；
     *     切到真人骨架（97px 间距）才能分离。
     *   - 其它组：已在 fixture 下调参，站立不误触，模型系方案可行。
     *   判定与模型解耦：模型只做视觉同步，命中只看真人。
     */
  _joint(index, lm) {
    const a = MF.GLBAvatar;
    const useModel = a && typeof a.landmarkScreen === 'function' && a.isReady && a.isReady() && a._visible;
    const isFoot = [J.LA, J.RA].includes(index);
    if (useModel && !isFoot) {
      const s = a.landmarkScreen(index);
      if (s) return s;
    }
    // 兜底：无模型/未 ready 时或脚部时使用原始骨架坐标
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

    _midJoint(lm, key) {
      return this._joint(key, lm);
    },

    /**
     * 单个点位的实际缩放系数：ground 锚保持 1；torso 锚按 _scale 缩放，
     * 但要收窄到「点仍在画面内」的上限，避免把点顶出屏幕后靠 clamp 造成
     * 「关节与点重合 → 站着就命中 / 做动作反而够不到」。
     */
    _pointScale(p, base, forcedScale) {
      if (p.anchor === 'ground') return 1;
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
      const base = lay
        ? (p.anchor === 'ground' ? lay.groundBase : lay.torsoBase)
        : (p.anchor === 'ground' ? this._groundBase(lm) : this._torsoBase(lm));
      if (!base) return null;
      // 固定布局时 scale 也用锁定的值，避免阶段间重算导致点位漂移。
      const sp = lay ? this._pointScale(p, base, lay.scale) : this._pointScale(p, base);
      return { x: base.x + p.dx * sp, y: base.y + p.dy * sp, s: sp };
    },

    _inside(p, lm) {
      const pos = this._pointPos(p, lm);
      const joint = this._midJoint(lm, p.joint);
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

    /** 绘制到独立 reward-canvas，层级高于 3D 角色 */
    draw(canvas, w, h) {
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      canvas.width = w; canvas.height = h;
      ctx.clearRect(0, 0, w, h);

      // ★ 活动区域框（2026-12-21）：以校准站位双踝为中心，双脚需留在框内。
      //   区域内青色、出框红色并闪烁提示。不依赖 activeGroup，暂停时也持续显示。
      if (this._layout && this._layout.ankleMid) {
        const a = this._layout.ankleMid;
        const zx = a.x * w, zy = a.y * h;
        const zw = ZONE_HALF_X * w * 2, zh = ZONE_HALF_Y * h * 2;
        const inside = this._zoneInside;
        ctx.save();
        ctx.strokeStyle = inside ? 'rgba(34,211,238,0.85)' : 'rgba(248,113,113,0.95)';
        ctx.fillStyle = inside ? 'rgba(34,211,238,0.06)' : 'rgba(248,113,113,0.10)';
        ctx.lineWidth = inside ? 2 : 3;
        ctx.setLineDash(inside ? [10, 8] : [6, 5]);
        ctx.beginPath();
        ctx.rect(zx - zw / 2, zy - zh / 2, zw, zh);
        ctx.fill(); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = inside ? 'rgba(224,242,254,0.9)' : 'rgba(254,226,226,0.95)';
        ctx.font = '13px system-ui';
        ctx.textAlign = 'center';
        ctx.fillText(inside ? '活动区域' : '请回到活动区域！', zx, zy - zh / 2 - 10);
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

      const group = GROUPS[this._activeGroup];
      POINTS.forEach(p => {
        const isActive = group.required.indexOf(p.id) >= 0;
        const pos = this._pointPos(p, lm);
        if (!pos) return;
        const x = pos.x * w, y = pos.y * h;
        const sc = pos.s || 1;
        const rx = p.rx * w * sc, ry = p.ry * h * sc;
        const s = this._state[p.id];
        ctx.save();
        ctx.translate(x, y);
        if (isActive) {
          const ready = s.armed;
          ctx.strokeStyle = ready ? 'rgba(34,211,238,0.95)' : 'rgba(148,163,184,0.45)';
          ctx.lineWidth = ready ? 3 : 1.5;
          ctx.fillStyle = ready ? 'rgba(34,211,238,0.18)' : 'rgba(148,163,184,0.08)';
          ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          if (!ready && s.cooldownUntil > this._now) {
            const total = this._cooldownFor(this._activeGroup, this._activeAction);
            const ratio = clamp((s.cooldownUntil - this._now) / total, 0, 1);
            ctx.strokeStyle = 'rgba(251,191,36,0.9)';
            ctx.lineWidth = 3;
            ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ratio); ctx.stroke();
          }
          ctx.fillStyle = ready ? '#e0f2fe' : '#94a3b8';
          ctx.font = '12px system-ui';
          ctx.textAlign = 'center';
          ctx.fillText(p.label, 0, -ry - 8);
        } else {
          ctx.strokeStyle = 'rgba(148,163,184,0.18)';
          ctx.lineWidth = 1;
          ctx.beginPath(); ctx.ellipse(0, 0, rx * 0.8, ry * 0.8, 0, 0, Math.PI * 2); ctx.stroke();
        }
        ctx.restore();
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
