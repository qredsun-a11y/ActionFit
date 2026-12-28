/**
 * audio.js —— 背景音乐 + 动作奖励音效（Web Audio API 实时合成，零外部音频资源）
 * =========================================================
 * 设计要点：
 *   - 不依赖 mp3/wav 文件：离线可用、无缓存版本问题、Android/iOS 无需额外解码等待。
 *   - 背景音乐（BGM）：C 大调五声音阶 32 步循环，轻拨弦 + 低音 + 柔和铺底，
 *     契合「神州行」国风；关卡进行中播放，出框暂停 / 回框恢复 / 退出停止。
 *   - 奖励音效（SFX）：在奖励区域达成动作并得分时触发，音高随连击递增，
 *     并按动作类型（step / vertical / pose / arm）赋予不同音程色彩。
 *   - 两条独立开关，状态持久化到 mf.audio.bgm / mf.audio.sfx，
 *     关闭时立即静音（含已排程音符），不影响语音播报（MF.Voice）。
 *   - 遵守浏览器自动播放策略：首次真实用户手势（click / touchstart）解锁 AudioContext；
 *     未解锁前所有播放调用安全 no-op，不会抛异常。
 *
 * 依赖前置：platform.js（storage）、actions.js（Actions.kind），缺失时自动降级。
 */
(function (global) {
  'use strict';

  const MF = global.MF = global.MF || {};

  const KEY_BGM = 'mf.audio.bgm';
  const KEY_SFX = 'mf.audio.sfx';
  // 总线增益 × 单音峰值 = 实际输出：BGM 旋律 ≈ 0.092 (-20.7dBFS)，低于语音不盖口令；
  // 奖励首音 ≈ 0.92 (-0.7dBFS)，严格大于语音提示（MF.Voice._volume=0.70），
  // 4 音叠加经 SFX 总线压缩器限幅，不削波。
  const BGM_VOL = 0.42;
  const SFX_VOL = 1.00;
  const BPM = 108;
  const STEP_DUR = 60 / BPM / 2;   // 八分音符 ≈ 0.278s
  const LOOKAHEAD = 0.28;          // 提前排程窗口（秒）
  const TICK_MS = 80;

  // 32 步五声音阶旋律（MIDI 音高；null = 休止）
  const MELODY = [
    72, null, 74, 76, null, 79, null, 76, 74, null, 72, null, 69, null, 72, null,
    76, null, 79, 81, null, 84, null, 81, 79, null, 76, 74, 72, null, null, null,
  ];
  // 每 8 步一个低音（C3 / G2 / A2 / C3）
  const BASS = [48, 43, 45, 48];
  // 第 0 / 16 步柔和铺底和弦
  const PADS = { 0: [60, 67], 16: [57, 64] };

  // 奖励音效音阶（相对 C5 的半音数）；高连击最多取到 base+6，须留足 6 个高位
  const REWARD_SCALE = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 26, 28, 31];
  // 动作类型 → 音阶偏移，让不同动作获得的奖励音有可辨色彩
  const KIND_OFFSET = { step: 0, vertical: 2, pose: -1, arm: 3 };

  const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

  function readFlag(key) {
    try {
      const raw = (MF.Platform && MF.Platform.storage)
        ? MF.Platform.storage.get(key)
        : global.localStorage && global.localStorage.getItem(key);
      return raw !== '0' && raw !== 'false';
    } catch (e) { return true; }
  }
  function writeFlag(key, val) {
    try {
      if (MF.Platform && MF.Platform.storage) MF.Platform.storage.set(key, val ? '1' : '0');
      else if (global.localStorage) global.localStorage.setItem(key, val ? '1' : '0');
    } catch (e) {}
  }

  const Audio = {
    _ctx: null,
    _bgmGain: null,
    _sfxGain: null,
    _bgmEnabled: true,
    _sfxEnabled: true,
    _bgmPlaying: false,
    _bgmPaused: false,
    _timer: null,
    _step: 0,
    _nextNoteTime: 0,
    _lastRewardAt: -1,

    init() {
      this._bgmEnabled = readFlag(KEY_BGM);
      this._sfxEnabled = readFlag(KEY_SFX);
      if (typeof document !== 'undefined') {
        // 常驻监听（与 voice.js 一致）：不消耗单次手势，未解锁前每次手势都尝试
        const unlock = () => this.unlock();
        document.addEventListener('click', unlock);
        document.addEventListener('touchstart', unlock, { passive: true });
      }
      return this;
    },

    isSupported() {
      return !!(global.AudioContext || global.webkitAudioContext);
    },
    isBgmEnabled() { return this._bgmEnabled; },
    isSfxEnabled() { return this._sfxEnabled; },
    isBgmPlaying() { return this._bgmPlaying && !this._bgmPaused; },

    setBgmEnabled(v) {
      this._bgmEnabled = !!v;
      writeFlag(KEY_BGM, this._bgmEnabled);
      this._applyBgmGain();
      return this._bgmEnabled;
    },
    setSfxEnabled(v) {
      this._sfxEnabled = !!v;
      writeFlag(KEY_SFX, this._sfxEnabled);
      this._applySfxGain();
      return this._sfxEnabled;
    },

    /** 创建 / 恢复 AudioContext（须在用户手势回调栈内调用） */
    unlock() {
      if (!this.isSupported()) return null;
      const Ctx = global.AudioContext || global.webkitAudioContext;
      if (!this._ctx) {
        try {
          this._ctx = new Ctx();
          this._bgmGain = this._ctx.createGain();
          this._bgmGain.gain.value = 0;
          this._bgmGain.connect(this._ctx.destination);
          this._sfxGain = this._ctx.createGain();
          this._sfxGain.gain.value = 0;
          // 奖励音效提高音量后，串压缩器 + 软限幅兜底：首音明显压过语音，4 音叠加不削波
          this._sfxComp = this._ctx.createDynamicsCompressor();
          this._sfxComp.threshold.value = -1;
          this._sfxComp.knee.value = 0;
          this._sfxComp.ratio.value = 8;
          this._sfxComp.attack.value = 0.003;
          this._sfxComp.release.value = 0.12;
          this._sfxGain.connect(this._sfxComp);
          if (typeof this._ctx.createWaveShaper === 'function') {
            const curve = new Float32Array(1024);
            for (let i = 0; i < curve.length; i++) {
              const x = (i / (curve.length - 1)) * 2 - 1;
              curve[i] = x < 0.84 ? x : 0.84 + 0.09 * Math.tanh((x - 0.84) / 0.09);
            }
            this._sfxLimiter = this._ctx.createWaveShaper();
            this._sfxLimiter.curve = curve;
            this._sfxLimiter.oversample = '2x';
            this._sfxComp.connect(this._sfxLimiter);
            this._sfxLimiter.connect(this._ctx.destination);
          } else {
            this._sfxComp.connect(this._ctx.destination);
          }
          this._applySfxGain();
        } catch (e) {
          this._ctx = null;
          return null;
        }
      }
      if (this._ctx.state === 'suspended') {
        try { this._ctx.resume().catch(() => {}); } catch (e) {}
      }
      // 若关卡已开始但此前尚未解锁，补启动排程器
      if (this._bgmPlaying && !this._bgmPaused) this._ensureTimer();
      this._applyBgmGain();
      return this._ctx;
    },

    _applyBgmGain() {
      if (!this._ctx || !this._bgmGain) return;
      const target = (this._bgmEnabled && this._bgmPlaying && !this._bgmPaused) ? BGM_VOL : 0;
      try {
        this._bgmGain.gain.setTargetAtTime(target, this._ctx.currentTime, 0.05);
      } catch (e) { this._bgmGain.gain.value = target; }
    },
    _applySfxGain() {
      if (!this._ctx || !this._sfxGain) return;
      const target = this._sfxEnabled ? SFX_VOL : 0;
      try {
        this._sfxGain.gain.setTargetAtTime(target, this._ctx.currentTime, 0.01);
      } catch (e) { this._sfxGain.gain.value = target; }
    },

    // ============ 背景音乐生命周期 ============

    /** 关卡开始：从第 0 步起播 */
    startBgm() {
      this.unlock();
      this._bgmPlaying = true;
      this._bgmPaused = false;
      this._step = 0;
      if (this._ctx) this._nextNoteTime = this._ctx.currentTime + 0.06;
      this._ensureTimer();
      this._applyBgmGain();
    },

    /** 真人离开活动区域 / 关卡暂停：淡出并停止排程（保留步序） */
    pauseBgm() {
      if (!this._bgmPlaying || this._bgmPaused) return;
      this._bgmPaused = true;
      this._clearTimer();
      this._applyBgmGain();
    },

    /** 真人回到活动区域 / 关卡恢复：从暂停处继续 */
    resumeBgm() {
      if (!this._bgmPlaying || !this._bgmPaused) return;
      this._bgmPaused = false;
      if (this._ctx) this._nextNoteTime = this._ctx.currentTime + 0.06;
      this._ensureTimer();
      this._applyBgmGain();
    },

    /** 退出关卡 / 结算：停止并淡出 */
    stopBgm() {
      this._bgmPlaying = false;
      this._bgmPaused = false;
      this._clearTimer();
      this._applyBgmGain();
    },

    _ensureTimer() {
      if (!this._ctx || this._timer) return;
      this._timer = setInterval(() => this._schedule(), TICK_MS);
      this._schedule();
    },
    _clearTimer() {
      if (this._timer) { clearInterval(this._timer); this._timer = null; }
    },

    _schedule() {
      const ctx = this._ctx;
      if (!ctx || !this._bgmPlaying || this._bgmPaused) return;
      // 页面切后台导致时间大幅落后时，重新对齐，避免堆积音符
      if (this._nextNoteTime < ctx.currentTime - 0.5) this._nextNoteTime = ctx.currentTime + 0.05;
      while (this._nextNoteTime < ctx.currentTime + LOOKAHEAD) {
        if (this._bgmEnabled) this._playBgmStep(this._step, this._nextNoteTime);
        this._step = (this._step + 1) % MELODY.length;
        this._nextNoteTime += STEP_DUR;
      }
    },

    _playBgmStep(step, t) {
      const ctx = this._ctx;
      const note = MELODY[step];
      if (note != null) this._tone(midiToHz(note), t, 0.38, 0.22, 'triangle', 1800);
      if (step % 8 === 0) {
        const bass = BASS[(step / 8) | 0];
        this._tone(midiToHz(bass), t, 1.35, 0.14, 'sine', 600);
      }
      const pad = PADS[step];
      if (pad) {
        pad.forEach(m => this._tone(midiToHz(m), t, 1.8, 0.035, 'sine', 900, 0.22));
      }
      // 轻木鱼点，仅作节奏骨架
      if (step % 4 === 0) this._tone(1180, t, 0.045, 0.02, 'sine', 2400, 0.002);
    },

    /** 单个包络音符（target 可选，默认走 BGM 总线） */
    _tone(freq, startAt, dur, peak, type, cutoff, attack) {
      const ctx = this._ctx;
      if (!ctx) return;
      const atk = attack != null ? attack : 0.012;
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, startAt);
      env.gain.setValueAtTime(0.0001, startAt);
      env.gain.linearRampToValueAtTime(peak, startAt + atk);
      env.gain.exponentialRampToValueAtTime(0.0001, startAt + dur);
      let tail = env;
      if (cutoff) {
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(cutoff, startAt);
        env.connect(lp);
        tail = lp;
      }
      osc.connect(env);
      tail.connect(this._bgmGain);
      osc.start(startAt);
      osc.stop(startAt + dur + 0.02);
    },

    // ============ 奖励音效 ============

    /**
     * 在奖励区域达成动作并得分时调用。
     * @param {number} combo   当前连击数（≥1），决定音高递进与和声层数
     * @param {string} action  动作 id（来自 Actions），决定音色偏移
     * @returns {boolean} 是否真正发声（关闭/未解锁时 false）
     */
    playReward(combo, action) {
      if (!this._sfxEnabled) return false;
      const ctx = this.unlock();
      if (!ctx) return false;
      const now = ctx.currentTime;
      if (now - this._lastRewardAt < 0.06) return false;   // 防同帧重复触发
      this._lastRewardAt = now;

      const kind = (MF.Actions && typeof MF.Actions.kind === 'function')
        ? MF.Actions.kind(action) : null;
      const offset = KIND_OFFSET[kind] || 0;
      // base 上限预留 6 个音阶位，保证 combo>=6 的 4 音和声不越界（否则 NaN 频率令 _chime 抛错）
      const base = Math.max(0, Math.min(REWARD_SCALE.length - 7, (Math.max(1, combo) - 1) + offset));
      const notes = [base, base + 2];
      if (combo >= 3) notes.push(base + 4);
      if (combo >= 6) notes.push(base + 6);

      notes.forEach((idx, i) => {
        const hz = midiToHz(72 + REWARD_SCALE[Math.min(idx, REWARD_SCALE.length - 1)]);
        this._chime(hz, now + i * 0.055, 0.38 - i * 0.02, 1.50 / (1 + i * 0.55));
      });
      return true;
    },

    /** 清亮铃声（基频 + 二次泛音，钟形衰减） */
    _chime(freq, startAt, dur, peak) {
      const ctx = this._ctx;
      if (!ctx || !this._sfxGain) return;
      [1, 2.01].forEach((mul, i) => {
        const osc = ctx.createOscillator();
        const env = ctx.createGain();
        osc.type = i === 0 ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(freq * mul, startAt);
        const p = peak * (i === 0 ? 1 : 0.24);
        env.gain.setValueAtTime(0.0001, startAt);
        env.gain.linearRampToValueAtTime(p, startAt + 0.005);
        env.gain.exponentialRampToValueAtTime(0.0001, startAt + dur * (i === 0 ? 1 : 0.6));
        osc.connect(env);
        env.connect(this._sfxGain);
        osc.start(startAt);
        osc.stop(startAt + dur + 0.02);
      });
    },
  };

  MF.Audio = Audio;
  Audio.init();

})(typeof window !== 'undefined' ? window : globalThis);
