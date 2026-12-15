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
    NOSE: 0, LS: 11, RS: 12, LW: 15, RW: 16,
    LH: 23, RH: 24, LA: 27, RA: 28,
  };

  // 点位：dx/dy 是相对锚点的归一化偏移，rx/ry 是椭圆命中半径。
  const POINTS = [
    { id: 'leftUpper',  group: 'leftUpper',  anchor: J.LS, joint: J.LW, dx: -0.10, dy: -0.12, rx: 0.065, ry: 0.085, label: '左上点' },
    { id: 'rightUpper', group: 'rightUpper', anchor: J.RS, joint: J.RW, dx:  0.10, dy: -0.12, rx: 0.065, ry: 0.085, label: '右上点' },
    { id: 'leftSide',   group: 'sidePair',   anchor: J.LS, joint: J.LW, dx: -0.16, dy:  0.00, rx: 0.070, ry: 0.080, label: '左侧点' },
    { id: 'rightSide',  group: 'sidePair',   anchor: J.RS, joint: J.RW, dx:  0.16, dy:  0.00, rx: 0.070, ry: 0.080, label: '右侧点' },
    { id: 'leftFoot',   group: 'foot',       anchor: J.LA, joint: J.LA, dx: -0.035, dy: 0.02, rx: 0.055, ry: 0.060, label: '左脚点' },
    { id: 'rightFoot',  group: 'foot',       anchor: J.RA, joint: J.RA, dx:  0.035, dy: 0.02, rx: 0.055, ry: 0.060, label: '右脚点' },
    { id: 'lowCenter',  group: 'low',        anchor: J.LS, joint: 'hipMid', dx: 0, dy: 0.40, rx: 0.090, ry: 0.070, label: '低点' },
    { id: 'highCenter', group: 'high',       anchor: J.LS, joint: J.NOSE, dx: 0, dy: -0.22, rx: 0.090, ry: 0.080, label: '高点' },
  ];

  const GROUPS = {
    leftUpper:  { actions: [A.LEFTRASE],   required: ['leftUpper'],  cooldown: 0.35 },
    rightUpper: { actions: [A.RIGHTRASE],  required: ['rightUpper'], cooldown: 0.35 },
    sidePair:   { actions: [A.ARMSTRETCH], required: ['leftSide','rightSide'], cooldown: 0.50, window: 0.20 },
    bothUpper:  { actions: [A.BOTHRAISE],  required: ['leftUpper','rightUpper'], cooldown: 0.50, window: 0.20 },
    foot:       { actions: [A.WALK, A.RUN], required: ['leftFoot','rightFoot'], cooldown: 0.90 },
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
    _phaseHits: 0,
    _phaseExpected: 0,
    _lastRewardAt: 0,
    _lastMissAt: 0,
    _lastWrongAt: 0,
    _bursts: [],
    _totalHits: 0,

    setCanvas(canvas) {
      this._canvas = canvas || null;
      this._ctx = canvas ? canvas.getContext('2d') : null;
    },

    reset() {
      this._state = {};
      this._activeGroup = null;
      this._activeAction = null;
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

    /** 开始一个关卡阶段：只点亮该动作对应的点位 */
    beginPhase(action, durationSec) {
      this._activeAction = action || null;
      this._activeGroup = null;
      Object.keys(GROUPS).forEach(k => {
        if (GROUPS[k].actions.indexOf(action) >= 0) this._activeGroup = k;
      });
      this._phaseHits = 0;
      this._lastRewardAt = this._now || 0;
      this._lastMissAt = 0;
      const cd = this._activeGroup ? this._cooldownFor(this._activeGroup, action) : 1;
      this._phaseExpected = durationSec ? Math.max(1, Math.floor(durationSec / cd)) : 0;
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
     * 取关节在「角色屏幕空间」的归一化坐标 (0~1)。
     * 3D 角色启用时用骨骼投影 —— 角色移动/偏移时点位与判定关节一起跟着走；
     * 未启用 3D 时回退到真人 landmark 归一化坐标。
     */
    _joint(index, lm) {
      const a = MF.GLBAvatar;
      if (a && typeof a.landmarkScreen === 'function' && a.isReady && a.isReady() && a._visible) {
        const s = a.landmarkScreen(index);
        if (s) return s;
      }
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

    _midJoint(lm, key) {
      return this._joint(key, lm);
    },

    _pointPos(p, lm) {
      // 摄像头刚启动尚未吐出首帧骨架时 lastLandmarks 可能为 null，直接返回避免抛错打断渲染。
      if (!lm) return null;
      if (p.id === 'lowCenter') {
        // 低点锚定在肩中点下方固定距离；下蹲时髋中点下移去触碰它。
        // 锚点用角色肩投影 → 角色移动时点位跟着走。
        const mid = this._joint('shoulderMid', lm);
        if (!mid) return null;
        return { x: mid.x, y: mid.y + p.dy };
      }
      if (p.id === 'highCenter') {
        const mid = this._joint('shoulderMid', lm);
        if (!mid) return null;
        return { x: mid.x, y: mid.y + p.dy };
      }
      const a = this._joint(p.anchor, lm);
      if (!a) return null;
      return { x: a.x + p.dx, y: a.y + p.dy };
    },

    _inside(p, lm) {
      const pos = this._pointPos(p, lm);
      const joint = this._midJoint(lm, p.joint);
      if (!pos || !joint) return false;
      const dx = (joint.x - pos.x) / p.rx;
      const dy = (joint.y - pos.y) / p.ry;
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
      if (!this._activeGroup) return;

      const group = GROUPS[this._activeGroup];
      POINTS.forEach(p => {
        const isActive = group.required.indexOf(p.id) >= 0;
        const pos = this._pointPos(p, MF.App && MF.App.pose && MF.App.pose.lastLandmarks);
        if (!pos) return;
        const x = pos.x * w, y = pos.y * h;
        const rx = p.rx * w, ry = p.ry * h;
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
