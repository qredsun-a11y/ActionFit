/**
 * main.js —— 主应用：屏幕切换、事件绑定、地图渲染、日历
 * -----------------------------------------------------------
 * App 对象暴露给外部，所有交互入口统一收敛。
 */
(function (global) {
  'use strict';

  const MF = global.MF = global.MF || {};
  const Storage = MF.Storage;
  const Levels = MF.Levels;
  const Pose = MF.Pose;
  const Actions = MF.Actions;                 // 八个动作单一数据源（见 js/actions.js）
  const ACTION_LABEL = Pose.ACTION_LABEL;     // 带 emoji 的动作显示名（= Actions.label）
  const { Game } = MF.Game;

  // 关卡真实经纬度坐标（替代旧的 [0,1] 比例值）
  // 直接从 MF.ChinaMap.LEVEL_GEO 取

  // =========================================================
  // App
  // =========================================================
  const App = {
    currentScreen: 'home',
    pose: null,        // MediaPipePoseAdapter 实例
    game: null,        // Game 实例
    _hudTimer: null,
    gender: 'male',    // 角色性别（'male' | 'female'），进入游戏前选定
    GENDER_KEY: 'motionfit_gender',

    init() {
      // 读取已保存的性别选择（决定 2D 立绘角色）
      try {
        const saved = localStorage.getItem(this.GENDER_KEY);
        if (saved === 'male' || saved === 'female') this.gender = saved;
      } catch (e) {}
      // 初始化 Pose 和 Game
      // 多人方案 B：默认关（沿用稳定的单人 A）；URL ?multi=1 或 MF.useMultiPose=true 开启。
      // B 内部在依赖/模型/浏览器不支持时会自动就地降级为 A，无需外部处理。
      try {
        const wantMulti = (typeof MF !== 'undefined' && MF.useMultiPose === true)
          || /[?&]multi=1(?:&|$)/.test(location.search);
        // Worker 灰度：默认关；?worker=1 或 MF.useWorkerPose=true 开启。仅对多人 B 方案生效。
        const wantWorker = (typeof MF !== 'undefined' && MF.useWorkerPose === true)
          || /[?&]worker=1(?:&|$)/.test(location.search);
        if (wantMulti && MF.TasksPoseAdapter) {
          this.pose = new MF.TasksPoseAdapter({ useWorker: wantWorker });
          console.log('[App] 已启用多人姿态方案（' + (wantWorker ? 'Worker优先' : '同步推理') + '，失败自动回退单人）');
        } else {
          this.pose = new Pose.Pose();
        }
      } catch (e) {
        console.warn('[App] 多人姿态初始化异常，回退单人:', e && e.message || e);
        this.pose = new Pose.Pose();
      }
      // 主角丢失/被换人 → 语音提示重新校准
      if (this.pose && typeof this.pose.setPlayerLostCallback === 'function') {
        this.pose.setPlayerLostCallback(() => {
          if (MF.Voice && typeof MF.Voice.pointMiss === 'function') {
            MF.Voice.pointMiss(null, '请保持画面里只有你一个人');
          }
        });
      }
      this.game = new Game();
      // 2D 立绘角色：预加载并应用性别
      if (typeof this.game.initAvatarImages === 'function') this.game.initAvatarImages();
      if (typeof this.game.setAvatarGender === 'function') this.game.setAvatarGender(this.gender);

      // Pose 回调
      this.pose.setActionCallback((action, conf, dur) => {
        // 同步给 Game
        this.game.feedAction(action, conf, dur);
        // 特殊动作直接触发跑酷物理
        if (action === 'jump') this.game.triggerJump();
        if (action === 'squat') this.game.triggerSquat();
        // UI：动作指示器
        const el = document.getElementById('action-indicator');
        if (el) {
          el.textContent = `${ACTION_LABEL[action] || action}${this.game.getCombo() > 1 ? ` ×${this.game.getCombo()}` : ''}`;
        }
      });
      this.pose.setBaselineReady(() => {
        // 校准完成后可显示提示
      });

      // Game 结果回调
      this.game.onResult = (result) => this._onGameResult(result);
      // Game 命中回调（娱乐化飘字）
      this.game.onHit = (combo, score, info, gain) => this._showHitPop(combo, gain);

      // Game canvas
      const gameCanvas = document.getElementById('game-canvas');
      this.game.loadLevel('hainan', gameCanvas); // 预加载但不启动

      this._bindEvents();
      this._syncAudioButtons();
      this._renderHome();
      this._renderThumbMap();

      // 🔧 优化：预加载中国地图 GeoJSON（首页首次打开就开始加载，避免地图空白）
      if (MF.ChinaMap && MF.ChinaMap.loadGeoJSON) {
        MF.ChinaMap.loadGeoJSON().catch(() => {});
      }

      // 🔧 全局错误捕获（写入 console，便于排查运行时崩溃）
      window.addEventListener('error', (e) => {
        console.error('[Global Error]', e.message, e.filename, e.lineno);
      });
      window.addEventListener('unhandledrejection', (e) => {
        console.error('[Unhandled Promise]', e.reason);
      });

      // 默认不启动 pose（省资源），进关卡时才启动
    },

    /**
     * 把唯一的摄像头 video 幂等搬进目标容器。
     * 全局始终只有一个 video 消费 MediaStream（防 Android Chrome 解码竞争）。
     * 清理容器里残留的旧 video（srcObject 已空的黑屏元素会盖住新视频）。
     * @param {Element} container 目标容器（.cal-preview / .stage）
     * @param {HTMLVideoElement} video pose.video
     * @param {string} id 目标 id（cal-video / video）
     */
    _mountPoseVideo(container, video, id) {
      if (!container || !video) return;
      // 移除容器内除目标 video 外的其它 video（重试残留）
      container.querySelectorAll('video').forEach((v) => {
        if (v !== video) v.remove();
      });
      if (video.parentNode !== container || video.id !== id) {
        container.insertBefore(video, container.firstChild);
        video.id = id;
      }
      video.style.cssText = '';
      video.muted = true; video.playsInline = true;
      const p = video.play();
      if (p && p.catch) p.catch(() => {});
    },

    // ---------- 屏幕切换 ----------
    switchScreen(name) {
      document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
      const next = document.getElementById('screen-' + name);
      if (next) next.classList.add('active');
      this.currentScreen = name;
      window.scrollTo(0, 0);
    },

    /** 统一解析关卡：支持 id 字符串或每日挑战直接传入的 level 对象（与 Game.loadLevel 口径一致） */
    _resolveLevel(levelIdOrObj) {
      if (levelIdOrObj && typeof levelIdOrObj === 'object') return levelIdOrObj;
      return Levels.get(levelIdOrObj);
    },

    _bindEvents() {
      const self = this;

      // 首页主按钮 —— 全通关后切换为每日挑战
      document.getElementById('btn-start').onclick = () => {
        if (Levels.allLevelsCleared()) {
          self._pickDailyDifficulty();
        } else {
          self.showMap();
        }
      };
      document.getElementById('btn-calendar').onclick = () => self.showCalendar();

      // 每日挑战难度弹窗（页面内弹窗，点确定后只启动一次，避免原生 prompt 在移动端重复弹出）
      const ddModal = document.getElementById('daily-difficulty-modal');
      if (ddModal) {
        ddModal.querySelectorAll('.dd-option').forEach(btn => {
          btn.onclick = () => {
            self._dailyDiff = btn.getAttribute('data-diff') || 'normal';
            ddModal.querySelectorAll('.dd-option').forEach(b =>
              b.classList.toggle('active', b === btn));
          };
        });
        document.getElementById('dd-confirm').onclick = () => self._confirmDailyDifficulty();
        document.getElementById('dd-cancel').onclick = () => self._closeDailyDifficulty();
        ddModal.onclick = (e) => { if (e.target === ddModal) self._closeDailyDifficulty(); };
      }

      // 首页角色性别选择（进入游戏前选定，决定 3D 角色形象）
      document.querySelectorAll('.gp-option').forEach(btn => {
        btn.onclick = () => {
          const g = btn.getAttribute('data-gender') === 'female' ? 'female' : 'male';
          self.gender = g;
          // 更新按钮高亮
          document.querySelectorAll('.gp-option').forEach(b => {
            const on = b === btn;
            b.classList.toggle('active', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
          });
          // 保存到本地，并同时应用到精细 3D 与 2D 立绘
          try { localStorage.setItem(self.GENDER_KEY, g); } catch (e) {}
          if (self.game && typeof self.game.setAvatarGender === 'function') {
            self.game.setAvatarGender(g);
          }
          if (MF.useAvatar3D && MF.Avatar3D && typeof MF.Avatar3D.setGender === 'function') {
            MF.Avatar3D.setGender(g);
          }
          if (MF.useGLBAvatar && MF.GLBAvatar && typeof MF.GLBAvatar.setGender === 'function') {
            MF.GLBAvatar.setGender(g);
          }
        };
      });

      // 所有返回按钮
      document.querySelectorAll('[data-back]').forEach(btn => {
        btn.onclick = () => {
          self._stopPoseIfRunning();
          const target = btn.getAttribute('data-back');
          if (target === 'home') self.showHome();
          else if (target === 'map') self.showMap();
        };
      });

      // 关卡地图：canvas 点击/touch/hover + window resize 重绘
      const mapCanvas = document.getElementById('map-canvas');
      mapCanvas.addEventListener('click', (e) => self._onMapClick(e));
      mapCanvas.addEventListener('touchend', (e) => {
        // 阻止延迟，立即调用（iOS Safari click 有 300ms 延迟）
        e.preventDefault();
        const t = e.changedTouches[0];
        self._onMapClick({ clientX: t.clientX, clientY: t.clientY });
      }, { passive: false });
      mapCanvas.addEventListener('mousemove', (e) => self._onMapHover(e));
      mapCanvas.addEventListener('mouseleave', () => {
        const tip = document.getElementById('map-tooltip');
        if (tip) tip.classList.add('hidden');
        mapCanvas.style.cursor = 'crosshair';
      });
      window.addEventListener('resize', () => {
        if (self.currentScreen === 'map') self._renderMap();
        if (self.currentScreen === 'game') {
          const stage = document.getElementById('three-canvas').parentNode;
          if (MF.useGLBAvatar && MF.GLBAvatar && MF.GLBAvatar.isReady() && MF.GLBAvatar._visible) {
            MF.GLBAvatar.resize(stage.clientWidth, stage.clientHeight);
          }
          const a3 = MF.Avatar3D;
          if (a3 && a3.isEnabled() && a3._visible) {
            a3.resize(stage.clientWidth, stage.clientHeight);
          }
        }
      });

      // 游戏 HUD 退出
      document.getElementById('btn-quit').onclick = () => self._quitGame();

      // 游戏 HUD 音频开关（背景音乐 / 奖励音效独立开启、关闭，状态持久化）
      const bindAudioToggle = (id, kind) => {
        const btn = document.getElementById(id);
        if (!btn) return;
        btn.onclick = () => {
          if (!MF.Audio) return;
          if (kind === 'bgm') MF.Audio.setBgmEnabled(!MF.Audio.isBgmEnabled());
          else {
            const on = MF.Audio.setSfxEnabled(!MF.Audio.isSfxEnabled());
            if (on) MF.Audio.playReward(1, 'armstretch');   // 开启时给一声短提示音
          }
          self._syncAudioButtons();
        };
      };
      bindAudioToggle('btn-bgm', 'bgm');
      bindAudioToggle('btn-sfx', 'sfx');

      // 结果页
      document.getElementById('btn-retry').onclick = () => {
        const lv = self.game.level;
        if (lv) self.showGame(lv.id);
      };
      document.getElementById('btn-next').onclick = () => {
        const lv = self.game.level;
        if (lv) {
          const nextId = Levels.nextId(lv.id);
          if (nextId && Levels.isUnlocked(nextId)) self.showGame(nextId);
          else self.showMap();
        }
      };
      document.getElementById('btn-home').onclick = () => self.showMap();

      // 日历
      document.getElementById('cal-prev').onclick = () => self._shiftMonth(-1);
      document.getElementById('cal-next').onclick = () => self._shiftMonth(+1);
    },

    // =========================================================
    // 首页 Home
    // =========================================================
    showHome() {
      this._stopPoseIfRunning();
      this.switchScreen('home');
      this._renderHome();
      this._renderThumbMap();
    },
    _renderHome() {
      const streak = Storage.streak();
      const total = Storage.totalCleared(Levels.list);
      const today = Storage.todayCount();
      document.getElementById('stat-streak').textContent = streak;
      document.getElementById('stat-total').textContent = total;
      document.getElementById('stat-today').textContent = today;

      // 主按钮动态切换
      const btnStart = document.getElementById('btn-start');
      if (Levels.allLevelsCleared()) {
        btnStart.textContent = '🎲 每日挑战（已通关神州）';
      } else {
        btnStart.textContent = '🗺️ 开始神州闯关';
      }

      // 性别选择按钮高亮同步
      document.querySelectorAll('.gp-option').forEach(b => {
        const on = b.getAttribute('data-gender') === this.gender;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });

      // 首页缩略地图（真实 GeoJSON Canvas）
      this._renderThumbMap();
    },

    _renderThumbMap() {
      const canvas = document.getElementById('home-map-canvas');
      if (!canvas) return;
      // 等布局完成（从 display:none → active 后首次渲染）
      requestAnimationFrame(() => {
        const w = canvas.width = canvas.clientWidth || 260;
        const h = canvas.height = Math.round(w * 0.75);
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, w, h);

        const markerGeos = Levels.all.map(lv => lv.geoCoord);
        const gj = MF.ChinaMap.getCached();

        let project;
        if (gj) {
          const res = MF.ChinaMap.drawGeoJSON(ctx, gj, w, h, {
            stroke: 'rgba(78,205,196,0.8)',
            fill: 'rgba(78,205,196,0.16)',
            lineWidth: 1.2,
          }, markerGeos);
          project = res.project;
        } else {
          // 异步加载后重画
          MF.ChinaMap.loadGeoJSON().then(() => {
            if (this.currentScreen === 'home') {
              requestAnimationFrame(() => this._renderThumbMap());
            }
          });
          const b = MF.ChinaMap.computeBoundsWithMarkers({ type: 'FeatureCollection', features: [] }, markerGeos);
          project = MF.ChinaMap.makeProjector(b, w, h);
        }

        // 关卡点（缩略图上小一点）
        Levels.all.forEach(lv => {
          const pos = project(lv.geoCoord[0], lv.geoCoord[1]);
          const done = Storage.levelBest(lv.id) != null;
          const unlocked = Levels.isUnlocked(lv.id);
          ctx.save();
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, 4, 0, Math.PI*2);
          if (done) {
            ctx.fillStyle = '#ffc857'; ctx.shadowColor = '#ffc857'; ctx.shadowBlur = 6;
          } else if (unlocked) {
            ctx.fillStyle = '#ff8a5b'; ctx.shadowColor = '#ff8a5b'; ctx.shadowBlur = 4;
          } else {
            ctx.fillStyle = 'rgba(100,110,140,0.4)';
          }
          ctx.fill();
          ctx.restore();
        });
      });
    },

    // =========================================================
    // 关卡地图 Map
    // =========================================================
    showMap() {
      this._stopPoseIfRunning();
      this.switchScreen('map');
      // 🔧 立即同步渲染一次（fallback 尺寸兜底，保证 _mapProject 总是被设置）
      this._renderMap();
      // 等浏览器 layout 完（从 display:none → flex 需要一帧）后用真实尺寸重绘
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          this._renderMap();
        });
      });
      this._renderMapAction();
    },

    /** 当前该挑战的关卡：第一个「已解锁且未通关」的关卡；全通关时回退到首关供重玩 */
    _currentLevel() {
      return Levels.all.find(lv =>
        Levels.isUnlocked(lv.id) && !Storage.levelBest(lv.id)
      ) || Levels.all[0] || null;
    },

    /** 渲染地图页底部主卡片 —— 用户一眼知道「下一步玩什么、点哪里开始」 */
    _renderMapAction() {
      const lv = this._currentLevel();
      this._currentLevelId = lv ? lv.id : null;
      const cleared = Levels.all.filter(l => Storage.levelBest(l.id)).length;
      const totalStars = Levels.all.reduce((s, l) => {
        const b = Storage.levelBest(l.id);
        return s + (b ? (b.stars || 0) : 0);
      }, 0);
      const labelFull = document.querySelector('#map-action .ma-label-full');
      const labelShort = document.querySelector('#map-action .ma-label-short');
      const setLabel = (full, short) => {
        if (labelFull) labelFull.textContent = full;
        if (labelShort) labelShort.textContent = short;
      };

      const progressEl = document.getElementById('map-progress');
      if (progressEl) progressEl.textContent = `${cleared} / ${Levels.all.length} 站`;
      const fill = document.getElementById('map-progress-fill');
      if (fill) fill.style.width = `${(cleared / Levels.all.length) * 100}%`;
      const jpStar = document.querySelector('#journey-progress .jp-text');
      if (jpStar) jpStar.title = `已获得 ${totalStars} 颗星`;
      this._renderJourney();
      if (!lv) {
        setLabel('🏆 全部通关 · 挑战完成', '🏆 已完成');
        const badgeDone = document.getElementById('ma-step');
        if (badgeDone) badgeDone.textContent = '全程达成';
        document.getElementById('ma-emoji').textContent = '🏆';
        document.getElementById('ma-name').textContent = '全部关卡已通关';
        document.getElementById('ma-meta').textContent = '点击地图上的圆点可重玩刷分';
        this._renderLevelChips();
        return;
      }
      setLabel('🎯 下一站 · 准备出发', '🎯 下一站');
      const badge = document.getElementById('ma-step');
      if (badge) badge.textContent = `第 ${Levels.all.indexOf(lv) + 1} 站`;
      document.getElementById('ma-emoji').textContent = lv.emoji;
      document.getElementById('ma-name').textContent = lv.fullName;
      document.getElementById('ma-meta').textContent =
        `${lv.seasonLabel} · ${this._difficultyLabel(lv.difficulty)} · ${lv.totalDuration}秒 · ${lv.sequence.length}段动作`;

      const btn = document.getElementById('ma-start');
      btn.textContent = `开始闯关 · ${lv.name} →`;
      btn.onclick = () => this.showGame(lv.id);
      this._renderLevelChips();
    },

    /** 关卡快捷列表：地图点位密集时仍可一键进入任意已解锁站点 */
    _renderLevelChips() {
      const box = document.getElementById('map-levels');
      if (!box) return;
      const current = this._currentLevel();
      box.innerHTML = '';

      Levels.all.forEach((lv, i) => {
        const done = Storage.levelBest(lv.id) != null;
        const unlocked = Levels.isUnlocked(lv.id);
        const isCurrent = !!current && lv.id === current.id;
        const state = isCurrent ? '当前' : done ? '已通关' : unlocked ? '可挑战' : '未解锁';

        const best = Storage.levelBest(lv.id);
        const stars = best ? (best.stars || 0) : 0;
        const starHTML = done
          ? `<span class="chip-stars">${[0,1,2].map(n => `<span class="${n < stars ? 'on' : ''}">★</span>`).join('')}</span>`
          : `<span class="chip-stars"></span>`;

        const btn = document.createElement('button');
        btn.className = 'map-level-chip ' +
          (isCurrent ? 'st-current' : done ? 'st-done' : unlocked ? 'st-open' : 'st-locked');
        btn.title = `${lv.fullName} · ${lv.seasonLabel} · ${this._difficultyLabel(lv.difficulty)} · ${lv.totalDuration}秒` +
          (done ? ` · 最佳 ${best.score} 分 · ${stars} 星` : '');
        btn.innerHTML =
          `<span class="chip-top">第${i + 1}站 · ${state}</span>` +
          `<span class="chip-emoji">${unlocked ? lv.emoji : '🔒'}</span>` +
          `<span class="chip-name"></span>` + starHTML;
        btn.querySelector('.chip-name').textContent = lv.name;
        btn.onclick = () => {
          if (!Levels.isUnlocked(lv.id)) {
            const prev = Levels.get(lv.unlockPrev);
            alert(`🔒 【${lv.name}】还没有解锁\n先通关【${prev ? prev.name : '前一关'}】，就能来这一站啦！`);
            return;
          }
          this.showGame(lv.id);
        };
        box.appendChild(btn);
      });
    },

    /** 旅程站点轴：10 站连成一条路线，已通关点亮金色、当前站呼吸高亮、未解锁灰显 */
    _renderJourney() {
      const box = document.getElementById('journey-nodes');
      if (!box) return;
      const current = this._currentLevel();
      box.innerHTML = '';
      Levels.all.forEach((lv, i) => {
        const done = Storage.levelBest(lv.id) != null;
        const unlocked = Levels.isUnlocked(lv.id);
        const isCurrent = !!current && lv.id === current.id;
        const state = done ? 'done' : isCurrent ? 'current' : unlocked ? 'open' : 'locked';
        const btn = document.createElement('button');
        btn.className = `js-node ${state}`;
        btn.title = `${lv.fullName} · ${done ? '已通关' : isCurrent ? '当前站' : unlocked ? '可挑战' : '未解锁'}`;
        const glyph = done ? '★' : isCurrent ? lv.emoji : unlocked ? (i + 1) : '🔒';
        btn.innerHTML =
          `<span class="js-node-circle">${glyph}</span>` +
          `<span class="js-node-label"></span>`;
        btn.querySelector('.js-node-label').textContent = lv.name.length > 4 ? lv.name.slice(0, 4) : lv.name;
        btn.onclick = () => {
          if (!Levels.isUnlocked(lv.id)) {
            const prev = Levels.get(lv.unlockPrev);
            alert(`🔒 【${lv.name}】还没有解锁\n先通关【${prev ? prev.name : '前一关'}】，就能来这一站啦！`);
            return;
          }
          this.showGame(lv.id);
        };
        box.appendChild(btn);
      });
    },
    async _renderMap() {
      const canvas = document.getElementById('map-canvas');
      if (!canvas) return;
      const w = canvas.width = canvas.clientWidth || 400;
      const h = canvas.height = canvas.clientHeight || 500;
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, w, h);

      // 背景（海洋蓝渐变）
      const bg = ctx.createLinearGradient(0, 0, w, h);
      bg.addColorStop(0, '#162a4a'); bg.addColorStop(0.55, '#11203a'); bg.addColorStop(1, '#0e1730');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);

      // 关卡 marker 的真实经纬度集合（用于扩展 bounds 保证 marker 在图内）
      const markerGeos = Levels.all.map(lv => lv.geoCoord);

      // 画中国地图
      let project, bounds;
      const gj = MF.ChinaMap.getCached();
      if (gj) {
        const res = MF.ChinaMap.drawGeoJSON(ctx, gj, w, h, {
          stroke: '#4ecdc4', fill: 'rgba(78,205,196,0.14)', lineWidth: 1.2,
        }, markerGeos);
        project = res.project;
        bounds = res.bounds;
      } else {
        // 没加载完 — 异步加载后重画
        MF.ChinaMap.loadGeoJSON().then(() => {
          if (this.currentScreen === 'map') {
            requestAnimationFrame(() => this._renderMap());
          }
        });
        // 先用关卡 geo 和硬编码 bounds 临时算一个 project
        bounds = { minLon: 72.5, maxLon: 137.5, minLat: 16, maxLat: 51 };
        project = MF.ChinaMap.makeProjector(bounds, w, h);
      }

      // ⚠️ 把 project 存下来给点击检测用（保证绘制坐标和命中坐标完全一致）
      this._mapProject = project;

      // 经纬网格（用 project 算，保证和地图对齐）
      ctx.strokeStyle = 'rgba(78,205,196,0.10)'; ctx.lineWidth = 1;
      const stepLon = (bounds.maxLon - bounds.minLon) / 7;
      const stepLat = (bounds.maxLat - bounds.minLat) / 7;
      for (let i = 0; i <= 7; i++) {
        const lon = bounds.minLon + stepLon * i;
        const p1 = project(lon, bounds.minLat);
        const p2 = project(lon, bounds.maxLat);
        ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
      }
      for (let i = 0; i <= 7; i++) {
        const lat = bounds.minLat + stepLat * i;
        const p1 = project(bounds.minLon, lat);
        const p2 = project(bounds.maxLon, lat);
        ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
      }

      // 关卡点（用同一个 project 定位，保证和地图对齐）
      const currentLv = this._currentLevel();
      const HIT_R = 18;

      // 🌟 旅程路线：按站点顺序把关卡连成一条发光路径（主流闯关地图核心视觉）
      if (Levels.all.length > 1) {
        const pts = Levels.all.map(lv => project(lv.geoCoord[0], lv.geoCoord[1]));
        // 先画整条底线路（虚线）
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.strokeStyle = 'rgba(78,205,196,0.28)';
        ctx.lineWidth = 2.5;
        ctx.setLineDash([6, 7]);
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.setLineDash([]);
        // 再画已走过的路段（金色实线）：连续通关的前缀
        let walked = 0;
        while (walked < Levels.all.length - 1 && Storage.levelBest(Levels.all[walked].id)) walked++;
        if (walked > 0) {
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i <= walked; i++) ctx.lineTo(pts[i].x, pts[i].y);
          ctx.strokeStyle = 'rgba(255,200,87,0.75)';
          ctx.lineWidth = 3;
          ctx.shadowColor = '#ffc857'; ctx.shadowBlur = 10;
          ctx.stroke();
        }
        ctx.restore();
      }

      Levels.all.forEach(lv => {
        const pos = project(lv.geoCoord[0], lv.geoCoord[1]);
        const done = Storage.levelBest(lv.id) != null;
        const unlocked = Levels.isUnlocked(lv.id);
        const isCurrent = !!currentLv && lv.id === currentLv.id;

        ctx.save();
        // 可点击命中区（虚线描边）—— 让「这里能点」变得可见
        if (unlocked) {
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, HIT_R, 0, Math.PI * 2);
          ctx.strokeStyle = isCurrent ? 'rgba(251,146,60,0.65)' : 'rgba(74,222,128,0.30)';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([4, 4]);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        // 当前关卡：双层光圈，从其他点中跳出来
        if (isCurrent) {
          ctx.beginPath(); ctx.arc(pos.x, pos.y, 15, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(251,146,60,0.55)'; ctx.lineWidth = 3; ctx.stroke();
          ctx.beginPath(); ctx.arc(pos.x, pos.y, 20, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(251,146,60,0.25)'; ctx.lineWidth = 1.5; ctx.stroke();
        }

        if (done) {
          // ✅ 已通关：金色星级徽章（可重玩），显示获得的星数
          const best = Storage.levelBest(lv.id);
          const stars = best ? (best.stars || 0) : 0;
          ctx.fillStyle = '#ffc857'; ctx.shadowColor = '#ffc857'; ctx.shadowBlur = 16;
          ctx.beginPath(); ctx.arc(pos.x, pos.y, 12, 0, Math.PI*2); ctx.fill();
          ctx.shadowBlur = 0;
          ctx.strokeStyle = '#fff8e7'; ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.arc(pos.x, pos.y, 12, 0, Math.PI*2); ctx.stroke();
          ctx.fillStyle = '#7a4a00';
          ctx.font = 'bold 11px system-ui';
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText('★'.repeat(Math.max(1, stars)), pos.x, pos.y + 1);
        } else if (isCurrent) {
          // 🎯 当前关卡：橙色大点 + ▶
          ctx.fillStyle = '#fb923c'; ctx.shadowColor = '#fb923c'; ctx.shadowBlur = 22;
          ctx.beginPath(); ctx.arc(pos.x, pos.y, 12, 0, Math.PI*2); ctx.fill();
          ctx.shadowBlur = 0;
          ctx.fillStyle = '#fff';
          ctx.beginPath(); ctx.arc(pos.x, pos.y, 9, 0, Math.PI*2); ctx.fill();
          ctx.fillStyle = '#c2410c';
          ctx.font = 'bold 11px system-ui';
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText('▶', pos.x, pos.y + 1);
        } else if (unlocked) {
          // 🔓 可挑战：橙色
          ctx.fillStyle = '#fb923c'; ctx.shadowColor = '#fb923c'; ctx.shadowBlur = 16;
          ctx.beginPath(); ctx.arc(pos.x, pos.y, 10, 0, Math.PI*2); ctx.fill();
          ctx.shadowBlur = 0;
          ctx.fillStyle = '#fff'; ctx.font = 'bold 12px system-ui';
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText(lv.emoji, pos.x, pos.y + 1);
        } else {
          // 🔒 未解锁：灰色锁
          ctx.fillStyle = 'rgba(100,110,140,0.5)';
          ctx.beginPath(); ctx.arc(pos.x, pos.y, 9, 0, Math.PI*2); ctx.fill();
          ctx.fillStyle = 'rgba(220,226,240,0.65)'; ctx.font = '11px system-ui';
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText('🔒', pos.x, pos.y + 1);
        }
        ctx.restore();
      });

      // 标签只画简称（完整信息放在下方卡片与快捷列表），并做碰撞避让
      const placed = [];
      Levels.all.forEach(lv => {
        const pos = project(lv.geoCoord[0], lv.geoCoord[1]);
        const unlocked = Levels.isUnlocked(lv.id);
        const isCurrent = !!currentLv && lv.id === currentLv.id;

        ctx.font = 'bold 12px system-ui';
        const boxW = ctx.measureText(lv.name).width + 10;
        const boxH = 20;
        const candidates = [pos.y + 26, pos.y - 20, pos.y + 44, pos.y - 38, pos.y + 62, pos.y - 56];
        let ly = candidates[0];
        for (const cy of candidates) {
          const box = { x: pos.x - boxW / 2, y: cy - 13, w: boxW, h: boxH };
          const overlap = placed.some(p =>
            !(box.x + box.w < p.x || box.x > p.x + p.w || box.y + box.h < p.y || box.y > p.y + p.h)
          );
          if (!overlap) { placed.push(box); ly = cy; break; }
        }

        // 标签移位时用引导线连回圆点
        if (Math.abs(ly - candidates[0]) > 1) {
          ctx.beginPath();
          ctx.moveTo(pos.x, pos.y + (ly < pos.y ? -12 : 12));
          ctx.lineTo(pos.x, ly + (ly < pos.y ? 5 : -13));
          ctx.strokeStyle = unlocked ? 'rgba(245,245,250,0.35)' : 'rgba(160,168,192,0.22)';
          ctx.lineWidth = 1; ctx.stroke();
        }

        ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
        ctx.shadowColor = 'rgba(0,0,0,0.95)'; ctx.shadowBlur = 4;
        ctx.font = 'bold 12px system-ui';
        ctx.fillStyle = isCurrent ? '#ffd0a8' : unlocked ? '#f5f5fa' : 'rgba(160,168,192,0.55)';
        ctx.fillText(lv.name, pos.x, ly);
        ctx.shadowBlur = 0;
      });
    },
    _difficultyLabel(d) {
      return d === 'easy' ? '入门' : d === 'normal' ? '进阶' : '挑战';
    },

    /** 屏幕坐标 → 关卡命中（点击与 hover 共用同一套坐标换算，保证所见即所点） */
    _hitLevelAt(clientX, clientY) {
      const canvas = document.getElementById('map-canvas');
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.width / rect.width;
      const scaleY = canvas.height / rect.height;
      const x = (clientX - rect.left) * scaleX;
      const y = (clientY - rect.top) * scaleY;
      const project = this._mapProject;
      if (!project) return null;

      for (const lv of Levels.all) {
        const pos = project(lv.geoCoord[0], lv.geoCoord[1]);
        const dx = x - pos.x, dy = y - pos.y;
        // 命中半径 18px：与绘制的虚线热区一致，手指点击也够用
        if (dx * dx + dy * dy < 18 * 18) {
          return { lv, x: clientX - rect.left, y: clientY - rect.top };
        }
      }
      return null;
    },

    /** hover 提示：把「能不能点、点了会怎样」提前告诉用户 */
    _onMapHover(e) {
      const canvas = document.getElementById('map-canvas');
      const tip = document.getElementById('map-tooltip');
      const hit = this._hitLevelAt(e.clientX, e.clientY);
      if (!hit || !tip) {
        if (tip) tip.classList.add('hidden');
        canvas.style.cursor = 'crosshair';
        return;
      }
      const done = Storage.levelBest(hit.lv.id) != null;
      const unlocked = Levels.isUnlocked(hit.lv.id);
      const status = !unlocked ? '未解锁 · 先通关上一站'
        : done ? '已通关 · 点击重玩刷分'
        : '可挑战 · 点击进入';
      canvas.style.cursor = unlocked ? 'pointer' : 'not-allowed';
      tip.textContent = `${hit.lv.emoji} ${hit.lv.fullName} · ${status}`;
      tip.style.left = hit.x + 'px';
      tip.style.top = (hit.y - 14) + 'px';
      tip.classList.remove('hidden');
    },

    _onMapClick(e) {
      const hit = this._hitLevelAt(e.clientX, e.clientY);
      if (!hit) return;
      const lv = hit.lv;
      if (!Levels.isUnlocked(lv.id)) {
        const prev = Levels.get(lv.unlockPrev);
        alert(`🔒 【${lv.name}】还没有解锁\n先通关【${prev ? prev.name : '前一关'}】，就能来这一站啦！`);
        return;
      }
      this.showGame(lv.id);
    },

    // =========================================================
    // 游戏中 Game
    // =========================================================
    async showGame(levelIdOrObj) {
      const lv = this._resolveLevel(levelIdOrObj);
      if (!lv) return;
      // 保存解析后的 level 对象（每日挑战没有 ALL_LEVELS 中的 id）
      this._pendingLevelId = lv;
      // 重置目标动作缓存，确保新关卡重新同步目标给 Pose
      this._lastTargetAction = null;
      this._lastSegIndex = -1;

      // 设置屏幕 & 关卡背景色
      const wrap = document.querySelector('.game-wrap');
      wrap.setAttribute('data-level-bg', lv.bgColor);

      // 预载关卡位图背景（2026-12-23）：避免首帧闪一下程序化回退背景
      if (MF.Scenes && MF.Scenes.preloadLevel) MF.Scenes.preloadLevel(lv);

      // 先切到 game screen（让布局完成）
      this.switchScreen('game');

      // 显示任务卡 overlay
      this._showMissionCard(lv);
    },

    /** 显示任务卡 */
    _showMissionCard(lv) {
      const card = document.getElementById('mission-card');
      document.getElementById('mc-emoji').textContent = lv.emoji;
      document.getElementById('mc-name').textContent = lv.name;
      document.getElementById('mc-meta').textContent =
        `${lv.seasonLabel ? lv.seasonLabel + '季 · ' : ''}${this._difficultyLabel(lv.difficulty)} · 共 ${lv.totalDuration}秒`;

      // timeline（动作图标/名称统一取自 MF.Actions 单一数据源）
      const timeline = document.getElementById('mc-timeline');
      timeline.innerHTML = lv.sequence.map((seg, i) => `
        <div class="mc-step">
          <div class="mc-step-num">${i+1}</div>
          <div class="mc-step-icon">${Actions.icon(seg.action) || '🎯'}</div>
          <div class="mc-step-action">${Actions.full(seg.action) || seg.action}</div>
          <div class="mc-step-time">${seg.duration}秒</div>
        </div>
      `).join('');

      // 关卡描述（来自 data-level-bg 的地理特色）
      const desc = {
        hainan: '椰林碧海，感受夏天的活力！',
        donghai: '浪涛灯塔，春天沿海岸线运动。',
        jiangnan: '烟雨江南，轻松完成这些小目标。',
        guilin: '峰林漓江，在秋色中舒展身体。',
        huabei: '金色麦田，秋收时节用力动起来！',
        xibei: '烈日沙漠，高强度挑战你的极限！',
        neimenggu: '草原上尽情奔跑吧！',
        qingzang: '高原训练，慢慢来别着急。',
        changbai: '冰天雪地，全身动起来！',
        sichuan: '天府之国，悠闲健身。',
      };
      document.getElementById('mc-desc').textContent = desc[lv.id] || '跟着动作提示完成这些运动吧！';

      // 显示 + 绑定开始按钮（先解绑避免重复绑定）
      card.classList.remove('hidden');
      const btn = document.getElementById('mc-start-btn');
      btn.onclick = null;           // 先清
      btn.onclick = () => this._enterCalibrate();
    },

    /** 从任务卡进入骨架校准（共用 this.pose，摄像头只开一次） */
    async _enterCalibrate() {
      // 代次令牌：返回/退出时递增，令本轮所有异步回调（onPose/自动开始/跳过定时器）失效，
      // 避免"返回地图后旧定时器仍触发 goGame 误启动关卡"这类串场。
      const token = (this._calToken = (this._calToken || 0) + 1);
      const mc = document.getElementById('mission-card');
      const cc = document.getElementById('calibrate-card');
      mc.classList.add('hidden');
      cc.classList.remove('hidden');

      let stableFrames = 0;
      const NEED_STABLE = 12;
      let calibrated = false;
      let autoStartTimer = null;

      // 启动摄像头（共用 this.pose，只开一次）
      // 🔧 真机踩坑：MediaPipe 的 `await this.pose.initialize()`（wasm 实例化 + 模型加载）
      //   在真机上要 15s+，原先的 15s 超时保护会先 reject → 弹「启动超时」错误框，
      //   但底层 pose.start() 并未被取消，仍在后台跑完并成功（running=true、lm=33）。
      //   → 表现为「误报失败」：用户看到错误弹窗、界面被切回任务卡，摄像头却其实是好的。
      //   修法：超时只作兜底信号，不中断流程 —— 超时后继续等 startPromise 真正 settle：
      //     · 成功 → 正常继续（即使超过 15s）
      //     · 失败 → 才报错
      //   另：真正需要防的是「权限弹窗没响应导致永久挂起」，用兜底轮询兜住。
      const pose = this.pose;
      try {
        if (!pose.running) {
          const startPromise = pose.start();
          // 兜底：15s 后如果还没成功，就地轮询等待最终结果（不 reject、不中断）
          const settled = await Promise.race([
            startPromise.then(() => ({ ok: true }), e => ({ ok: false, err: e })),
            new Promise(resolve => setTimeout(() => resolve({ pending: true }), 15000)),
          ]);
          if (settled && settled.pending) {
            console.warn('[Calibrate] pose.start 超过 15s 仍在进行，继续等待（真机首次加载模型较慢）');
            const final = await startPromise.then(() => ({ ok: true }), e => ({ ok: false, err: e }));
            if (!final.ok) throw final.err;
          } else if (settled && !settled.ok) {
            throw settled.err;
          }
        }
      } catch (e) {
        console.error('[Calibrate] pose.start 失败:', e);
        const msg = (e && e.message === '启动超时')
          ? '启动超时！请检查手机屏幕上的摄像头权限弹窗是否点了"允许"'
          : (e && e.message) || '未知错误';
        alert('无法打开摄像头：' + msg);
        cc.classList.add('hidden');
        mc.classList.remove('hidden');
        return;
      }

      // 把摄像头画面显示到校准预览（镜像）
      // 🔧 真机踩坑：**不能把 pose.video.srcObject 再赋给另一个 video** ——
      //   同一 MediaStream 被两个 video 元素消费时，Android Chrome 上会有解码/纹理资源竞争。
      //   修法：**把 pose.video 本体搬进 .cal-preview 容器**（DOM 节点移动），
      //   全局始终只有一个 video 消费该流。移动后需强制 play（iOS 必需）。
      // ★ 修复"再试一次"失效：原实现依赖 DOM 里存在 #cal-video 占位并 replaceChild，
      //   但首次进关卡后 pose.video 被改名 #video 搬到 stage，占位已不存在；重试时
      //   getElementById('cal-video') 返回 null → calVideo.parentNode 抛 TypeError，
      //   中断整个校准初始化（骨架 canvas 未绑定、onPose 未设置 → 识别不到骨架）。
      //   改为以稳定的 .cal-preview 容器为锚，幂等地搬移 pose.video，不依赖占位 id。
      const calPreview = document.querySelector('#calibrate-card .cal-preview');
      this._mountPoseVideo(calPreview, pose.video, 'cal-video');

      // 骨架 canvas：尺寸取当前 DOM 里真正在预览中的 pose.video（不再依赖 #cal-video 占位）
      const liveCalVideo = document.querySelector('#calibrate-card .cal-preview video') || pose.video;
      const skCanvas = document.getElementById('cal-skeleton-canvas');
      skCanvas.width = (liveCalVideo && liveCalVideo.clientWidth) || 300;
      skCanvas.height = (liveCalVideo && liveCalVideo.clientHeight) || 400;
      pose.setSkeletonCanvas(skCanvas);

      // 骨架绘制循环
      if (this._calSkeletonLoopId) cancelAnimationFrame(this._calSkeletonLoopId);
      const calSkLoop = () => {
        if (!document.getElementById('calibrate-card').classList.contains('hidden')) {
          pose.drawSkeleton();
        }
        this._calSkeletonLoopId = requestAnimationFrame(calSkLoop);
      };
      calSkLoop();

      const dot = document.getElementById('cal-dot');
      const text = document.getElementById('cal-text');
      const barBody = document.getElementById('cal-bar-body');
      const barPos = document.getElementById('cal-bar-pos');
      const calBtn = document.getElementById('cal-start-btn');
      const calBtnText = document.getElementById('cal-btn-text');

      pose.onPose = (landmarks, ts) => {
        if (calibrated || token !== this._calToken) return;
        if (!landmarks || !landmarks[11]) return;
        const visibleCount = landmarks.filter(p => (p.visibility || 0) > 0.3).length;
        const bodyScore = visibleCount / landmarks.length;
        const centerX = (landmarks[11].x + landmarks[12].x) / 2;
        const centerY = (landmarks[11].y + landmarks[12].y) / 2;
        const armSpan = Math.abs(landmarks[11].x - landmarks[12].x);
        const bodyWidthOK = armSpan > 0.06 && armSpan < 0.28;
        const centerOK = centerX > 0.3 && centerX < 0.7 && centerY > 0.25 && centerY < 0.7;
        const posScore = (bodyWidthOK ? 0.6 : 0) + (centerOK ? 0.4 : 0);

        barBody.style.width = (bodyScore * 100).toFixed(0) + '%';
        barPos.style.width = (posScore * 100).toFixed(0) + '%';
        const totalScore = (bodyScore + posScore) / 2;

        if (totalScore > 0.7) {
          stableFrames++;
          dot.className = 'cal-status-dot good';
          text.textContent = '✓ 骨架匹配成功！';
          if (stableFrames >= NEED_STABLE) {
            calBtn.disabled = false;
            calBtn.classList.add('ready');
            calBtnText.textContent = '✅ 匹配成功，即将开始…';
            // 匹配成功后自动开始：短暂展示"匹配成功"，约 0.6s 后进入游戏
            if (!calibrated && !autoStartTimer) {
              autoStartTimer = setTimeout(() => goGame(), 600);
            }
          }
        } else if (totalScore > 0.35) {
          stableFrames = Math.max(0, stableFrames - 1);
          // 若已排好自动开始但姿态变差，取消（避免误进游戏）
          if (autoStartTimer && !calibrated) {
            clearTimeout(autoStartTimer);
            autoStartTimer = null;
            calBtnText.textContent = '✓ 骨架匹配成功！';
          }
          dot.className = 'cal-status-dot ok';
          text.textContent = visibleCount < 15 ? '⚠️ 站远一点，露出全身' : '⚠️ 站到画面中间';
        } else {
          stableFrames = 0;
          if (autoStartTimer && !calibrated) {
            clearTimeout(autoStartTimer);
            autoStartTimer = null;
            calBtnText.textContent = '✓ 骨架匹配成功！';
          }
          dot.className = 'cal-status-dot bad';
          text.textContent = visibleCount < 8 ? '❌ 看不到人，检查光线/靠近' : '❌ 识别不到骨架';
        }
      };

      // 开始闯关（不再 stop 摄像头，直接切到游戏）
      const goGame = () => {
        if (calibrated || token !== this._calToken) return;
        calibrated = true;
        if (autoStartTimer) { clearTimeout(autoStartTimer); autoStartTimer = null; }
        pose.onPose = null;
        if (this._calSkeletonLoopId) { cancelAnimationFrame(this._calSkeletonLoopId); this._calSkeletonLoopId = null; }
        cc.classList.add('hidden');
        // 不清空 cal-video，让它保持流（游戏会用同一个 pose.video）
        this._startLevel();
      };
      calBtn.onclick = goGame;
      // 8 秒后如果还没校准成功，允许跳过（避免卡死）
      setTimeout(() => {
        if (token !== this._calToken) return;
        if (!calibrated && calBtn.disabled) {
          calBtn.disabled = false;
          calBtn.classList.add('ready');
          calBtnText.textContent = '⏭️ 跳过校准，直接开始';
        }
      }, 8000);
    },

    /** 用户点了"开始闯关" —— 摄像头已在校准时启动，这里只切画面 + 启动游戏 */
    async _startLevel() {
      const lv = this._resolveLevel(this._pendingLevelId);
      if (!lv) return;
      const card = document.getElementById('mission-card');
      card.classList.add('hidden');

      // Canvas 尺寸（用 fallback 防止 display:none → flex 时序问题导致 0）
      const poseCanvas = document.getElementById('pose-canvas');
      const gameCanvas = document.getElementById('game-canvas');
      const pcw = poseCanvas.clientWidth; const pch = poseCanvas.clientHeight;
      const gcw = gameCanvas.clientWidth; const gch = gameCanvas.clientHeight;
      poseCanvas.width = pcw > 0 ? pcw : 400;
      poseCanvas.height = pch > 0 ? pch : 600;
      gameCanvas.width = gcw > 0 ? gcw : 400;
      gameCanvas.height = gch > 0 ? gch : 600;

      // Pose：校准时已启动，这里只切换 video 到页面 + skeleton canvas
      const pose = this.pose;
      try {
        // 如果校准阶段没成功启动 pose（比如直接跳过），这里补启动
        if (!pose.running) {
          await pose.start();
        }
        // 把 pose.video 搬回游戏 stage（DOM 节点移动，同一个元素，不新建消费者）
        // ★ 修复"再试一次"失效：原实现依赖 #video 占位并 host.replaceWith，
        //   重试时该占位已被移除 → host 为 null → video 没被搬回 stage、游戏画面无摄像头。
        //   改为以稳定的 .stage 容器为锚，幂等搬移，并把 video 放到层叠最底（摄像头背景）。
        const stage = document.querySelector('#screen-game .stage');
        this._mountPoseVideo(stage, pose.video, 'video');
        pose.setSkeletonCanvas(poseCanvas);
      } catch (e) {
        console.error('[StartLevel] pose 失败:', e);
        alert('无法打开摄像头：' + e.message);
        this.showMap();
        return;
      }

      // Game
      this.game.loadLevel(lv, gameCanvas);
      // ★ 锁定站位（必须在 loadLevel 之后：loadLevel 会 RewardPoints.reset() 清掉 _layout）。
      //   用当前真人骨架固定奖励点锚点/scale + 活动区域中心，八动作全程不动。
      this._zonePaused = false;
      this._zoneVoiceAt = 0;
      if (MF.RewardPoints && typeof MF.RewardPoints.lockLayout === 'function') {
        const locked = MF.RewardPoints.lockLayout(pose.lastLandmarks);
        console.log('[StartLevel] lockLayout=' + locked + ' scale=' + (MF.RewardPoints._scale || 1));
      }
      // 3D 角色叠加层（WebGL 不可用时自动回退 2D）
      this._initAvatar3D();
      if (MF.Voice) MF.Voice.ready(lv && lv.name);
      this.game.start();

      // HUD 初始
      this._lastScore = 0;
      document.getElementById('hud-level').textContent = `${lv.emoji} ${lv.name}`;
      document.getElementById('hud-progress').textContent = '0%';
      const fill = document.getElementById('hud-progress-fill');
      if (fill) fill.style.width = '0%';
      document.getElementById('hud-score').textContent = '0';
      const comboEl = document.getElementById('hud-combo');
      if (comboEl) comboEl.classList.remove('show', 'hot');
      document.getElementById('action-indicator').textContent = '检测中…';
      this._lastSegIndex = -1;   // 保证第一段动作也弹出大字提示

      // HUD 更新定时器（150ms 轮询）
      if (this._hudTimer) clearInterval(this._hudTimer);
      this._hudTimer = setInterval(() => this._updateHud(), 150);

      // Pose 骨架绘制循环（切到游戏 canvas）
      if (this._skeletonLoopId) cancelAnimationFrame(this._skeletonLoopId);
      this._skeletonLoop();
    },

    _updateHud() {
      const g = this.game;
      if (g.getState() === MF.Game.STATE.RESULT) {
        this._stopHudTimer();
        return;
      }
      const seg = g.getCurrentSegment();
      const goal = document.getElementById('goal-bubble');
      if (seg) {
        const remain = Math.max(0, Math.ceil(seg.duration - g.segmentElapsed));
        goal.textContent = `${Actions.short(seg.action) || seg.action} ${seg.index + 1}/${seg.total} · 剩${remain}秒`;
        // 🔧 目标动作限定：换段时把当前目标动作同步给 Pose，
        // 只判该动作，避免上举等宽松判定抢占其他动作导致误判。
        if (this._lastTargetAction !== seg.action) {
          this._lastTargetAction = seg.action;
          if (this.pose && typeof this.pose.setTargetAction === 'function') {
            this.pose.setTargetAction(seg.action);
          }
        }
        // 换段瞬间：舞台中央弹出大字动作提示（带 emoji，用 label 而非 full）
        if (this._lastSegIndex !== seg.index) {
          this._lastSegIndex = seg.index;
          this._showActionFlash(`${Actions.label(seg.action) || seg.action} ×${seg.duration}秒`);
        }
      } else if (g.getState() === MF.Game.STATE.COUNTDOWN) {
        goal.textContent = '准备！';
      } else {
        goal.textContent = '闯关完成';
      }
      // 进度条 + 数字
      const pct = Math.round(g.getProgress() * 100);
      const progressEl = document.getElementById('hud-progress');
      const fillEl = document.getElementById('hud-progress-fill');
      if (progressEl) progressEl.textContent = pct + '%';
      if (fillEl) fillEl.style.width = pct + '%';

      // 得分（变化时弹跳）
      const scoreEl = document.getElementById('hud-score');
      if (scoreEl) {
        if (this._lastScore !== g.score) {
          this._lastScore = g.score;
          scoreEl.textContent = g.score;
          scoreEl.classList.remove('bump');
          void scoreEl.offsetWidth;
          scoreEl.classList.add('bump');
        }
      }

      // 连击徽章
      const comboEl = document.getElementById('hud-combo');
      const comboNum = document.getElementById('hud-combo-num');
      if (comboEl && comboNum) {
        comboNum.textContent = g.combo;
        comboEl.classList.toggle('show', g.combo >= 2);
        comboEl.classList.toggle('hot', g.combo >= 5);
      }

      // 任务序列卡片：已完成 ✓ / 当前 ▶ / 待办
      const taskList = document.getElementById('task-list');
      if (taskList && this.game.level && g.getState() !== MF.Game.STATE.IDLE) {
        const seq = this.game.level.sequence;
        const from = Math.max(0, g.segmentIndex - 1);
        const segs = seq.slice(from, from + 4);
        taskList.innerHTML = segs.map((s, i) => {
          const idx = from + i;
          const cls = idx < g.segmentIndex ? 'done' : idx === g.segmentIndex ? 'current' : '';
          const icon = idx < g.segmentIndex ? '✓' : idx === g.segmentIndex ? '▶' : '·';
          return `<span class="task-chip ${cls}"><span class="tc-icon">${icon}</span>${Actions.short(s.action) || s.action} ×${s.duration}s</span>`;
        }).join('');
      }
    },

    /** 命中飘字反馈（combo 越高文案越夸张） */
    _showHitPop(combo, gain) {
      const el = document.getElementById('hit-pop');
      if (!el) return;
      const g = gain != null ? gain : 10 + Math.min(Math.max(combo - 1, 0), 5) * 2;
      el.textContent = combo >= 6 ? `🔥 ${combo} 连击！+${g}`
        : combo >= 3 ? `⚡ ${combo} 连击 +${g}`
        : `+${g} 命中！`;
      el.classList.remove('show');
      void el.offsetWidth;
      el.classList.add('show');
    },

    _showActionFlash(text) {
      const el = document.getElementById('action-flash');
      if (!el) return;
      el.textContent = text;
      el.classList.remove('show');
      void el.offsetWidth;   // 强制 reflow，重启动画
      el.classList.add('show');
    },

    /** 玩家离开活动区域：模型回标准站立姿态（bind + Idle 待机），覆盖三档角色层 */
    _standByModel(force) {
      const glb = MF.GLBAvatar;
      const glbReady = glb && glb.isReady && glb.isReady();
      const glbDrift = glbReady && (glb._poseActive || (glb._idleAction && !glb._idleAction.isRunning()));
      if (force !== false && glbReady) {
        if (typeof glb.standBy === 'function') glb.standBy();
        else glb.reset();
      } else if (!force && glbDrift) {
        // 暂停中只纠正残留姿态，不打断 Idle 呼吸
        if (typeof glb.standBy === 'function') glb.standBy();
        else glb.reset();
      }
      const a3 = MF.Avatar3D;
      if (MF.useAvatar3D && a3 && a3.isEnabled && a3.isEnabled() && typeof a3.reset === 'function') {
        if (force !== false || a3._lastLandmarks) {
          a3.reset();
          if (typeof a3.render === 'function') a3.render(0); // 暂停时 game._render 不跑，补绘一帧站立
        }
      }
      if (this.game) {
        this.game._activeAction = null;
        this.game._charPose = 'idle';
      }
    },

    /** 同步 HUD 音频开关外观（与 MF.Audio 持久化状态一致） */
    _syncAudioButtons() {
      const a = MF.Audio;
      if (!a) return;
      [['btn-bgm', a.isBgmEnabled(), '背景音乐'], ['btn-sfx', a.isSfxEnabled(), '奖励音效']]
        .forEach(([id, on, label]) => {
          const el = document.getElementById(id);
          if (!el) return;
          el.classList.toggle('off', !on);
          el.setAttribute('aria-pressed', on ? 'true' : 'false');
          el.title = `${label}：${on ? '开' : '关'}（点击${on ? '关闭' : '开启'}）`;
        });
    },

    /** 活动区域方向语音（2.5s 节流，避免持续出框时刷屏） */
    _speakZoneHint(rp) {
      const hint = (rp && rp._zoneDir && rp._zoneDir.text) || '请回到活动区域';
      const now = (typeof performance !== 'undefined' && performance.now)
        ? performance.now() : Date.now();
      if (now - (this._zoneVoiceAt || 0) <= 2500) return;
      this._zoneVoiceAt = now;
      this._lastZoneHint = hint;
      if (MF.Voice) MF.Voice.speak(hint, { priority: 'high', rate: 1.0 });
    },

    _skeletonLoop() {
      if (this.currentScreen !== 'game') return;
      this.pose.drawSkeleton();
      const lm = this.pose.lastLandmarks;
      const game = this.game;
      const rp = MF.RewardPoints;
      const gs = game ? game.state : null;
      const inGame = gs === 'countdown' || gs === 'playing' || gs === 'paused';

      // ── 活动区域看门（2026-12-21 矩形 → 2026-12-22 模型站位椭圆 + 方向语音）──
      // 双脚踝离开校准站位 → 暂停时间线 + 模型回待机 + 指导性方向语音；回框 → 自动恢复。
      // 摄像头与骨架检测全程不停，否则无法检测真人是否回来。
      if (inGame && rp && lm && lm.length && rp._layout) {
        const zd = rp.zoneDelta(lm);
        const inside = zd.inside;
        rp._zoneInside = inside;
        if (!inside && gs !== 'paused') {
          // 出框边沿：暂停 + 模型回站立待机 + 方向语音（2.5s 节流防刷屏）
          if (game.pause && game.pause()) {
            this._zonePaused = true;
            this._standByModel();
            this._speakZoneHint(rp);
          }
        } else if (!inside && gs === 'paused' && this._zonePaused) {
          // 暂停期间保持站立姿态，防止残留姿态驱动（同时更新方向语音）
          this._standByModel(false);
          const hint = (rp._zoneDir && rp._zoneDir.text) || '请回到活动区域';
          if (hint !== this._lastZoneHint) this._speakZoneHint(rp);
        } else if (inside && gs === 'paused' && this._zonePaused) {
          // 回框边沿：恢复时间线 + 语音（模型下一帧起继续跟随）
          if (game.resume && game.resume()) {
            this._zonePaused = false;
            this._zoneVoiceAt = 0;
            this._lastZoneHint = null;
            if (MF.Voice) MF.Voice.speak('欢迎回来，继续', { priority: 'high', rate: 1.0 });
          }
        }
      }

      // 暂停期间不喂骨架给模型（模型保持待机姿态）；判定已在 game._tick 冻结
      const syncModel = gs !== 'paused';
      if (syncModel && lm) {
        if (MF.useGLBAvatar && MF.GLBAvatar && MF.GLBAvatar.isReady() && MF.GLBAvatar._visible) {
          MF.GLBAvatar.updateFromPose(lm);
        }
        const a3 = MF.Avatar3D;
        if (MF.useAvatar3D && a3 && a3.isEnabled() && a3._visible) {
          a3.updateFromPose(lm);
        }
      }
      if (game && typeof game.setSkeleton === 'function') {
        game.setSkeleton(lm);
      }

      // 暂停时 game.render 不跑，这里手动刷新 reward-canvas 让活动区域框变红提示
      if (gs === 'paused' && rp) {
        const rc = document.getElementById('reward-canvas');
        if (rc) {
          rc.classList.add('active');
          rp.draw(rc, rc.clientWidth || window.innerWidth, rc.clientHeight || window.innerHeight);
        }
      }

      this._skeletonLoopId = requestAnimationFrame(() => this._skeletonLoop());
    },

    /** 角色层：优先 Soldier GLB 精细 3D → 回退程序化 3D → 回退 2D 立绘 */
    _initAvatar3D() {
      const a3 = MF.Avatar3D;
      const canvas = document.getElementById('three-canvas');
      const self = this;
      // 立绘始终预加载（作为回退/对比）
      if (this.game && typeof this.game.initAvatarImages === 'function') this.game.initAvatarImages();
      if (this.game && typeof this.game.setAvatarGender === 'function') this.game.setAvatarGender(this.gender);
      if (!canvas) return;

      // B 方案：Soldier GLB（异步加载，ESM 模块）
      if (MF.useGLBAvatar && MF.GLBAvatar) {
        MF.GLBAvatar.setGender(this.gender);
        const done = (ok) => {
          if (ok) {
            MF.GLBAvatar.reset();
            const stage = canvas.parentNode;
            MF.GLBAvatar.resize(stage.clientWidth, stage.clientHeight);
            MF.GLBAvatar.setVisible(true);
            canvas.style.display = '';
            canvas.classList.add('active');
            // 隐藏旧的程序化 3D 层
            if (a3 && a3.isEnabled && a3.isEnabled()) a3.setVisible(false);
          } else {
            // 加载失败：回退 2D 立绘
            MF.useGLBAvatar = false;
            self._initAvatar3D();
          }
        };
        const p = MF.GLBAvatar.init(canvas, this.gender);
        if (p && typeof p.then === 'function') p.then(done);
        return;
      }

      if (!a3) return;
      if (MF.useAvatar3D) {
        // 程序化精细 3D（旧 B 方案）
        if (typeof a3.setGender === 'function') a3.setGender(this.gender);
        if (!a3._renderer) { if (!a3.init(canvas)) { MF.useAvatar3D = false; } }
        if (a3._renderer) {
          a3.reset();
          const stage = canvas.parentNode;
          a3.resize(stage.clientWidth, stage.clientHeight);
          a3.setVisible(true);
          canvas.style.display = '';
          canvas.classList.add('active');
          return;
        }
      }
      // 回退：隐藏 3D，用 2D 立绘
      if (a3.isEnabled && a3.isEnabled()) a3.setVisible(false);
      canvas.classList.remove('active');
      canvas.style.display = 'none';
    },

    /** 隐藏 3D 层，回到 2D 场景 */
    _hideAvatar3D() {
      const a3 = MF.Avatar3D;
      const canvas = document.getElementById('three-canvas');
      if (MF.GLBAvatar && typeof MF.GLBAvatar.setVisible === 'function') MF.GLBAvatar.setVisible(false);
      if (a3) a3.setVisible(false);
      if (canvas) { canvas.classList.remove('active'); canvas.style.display = 'none'; }
    },

    _stopHudTimer() {
      if (this._hudTimer) { clearInterval(this._hudTimer); this._hudTimer = null; }
      if (this._skeletonLoopId) { cancelAnimationFrame(this._skeletonLoopId); this._skeletonLoopId = null; }
    },

    _stopPoseIfRunning() {
      // 递增校准代次令牌：使进行中的校准回调/自动开始/跳过定时器全部失效，
      // 防止"返回地图/退出后旧定时器触发 goGame 误启动关卡"。
      this._calToken = (this._calToken || 0) + 1;
      this._zonePaused = false;
      if (this._calSkeletonLoopId) { cancelAnimationFrame(this._calSkeletonLoopId); this._calSkeletonLoopId = null; }
      if (this.pose) { this.pose.onPose = null; try { this.pose.stop(); } catch (e) {} }
      this._stopHudTimer();
      if (this.game) { this.game.stop(); }
    },

    _quitGame() {
      if (!confirm('确认退出当前关卡？进度将不保存。')) return;
      this._stopPoseIfRunning();
      this._hideAvatar3D();
      this.showMap();
    },

    // =========================================================
    // 结果页
    // =========================================================
    _onGameResult(result) {
      this._stopHudTimer();
      this._hideAvatar3D();
      // 保存打卡 + 最高分
      Storage.addDailyLevel(Storage.dateKey(), result.level.id, result.score, result.stars);
      Storage.setLevelBest(result.level.id, result.score, result.stars);

      const lv = result.level;
      // 旅程印章：第 N 站 已完成
      const stamp = document.getElementById('result-stamp');
      if (stamp) {
        const idx = Levels.all.indexOf(lv) + 1;
        stamp.textContent = idx > 0
          ? `${result.stars >= 2 ? '★' : '✦'} 第 ${idx} 站 · 已完成`
          : `🎲 ${lv.name} · 已完成`;
      }
      // 地理知识卡背景
      const geoCard = document.getElementById('result-geo-card');
      geoCard.style.background = `linear-gradient(135deg, ${lv.bgColor}dd, ${lv.bgColor}66)`;
      document.getElementById('result-emoji').textContent = lv.emoji;
      document.getElementById('result-geo-name').textContent =
        lv.seasonLabel ? `${lv.name} · ${lv.seasonLabel}` : lv.name;
      document.getElementById('result-geo-blurb').textContent = lv.geoBlurb;

      document.getElementById('result-title').textContent =
        result.stars >= 2 ? '🎉 闯关成功！' : result.stars >= 1 ? '👍 完成挑战！' : '💪 继续加油！';
      document.getElementById('result-score').textContent = result.score;
      document.getElementById('result-stars').textContent =
        '★'.repeat(result.stars) + '☆'.repeat(3 - result.stars);
      document.getElementById('result-stats').innerHTML =
        `有效动作 <b>${result.hitCount}/${result.totalSegs}</b> 段<br>` +
        `完成率 <b>${Math.round(result.rate * 100)}%</b> · 用时 <b>${Math.round(result.duration)}s</b>`;

      // 下一关按钮
      const nextId = Levels.nextId(lv.id);
      const nextBtn = document.getElementById('btn-next');
      if (nextId) {
        nextBtn.style.display = '';
        const nextLv = Levels.get(nextId);
        if (Levels.isUnlocked(nextId)) {
          nextBtn.textContent = `➡️ 前往 ${nextLv.emoji} ${nextLv.name}`;
        } else {
          nextBtn.style.display = 'none';
        }
      } else {
        nextBtn.style.display = 'none';
      }

      this.switchScreen('result');
      this._stopPoseIfRunning();
    },

    // =========================================================
    // 打卡日历 Calendar
    // =========================================================
    calYear: 0, calMonth: 0,
    showCalendar() {
      this._stopPoseIfRunning();
      const now = new Date();
      this.calYear = now.getFullYear();
      this.calMonth = now.getMonth();
      this._renderCalendar();
      this.switchScreen('calendar');
    },
    _shiftMonth(delta) {
      this.calMonth += delta;
      if (this.calMonth < 0) { this.calMonth = 11; this.calYear -= 1; }
      if (this.calMonth > 11) { this.calMonth = 0; this.calYear += 1; }
      this._renderCalendar();
    },
    _renderCalendar() {
      // 标题
      document.getElementById('cal-title').textContent = `${this.calYear} 年 ${this.calMonth + 1} 月`;

      // 构建网格（7×6 = 42 格）
      const firstDay = new Date(this.calYear, this.calMonth, 1);
      const startWeekday = firstDay.getDay(); // 0=Sunday
      const daysInMonth = new Date(this.calYear, this.calMonth + 1, 0).getDate();
      const daysPrev = new Date(this.calYear, this.calMonth, 0).getDate();

      const all = Storage.getAllDaily();
      const todayKey = Storage.dateKey();

      const grid = document.getElementById('cal-grid');
      grid.innerHTML = '';
      const cells = [];

      // 上个月尾部
      for (let i = startWeekday - 1; i >= 0; i--) {
        cells.push({ day: daysPrev - i, type: 'other' });
      }
      // 当月
      for (let d = 1; d <= daysInMonth; d++) {
        const dk = `${this.calYear}-${String(this.calMonth+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
        const record = all[dk];
        const isToday = dk === todayKey;
        let type = 'normal';
        if (record && record.length >= 2) type = 'full';
        else if (record && record.length === 1) type = 'partial';
        cells.push({ day: d, type, isToday, dateKey: dk });
      }
      // 下个月填充
      const remaining = 42 - cells.length;
      for (let d = 1; d <= remaining; d++) cells.push({ day: d, type: 'other' });

      // 表头 + 日期统一渲染到 7×7 = 49 格（第一行是星期，其余是日期）
      const weekdayLabels = ['日', '一', '二', '三', '四', '五', '六'];

      const allCells = [];
      // 表头行
      weekdayLabels.forEach(w => allCells.push({ day: w, type: 'header' }));
      // 日期格
      cells.forEach(c => allCells.push(c));

      allCells.forEach(c => {
        const el = document.createElement('div');
        el.className = 'cal-cell';
        if (c.type === 'header') {
          el.classList.add('cal-header');
          el.style.fontWeight = '600';
          el.style.color = 'var(--text-secondary)';
          el.style.background = 'transparent';
          el.style.fontSize = '11px';
        } else if (c.type === 'other') {
          el.classList.add('day-other');
        } else if (c.type === 'full') {
          el.classList.add('day-full');
        } else if (c.type === 'partial') {
          el.classList.add('day-partial');
        }
        if (c.isToday) el.classList.add('day-today');
        el.textContent = c.day;
        grid.appendChild(el);
      });

      // 摘要
      const streak = Storage.streak();
      let monthCount = 0;
      Object.keys(all).forEach(k => {
        if (k.startsWith(`${this.calYear}-${String(this.calMonth+1).padStart(2,'0')}`)) monthCount++;
      });
      document.getElementById('cal-streak').textContent = streak;
      document.getElementById('cal-month').textContent = monthCount;
    },

    // =========================================================
    // 每日挑战（通关后持续打卡机制）
    // =========================================================
    /** 打开每日挑战难度弹窗（默认中等） */
    _pickDailyDifficulty() {
      const modal = document.getElementById('daily-difficulty-modal');
      if (!modal) return;
      this._dailyDiff = 'normal';
      this._dailyModalOpen = true;
      modal.querySelectorAll('.dd-option').forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-diff') === this._dailyDiff);
      });
      modal.classList.remove('hidden');
    },

    _closeDailyDifficulty() {
      this._dailyModalOpen = false;
      const modal = document.getElementById('daily-difficulty-modal');
      if (modal) modal.classList.add('hidden');
    },

    /** 点确定：仅弹窗打开时生效，先关弹窗再生成并进入每日挑战（防重入/重复启动） */
    _confirmDailyDifficulty() {
      if (!this._dailyModalOpen || this._dailyLaunching) return;
      this._dailyLaunching = true;
      const diff = this._dailyDiff || 'normal';
      this._closeDailyDifficulty();
      try {
        const today = Storage.todayKey();
        const levelObj = this._generateDailyChallenge(diff, today);
        this.showGame(levelObj);  // showGame / _startLevel / Game.loadLevel 已兼容 level 对象
      } finally {
        this._dailyLaunching = false;
      }
    },

    _generateDailyChallenge(difficulty, seedStr) {
      // Mulberry32 确定性 PRNG：同一种子每天生成相同序列
      function mulberry32(seed) {
        return function() {
          seed |= 0; seed = seed + 0x6D2B79F5 | 0;
          let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
          t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
          return ((t ^ t >>> 14) >>> 0) / 4294967296;
        };
      }
      // 种子：日期字符串 + 难度
      let hash = 0;
      const s = seedStr + difficulty;
      for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) | 0;
      const rnd = mulberry32(hash);

      const ALL_ACTIONS = Actions.LIST;
      const LOW_ACTIONS = Actions.DIFFICULTY.low;
      const MID_ACTIONS = Actions.DIFFICULTY.mid;
      const HIGH_ACTIONS = Actions.DIFFICULTY.high;

      let pool, segLenMin, segLenMax, switchMin, switchMax;
      if (difficulty === 'easy') {
        pool = LOW_ACTIONS; segLenMin = 10; segLenMax = 15; switchMin = 3; switchMax = 5;
      } else if (difficulty === 'normal') {
        pool = MID_ACTIONS; segLenMin = 6; segLenMax = 10; switchMin = 5; switchMax = 8;
      } else {
        pool = HIGH_ACTIONS; segLenMin = 3; segLenMax = 5; switchMin = 10; switchMax = 14;
      }

      // 总时长固定 90s（每日挑战）
      const targetDuration = 90;
      const numSegs = Math.round(targetDuration / ((segLenMin + segLenMax) / 2));
      const sequence = [];
      let total = 0;
      for (let i = 0; i < numSegs && total < targetDuration - segLenMin; i++) {
        const act = pool[Math.floor(rnd() * pool.length)];
        const len = Math.round(segLenMin + rnd() * (segLenMax - segLenMin));
        sequence.push({ action: act, duration: len });
        total += len;
      }
      // 补齐/收尾：最后一段承担差值，保证总时长严格为 targetDuration（90 秒）
      if (sequence.length) {
        const last = sequence[sequence.length - 1];
        last.duration = Math.max(1, last.duration + (targetDuration - total));
      }

      // 随机选一个 bgColor（避免总是同一个）
      const colors = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#a855f7', '#14b8a6', '#0f766e'];
      const bg = colors[Math.floor(rnd() * colors.length)];

      const diffLabel = difficulty === 'easy' ? '简单' : difficulty === 'normal' ? '中等' : '困难';
      return {
        id: 'daily-' + seedStr + '-' + difficulty,
        name: '每日挑战·' + diffLabel,
        fullName: `🎲 每日挑战（${diffLabel}）`,
        emoji: '🎯',
        difficulty,
        season: null,
        seasonLabel: '',
        bgColor: bg,
        geoCoord: null,
        unlockPrev: null,
        totalDuration: sequence.reduce((s, seg) => s + seg.duration, 0),
        switchCount: sequence.length - 1,
        geoBlurb: `今日随机生成的 ${diffLabel} 难度动作组合（${numSegs} 段，共 ${targetDuration} 秒），每天不同，持续挑战！`,
        sequence,
        isDailyChallenge: true,
      };
    },
  };

  // =========================================================
  // 启动
  // =========================================================
  document.addEventListener('DOMContentLoaded', () => {
    App.init();
    MF.App = App;
  });

})(typeof window !== 'undefined' ? window : globalThis);
