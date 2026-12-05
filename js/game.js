/**
 * game.js —— 核心游戏引擎（与平台解耦，只依赖 Pose/Storage/Levels）
 * -----------------------------------------------------------
 * 状态机：idle → countdown(3s) → playing → result
 * 时间线：按 level.sequence 推进
 * 计分：命中当前 segment 动作 +10×combo（combo 连中 +1，断连重置）
 * 结束：result = { score, stars, level, geoBlurb, bgColor, emoji, maxScore, duration }
 */
(function (global) {
  'use strict';

  const MF = global.MF = global.MF || {};

  const STATE = {
    IDLE: 'idle',
    COUNTDOWN: 'countdown',
    PLAYING: 'playing',
    RESULT: 'result',
  };

  class Game {
    constructor() {
      this.state = STATE.IDLE;
      this.level = null;
      this.canvas = null;
      this.ctx = null;
      this.onPoseAction = null;        // 外部设置：pose 动作回调
      this.onResult = null;            // 关卡结束回调

      this.startTime = 0;
      this.elapsed = 0;
      this.segmentIndex = 0;
      this.segmentElapsed = 0;

      this.score = 0;
      this.combo = 0;
      this.hits = [];                  // [{ action, ts, ok, seg }]

      this._rafId = null;
      this._lastTick = 0;
      this._activeAction = null;       // 当前识别到的动作
      this._scoredSegs = new Set();     // 已计分的段号（每段最多计一次分）

      // 角色渲染
      this._charPose = 'idle';         // 当前动画姿态
      this._charFrame = 0;             // 动画帧计数
      this._particles = [];            // 命中特效粒子

      // 横版跑酷状态
      this.scrollX = 0;                // 跑道滚动距离
      this.baseSpeed = 300;            // 基础速度 px/s
      this.obstacles = [];             // 障碍数组 [{ z, type, x, w, h }]
      this.gems = [];                  // 收集宝石
      this.portal = null;              // 传送门（终点）
      this.obstacleSpawnTimer = 0;
      this.gemSpawnTimer = 0;
      this._inAir = false;             // 跳跃中
      this._airTimer = 0;              // 跳跃剩余时间

      // 倒计时
      this.countdownRemain = 3;        // 剩余秒数
      this.countdownPhase = 0;         // 当前显示数字
      this._last3Warned = false;       // 本段是否已播报「最后3秒」，防止逐帧重复

      this._tick = this._tick.bind(this);
    }

    /** 加载关卡：支持 levelId(string) 或 level 对象（每日挑战用） */
    loadLevel(levelIdOrObj, gameCanvas) {
      let lv;
      if (typeof levelIdOrObj === 'string') {
        lv = MF.Levels.get(levelIdOrObj);
        if (!lv) { console.error('[Game] 关卡不存在:', levelIdOrObj); return; }
      } else {
        lv = levelIdOrObj;  // 直接接受 level 对象（每日挑战生成的）
      }
      this.level = lv;
      this.canvas = gameCanvas;
      this.ctx = gameCanvas ? gameCanvas.getContext('2d') : null;
      this.state = STATE.IDLE;
      this.score = 0;
      this.combo = 0;
      this.hits.length = 0;
      this.segmentIndex = 0;
      this.segmentElapsed = 0;
      this.elapsed = 0;
      this.startTime = 0;
      this._charPose = 'idle';
      this._particles.length = 0;
      this.scrollX = 0;
      this.obstacles.length = 0;
      this.gems.length = 0;
      this.portal = null;
      this.obstacleSpawnTimer = 0;
      this.gemSpawnTimer = 0;
      this._inAir = false;
      this._airTimer = 0;
      this._activeAction = null;
      // 🔧 已计分的段号集合（每段最多计一次分，见 feedAction）
      this._scoredSegs = new Set();
      this.countdownRemain = 3;
      this.countdownPhase = 0;
      this._last3Warned = false;
    }

    /** 开始：3-2-1 倒计时 → 游戏中 */
    start() {
      if (!this.level) return;
      this.state = STATE.COUNTDOWN;
      this.countdownRemain = 3;
      // 设为 4 而非 3：首帧算出的 phase=3 与它不同，才会播报「3」；
      // 若同为 3，第一声「3」会被吞掉。
      this.countdownPhase = 4;
      this._lastTick = performance.now();
      cancelAnimationFrame(this._rafId);
      this._rafId = requestAnimationFrame(this._tick);
    }

    stop() {
      // 🔧 只停循环，**不改业务状态**（2026-12-05 真机通关验证发现）。
      //   原来这里 `this.state = STATE.IDLE`，会把 _finish() 设的 RESULT 覆盖掉：
      //   _onGameResult → _stopPoseIfRunning() → game.stop()
      //   → 结果 `getState() === 'result'` 永远为 false，
      //     _updateHud() 里的 `if (state === RESULT)` 分支永远走不到。
      //   状态重置由 loadLevel() 负责（进下一关时会把 state 置回 IDLE）。
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }

    /** 外部 Pose 回调 —— 当前识别到的动作 */
    feedAction(actionType, confidence, duration) {
      if (this.state !== STATE.PLAYING) return;
      this._activeAction = actionType;

      const seg = this._currentSegment();
      if (!seg) return;
      if (seg.action === actionType) {
        // 🔧 同段只计一次分（2026-12-05 真机通关验证发现）。
        //   原实现用 `_lastActionAction`（按动作 id）做防抖，但它会被 'none' 打断 ——
        //   识别在「命中↔none」之间抖动时，同一段能反复计分，
        //   实测一段内计 32~84 次，combo 与分数严重虚高，
        //   且与 _finish() 的 maxScore 口径（每段命中一次、combo 随段序递增）矛盾。
        //   改为按 **段号** 去重：同一段无论做几次动作，只计第一次分。
        if (this._scoredSegs.has(this.segmentIndex)) return;
        this._scoredSegs.add(this.segmentIndex);
        this.combo += 1;
        const base = 10;
        const bonus = Math.min(this.combo - 1, 5) * 2;
        this.score += base + bonus;
        this.hits.push({ action: actionType, ts: performance.now(), ok: true, seg: this.segmentIndex });
        this._charPose = actionType;
        this._spawnHitParticles();
        if (MF.Avatar3D && MF.Avatar3D.isEnabled()) MF.Avatar3D.flashHit();
        if (this.onHit) this.onHit(this.combo, this.score);
        if (MF.Voice) MF.Voice.hit(this.combo);
      } else {
        // 不匹配动作不语音播报（避免用户做错时被训斥）
        this.hits.push({ action: actionType, ts: performance.now(), ok: false, seg: this.segmentIndex });
      }
    }

    /** 外部触发跳跃（识别到 jump 动作时调用） */
    triggerJump() {
      if (this.state !== STATE.PLAYING) return;
      if (!this._inAir) {
        this._inAir = true;
        this._airTimer = 0.75;  // 腾空时间
      }
    }

    /** 外部触发蹲下（识别到 squat 动作时调用，松手自动恢复） */
    triggerSquat() {
      if (this.state !== STATE.PLAYING) return;
      // 让动作指示器里已有的 squat 姿态维持即可
    }

    /** 主循环 */
    _tick(now) {
      // rAF 的 now 是帧开始时刻，可能早于 start() 里记录的 performance.now()，
      // 负 dt 会让倒计时倒退、多播一个「4」。钳到非负。
      const dt = Math.max(0, (now - this._lastTick) / 1000);
      this._lastTick = now;

      if (this.state === STATE.COUNTDOWN) {
        this.countdownRemain -= dt;
        const phase = Math.ceil(this.countdownRemain);
        if (phase !== this.countdownPhase && phase >= 0) {
          this.countdownPhase = phase;
          if (MF.Voice) MF.Voice.countdown(phase);
        }
        if (this.countdownRemain <= 0) {
          this.state = STATE.PLAYING;
          this.startTime = now;
        }
      } else if (this.state === STATE.PLAYING) {
        this.elapsed = (now - this.startTime) / 1000;
        this._advanceTimeline();

        // === 横版跑酷滚动 ===
        // 速度：根据当前 segment 难度 + 是否识别到动作调整
        const seg = this._currentSegment();
        const difficulty = this.level ? this.level.difficulty : 'easy';
        const diffMul = difficulty === 'hard' ? 1.4 : difficulty === 'normal' ? 1.2 : 1.0;
        // 原地跑/走 = 加速，其他动作 = 基础速度
        let speedMul = 1.0;
        if (seg && seg.action === MF.Actions.ACTION.RUN) speedMul = 1.3;
        else if (seg && seg.action === MF.Actions.ACTION.WALK) speedMul = 1.15;
        else if (seg && seg.action === MF.Actions.ACTION.JUMP) speedMul = 1.0;
        const spd = this.baseSpeed * diffMul * speedMul;
        this.scrollX += spd * dt;

        // 跳跃计时
        if (this._inAir) {
          this._airTimer -= dt;
          if (this._airTimer <= 0) this._inAir = false;
        }

        // 障碍生成（根据滚动距离）
        this.obstacleSpawnTimer -= dt;
        if (this.obstacleSpawnTimer <= 0) {
          const roll = Math.random();
          if (roll < 0.6) this.obstacles.push({ type: 'block', z: 1.0 });
          else if (roll < 0.85) this.obstacles.push({ type: 'low', z: 1.0 }); // 矮障碍 需跳过
          else this.obstacles.push({ type: 'tall', z: 1.0 }); // 高障碍 需蹲下
          this.obstacleSpawnTimer = 2.5 + Math.random() * 2;
        }
        this.gemSpawnTimer -= dt;
        if (this.gemSpawnTimer <= 0) {
          this.gems.push({ z: 1.0, yOffset: Math.random() < 0.5 ? 0.05 : 0.2 });
          this.gemSpawnTimer = 1.5 + Math.random() * 1.5;
        }

        // 传送门（每次 segment 换时随机生成一个，代表这个阶段的终点）
        if (!this.portal || this.portal.seg !== this.segmentIndex) {
          this.portal = { z: 2.0 + Math.random() * 0.5, seg: this.segmentIndex };
        }

        // 障碍/宝石向玩家移动（z=1.0 是远处，z=0.0 是玩家脚下）
        const projRate = (spd * dt) / 800;  // 投影速率
        this.obstacles.forEach(o => { o.z -= projRate; });
        this.obstacles = this.obstacles.filter(o => o.z > -0.2);
        this.gems.forEach(g => { g.z -= projRate; });
        this.gems = this.gems.filter(g => g.z > -0.2);
        if (this.portal) this.portal.z -= projRate;

        // 碰撞检测（当 z 接近 0 时）
        this.obstacles = this.obstacles.filter(o => {
          if (o.z > 0.02 && o.z < 0.12) {
            // 玩家判定：如果在跳跃中 + 障碍不是 tall → 跳过了
            const jumpedOver = this._inAir && o.type !== 'tall';
            const duckedUnder = !this._inAir && o.type === 'tall' && (this._charPose === 'squat');
            if (!jumpedOver && !duckedUnder) {
              if (this.combo > 0 && MF.Voice) MF.Voice.hitObstacle();
              this.combo = 0;
              this._spawnHitParticles(true);
            }
          }
          return o.z > -0.2;
        });
        this.gems = this.gems.filter(g => {
          if (g.z > 0.02 && g.z < 0.1) {
            this.score += 5;
            this._spawnHitParticles(false);
            return false;
          }
          return true;
        });
      }

      // 渲染（2D 场景 + 3D 角色叠加层）
      this._render();
      const a3 = MF.Avatar3D;
      if (a3 && a3.isEnabled() && a3._visible) a3.render(dt);

      // 关卡结束
      if (this.state === STATE.PLAYING && this.segmentIndex >= this.level.sequence.length) {
        this._finish();
        return;
      }

      this._rafId = requestAnimationFrame(this._tick);
    }

    _advanceTimeline() {
      const seg = this._currentSegment();
      if (!seg) return;
      const segStart = this._segmentStartTime();
      this.segmentElapsed = this.elapsed - segStart;

      // 快结束时语音提醒（最后 3 秒）
      // ⚠️ remain 用 Math.ceil，值为 3 会持续整整 1 秒（约 60 帧）。
      // 必须加一次性标记，否则每帧都入队一条「最后3秒」，把其它语音全部淹没。
      const remain = Math.ceil(seg.duration - this.segmentElapsed);
      if (remain === 3 && !this._last3Warned) {
        this._last3Warned = true;
        if (MF.Voice) MF.Voice.nextAction(seg.action, 3);
      }

      if (this.segmentElapsed >= seg.duration) {
        this.segmentIndex += 1;
        this.segmentElapsed = 0;
        // 🔧 换段不用再重置防抖字段：计分去重改为按段号（_scoredSegs），天然互不影响
        this._last3Warned = false;     // 新段落允许再次播报「最后3秒」
        // 播报下一个 segment 的动作
        const next = this._currentSegment();
        if (next && MF.Voice) {
          MF.Voice.nextAction(next.action);
        }
      }
    }

    _segmentStartTime() {
      let t = 0;
      for (let i = 0; i < this.segmentIndex; i++) t += this.level.sequence[i].duration;
      return t;
    }

    _currentSegment() {
      return this.level && this.level.sequence[this.segmentIndex];
    }

    _finish() {
      this.state = STATE.RESULT;
      cancelAnimationFrame(this._rafId);
      this._rafId = null;

      // 理想满分：每 segment 满分 combo 命中
      const maxScore = this.level.sequence.reduce((s, seg, i) => {
        const combo = Math.min(i + 1, 6);
        const bonus = Math.min(combo - 1, 5) * 2;
        return s + 10 + bonus;
      }, 0);
      const hitCount = this.hits.filter(h => h.ok).length;
      const totalSegs = this.level.sequence.length;
      // 🔧 完成率封顶（2026-12-05 真机通关验证发现）：
      //   hitCount 按**事件**计数，而同段内理论上只计一次分，
      //   但历史上（防抖被 'none' 打断时）同段可能计多次 → hitCount > totalSegs
      //   → 结算页显示「完成率 111%」。这里按**段去重**统计并封顶，保证 ≤100%。
      const hitSegs = new Set();
      for (const h of this.hits) if (h.ok && h.seg != null) hitSegs.add(h.seg);
      const hitSegCount = hitSegs.size;
      const rate = totalSegs ? Math.min(1, hitSegCount / totalSegs) : 0;
      let stars = 0;
      if (rate >= 0.9) stars = 3;
      else if (rate >= 0.7) stars = 2;
      else if (rate >= 0.5) stars = 1;

      const result = {
        score: this.score,
        maxScore,
        stars,
        hitCount: hitSegCount,
        hitEventCount: hitCount,
        totalSegs,
        rate,
        duration: this.elapsed,
        level: this.level,
      };

      if (this.onResult) this.onResult(result);
      // 关卡结束语音
      if (MF.Voice) MF.Voice.levelComplete(stars, this.score);
    }

    // ========== 渲染 ==========
    _render() {
      if (!this.ctx || !this.canvas) return;
      const w = this.canvas.width = this.canvas.clientWidth;
      const h = this.canvas.height = this.canvas.clientHeight;
      this.ctx.clearRect(0, 0, w, h);

      // 1. 关卡独特地貌场景 —— 背景随玩家运动实时变换
      // action 用「当前任务段的动作」：随任务推进自动切换，且与玩家应做动作同步；
      // 识别命中时的瞬时反馈由 combo / inAir 承担。
      if (MF.Scenes && MF.Scenes.drawScene) {
        const seg = this._currentSegment();
        MF.Scenes.drawScene(this.ctx, w, h, this.level, {
          scrollX: this.scrollX,
          time: performance.now(),
          action: this.state === STATE.PLAYING && seg ? seg.action : 'idle',
          combo: this.combo,
          inAir: this._inAir,
          progress: this.getProgress(),
        });
      }

      // 2. 跑酷场景元素（障碍/宝石/传送门）
      if (this.state === STATE.PLAYING) {
        this._renderRunwayObjects(w, h);
      }

      // 3. 玩家阴影（地面投影）
      if (MF.Scenes && MF.Scenes.drawPlayerShadow) {
        MF.Scenes.drawPlayerShadow(this.ctx, w, h);
      }

      // 4. 角色
      // 3D 角色可用时隐藏 2D 角色（骨架实时驱动），否则回退 2D 预设动画
      const a3 = MF.Avatar3D;
      const use3D = a3 && a3.isEnabled() && a3._visible;
      if (this.state === STATE.COUNTDOWN || this.state === STATE.PLAYING) {
        if (!use3D) this._drawCharacter(w, h);
      }

      // 5. 粒子 + 倒计时
      if (this.state === STATE.COUNTDOWN) {
        this._drawCountdown(w, h);
      } else if (this.state === STATE.PLAYING) {
        this._drawParticles();
      }
    }

    /** 渲染跑道上的障碍物/宝石/传送门（透视投影） */
    _renderRunwayObjects(w, h) {
      const ctx = this.ctx;

      // 跑道梯形（与 scenes.js 保持一致）
      const topY = h * 0.62;
      const bottomY = h * 0.95;
      const topHalf = w * 0.12;
      const bottomHalf = w * 0.42;

      // z→像素：z=1 远处顶部，z=0 近处底部
      const zToX = (z, lane) => {
        // lane -1 左、0 中、1 右
        const half = topHalf + (bottomHalf - topHalf) * (1 - z);
        const cx = w/2 + lane * half * 0.6;
        return cx;
      };
      const zToY = (z) => topY + (bottomY - topY) * (1 - z);
      const zToScale = (z) => 0.15 + (1 - z) * 1.0;

      // 传送门
      if (this.portal && this.portal.z < 2 && this.portal.z > -0.5) {
        const cx = zToX(Math.max(0, Math.min(1, this.portal.z)), 0);
        const cy = zToY(Math.max(0, Math.min(1, this.portal.z)));
        const s = zToScale(Math.max(0, Math.min(1, this.portal.z)));
        const r = 50 * s;
        const t = performance.now() * 0.005;
        ctx.save();
        ctx.translate(cx, cy);
        // 外圈光环
        const grad = ctx.createRadialGradient(0, 0, r*0.2, 0, 0, r*1.5);
        grad.addColorStop(0, 'rgba(251,191,36,0.9)');
        grad.addColorStop(0.5, 'rgba(251,146,60,0.5)');
        grad.addColorStop(1, 'rgba(251,146,60,0)');
        ctx.fillStyle = grad;
        ctx.beginPath(); ctx.arc(0, 0, r*1.5, 0, Math.PI*2); ctx.fill();
        // 旋转圆环
        ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 4 * s;
        ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI*2); ctx.stroke();
        ctx.strokeStyle = '#f97316'; ctx.lineWidth = 2 * s;
        ctx.beginPath();
        for (let a = 0; a < Math.PI * 2; a += 0.1) {
          const rr = r + Math.sin(a * 6 + t) * 5 * s;
          const xx = Math.cos(a) * rr;
          const yy = Math.sin(a) * rr;
          if (a === 0) ctx.moveTo(xx, yy); else ctx.lineTo(xx, yy);
        }
        ctx.stroke();
        ctx.restore();
      }

      // 宝石
      this.gems.forEach(g => {
        if (g.z > 1.05 || g.z < -0.2) return;
        const z = Math.max(0, Math.min(1, g.z));
        const cx = zToX(z, 0);
        const cy = zToY(z) - (h * 0.12 * zToScale(z));
        const s = zToScale(z);
        const r = 12 * s;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(Math.sin(performance.now() * 0.003 + g.z * 10) * 0.3);
        ctx.shadowColor = '#22d3ee'; ctx.shadowBlur = 20 * s;
        ctx.fillStyle = '#22d3ee';
        ctx.beginPath();
        ctx.moveTo(0, -r); ctx.lineTo(r, 0); ctx.lineTo(0, r); ctx.lineTo(-r, 0); ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.7)';
        ctx.beginPath();
        ctx.moveTo(-r*0.2, -r*0.5); ctx.lineTo(r*0.2, -r*0.2); ctx.lineTo(0, r*0.1); ctx.closePath();
        ctx.fill();
        ctx.restore();
      });

      // 障碍物
      this.obstacles.forEach(o => {
        if (o.z > 1.05 || o.z < -0.2) return;
        const z = Math.max(0, Math.min(1, o.z));
        const cx = zToX(z, 0);
        const cy = zToY(z);
        const s = zToScale(z);

        ctx.save();
        ctx.translate(cx, cy);

        if (o.type === 'tall') {
          // 高空横杆（蹲下通过）
          const w2 = 80 * s; const h2 = 12 * s;
          const topY2 = -90 * s;
          ctx.fillStyle = '#64748b';
          ctx.fillRect(-w2/2, topY2, w2, h2);
          ctx.fillStyle = '#475569';
          ctx.fillRect(-w2/2, topY2 + h2, w2, 4 * s);
          // 支撑杆
          ctx.fillStyle = '#94a3b8';
          ctx.fillRect(-w2/2 - 6*s, topY2, 6*s, -60*s);
          ctx.fillRect(w2/2, topY2, 6*s, -60*s);
        } else if (o.type === 'low') {
          // 低障碍（跳过）
          const w2 = 50 * s; const h2 = 35 * s;
          ctx.fillStyle = '#ea580c';
          ctx.fillRect(-w2/2, -h2, w2, h2);
          ctx.strokeStyle = '#9a3412'; ctx.lineWidth = 2 * s;
          ctx.strokeRect(-w2/2, -h2, w2, h2);
          // 警告条纹
          ctx.fillStyle = '#fbbf24';
          for (let i = 0; i < 3; i++) {
            ctx.fillRect(-w2/2 + 5*s + i * 18*s, -h2 + 5*s, 8*s, h2 - 10*s);
          }
        } else {
          // 方块障碍（跳过）
          const w2 = 40 * s; const h2 = 40 * s;
          ctx.fillStyle = '#7c2d12';
          ctx.fillRect(-w2/2, -h2, w2, h2);
          ctx.fillStyle = '#a16207';
          ctx.fillRect(-w2/2 + 3*s, -h2 + 3*s, w2 - 6*s, 8*s);
        }
        ctx.restore();
      });
    }

    _drawBgGradient(w, h) {
      if (!this.level) return;
      const c = this.level.bgColor;
      const g = this.ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, this._hex(c, 0.15));
      g.addColorStop(1, 'rgba(15,17,26,0.95)');
      this.ctx.fillStyle = g;
      this.ctx.fillRect(0, 0, w, h);
      // 季节装饰点
      this._drawSeasonDecor(w, h);
    }

    _drawSeasonDecor(w, h) {
      const ctx = this.ctx;
      const season = this.level.season;
      ctx.globalAlpha = 0.25;
      ctx.fillStyle = this.level.bgColor;

      // 根据季节画不同装饰
      for (let i = 0; i < 20; i++) {
        const x = (i * 73 + 21) % w;
        const y = (i * 137 + 11) % h;
        const r = 2 + (i % 4);
        if (season === 'winter') {
          // 雪花（用小圆表示）
          ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI*2); ctx.fill();
        } else if (season === 'summer') {
          // 小叶片
          ctx.beginPath(); ctx.ellipse(x, y, r*2, r, Math.PI/6, 0, Math.PI*2); ctx.fill();
        } else if (season === 'autumn') {
          ctx.beginPath(); ctx.arc(x, y, r*1.5, 0, Math.PI*2); ctx.fill();
        } else {
          ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI*2); ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    }

    _drawCountdown(w, h) {
      const ctx = this.ctx;
      const num = Math.max(1, this.countdownPhase);
      ctx.save();
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(0, 0, w, h);
      ctx.font = `bold ${Math.min(w, h) * 0.35}px system-ui`;
      ctx.fillStyle = this.countdownPhase === 0 ? '#4ade80' : '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(74,222,128,0.6)';
      ctx.shadowBlur = 20;
      ctx.fillText(num === 1 ? 'GO!' : String(this.countdownPhase + 1), w/2, h/2);
      ctx.restore();
    }

    _drawStageScene(w, h) {
      const ctx = this.ctx;
      // 地面
      ctx.fillStyle = 'rgba(0,0,0,0.15)';
      ctx.fillRect(0, h - 60, w, 60);
      // 地平线
      ctx.strokeStyle = 'rgba(255,255,255,0.1)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(0, h - 60); ctx.lineTo(w, h - 60); ctx.stroke();
    }

    /** MovePlay 风格卡通小人（委托给 scenes.js） */
    _drawCharacter(w, h) {
      const pose = this._activeAction || this._charPose;
      this._charFrame += 1;
      if (MF.Scenes && MF.Scenes.drawCharacter) {
        MF.Scenes.drawCharacter(this.ctx, w, h, pose,
          this.level ? this.level.bgColor : '#4ade80',
          this._charFrame);
      }
    }

    /** 命中时的粒子爆炸特效 */
    _spawnHitParticles() {
      const cx = this.canvas.width / 2;
      const cy = this.canvas.height / 2 - 60;
      const color = this.level ? this.level.bgColor : '#4ade80';
      for (let i = 0; i < 20; i++) {
        const angle = (Math.PI * 2 * i) / 20;
        const speed = 2 + Math.random() * 4;
        this._particles.push({
          x: cx, y: cy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 1,
          life: 1,
          color,
          size: 3 + Math.random() * 3,
        });
      }
    }

    _drawParticles() {
      const ctx = this.ctx;
      const w = this.canvas.width, h = this.canvas.height;
      for (let i = this._particles.length - 1; i >= 0; i--) {
        const p = this._particles[i];
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.15;  // 重力
        p.life -= 0.02;
        if (p.life <= 0 || p.y > h + 20) {
          this._particles.splice(i, 1);
          continue;
        }
        ctx.globalAlpha = p.life;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // 工具：hex → rgba
    _hex(hex, a) {
      const m = hex.replace('#', '');
      const r = parseInt(m.substring(0, 2), 16);
      const g = parseInt(m.substring(2, 4), 16);
      const b = parseInt(m.substring(4, 6), 16);
      return `rgba(${r},${g},${b},${a})`;
    }

    // ========== HUD 数据（App 读取） ==========
    getProgress() {
      if (!this.level || this.state !== STATE.PLAYING) return 0;
      return Math.min(1, this.elapsed / this.level.totalDuration);
    }
    getCurrentSegment() {
      if (!this.level || this.state !== STATE.PLAYING) return null;
      const seg = this.level.sequence[this.segmentIndex];
      if (!seg) return null;
      return { ...seg, index: this.segmentIndex, total: this.level.sequence.length };
    }
    getCombo() { return this.combo; }
    getState() { return this.state; }
  }

  MF.Game = { Game, STATE };

})(typeof window !== 'undefined' ? window : globalThis);
