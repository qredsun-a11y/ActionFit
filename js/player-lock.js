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
 *   - 同一套锚点，从多副骨架里挑「位置+体型」最接近的一副作为主角。
 *   - 其他人一律忽略；主角长期丢失才提示重新校准。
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
  };

  function mid(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
  function dist(a, b) { const dx = a.x - b.x, dy = a.y - b.y; return Math.sqrt(dx * dx + dy * dy); }

  /** 从一副骨架提取身份特征：髋中心、身高、肩宽 */
  function features(lm) {
    if (!lm || lm.length < 29) return null;
    const ls = lm[L.LS], rs = lm[L.RS], lh = lm[L.LH], rh = lm[L.RH];
    const la = lm[L.LA], ra = lm[L.RA];
    if (!ls || !rs || !lh || !rh) return null;
    const hip = mid(lh, rh);
    const shoulder = mid(ls, rs);
    // 身高：优先用踝，不可见则退化为髋到肩的 2.2 倍经验值
    let bodyH = null;
    if (la && ra && la.visibility > 0.3 && ra.visibility > 0.3) {
      const ankle = mid(la, ra);
      bodyH = ankle.y - shoulder.y;
    }
    if (!bodyH || bodyH <= 0) bodyH = (hip.y - shoulder.y) * 2.2;
    const shoulderW = Math.abs(rs.x - ls.x);
    return { hip, shoulder, bodyH, shoulderW, torsoH: hip.y - shoulder.y };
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
      this._lostSince = 0;
      this._lastSeen = 0;
      this.locked = false;
      this.onPlayerLost = null;  // 回调：长时间丢失/换人，提示重新校准
      this.stats = { accepted: 0, rejected: 0, switched: 0 };
    }

    reset() {
      this.anchor = null;
      this._streak = 0;
      this._badStreak = 0;
      this._lastHip = null;
      this._lostSince = 0;
      this._lastSeen = 0;
      this.locked = false;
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
        // 未锁定：取体型最合理、最靠画面中间的一副
        cands.sort((a, b) => Math.abs(a.f.hip.x - 0.5) - Math.abs(b.f.hip.x - 0.5));
        const best = cands[0];
        this._streak++;
        if (this._streak >= CFG.lockStreak) {
          this.anchor = best.f;
          this._lastHip = best.f.hip;
          this.locked = true;
          this._lastSeen = now;
        }
        return best.lm;
      }

      // 已锁定：按「体型相似度 + 与上次位置连续」打分，选最接近者
      let best = null, bestScore = Infinity;
      const alogA = Math.log(this.anchor.bodyH);
      for (const c of cands) {
        const sizeD = Math.abs(Math.log(c.f.bodyH) - alogA);
        const widthD = Math.abs(Math.log(Math.max(0.01, c.f.shoulderW / this.anchor.shoulderW)));
        const posD = this._lastHip ? dist(c.f.hip, this._lastHip) : dist(c.f.hip, this.anchor.hip);
        const score = sizeD * 2 + widthD * 1.5 + posD * 3;
        if (score < bestScore) { bestScore = score; best = c; }
      }
      if (!best) return null;

      // 硬判据：候选离锁定位置太远（换成了站在别处的人）→ 不认。
      // 即便体型完全相同也不能仅凭体型认人，否则主角一走开就会误抢路人。
      const posFar = this._lastHip ? dist(best.f.hip, this._lastHip) > CFG.posJump : false;
      const sizeFar = bestScore > 1.6;
      if (posFar || sizeFar) {
        this._badStreak++;
        if (this._badStreak >= CFG.hitStreak && now - this._lastSeen > CFG.relockGapMs) {
          this.reset();
          if (this.onPlayerLost) this.onPlayerLost('lost');
        }
        return null;
      }
      this._badStreak = 0;
      this._lastHip = best.f.hip;
      this._lastSeen = now;
      this.anchor.bodyH = this.anchor.bodyH * 0.95 + best.f.bodyH * 0.05;
      this.anchor.shoulderW = this.anchor.shoulderW * 0.95 + best.f.shoulderW * 0.05;
      this.stats.accepted++;
      return best.lm;
    }
  }

  MF.PlayerLock = PlayerLock;
  MF.PlayerLockCFG = CFG;
  if (MF.usePlayerLock === undefined) MF.usePlayerLock = true;   // A 兜底默认开
})(typeof window !== 'undefined' ? window : globalThis);
