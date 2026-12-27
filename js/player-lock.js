/**
 * player-lock.js —— 主角锁定层（A 兜底 + B 多人共用）
 * ============================================================
 * 职责：在「拿到骨架」和「识别动作」之间当闸门，决定当前这一帧
 *       的骨架是不是玩家本人；不是就丢弃，不喂给 ActionDetector。
 *
 * A 兜底（单人 MediaPipePose）：
 *   - 校准阶段连续 N 帧锁定主角锚点（髋中心 / 身高 / 肩宽）。
 *   - 每帧比对锚点：躯干中心瞬移 + 体型明显变化 → 判定换人，丢弃该帧。
 *   - 短暂丢失（遮挡/走开）用速度预测保持 1~2s，不立刻换人。
 *
 * B 多人（Tasks PoseLandmarker，numPoses>=2）：
 *   - 阶段1「双脚为主 + 体型兜底 + 换人滞回」：关卡开启时由 main.js 把
 *     RewardPoints 锁定的真人双踝中点同步为脚锚（setFootAnchor），绝不随帧漂移。
 *   - 已锁定后优先保持上一帧身份：脚锚椭圆距离（脚可见才算）+ 速度预测轨迹
 *     连续性 + 体型相似度综合打分；没有轨迹连续的候选就宁可拒收(null)，
 *     不因某个路人静止站在锚点附近就无脑换人。
 *   - 校准期多人时只在「唯一候选明显独占中心」才锁定，模糊则拒锁并提示清场；
 *     主角长期丢失才提示重新校准。
 *
 * 坐标：镜像后的归一化 {x,y}（与 pose.js 一致）。
 */
(function (global) {
  'use strict';
  const MF = global.MF = global.MF || {};

  const L = {
    NOSE: 0, LS: 11, RS: 12, LW: 15, RW: 16,
    LH: 23, RH: 24, LK: 25, RK: 26, LA: 27, RA: 28,
  };

  const CFG = {
    lockStreak: 8,        // 连续 N 帧几何合理才锁定锚点
    posJump: 0.16,        // 髋中心帧间瞬移阈值（归一化屏幕）；超过视为可能换人
    bodyRatio: 0.42,      // 身高与锚点比值超出 [1-r,1+r] 视为可能换人
    lostHoldMs: 1800,     // 主角丢失后保持锁定的时长（速度预测）
    relockGapMs: 2500,    // 连续这么久没匹配到主角 → 提示重新校准
    hitStreak: 5,         // 连续 N 帧异常才确认换人（抗单帧抖动）
    // 阶段1：仅作用于 B 多人 pick()；A 兜底 filter() 一行不动
    footZoneRx: 0.16,     // 脚锚椭圆半径，与 RewardPoints.ZONE_RX 同口径
    footZoneRy: 0.22,     // 脚锚椭圆半径，与 RewardPoints.ZONE_RY 同口径
    footAnchorLimit: 1.8, // 脚锚归一化距离上限（1=活动区边界，1.8 给跳/蹲余量）
    trackJump: 0.18,      // 髋速度预测误差上限；超过认为轨迹断了（宁可拒收）
    trackScoreLimit: 1.6, // 在位连续性综合分上限
    velSmooth: 0.55,      // 髋速度 EMA 权重（跟踪下蹲/跳跃的连续运动）
    calCenterGap: 0.18,   // 校准期多人：最优候选需比次优明显更居中才允许锁定
    footRecoverPen: 0.06, // 脚由可见→不可见：视为同一人暂时遮挡（轻微优先）
    footReappearPen: 0.25,// 脚由不可见→可见：视为新人（防止贴锚路人顶替）
  };

  function mid(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
  function dist(a, b) { const dx = a.x - b.x, dy = a.y - b.y; return Math.sqrt(dx * dx + dy * dy); }
  function finitePt(p) {
    return !!p && Number.isFinite(p.x) && Number.isFinite(p.y);
  }

  /** 从一副骨架提取身份特征：髋中心、身高、肩宽、双脚中点 */
  function features(lm) {
    if (!lm || lm.length < 29) return null;
    const ls = lm[L.LS], rs = lm[L.RS], lh = lm[L.LH], rh = lm[L.RH];
    const la = lm[L.LA], ra = lm[L.RA];
    if (!ls || !rs || !lh || !rh) return null;
    const hip = mid(lh, rh);
    const shoulder = mid(ls, rs);
    // 身高：优先用踝，不可见则退化为髋到肩的 2.2 倍经验值
    let bodyH = null, ankle = null, feetOk = false;
    if (finitePt(la) && finitePt(ra) && la.visibility > 0.3 && ra.visibility > 0.3) {
      ankle = mid(la, ra);
      bodyH = ankle.y - shoulder.y;
      feetOk = true;
    }
    if (!bodyH || bodyH <= 0) bodyH = (hip.y - shoulder.y) * 2.2;
    const shoulderW = Math.abs(rs.x - ls.x);
    return { hip, shoulder, bodyH, shoulderW, torsoH: hip.y - shoulder.y, feetOk, ankle };
  }

  function sane(f) {
    return !!f && f.torsoH > 0.04 && f.bodyH > f.torsoH && f.bodyH < f.torsoH * 4.5 && f.shoulderW > 0.02;
  }

  class PlayerLock {
    constructor() {
      this.enabled = true;
      this.anchor = null;        // 锁定的主角特征
      this._streak = 0;          // 锁定时连续合理帧计数
      this._badStreak = 0;       // 连续异常帧计数
      this._lastHip = null;
      this._prevHip = null;      // t-2 髋中心，用于速度预测
      this._vel = { x: 0, y: 0 };
      this._lastSig = null;      // 上一帧选中骨架的指纹（在位保护，不随 EMA 漂移）
      this._lostSince = 0;
      this._lastSeen = 0;
      this.locked = false;
      this.footAnchor = null;    // 关卡开启时锁定的真人双踝中点（绝不随帧更新）
      this.onPlayerLost = null;  // 回调：长时间丢失/换人，提示重新校准
      this.stats = { accepted: 0, rejected: 0, switched: 0 };
    }

    reset() {
      this.anchor = null;
      this._streak = 0;
      this._badStreak = 0;
      this._lastHip = null;
      this._prevHip = null;
      this._vel = { x: 0, y: 0 };
      this._lastSig = null;
      this._lostSince = 0;
      this._lastSeen = 0;
      this.locked = false;
      // 脚锚由关卡开启时的 setFootAnchor 管理，不随临时失锁清空
    }

    /** 关卡开启时同步 RewardPoints 锁定的真人双踝中点；传 null 清除 */
    setFootAnchor(pt) {
      this.footAnchor = finitePt(pt) ? { x: pt.x, y: pt.y } : null;
    }

    /** 双脚中点相对站位锚的归一化椭圆距离；<=1 在活动区内；脚不可见/无锚返回 null */
    footDistance(f) {
      if (!this.footAnchor || !f || !f.feetOk || !finitePt(f.ankle)) return null;
      const dx = (f.ankle.x - this.footAnchor.x) / CFG.footZoneRx;
      const dy = (f.ankle.y - this.footAnchor.y) / CFG.footZoneRy;
      return Math.hypot(dx, dy);
    }

    /** 由近两帧髋速度预测下一帧髋位置（区分「连续下蹲的玩家」与「静止在锚点的路人」） */
    _predictHip() {
      if (!this._lastHip) return this.anchor ? this.anchor.hip : null;
      return { x: this._lastHip.x + this._vel.x, y: this._lastHip.y + this._vel.y };
    }

    _updateTrack(f, now) {
      if (this._lastHip && this._prevHip) {
        const vx = this._lastHip.x - this._prevHip.x;
        const vy = this._lastHip.y - this._prevHip.y;
        this._vel.x = this._vel.x * (1 - CFG.velSmooth) + vx * CFG.velSmooth;
        this._vel.y = this._vel.y * (1 - CFG.velSmooth) + vy * CFG.velSmooth;
      }
      this._prevHip = this._lastHip;
      this._lastHip = f.hip;
      this._lastSig = {
        shoulderW: f.shoulderW, torsoH: f.torsoH,
        bodyH: f.bodyH, feetOk: f.feetOk,
      };
      this._lastSeen = now;
    }

    /** 单副骨架是否与锚点同属一人：true=本人 */
    _isPlayer(f) {
      if (!this.anchor) return true;
      const ratio = f.bodyH / this.anchor.bodyH;
      const widthOk = Math.abs(Math.log(Math.max(0.01, f.shoulderW / this.anchor.shoulderW))) < 0.7;
      const hop = this._lastHip ? dist(f.hip, this._lastHip) : 0;
      const sizeOk = Math.abs(Math.log(ratio)) < Math.log(1 + CFG.bodyRatio);
      // 位置瞬移 + 体型不符 → 换人；只其一视为本人正常移动
      const jump = hop > CFG.posJump;
      if (jump && !sizeOk) return false;
      if (jump && !widthOk) return false;
      return sizeOk && widthOk;
    }

    /**
     * A 兜底：过滤单人骨架。返回 true 表示这一帧可采信。
     * @param {Array} lm 镜像后的 landmarks
     */
    filter(lm) {
      if (!this.enabled) return true;
      const f = features(lm);
      const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());

      if (!this.locked) {
        if (sane(f)) {
          this._streak++;
          if (this._streak >= CFG.lockStreak) {
            this.anchor = f;
            this._lastHip = f.hip;
            this.locked = true;
            this._lastSeen = now;
          }
        } else this._streak = 0;
        // 锁定前一律放行，让 ActionDetector 能校准基线
        return true;
      }

      if (!sane(f)) {
        // 骨架无效 = 主角可能暂时被遮挡，保持锁定但丢弃这一帧
        this._badStreak++;
        return this._holdOrRelease(now, lm);
      }

      const ok = this._isPlayer(f);
      if (ok) {
        this._badStreak = 0;
        this._lastHip = f.hip;
        this._lastSeen = now;
        this.stats.accepted++;
        // 缓慢更新锚点，适应真人靠近/远离镜头导致的尺寸变化
        this.anchor.bodyH = this.anchor.bodyH * 0.95 + f.bodyH * 0.05;
        this.anchor.shoulderW = this.anchor.shoulderW * 0.95 + f.shoulderW * 0.05;
        return true;
      }

      this._badStreak++;
      if (this._badStreak >= CFG.hitStreak) {
        this.stats.switched++;
        this._badStreak = 0;
        return this._holdOrRelease(now, lm);
      }
      // 偶发异常帧：丢弃但不清空，观察后续
      return false;
    }

    /** 主角丢失：短时保持（放行以维持动作连续性），超时则提示重校准 */
    _holdOrRelease(now, lm) {
      if (!this._lostSince) this._lostSince = now;
      const held = now - this._lostSince;
      if (held < CFG.lostHoldMs) return false;           // 短时：丢弃异常帧，等主角回来
      if (now - this._lastSeen > CFG.relockGapMs) {
        // 长期丢失：重置锁定，回调提示
        this.reset();
        if (this.onPlayerLost) this.onPlayerLost('lost');
      }
      return false;
    }

    /**
     * B 多人：从多副骨架中选出主角。返回选中的骨架，没有匹配返回 null。
     * @param {Array<Array>} people 每副骨架都是镜像后的 landmarks 数组
     */
    pick(people) {
      if (!this.enabled || !Array.isArray(people) || !people.length) return null;
      const cands = people.map(f0 => ({ lm: f0, f: features(f0) })).filter(x => sane(x.f));
      if (!cands.length) return null;
      const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());

      if (!this.locked) {
        // 未锁定（校准期）：双脚可见优先，其次按髋居中排序。
        // 多人同框时，只有「唯一候选明显独占中心」才自动锁定；否则模糊不清，
        // 宁可不锁并提示清场，也绝不随机认一个路人当玩家。
        const ranked = cands.slice().sort((a, b) => {
          if (a.f.feetOk !== b.f.feetOk) return a.f.feetOk ? -1 : 1;
          return Math.abs(a.f.hip.x - 0.5) - Math.abs(b.f.hip.x - 0.5);
        });
        const best = ranked[0];
        const centerGap = ranked.length > 1
          ? Math.abs(ranked[1].f.hip.x - 0.5) - Math.abs(best.f.hip.x - 0.5)
          : Infinity;
        if (ranked.length > 1 && (!best.f.feetOk || centerGap < CFG.calCenterGap)) {
          // 多候选且无明确中心优势 → 不锁定、不喂动作，累计到阈值提示清场
          this._streak = 0;
          // 只在首次达到阈值时提示一次，避免真机每帧重复播报
          if (this._badStreak === CFG.hitStreak && this.onPlayerLost) this.onPlayerLost('multi');
          this._badStreak++;
          return null;
        }
        this._badStreak = 0;
        this._streak++;
        if (this._streak >= CFG.lockStreak) {
          this.anchor = best.f;
          this._lastHip = best.f.hip;
          this._prevHip = null;
          this._vel = { x: 0, y: 0 };
          this._lastSig = {
            shoulderW: best.f.shoulderW, torsoH: best.f.torsoH,
            bodyH: best.f.bodyH, feetOk: best.f.feetOk,
          };
          this.locked = true;
          this._lastSeen = now;
        }
        return best.lm;
      }

      // 已锁定：双脚主锚 + 上一帧指纹在位保护（换人滞回）。
      // 指纹取上一帧选中骨架本身而非慢变锚点：下蹲/跳跃时玩家自身指纹连续，
      // 静止在锚点附近的路人会因为肩宽/躯干高不接得上而被排除。
      const pred = this._predictHip() || this.anchor.hip;
      const sig = this._lastSig || {
        shoulderW: this.anchor.shoulderW,
        torsoH: this.anchor.torsoH,
        bodyH: this.anchor.bodyH,
        feetOk: this.anchor.feetOk,
      };
      const scored = cands.map(c => {
        const predD = dist(c.f.hip, pred);
        const shD = Math.abs(Math.log(Math.max(0.01, c.f.shoulderW / sig.shoulderW)));
        const torsoD = Math.abs(Math.log(Math.max(0.01, c.f.torsoH / sig.torsoH)));
        const footD = this.footDistance(c.f);
        // 脚可见时以站位椭圆为主判据；脚被裁/遮挡时不加不罚，退回体型+轨迹兜底
        const footPen = footD == null ? 0 : footD * 0.8;
        const feetSwitch = (sig.feetOk && !c.f.feetOk) ? -CFG.footRecoverPen
          : (!sig.feetOk && c.f.feetOk) ? CFG.footReappearPen : 0;
        return {
          c, predD, footD,
          score: predD * 4 + shD * 2.5 + torsoD * 1.2 + footPen + feetSwitch,
        };
      }).sort((a, b) => a.score - b.score);

      const best = scored[0];
      const continuous = best.predD <= CFG.trackJump
        && best.score <= CFG.trackScoreLimit
        && (best.footD == null || best.footD <= CFG.footAnchorLimit);
      if (continuous) {
        // 轨迹接得上：维持上一帧身份并更新速度，不因旁人更靠锚点而切换
        this._badStreak = 0;
        this._updateTrack(best.c.f, now);
        this.anchor.bodyH = this.anchor.bodyH * 0.95 + best.c.f.bodyH * 0.05;
        this.anchor.shoulderW = this.anchor.shoulderW * 0.95 + best.c.f.shoulderW * 0.05;
        this.stats.accepted++;
        return best.c.lm;
      }

      // 宁可拒收：没有轨迹连续的候选就丢弃本帧，绝不认路人；
      // 连续长时间找不到本人 → 重置锁定并回调「请保持画面里只有你一个人」。
      this._badStreak++;
      if (this._badStreak >= CFG.hitStreak && now - this._lastSeen > CFG.relockGapMs) {
        this.stats.switched++;
        this.reset();
        if (this.onPlayerLost) this.onPlayerLost('lost');
      }
      return null;
    }
  }

  MF.PlayerLock = PlayerLock;
  MF.PlayerLockCFG = CFG;
  if (MF.usePlayerLock === undefined) MF.usePlayerLock = true;   // A 兜底默认开
})(typeof window !== 'undefined' ? window : globalThis);
