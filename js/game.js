/**
 * game.js —— 核心游戏引擎（与平台解耦，只依赖 Pose/Storage/Levels）
 * -----------------------------------------------------------
 * 状态机：idle → countdown(3s) → playing → result
 * 时间线：按 level.sequence 推进
 * 计分：命中当前 segment 动作 +10×combo（combo 连中 +1，断连重置）
 * 通关条件：本关 sequence 出现的每种动作至少有效命中一次；未覆盖则在运行时追加补做段
 *           （每动作最多 2 轮，每段 8s，命中即提前结束），轮次耗尽仍未覆盖则未通关。
 * 结束：result = { score, stars, cleared, requiredActions, missingActions, completedActions,
 *                  makeupCount, level, maxScore, duration, ... }
 */
(function (global) {
  'use strict';

  const MF = global.MF = global.MF || {};

  const STATE = {
    IDLE: 'idle',
    COUNTDOWN: 'countdown',
    PLAYING: 'playing',
    PAUSED: 'paused',   // 真人离开活动区域：时间线冻结，恢复后从原处继续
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
      // 通关条件：本关 sequence 出现的每种动作至少有效命中一次
      this._segments = [];              // 运行时段序列（原 sequence + 补做段，不改 level 数据）
      this.completedActions = new Set();// 本局已有效命中的动作 id
      this._makeupRounds = {};          // 每个缺失动作已补做的轮数
      this._makeupCount = 0;            // 本局追加的补做段总数
      this._makeupSatisfied = false;    // 当前补做段已达成，待下一帧换段

      // 角色渲染
      this._charPose = 'idle';         // 当前动画姿态
      this._charFrame = 0;             // 动画帧计数
      this._particles = [];            // 命中特效粒子

      // 2D 立绘角色（替代 3D）
      this._avatarGender = 'male';       // 'male' | 'female'
      this._avatarImgs = {};             // { male: Image, female: Image }
      this._avatarReady = false;         // 两张立绘是否都已加载
      // 3D 占位图（GLB 加载空窗期显示，与就绪后的 3D 角色外观一致，避免 2D 立绘闪现）
      this._avatar3dImgs = {};           // { male: Image, female: Image }
      this._avatar3dStarted = false;     // 占位图预加载防重标志
      this._skeleton = null;             // 最新骨架 landmarks（可选，用于整体跟随）
      // 新玩法：动作触碰点位奖励
      this._pointMode = !!(MF.usePointRewards && MF.RewardPoints);
      this._rewardCanvas = null;
      this._pointPhaseIndex = -1;
      if (MF.RewardPoints) {
        MF.RewardPoints.onReward = (info) => this.onPointReward(info);
        MF.RewardPoints.onMiss = (action, hint) => {
          if (MF.Voice && typeof MF.Voice.pointMiss === 'function') MF.Voice.pointMiss(action, hint);
        };
        MF.RewardPoints.onWrongPoint = (action) => {
          if (MF.Voice && typeof MF.Voice.wrongPoint === 'function') MF.Voice.wrongPoint(action);
        };
      }
      this._avatarSmoothX = 0;           // 平滑后的水平偏移
      this._avatarSmoothY = 0;           // 平滑后的竖直偏移
      this._avatarSmoothScale = 1;       // 平滑后的缩放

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

    /** 本分支不加载任何角色立绘/3D 占位图 */
    initAvatarImages() {}

    /** 设置角色性别（进入游戏前调用） */
    setAvatarGender(g) {
      this._avatarGender = g === 'female' ? 'female' : 'male';
    }

    /** 接收骨架数据（由 main 的骨架循环每帧推送） */
    setSkeleton(landmarks) {
      this._skeleton = landmarks || null;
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
      // 通关条件：运行时段序列与动作覆盖状态（每关/每局重置）
      this._segments = lv.sequence ? lv.sequence.slice() : [];
      this.completedActions = new Set();
      this._makeupRounds = {};
      this._makeupCount = 0;
      this._makeupSatisfied = false;
      this.countdownRemain = 3;
      this.countdownPhase = 0;
      this._last3Warned = false;
      // 新玩法：每关重置点位状态
      this._pointMode = !!(MF.usePointRewards && MF.RewardPoints);
      this._pointPhaseIndex = -1;
      if (this._pointMode) {
        MF.RewardPoints.reset();
        this._rewardCanvas = document.getElementById('reward-canvas');
      }
    }

    /**
     * 暂停时间线（真人离开活动区域）。
     * 只冻结计时与动作判定，不关摄像头、不停 rAF —— 看门逻辑仍需逐帧检测真人是否回来。
     * 记录暂停起点，resume 时用暂停时长平移 startTime，保证 elapsed 连续不跳变。
     */
    pause() {
      if (this.state !== STATE.PLAYING && this.state !== STATE.COUNTDOWN) return false;
      this._pausedFrom = this.state;
      this._pauseStart = performance.now();
      this.state = STATE.PAUSED;
      this._lastTick = this._pauseStart;
      if (MF.Audio) MF.Audio.pauseBgm();   // 关卡暂停：背景音乐淡出
      return true;
    }

    /** 恢复时间线（真人返回活动区域） */
    resume() {
      if (this.state !== STATE.PAUSED) return false;
      const pausedMs = performance.now() - (this._pauseStart || performance.now());
      this.startTime += pausedMs;   // 平移起点 → elapsed 从冻结处继续
      this.state = this._pausedFrom || STATE.PLAYING;
      this._lastTick = performance.now();
      this._pausedFrom = null;
      this._pauseStart = 0;
      if (MF.Audio) MF.Audio.resumeBgm();  // 关卡恢复：背景音乐续播
      return true;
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
      if (MF.Audio) MF.Audio.startBgm();   // 关卡进行中播放背景音乐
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
      if (MF.Audio) MF.Audio.stopBgm();    // 退出关卡 / 结算：停止背景音乐
    }

    /** 外部 Pose 回调 —— 当前识别到的动作 */
    feedAction(actionType, confidence, duration) {
      if (this.state !== STATE.PLAYING) return;
      this._activeAction = actionType;
      // 新玩法：feedAction 只做动作指示，计分改由 RewardPoints 触碰事件驱动。
      if (this._pointMode) return;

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
        this.completedActions.add(actionType);
        if (seg.makeup && actionType === seg.action) this._makeupSatisfied = true;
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
      this._jumpStartY = this._charY || 0;  // 记录跳跃前 Y 位置
    }
  }

    /** 外部触发蹲下（识别到 squat 动作时调用，松手自动恢复） */
    triggerSquat() {
      if (this.state !== STATE.PLAYING) return;
      this._isSquatting = true;
      this._squatStartY = this._charY || 0;  // 记录蹲下前 Y 位置
    }

    /** 主循环 */
    _tick(now) {
      // rAF 的 now 是帧开始时刻，可能早于 start() 里记录的 performance.now()，
      // 负 dt 会让倒计时倒退、多播一个「4」。钳到非负。
      const dt = Math.max(0, (now - this._lastTick) / 1000);
      this._lastTick = now;

      if (this.state === STATE.PAUSED) {
        // 真人离开活动区域：时间线冻结，不推进 elapsed、不判定、不滚动。
        // rAF 继续跑只是为让看门逻辑（main._skeletonLoop）能检测真人回来并 resume。
        // ★ 必须续帧：这里 return 前若不 requestAnimationFrame，rAF 链会永久断裂，
        //   resume() 把 state 改回 PLAYING 后循环也不会复活（真机实测卡死）。
        this._rafId = requestAnimationFrame(this._tick);
        return;
      }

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

        if (!this._pointMode) {
          // 旧玩法：障碍生成（根据滚动距离）
          this.obstacleSpawnTimer -= dt;
          if (this.obstacleSpawnTimer <= 0) {
            const roll = Math.random();
            if (roll < 0.6) this.obstacles.push({ type: 'block', z: 1.0 });
            else if (roll < 0.85) this.obstacles.push({ type: 'low', z: 1.0 });
            else this.obstacles.push({ type: 'tall', z: 1.0 });
            this.obstacleSpawnTimer = 2.5 + Math.random() * 2;
          }
          this.gemSpawnTimer -= dt;
          if (this.gemSpawnTimer <= 0) {
            this.gems.push({ z: 1.0, yOffset: Math.random() < 0.5 ? 0.05 : 0.2 });
            this.gemSpawnTimer = 1.5 + Math.random() * 1.5;
          }
          if (!this.portal || this.portal.seg !== this.segmentIndex) {
            this.portal = { z: 2.0 + Math.random() * 0.5, seg: this.segmentIndex };
          }
          const projRate = (spd * dt) / 800;
          this.obstacles.forEach(o => { o.z -= projRate; });
          this.obstacles = this.obstacles.filter(o => o.z > -0.2);
          this.gems.forEach(g => { g.z -= projRate; });
          this.gems = this.gems.filter(g => g.z > -0.2);
          if (this.portal) this.portal.z -= projRate;
          this.obstacles = this.obstacles.filter(o => {
            if (o.z > 0.02 && o.z < 0.12) {
              const jumpedOver = this._inAir && o.type !== 'tall';
              const duckedUnder = !this._inAir && o.type === 'tall' && (this._charPose === 'squat');
              if (!jumpedOver && !duckedUnder) {
                if (this.combo > 0 && MF.Voice) MF.Voice.hitObstacle();
                this.combo = 0;
                this._spawnHitParticles();
              }
            }
            return o.z > -0.2;
          });
          this.gems = this.gems.filter(g => {
            if (g.z > 0.02 && g.z < 0.1) {
              this.score += 5;
              this._spawnHitParticles();
              return false;
            }
            return true;
          });
        } else if (MF.RewardPoints) {
          // 新玩法：奖励点由 currentSegment 决定，避免动作识别抖动漏判。
          MF.RewardPoints.update(this._skeleton, seg ? seg.action : null, dt);
        }

        // ============================================================
        // 跳跃 / 下蹲：角色垂直位移（2026-12-21 重写）
        // ----------------------------------------------------------
        // ★ 重要结论：3D 角色的跳跃/下蹲【不需要】人工垂直平移。
        //   BONE_MAP 里 Spine 用 [髋→肩]、腿用 [髋→膝→踝] 驱动，
        //   真人跳/蹲时 landmark 本身就在升降 → 骨骼旋转天然产生
        //   「跳：整体上升」「蹲：身体下沉而脚留在原位」。
        //   ★ 人工平移反而造成双重位移，且下蹲时会把脚也拖下去，
        //     违反「下蹲时模型脚应该不动，身体下蹲」的要求。
        //
        //   所以这里【只记录状态】供 2D 立绘回退使用，不干预 3D 角色。
        // ============================================================
        if (this._inAir) {
          this._airTimer -= dt;
          if (this._airTimer <= 0) {
            this._inAir = false;
            this._jumpStartY = null;   // 落地：回到起始高度
          }
        }

        // 下蹲状态：松手后复位
        if (!this._isSquatting && this._squatStartY != null) {
          this._isSquatting = false;
          this._squatStartY = null;
        }

      }

      // 渲染（仅奖励区域与散花层，无游戏背景、无人物模型）
      this._render();

      // 关卡结束（_segments 含运行时追加的补做段）
      if (this.state === STATE.PLAYING && this.segmentIndex >= this._segments.length) {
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

      // 补做段一旦有效命中即提前结束（达标立刻放行，不浪费体力）
      const makeupDone = !!(this._makeupSatisfied && seg.makeup);
      this._makeupSatisfied = false;

      // 新玩法：进入新阶段时点亮对应奖励点
      // ★ 把站立基线躯干高显式传给 RewardPoints，让它按体型缩放点位偏移/半径。
      //   用 baseline（校准时的站立值）而非实时骨架：跳/蹲时实时 torsoH 会变，
      //   逐帧重算缩放会让点位漂移。
      if (this._pointMode && MF.RewardPoints && this._pointPhaseIndex !== this.segmentIndex) {
        this._pointPhaseIndex = this.segmentIndex;
        const det = MF.App && MF.App.pose && MF.App.pose.detector;
        const torsoH = det && det.baseline ? det.baseline.torsoHeight : null;
        MF.RewardPoints.beginPhase(seg.action, seg.duration, torsoH);
        // 奖励区出现与首段/换段动作口令同帧触发：
        // 按段时长设独占窗口、按剩余时长裁剪口令长度、换段强抢占清掉上一段遗留语音
        if (MF.Voice) {
          MF.Voice.nextAction(seg.action, {
            durationSec: seg.duration,
            remainingSec: Math.max(0, seg.duration - this.segmentElapsed),
          });
        }
      }

      // 快结束时语音提醒（最后 3 秒）：只播「最后3秒」，不再重复动作名（杜绝「原地、原地」）
      // ⚠️ remain 用 Math.ceil，值为 3 会持续整整 1 秒（约 60 帧）。
      // 必须加一次性标记，否则每帧都入队一条「最后3秒」，把其它语音全部淹没。
      const remain = Math.ceil(seg.duration - this.segmentElapsed);
      if (remain === 3 && !this._last3Warned && !makeupDone) {
        this._last3Warned = true;
        if (MF.Voice) MF.Voice.speak('最后3秒', { rate: 1.05, priority: 'high' });
      }

      if (makeupDone || this.segmentElapsed >= seg.duration) {
        if (this._pointMode && MF.RewardPoints) {
          // 段末主动清掉本段未播完的命中/提示，防止串到下一段（最后一道防线）
          if (MF.Voice && typeof MF.Voice.cancel === 'function') MF.Voice.cancel();
          const stats = MF.RewardPoints.finishPhase();
          if (MF.Voice && typeof MF.Voice.phaseResult === 'function') MF.Voice.phaseResult(stats);
        }
        this.segmentIndex += 1;
        this.segmentElapsed = 0;
        // 🔧 换段不用再重置防抖字段：计分去重改为按段号（_scoredSegs），天然互不影响
        this._last3Warned = false;     // 新段落允许再次播报「最后3秒」
        // 原序列走完后，若还有动作未达成，追加补做段（有上限，防无限拖长）
        this._appendMakeupSegmentsIfNeeded();
        // 下一段动作口令统一由 beginPhase 处播报，避免同一动作重复入队
      }
    }

    _segmentStartTime() {
      let t = 0;
      for (let i = 0; i < this.segmentIndex; i++) t += this._segments[i].duration;
      return t;
    }

    _currentSegment() {
      return this.level && this._segments[this.segmentIndex];
    }

    /** 本关要求覆盖的动作集合（按 Actions.LIST 顺序，单一数据源） */
    requiredActions() {
      if (!this.level || !this.level.sequence) return [];
      const set = new Set(this.level.sequence.map(s => s.action));
      const order = MF.Actions && MF.Actions.LIST ? MF.Actions.LIST : [];
      const known = order.filter(a => set.has(a));
      const extra = [...set].filter(a => order.indexOf(a) < 0);
      return known.concat(extra);
    }

    /** 尚未有效命中的本关动作 */
    missingActions() {
      return this.requiredActions().filter(a => !this.completedActions.has(a));
    }

    /**
     * 原序列结束时检查动作覆盖：为每个缺失动作追加一个补做段。
     * 每个动作最多补做 MAKEUP_MAX_ROUNDS 轮；轮次耗尽仍未命中则不再追加，进入未通关结算。
     */
    _appendMakeupSegmentsIfNeeded() {
      if (this.segmentIndex < this._segments.length) return;
      const MAKEUP_DURATION = 8;
      const MAKEUP_MAX_ROUNDS = 2;
      const missing = this.missingActions();
      let added = 0;
      for (const action of missing) {
        const rounds = this._makeupRounds[action] || 0;
        if (rounds >= MAKEUP_MAX_ROUNDS) continue;
        this._makeupRounds[action] = rounds + 1;
        this._segments.push({ action, duration: MAKEUP_DURATION, makeup: true });
        this._makeupCount += 1;
        added += 1;
      }
      if (added && MF.Voice && typeof MF.Voice.speak === 'function') {
        MF.Voice.speak('补做还没完成的动作', { priority: 'high', rate: 1.05 });
      }
    }

    _finish() {
      this.state = STATE.RESULT;
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
      if (this._rewardCanvas) this._rewardCanvas.classList.remove('active');

      // 通关条件：本关 sequence 出现的每种动作至少有效命中一次（补做上限耗尽则未通关）
      const requiredActions = this.requiredActions();
      const missingActions = this.missingActions();
      const cleared = missingActions.length === 0;
      const starOf = r => r >= 0.9 ? 3 : r >= 0.7 ? 2 : r >= 0.5 ? 1 : 0;

      let maxScore, hitCount, totalSegs, rate, stars;
      if (this._pointMode && MF.RewardPoints) {
        // 新玩法：按有效触碰次数结算（补做段也算进期望总数，避免完成率虚高）
        const finalStats = MF.RewardPoints.finishPhase();
        if (MF.Voice && typeof MF.Voice.phaseResult === 'function' && finalStats.expected) {
          MF.Voice.phaseResult(finalStats);
        }
        totalSegs = MF.RewardPoints.getExpectedTotal({ sequence: this._segments });
        hitCount = MF.RewardPoints.getTotalHits();
        rate = totalSegs ? Math.min(1, hitCount / totalSegs) : 0;
        maxScore = totalSegs * 10 + Math.min(totalSegs, 5) * 5;
        stars = cleared ? starOf(rate) : 0;
      } else {
        // 旧玩法：每段最多计一次分
        maxScore = this._segments.reduce((s, seg, i) => {
          const combo = Math.min(i + 1, 6);
          const bonus = Math.min(combo - 1, 5) * 2;
          return s + 10 + bonus;
        }, 0);
        const eventCount = this.hits.filter(h => h.ok).length;
        const hitSegs = new Set();
        for (const h of this.hits) if (h.ok && h.seg != null) hitSegs.add(h.seg);
        hitCount = hitSegs.size;
        totalSegs = this._segments.length;
        rate = totalSegs ? Math.min(1, hitCount / totalSegs) : 0;
        stars = cleared ? starOf(rate) : 0;
        this._lastEventCount = eventCount;
      }

      const result = {
        score: this.score,
        maxScore,
        stars,
        hitCount,
        hitEventCount: this._pointMode ? hitCount : (this._lastEventCount || hitCount),
        totalSegs,
        rate,
        duration: this.elapsed,
        level: this.level,
        cleared,
        requiredActions,
        missingActions,
        completedActions: [...this.completedActions],
        makeupCount: this._makeupCount,
      };

      if (this.onResult) this.onResult(result);
      // 关卡结束语音：未通关不播「关卡完成」
      if (MF.Voice) {
        if (cleared) MF.Voice.levelComplete(stars, this.score);
        else if (typeof MF.Voice.speak === 'function') {
          MF.Voice.speak(`还有 ${missingActions.length} 个动作没完成，再来一次吧`, { priority: 'high' });
        }
      }
    }

    // ========== 渲染（仅奖励区域与散花层，无游戏背景、无人物模型）==========
    _render() {
      if (!this._pointMode || !MF.RewardPoints) return;
      if (!this._rewardCanvas) this._rewardCanvas = document.getElementById('reward-canvas');
      const rc = this._rewardCanvas;
      if (!rc) return;
      if (this.state === STATE.PLAYING) {
        rc.classList.add('active');
        const w = rc.clientWidth || window.innerWidth;
        const h = rc.clientHeight || window.innerHeight;
        MF.RewardPoints.draw(rc, w, h);
      } else {
        rc.classList.remove('active');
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

    /** 角色绘制：GLB 模式只用 3D 占位图（绝不闪 2D 立绘）→ 非 GLB 模式用 2D 立绘 → 回退 2D 小人 */
    _drawCharacter(w, h) {
      // ★ GLB 模式（含未就绪 / 已就绪但 3D 层被隐藏）一律不画 avatar-*.png 2D 立绘，
      //   只画与 3D 外观一致的占位图 avatar-3d-*.png；占位图未就绪则留空，绝不闪 2D 形象。
      //   9ff5493 起产品意图即「GLB 空窗期用 3D 占位图替换 2D 立绘闪现」，
      //   原条件只判 !_ready，漏掉了 ready 但 _visible=false 的情况。
      const glbMode = !!(MF.useGLBAvatar && MF.GLBAvatar);
      const ph = glbMode ? this._avatar3dImgs[this._avatarGender] : null;
      const img = glbMode ? ph : this._avatarImgs[this._avatarGender];
      if (glbMode ? !img : (!this._avatarReady || !img)) {
        if (glbMode) return;   // 占位图尚未加载完：宁可留空，也不闪 2D 立绘/小人
        // 非 GLB 回退：原 2D 卡通小人
        const pose = this._activeAction || this._charPose;
        this._charFrame += 1;
        if (MF.Scenes && MF.Scenes.drawCharacter) {
          MF.Scenes.drawCharacter(this.ctx, w, h, pose,
            this.level ? this.level.bgColor : '#4ade80', this._charFrame);
        }
        return;
      }
      this._charFrame += 1;
      const ctx = this.ctx;
      const t = this._charFrame * 0.06;

      // 基准：角色底部对齐阴影（h*0.95），高度约为画布的 0.62
      const playerX = w * 0.25;
      const baseY = h * 0.95;
      const targetH = h * 0.62;
      let drawH = targetH;
      let drawW = drawH * (img.width / img.height);
      let bobY = 0;
      let scaleExtra = 1;
      let rot = 0;
      let offX = 0;

      // 动作驱动（复用游戏状态）
      const pose = this._activeAction || this._charPose;
      const A = MF.Actions ? MF.Actions.ACTION : {};
      if (pose === A.JUMP || this._inAir) {
        bobY = -Math.abs(Math.sin(t * 1.6)) * 18 - 28;
        scaleExtra = 1.04;
        rot = Math.sin(t * 1.6) * 0.05;
      } else if (pose === A.SQUAT) {
        scaleExtra = 0.78;
        bobY = 8;
      } else if (pose === A.RUN || pose === A.WALK) {
        bobY = -Math.abs(Math.sin(t * 2.2)) * 8;
        rot = Math.sin(t * 2.2) * 0.03;
      } else {
        // idle 呼吸：极轻微起伏
        bobY = -Math.sin(t * 0.8) * 3;
      }

      // 骨架整体跟随（可选）：肩宽→缩放，髋中点→左右偏移，肩线→倾斜
      const lm = this._skeleton;
      if (lm && lm[11] && lm[12] && lm[23] && lm[24]) {
        const shL = lm[11], shR = lm[12], hipL = lm[23], hipR = lm[24];
        const shoulderSpan = Math.abs(shR.x - shL.x);
        // 归一化肩宽 0.15~0.45 → 缩放 0.9~1.15
        const sk = Math.max(0.9, Math.min(1.15, 0.75 + shoulderSpan * 1.2));
        scaleExtra *= sk;
        // 髋中点相对画面中心的左右偏移
        const hipMidX = (hipL.x + hipR.x) / 2;
        const targetOff = (0.5 - hipMidX) * w * 0.5;  // 镜像：人右移画面左
        this._avatarSmoothX += (targetOff - this._avatarSmoothX) * 0.15;
        offX = this._avatarSmoothX;
        // 肩线倾斜
        const tilt = Math.atan2(shR.y - shL.y, shR.x - shL.x);
        rot += (-tilt) * 0.5;
      } else {
        this._avatarSmoothX += (0 - this._avatarSmoothX) * 0.1;
      }

      drawH *= scaleExtra;
      drawW *= scaleExtra;
      const drawX = playerX + offX - drawW / 2;
      const drawY = baseY - drawH + bobY;

      ctx.save();
      if (rot) {
        // 绕底部中心旋转
        ctx.translate(playerX + offX, baseY + bobY);
        ctx.rotate(rot);
        ctx.drawImage(img, -drawW / 2, -drawH, drawW, drawH);
      } else {
        ctx.drawImage(img, drawX, drawY, drawW, drawH);
      }
      ctx.restore();
    }

    /** 新玩法：奖励点触碰回调 —— 计分、连击、反馈统一入口 */
    onPointReward(info) {
      if (this.state !== STATE.PLAYING) return;
      this.combo += 1;
      const bonus = Math.min(this.combo - 1, 5) * 2;
      const gain = 10 + bonus;
      this.score += gain;
      const action = info && info.action;
      if (action) this.completedActions.add(action);
      const seg = this._currentSegment();
      if (seg && seg.makeup && action === seg.action) this._makeupSatisfied = true;
      this._activeAction = action;
      this._charPose = action;
      this.hits.push({ action: info.action, ts: performance.now(), ok: true, seg: this.segmentIndex });
      // 本分支游戏画布为 null，散花实际绘制在 reward-canvas 上
      const rc = this._rewardCanvas || this.canvas;
      const w = rc ? (rc.clientWidth || rc.width || 0) : (global.innerWidth || 0);
      const h = rc ? (rc.clientHeight || rc.height || 0) : (global.innerHeight || 0);
      const x = (info.x || 0.5) * w;
      const y = (info.y || 0.5) * h;
      this._spawnHitParticles(x, y);
      if (this.onHit) this.onHit(this.combo, this.score, info, gain);
      // 达成动作并在奖励区拿到奖励：播放对应奖励音效（按动作类型 + 连击递进）
      if (MF.Audio) MF.Audio.playReward(this.combo, info.action);
      if (MF.Voice && typeof MF.Voice.pointHit === 'function') MF.Voice.pointHit(this.combo, info.action);
    }

    /** 命中时的粒子爆炸特效 */
    _spawnHitParticles(x, y) {
      const rc = this._rewardCanvas || this.canvas;
      const w = rc ? (rc.clientWidth || rc.width || 0) : (global.innerWidth || 0);
      const h = rc ? (rc.clientHeight || rc.height || 0) : (global.innerHeight || 0);
      const cx = x != null ? x : w / 2;
      const cy = y != null ? y : h / 2 - 60;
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
      const seg = this._segments[this.segmentIndex];
      if (!seg) return null;
      return { ...seg, index: this.segmentIndex, total: this._segments.length };
    }
    getCombo() { return this.combo; }
    getState() { return this.state; }
  }

  MF.Game = { Game, STATE };

})(typeof window !== 'undefined' ? window : globalThis);
