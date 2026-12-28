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
    skeletonVisible: false,  // 关卡画面真人 33 骨架叠加层开关，默认关闭
    _skeletonCleared: true,  // pose-canvas 当前是否已清空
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

      // 本分支无游戏背景画布；预加载关卡数据但不启动
      this.game.loadLevel('hainan', null);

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
      });

      // 地图 header ☰ 二级站点面板（零 JS 改动复用 #map-levels 的 _renderLevelChips）
      const stationsPanel = document.getElementById('stations-panel');
      const btnStations = document.getElementById('btn-stations');
      const closeStations = () => {
        if (!stationsPanel) return;
        stationsPanel.classList.remove('open');
        if (btnStations) btnStations.setAttribute('aria-expanded', 'false');
      };
      if (btnStations && stationsPanel) {
        btnStations.onclick = () => {
          const open = stationsPanel.classList.toggle('open');
          btnStations.setAttribute('aria-expanded', open ? 'true' : 'false');
          if (open) {
            const closeBtn = document.getElementById('btn-stations-close');
            if (closeBtn) closeBtn.focus();
          }
        };
        const closeBtn = document.getElementById('btn-stations-close');
        if (closeBtn) closeBtn.onclick = closeStations;
        stationsPanel.onclick = (e) => { if (e.target === stationsPanel) closeStations(); };
      }
      self._closeStations = closeStations;

      // 游戏 ⚙ 设置面板（单入口，暂停/恢复与出框看门共用状态互不串扰）
      const settingsSheet = document.getElementById('settings-sheet');
      const settingsBackdrop = document.getElementById('settings-backdrop');
      const btnSettings = document.getElementById('btn-settings');
      const btnSettingsClose = document.getElementById('btn-settings-close');
      if (btnSettings) btnSettings.onclick = () => self._openSettings();
      if (btnSettingsClose) btnSettingsClose.onclick = () => self._closeSettings();
      if (settingsBackdrop) settingsBackdrop.onclick = () => self._closeSettings();
      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        if (self._settingsPaused) self._closeSettings();
        else if (stationsPanel && stationsPanel.classList.contains('open')) closeStations();
      });

      // TTS 冷启动/被系统吞句时的降级兜底：本地即时提示音 + 屏幕大字，不让反馈缺席
      if (MF.Voice) {
        MF.Voice.onFallback = (text) => {
          if (MF.Audio && MF.Audio.isSfxEnabled && MF.Audio.isSfxEnabled()) {
            try { MF.Audio.playReward(1); } catch (e) {}
          }
          if (self.currentScreen === 'game' && typeof self._showActionFlash === 'function') {
            self._showActionFlash(text);
          }
        };
      }

      // 游戏 HUD 真人骨架显示开关 + 退出
      document.getElementById('btn-skeleton-toggle').onclick = () => self._toggleSkeleton();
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
          `<span class="chip-name"></span>` +
          `<span class="chip-meta"></span>` + starHTML;
        // 完整关卡名（含季节）与难度/时长/最佳成绩直接可见，不只藏在 title 悬浮提示里
        btn.querySelector('.chip-name').textContent = lv.fullName;
        btn.querySelector('.chip-meta').textContent =
          `${this._difficultyLabel(lv.difficulty)} · ${lv.totalDuration}秒` +
          (done ? ` · ${best.score}分` : '');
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

        ctx.font = 'bold 15px system-ui';
        const boxW = ctx.measureText(lv.name).width + 12;
        const boxH = 22;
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
        ctx.font = 'bold 15px system-ui';
        ctx.lineJoin = 'round'; ctx.lineWidth = 4;
        ctx.strokeStyle = 'rgba(11,14,23,0.92)';
        ctx.strokeText(lv.name, pos.x, ly);
        ctx.shadowColor = 'rgba(0,0,0,0.95)'; ctx.shadowBlur = 6;
        ctx.fillStyle = isCurrent ? '#ffd0a8' : unlocked ? '#f5f5fa' : 'rgba(203,211,232,0.72)';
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

      // timeline（横向彩色动作序列带：按动作族着色，保留全部原节点，段数 >12 隐藏 emoji）
      const timeline = document.getElementById('mc-timeline');
      const many = lv.sequence.length > 12;
      timeline.classList.toggle('many', many);
      timeline.innerHTML = lv.sequence.map((seg, i) => {
        const icon = Actions.icon(seg.action) || '🎯';
        const full = Actions.full(seg.action) || seg.action;
        const label = `第 ${i + 1} 段 · ${full} · ${seg.duration}秒`;
        return `<div class="mc-step" data-action="${seg.action}" title="${label}" aria-label="${label}">` +
          `<div class="mc-step-num">${i+1}</div>` +
          `<div class="mc-step-icon">${icon}</div>` +
          `<div class="mc-step-action">${full}</div>` +
          `<div class="mc-step-time">${seg.duration}秒</div>` +
          `</div>`;
      }).join('');

      // 首段预告条 + 本关必做动作 4×2 网格
      const used = new Set(lv.sequence.map(s => s.action));
      const required = Actions.LIST.filter(a => used.has(a));
      const first = lv.sequence[0];
      const preview = document.getElementById('mc-preview');
      if (preview && first) {
        preview.textContent = `第 1 段 · ${Actions.icon(first.action)} ${Actions.full(first.action) || first.action} · ${first.duration}秒`;
      }
      const grid = document.getElementById('mc-actions-grid');
      if (grid) {
        grid.innerHTML = required.map(a =>
          `<div class="mc-action-cell" data-action="${a}" title="${Actions.full(a) || a}">` +
          `<span class="mc-action-emoji">${Actions.icon(a)}</span>` +
          `<span class="mc-action-name">${Actions.short(a)}</span>` +
          `</div>`
        ).join('');
      }

      // 关卡描述（来自 data-level-bg 的地理特色）+ 动作覆盖口径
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
      const baseDesc = desc[lv.id] || '跟着动作提示完成这些运动吧！';
      document.getElementById('mc-desc').textContent = `至少覆盖 ${required.length} 种动作 · ${baseDesc}`;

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
      let skipAllowed = false;
      // 校准重试时按钮可能残留上一轮的 enabled 状态，必须显式复位，
      // 否则「靠边不进入下一步」会被手动点击绕过。
      const calBtn = document.getElementById('cal-start-btn');
      calBtn.disabled = true;
      calBtn.classList.remove('ready');
      document.getElementById('cal-btn-text').textContent = '等待骨架匹配…';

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
      const calBtnText = document.getElementById('cal-btn-text');

      pose.onPose = (landmarks, ts) => {
        if (calibrated || token !== this._calToken) return;
        if (!landmarks || !landmarks[11]) return;
        const visibleCount = landmarks.filter(p => (p.visibility || 0) > 0.3).length;
        const bodyScore = visibleCount / landmarks.length;
        const centerY = (landmarks[11].y + landmarks[12].y) / 2;
        const armSpan = Math.abs(landmarks[11].x - landmarks[12].x);
        const bodyWidthOK = armSpan > 0.06 && armSpan < 0.28;
        const sideHint = this._centerSideHint(landmarks);
        const centerOK = !sideHint && centerY > 0.25 && centerY < 0.7;
        const posScore = (bodyWidthOK ? 0.6 : 0) + (centerOK ? 0.4 : 0);

        barBody.style.width = (bodyScore * 100).toFixed(0) + '%';
        barPos.style.width = (posScore * 100).toFixed(0) + '%';
        const totalScore = (bodyScore + posScore) / 2;

        // 靠近左右两侧：即使全身可见、肩宽达标也不允许通过校准/自动开始，
        // 必须先给出方向性居中提醒，避免贴边进关导致出框保护解除段内锁定。
        if (sideHint) {
          stableFrames = 0;
          if (autoStartTimer && !calibrated) {
            clearTimeout(autoStartTimer);
            autoStartTimer = null;
          }
          // 靠边时禁止手动点「开始闯关」绕过拦截；仅在已开放 8s 跳过兜底后保留跳过入口
          if (!skipAllowed) {
            calBtn.disabled = true;
            calBtn.classList.remove('ready');
            calBtnText.textContent = '请先站到画面中间';
          }
          dot.className = 'cal-status-dot ok';
          text.textContent = '⚠️ ' + sideHint.text;
          this._speakCenterHint(sideHint.text);
          return;
        }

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
        skipAllowed = true;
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

      // 骨架画布尺寸（用 fallback 防止 display:none → flex 时序问题导致 0）
      const poseCanvas = document.getElementById('pose-canvas');
      const pcw = poseCanvas.clientWidth; const pch = poseCanvas.clientHeight;
      poseCanvas.width = pcw > 0 ? pcw : 400;
      poseCanvas.height = pch > 0 ? pch : 600;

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

      // Game（无游戏背景画布）
      this.game.loadLevel(lv, null);
      // 锁定出框保护站位；奖励区域本身每帧跟随真人，不冻结
      this._zonePaused = false;
      this._sidePaused = false;
      this._zoneVoiceAt = 0;
      if (MF.RewardPoints && typeof MF.RewardPoints.lockLayout === 'function') {
        const locked = MF.RewardPoints.lockLayout(pose.lastLandmarks);
        console.log('[StartLevel] lockLayout=' + locked + ' scale=' + (MF.RewardPoints._scale || 1));
        // 阶段1：把开局锁定的真人双踝中点同步给多人主角锁定层（脚锚一经设定不随帧漂移）
        if (locked && pose._playerLock && typeof pose._playerLock.setFootAnchor === 'function'
            && MF.RewardPoints._zoneLayout && MF.RewardPoints._zoneLayout.ankleMid) {
          pose._playerLock.setFootAnchor(MF.RewardPoints._zoneLayout.ankleMid);
        }
      }
      // 只清上一局遗留语音队列，不排队播报；首段动作口令由 game.js beginPhase 抢占直达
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

      // 同步骨架开关 UI 与画布（默认关闭，canvas 保持空白）
      this._syncSkeletonToggle();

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
        const short = Actions.short(seg.action) || seg.action;
        // 两级字号：动作 24px/800 + 进度与秒数 16px/700 实色 #2a1400，360/393 均不截断；
        // 补做状态由 #task-list .current 与 game.js 语音承担，不再挤占气泡
        if (goal) {
          goal.innerHTML = `${short} <small>${seg.index + 1}/${seg.total} · ${remain}s</small>`;
          goal.setAttribute('data-action', seg.action);
        }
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
          this._showActionFlash(
            `${seg.makeup ? '补做 · ' : ''}${Actions.label(seg.action) || seg.action} ×${seg.duration}秒`
          );
        }
      } else if (g.getState() === MF.Game.STATE.COUNTDOWN) {
        if (goal) { goal.removeAttribute('data-action'); goal.textContent = '准备！'; }
      } else {
        if (goal) { goal.removeAttribute('data-action'); goal.textContent = '闯关完成'; }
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

      // 动作收集进度：本关要求的每种动作至少有效命中一次
      const goals = document.getElementById('action-goals');
      if (goals && g.level && g.getState() !== MF.Game.STATE.IDLE) {
        goals.innerHTML = g.requiredActions().map(a => {
          const done = g.completedActions.has(a);
          return `<span class="goal-chip ${done ? 'done' : ''}">${Actions.icon(a)} ${Actions.short(a)}</span>`;
        }).join('');
      }

      // 任务序列卡片：已完成 ✓ / 当前 ▶ / 待办（含运行时补做段）
      const taskList = document.getElementById('task-list');
      if (taskList && this.game.level && g.getState() !== MF.Game.STATE.IDLE) {
        const seq = g._segments || this.game.level.sequence;
        const from = Math.max(0, g.segmentIndex - 1);
        const segs = seq.slice(from, from + 4);
        taskList.innerHTML = segs.map((s, i) => {
          const idx = from + i;
          const cls = idx < g.segmentIndex ? 'done' : idx === g.segmentIndex ? 'current' : '';
          const icon = idx < g.segmentIndex ? '✓' : idx === g.segmentIndex ? '▶' : '·';
          return `<span class="task-chip ${cls}"><span class="tc-icon">${icon}</span>${s.makeup ? '补做·' : ''}${Actions.short(s.action) || s.action} ×${s.duration}s</span>`;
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

    /** ⚙ 设置面板：单入口打开，暂停时间线（与出框看门 _zonePaused 独立） */
    _openSettings() {
      if (this._settingsPaused) return;
      const sheet = document.getElementById('settings-sheet');
      const backdrop = document.getElementById('settings-backdrop');
      const btn = document.getElementById('btn-settings');
      if (this.game && typeof this.game.pause === 'function') this.game.pause();
      this._settingsPaused = true;
      if (sheet) sheet.classList.add('open');
      if (backdrop) backdrop.classList.add('open');
      if (btn) btn.setAttribute('aria-expanded', 'true');
      const closeBtn = document.getElementById('btn-settings-close');
      if (closeBtn) closeBtn.focus();
    },

    /** 关闭设置面板：仅在未被出框看门暂停时恢复游戏 */
    _closeSettings() {
      const sheet = document.getElementById('settings-sheet');
      const backdrop = document.getElementById('settings-backdrop');
      const btn = document.getElementById('btn-settings');
      const wasPaused = !!this._settingsPaused;
      this._settingsPaused = false;
      if (sheet) sheet.classList.remove('open');
      if (backdrop) backdrop.classList.remove('open');
      if (btn) btn.setAttribute('aria-expanded', 'false');
      if (wasPaused && !this._zonePaused && !this._sidePaused && this.game && typeof this.game.resume === 'function') {
        this.game.resume();
      }
      if (btn) btn.focus();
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
      if (MF.Voice) {
        // 出框已冻结时间线：先停掉正在播的动作口令，再强制播报方向语音。
        // 否则会被 nextAction 的独占窗口静默，表现为「活动区域规则失效」。
        MF.Voice.cancel();
        MF.Voice.speak(hint, { force: true, rate: 1.0 });
      }
    },

    /** 骨架靠近画面左右两侧时返回方向性居中提示，否则返回 null */
    _centerSideHint(lm) {
      if (!lm || !lm[11] || !lm[12]) return null;
      const sx = (lm[11].x + lm[12].x) / 2;
      const hx = (lm[23] && lm[24]) ? (lm[23].x + lm[24].x) / 2 : sx;
      const cx = (sx + hx) / 2;
      if (cx < 0.32) return { dir: 'left', text: '太靠左，请往右站到画面中间' };
      if (cx > 0.68) return { dir: 'right', text: '太靠右，请往左站到画面中间' };
      return null;
    },

    /** 居中提醒语音（普通优先级，不抢占动作口令；节流避免反复念） */
    _speakCenterHint(text) {
      const now = (typeof performance !== 'undefined' && performance.now)
        ? performance.now() : Date.now();
      if (now - (this._centerVoiceAt || 0) <= 2600) return;
      this._centerVoiceAt = now;
      if (MF.Voice) MF.Voice.speak(text, { rate: 1.0 });
    },

    _skeletonLoop() {
      if (this.currentScreen !== 'game') return;
      // 真人骨架叠加层受开关控制：关闭时仅清空画布，识别与奖励区域照常运行
      if (this.skeletonVisible) {
        if (this.pose && typeof this.pose.drawSkeleton === 'function') this.pose.drawSkeleton();
        this._skeletonCleared = false;
      } else if (!this._skeletonCleared) {
        this._clearSkeletonCanvas();
      }
      const lm = this.pose.lastLandmarks;
      const game = this.game;
      const rp = MF.RewardPoints;
      const gs = game ? game.state : null;
      const inGame = gs === 'countdown' || gs === 'playing' || gs === 'paused';
      // 离开关卡时清掉上一局的暂停/方向残留（否则 idle 页仍留着旧方向文案）
      if (!inGame && rp) {
        rp._zoneInside = true; rp._zoneDir = null;
        this._zonePaused = false; this._sidePaused = false;
      }

      // ── 靠边居中提醒：骨架靠近左右两侧时常驻大字条 + 语音，并暂停时间线 ──
      const sideHint = inGame && lm && lm.length ? this._centerSideHint(lm) : null;
      const hintEl = document.getElementById('center-hint');
      if (hintEl) {
        const msg = sideHint ? '⚠️ ' + sideHint.text : '';
        if (hintEl.textContent !== msg) hintEl.textContent = msg;
        hintEl.classList.toggle('show', !!sideHint);
      }
      // 出框暂停时已有 _speakZoneHint 播报方向语音，避免两条语音互相打架
      if (sideHint && !(gs === 'paused' && this._zonePaused)) {
        this._speakCenterHint(sideHint.text);
      }

      // ── 活动区域看门 + 靠边拦截：双脚踝离开校准站位或骨架靠边 → 暂停时间线；回中/回框 → 自动恢复 ──
      // 摄像头与骨架检测全程不停，否则无法检测真人是否回来。
      const inside = (inGame && rp && lm && lm.length && rp._zoneLayout)
        ? rp.zoneDelta(lm).inside : true;
      if (inGame && rp) rp._zoneInside = inside;
      const needPause = inGame && (!!sideHint || !inside);
      if (needPause && gs !== 'paused') {
        if (game && game.pause && game.pause()) {
          this._zonePaused = !inside;
          this._sidePaused = !!sideHint;
          this._standByModel();
          if (!inside && rp) this._speakZoneHint(rp);
        }
      } else if (needPause && gs === 'paused' && (this._zonePaused || this._sidePaused)) {
        // 暂停期间保持站立姿态，防止残留姿态驱动（同时更新方向语音）
        this._standByModel(false);
        this._zonePaused = !inside;
        this._sidePaused = !!sideHint;
        if (!inside && rp && this._zonePaused) {
          const hint = (rp._zoneDir && rp._zoneDir.text) || '请回到活动区域';
          if (hint !== this._lastZoneHint) this._speakZoneHint(rp);
        }
      } else if (!needPause && gs === 'paused' && (this._zonePaused || this._sidePaused)) {
        if (game && game.resume && game.resume()) {
          this._zonePaused = false;
          this._sidePaused = false;
          this._zoneVoiceAt = 0;
          this._lastZoneHint = null;
          if (MF.Voice) MF.Voice.speak('欢迎回来，继续', { priority: 'high', rate: 1.0 });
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

    /** 切换关卡画面真人 33 骨架点显示（默认关闭，不影响骨架识别与奖励区域） */
    _toggleSkeleton() {
      this.skeletonVisible = !this.skeletonVisible;
      this._syncSkeletonToggle();
    },

    _syncSkeletonToggle() {
      const btn = document.getElementById('btn-skeleton-toggle');
      if (btn) {
        btn.textContent = '骨架：' + (this.skeletonVisible ? '开' : '关');
        btn.classList.toggle('on', !!this.skeletonVisible);
        btn.setAttribute('aria-pressed', this.skeletonVisible ? 'true' : 'false');
      }
      if (this.skeletonVisible) {
        if (this.pose && typeof this.pose.drawSkeleton === 'function') this.pose.drawSkeleton();
        this._skeletonCleared = false;
      } else {
        this._clearSkeletonCanvas();
      }
    },

    _clearSkeletonCanvas() {
      const pc = document.getElementById('pose-canvas');
      if (pc && typeof pc.getContext === 'function') {
        const ctx = pc.getContext('2d');
        if (ctx) ctx.clearRect(0, 0, pc.width, pc.height);
      }
      this._skeletonCleared = true;
    },

    /** 本分支不加载人物模型与立绘 */
    _initAvatar3D() {},

    /** 兼容旧调用 */
    _hideAvatar3D() {},

    _stopHudTimer() {
      if (this._hudTimer) { clearInterval(this._hudTimer); this._hudTimer = null; }
      if (this._skeletonLoopId) { cancelAnimationFrame(this._skeletonLoopId); this._skeletonLoopId = null; }
      const hintEl = document.getElementById('center-hint');
      if (hintEl) { hintEl.classList.remove('show'); hintEl.textContent = ''; }
    },

    _stopPoseIfRunning() {
      // 递增校准代次令牌：使进行中的校准回调/自动开始/跳过定时器全部失效，
      // 防止"返回地图/退出后旧定时器触发 goGame 误启动关卡"。
      this._calToken = (this._calToken || 0) + 1;
      this._zonePaused = false;
      this._settingsPaused = false;
      const sheet = document.getElementById('settings-sheet');
      const backdrop = document.getElementById('settings-backdrop');
      if (sheet) sheet.classList.remove('open');
      if (backdrop) backdrop.classList.remove('open');
      const btnSettings = document.getElementById('btn-settings');
      if (btnSettings) btnSettings.setAttribute('aria-expanded', 'false');
      if (this._closeStations) this._closeStations();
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
      const req = result.requiredActions || [];
      const missing = result.missingActions || [];
      const cleared = result.cleared !== false;
      const coverage = `${req.length - missing.length}/${req.length}`;

      // 仅通关才保存打卡 + 最高分（未通关不解锁下一关）
      if (cleared) {
        Storage.addDailyLevel(Storage.dateKey(), result.level.id, result.score, result.stars);
        Storage.setLevelBest(result.level.id, result.score, result.stars);
      }

      const lv = result.level;
      // 旅程印章：第 N 站 已完成 / 待补做
      const stamp = document.getElementById('result-stamp');
      if (stamp) {
        const idx = Levels.all.indexOf(lv) + 1;
        stamp.textContent = cleared
          ? (idx > 0 ? `${result.stars >= 2 ? '★' : '✦'} 第 ${idx} 站 · 已完成` : `🎲 ${lv.name} · 已完成`)
          : (idx > 0 ? `第 ${idx} 站 · 待补做` : `${lv.name} · 待补做`);
      }
      document.getElementById('result-title').textContent = cleared
        ? (result.stars >= 2 ? '🎉 闯关成功！' : result.stars >= 1 ? '👍 完成挑战！' : '💪 继续加油！')
        : '⚠️ 还有动作没完成';
      document.getElementById('result-score').textContent = result.score;
      document.getElementById('result-stars').textContent =
        '★'.repeat(result.stars) + '☆'.repeat(3 - result.stars);
      const stats = [
        `有效动作 <b>${result.hitCount}/${result.totalSegs}</b> 段`,
        `动作覆盖 <b>${coverage}</b> 种`,
        `完成率 <b>${Math.round(result.rate * 100)}%</b> · 用时 <b>${Math.round(result.duration)}s</b>`,
      ];
      if (result.makeupCount) stats.push(`补做段 <b>${result.makeupCount}</b> 段`);
      if (!cleared && missing.length) {
        stats.push(`未完成：<b>${missing.map(a => Actions.icon(a) + Actions.full(a)).join('、')}</b>`);
      }
      const statsEl = document.getElementById('result-stats');
      statsEl.innerHTML = stats.join('<br>');
      statsEl.title = stats.join(' · ').replace(/<[^>]+>/g, '');

      // 下一关按钮（仅通关且已解锁时显示）
      const nextId = cleared ? Levels.nextId(lv.id) : null;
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
    // 日历年月：默认取当前真实日期，避免 0 年 1 月这类非法初始态
    calYear: new Date().getFullYear(), calMonth: new Date().getMonth(),
    CAL_MIN_YEAR: 1970, CAL_MAX_YEAR: 2100,

    /** 校验日历年月，非法/越界时回落到当前日期（防绕过 showCalendar 直接渲染） */
    _ensureCalDate() {
      const now = new Date();
      if (!Number.isInteger(this.calYear)
          || this.calYear < this.CAL_MIN_YEAR || this.calYear > this.CAL_MAX_YEAR) {
        this.calYear = now.getFullYear();
      }
      if (!Number.isInteger(this.calMonth) || this.calMonth < 0 || this.calMonth > 11) {
        this.calMonth = now.getMonth();
      }
    },
    showCalendar() {
      this._stopPoseIfRunning();
      const now = new Date();
      this.calYear = now.getFullYear();
      this.calMonth = now.getMonth();
      this._renderCalendar();
      this.switchScreen('calendar');
    },
    _shiftMonth(delta) {
      this._ensureCalDate();
      // 按总月数平移并夹紧到 [1970-01, 2100-12]，杜绝负年份与连续越界
      const min = this.CAL_MIN_YEAR * 12;
      const max = this.CAL_MAX_YEAR * 12 + 11;
      const total = Math.max(min, Math.min(max, this.calYear * 12 + this.calMonth + delta));
      this.calYear = Math.floor(total / 12);
      this.calMonth = total % 12;
      this._renderCalendar();
    },
    _renderCalendar() {
      this._ensureCalDate();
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
          el.style.fontSize = '14px';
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
