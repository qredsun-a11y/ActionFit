/**
 * voice.js —— 语音语音播报系统
 * =========================================================
 * 浏览器原生 Web Speech API（SpeechSynthesis），零依赖。
 *   - Chrome / Edge / Safari 全部支持
 *   - iOS Safari 支持但需要用户先交互（我们在点击"开始闯关"后触发）
 *   - 语言：中文（zh-CN）
 *   - 支持语音队列打断（新的高优先级语音会中断旧的）
 */
(function (global) {
  'use strict';

  const MF = global.MF = global.MF || {};

  // 动作 → 差异化提示（仅用于屏幕文字；语音改为短口令，避免长句排队拖慢提示）
  // 走/跑在识别上靠「抬腿幅度 + 左右交替节奏」区分，屏幕提示需明确两者差异。
  const ACTION_HINT = {
    walk: '抬腿到中等高度，节奏平稳',
    run: '抬腿要高，节奏要快',
  };

  const Voice = {
    _enabled: true,       // 总开关
    _lastVoices: null,    // 缓存的语音列表
    _rate: 1.15,          // 语速（正常偏快）
    _pitch: 1.0,          // 音调
    _volume: 0.70,        // 口令音量：低于奖励音效首音 0.92，保证命中「叮」声不被语音盖住
    _lastText: '',        // 上一句播报文本（同句节流用）
    _lastAt: 0,           // 上一句播报时间
    _lastCancelAt: 0,     // 上次 cancel() 时间（诊断用）
    _speakSeq: 0,         // 单调序号：延后发声时只让最新一句生效，杜绝旧句覆盖新句
    _pendingTimer: null,  // 延后发声定时器（cancel 时必须一并清掉）
    _actionLockUntil: 0,  // 动作口令独占窗口截止（期间命中/提示类播报静默，不抢占）
    _ttsUnlocked: false,  // 真实用户手势已解锁 TTS（onstart 置位）
    _ttsError: null,      // 最近一次 TTS 错误（诊断用，如 not-allowed）
    _fallbackTimer: null, // TTS 首句 onstart 超时看门狗
    _lastFallbackText: '',
    _lastFallbackAt: 0,
    onFallback: null,     // 外部兜底回调 (text, opts)：TTS 未及时发声时播本地提示音 + 大字

    /** 初始化：等语音引擎加载完成（异步） */
    init() {
      if (!('speechSynthesis' in window)) {
        console.warn('[Voice] 当前浏览器不支持语音合成');
        this._enabled = false;
        return;
      }
      const load = () => {
        this._lastVoices = window.speechSynthesis.getVoices();
      };
      load();
      window.speechSynthesis.onvoiceschanged = load;

      // ★ 真实用户手势解锁（Chrome/Safari 需要 trusted click/touchstart）。
      //   不能用 { once: true }：CDP 合成点击或首次不可信点击也会消耗掉监听，
      //   后续真实手势就没有机会解锁；改为常驻监听 + _ttsUnlocked 去重。
      const unlock = () => this._warmUp();
      document.addEventListener('click', unlock);
      document.addEventListener('touchstart', unlock);
    },

    /** 预热：在真实用户手势回调栈内发一句极短可听语音以解锁 TTS。
     *  纯 volume=0 静音 utterance 在 Android Chrome 上不会建立 speechSynthesis 的用户激活。
     *  同时刷新 getVoices()，避免中文语音表未就绪拖慢首句合成。 */
    _warmUp() {
      if (!this._enabled || this._ttsUnlocked) return;
      try {
        const synth = window.speechSynthesis;
        const voices = synth.getVoices();
        if (voices && voices.length) this._lastVoices = voices;
        const u = new SpeechSynthesisUtterance('开始');
        u.lang = 'zh-CN';
        u.rate = 1.2;
        u.volume = 0.01;
        const v = this._pickZhVoice();
        if (v) u.voice = v;
        u.onstart = () => { this._ttsUnlocked = true; this._ttsError = null; };
        u.onerror = (e) => { this._ttsError = (e && e.error) || 'unknown'; };
        synth.speak(u);
      } catch (e) {}
    },

    /** TTS 超时/报错降级：不让提示音缺席，交给外部播本地音效 + 屏幕大字 */
    _handleFallback(text, opts) {
      const now = (typeof performance !== 'undefined' && performance.now)
        ? performance.now() : Date.now();
      if (text === this._lastFallbackText && now - this._lastFallbackAt < 500) return;
      this._lastFallbackText = text;
      this._lastFallbackAt = now;
      console.warn('[Voice] TTS 未及时发声，触发降级兜底:', text, this._ttsError);
      if (typeof this.onFallback === 'function') {
        try { this.onFallback(text, opts || {}); } catch (e) {}
      }
    },

    /** 是否支持 */
    isSupported() { return this._enabled && 'speechSynthesis' in window; },

    /** 设置开关 */
    setEnabled(v) { this._enabled = !!v; if (!v) this.cancel(); },

    /** 选中文本语音（内部） */
    _pickZhVoice() {
      if (!this._lastVoices || this._lastVoices.length === 0) return null;
      // 优先选明确 zh-CN 的
      let v = this._lastVoices.find(v => /zh(-|_)CN|Chinese/i.test(v.lang || '') || /Chinese|Mandarin/i.test(v.name || ''));
      // 退而求其次选 ja 或其它亚洲语音（效果一般）
      if (!v) v = this._lastVoices.find(v => v.lang && v.lang.toLowerCase().startsWith('zh'));
      if (!v) v = this._lastVoices[0];
      return v;
    },

    /** 清空 TTS 首句超时看门狗 */
    _clearFallbackWatchdog() {
      if (this._fallbackTimer != null) { clearTimeout(this._fallbackTimer); this._fallbackTimer = null; }
    },

    /** 统一时钟 */
    _now() {
      return (typeof performance !== 'undefined' && performance.now)
        ? performance.now() : Date.now();
    },

    /** 播报主入口
     *  opts.kind === 'action'   动作口令（设置独占窗口，最高优先）
     *  opts.force === true      换段/重开强制抢占，无视独占窗口与同句节流
     *  opts.priority === 'high' 抢占旧队列；普通优先级不抢占、仅入队
     */
    speak(text, opts) {
      if (!this._enabled) return;
      if (!('speechSynthesis' in window)) { this._handleFallback(text, opts); return; }
      opts = opts || {};
      const now = this._now();
      const force = !!opts.force;
      const high = force || opts.priority === 'high';

      // 防御：同一句话短时间内不重复入队（帧循环误触发时不塞满队列）
      if (!force && text === this._lastText && now - this._lastAt < 800) return;

      // 动作口令独占窗口：命中/未命中/错点/出框提示一律静默，绝不掐断「原地走/原地跑」
      if (now < this._actionLockUntil && opts.kind !== 'action' && !force) return;

      this._lastText = text;
      this._lastAt = now;
      if (opts.kind === 'action') {
        const segDur = opts.durationSec != null ? opts.durationSec : 5;
        this._actionLockUntil = now + Math.min(1200, segDur * 250);
      }

      this._clearFallbackWatchdog();
      // 每次新播报递增序号：此前延后待发的旧句会因序号不符而作废
      this._speakSeq += 1;
      const seq = this._speakSeq;
      if (this._pendingTimer != null) { clearTimeout(this._pendingTimer); this._pendingTimer = null; }

      try {
        const synth = window.speechSynthesis;
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'zh-CN';
        u.rate = opts.rate != null ? opts.rate : this._rate;
        u.pitch = opts.pitch != null ? opts.pitch : this._pitch;
        u.volume = opts.volume != null ? opts.volume : this._volume;

        // 选语音（如就绪表为空再取一次，避免异步 voiceschanged 尚未到达）
        let v = this._pickZhVoice();
        if (!v) {
          const fresh = synth.getVoices();
          if (fresh && fresh.length) { this._lastVoices = fresh; v = this._pickZhVoice(); }
        }
        if (v) u.voice = v;

        let started = false;
        let canceled = false;
        u.onstart = () => {
          started = true;
          this._ttsUnlocked = true;
          this._ttsError = null;
          this._clearFallbackWatchdog();
        };
        u.onerror = (e) => {
          this._ttsError = (e && e.error) || 'unknown';
          this._clearFallbackWatchdog();
          if (seq !== this._speakSeq || canceled) return;
          if (this._ttsError !== 'canceled' && this._ttsError !== 'interrupted') {
            this._handleFallback(text, opts);
          }
        };
        // 700ms 内仍未 onstart：视为引擎冷启动失败/被系统吞句，立即本地兜底
        this._fallbackTimer = setTimeout(() => {
          this._fallbackTimer = null;
          if (!started && seq === this._speakSeq) this._handleFallback(text, opts);
        }, 700);

        if (high) {
          // 串行抢占：无条件 cancel 旧队列，再延后 50ms 发声，规避 Android Chrome
          // 同帧 cancel + speak 吞句；单调序号保证「连续多条抢占」只播最后一句，
          // 不会出现上一轮「100ms 节流漏 cancel → 两句互相截断（原地、原地）」。
          canceled = true;
          synth.cancel();
          this._lastCancelAt = now;
          this._pendingTimer = setTimeout(() => {
            this._pendingTimer = null;
            if (seq !== this._speakSeq) return;
            canceled = false;
            try { synth.speak(u); } catch (e) {}
          }, 50);
        } else {
          synth.speak(u);
        }
      } catch (e) {
        this._clearFallbackWatchdog();
        console.warn('[Voice] 播报失败:', e.message);
        this._handleFallback(text, opts);
      }
    },

    /** 清空队列（不播报，用于开局/换段清旧句；必须同时作废延后待发句） */
    cancel() {
      this._clearFallbackWatchdog();
      this._speakSeq += 1;
      if (this._pendingTimer != null) { clearTimeout(this._pendingTimer); this._pendingTimer = null; }
      this._actionLockUntil = 0;
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    },

    // ============ 具体场景调用 ============

    /** 倒计时：3、2、1、出发！ */
    countdown(n) {
      if (n > 0) this.speak(String(n), { priority: 'high', rate: 0.9 });
      else this.speak('出发！', { priority: 'high', rate: 1.3, pitch: 1.2 });
    },

    /** 动作提示文案（供屏幕大字/兜底复用，不进语音队列） */
    actionHint(action) { return ACTION_HINT[action] || ''; },

    /** 新 segment 开始：短口令 + 独占窗口 + 时间预算
     *  nextAction(action, 3) 兼容旧「最后3秒」调用，但不再重复动作名（杜绝「原地、原地」）。
     *  nextAction(action, { durationSec, remainingSec }) 按段剩余时长裁剪口令长度。
     */
    nextAction(action, remaining, extra) {
      if (typeof remaining === 'number') {
        this.speak(`最后${remaining}秒`, { rate: 1.05, priority: 'high' });
        return;
      }
      const opts = Object.assign(
        {},
        (remaining && typeof remaining === 'object') ? remaining : null,
        extra || null
      );
      const remainingSec = opts.remainingSec;
      // 段剩余不足 1s：不排队，交给屏幕大字 + 本地音效
      if (remainingSec != null && remainingSec < 1.0) return;
      let text = MF.Actions.say(action);
      if (remainingSec != null && remainingSec < 2.5) {
        const short = MF.Actions.short(action);
        if (short) text = short;
      }
      // force 强抢占：换段时无条件清掉上一段遗留语音，独占窗口按段时长自适应（≤1.2s）
      this.speak(text, {
        rate: 1.1,
        priority: 'high',
        force: true,
        kind: 'action',
        durationSec: opts.durationSec != null ? opts.durationSec : 5,
      });
    },

    /** 命中（加分） */
    hit(combo) {
      if (combo >= 6) {
        this.speak('完美！连击六次！', { rate: 1.3, pitch: 1.3 });
      } else if (combo >= 3) {
        this.speak(`不错！${combo}连击`, { rate: 1.2, pitch: 1.2 });
      } else {
        // combo 1 时不播报，避免太吵
      }
    },

    /** 撞障碍（combo 断） */
    hitObstacle() {
      this.speak('注意！撞到了', { priority: 'high', pitch: 0.8 });
    },

    /** 新玩法：触碰奖励点（普通优先级不抢占，动作口令独占窗口内静默；
     *  combo=1 不播报，避免走/跑段每秒命中把「原地走/原地跑」掐成「原地」） */
    pointHit(combo) {
      if (combo === 3) {
        this.speak('三连击！', { rate: 1.25, pitch: 1.2 });
      } else if (combo === 6) {
        this.speak('六连击！', { rate: 1.3, pitch: 1.25 });
      } else if (combo >= 9 && combo % 3 === 0) {
        this.speak(`${combo}连击！`, { rate: 1.3, pitch: 1.25 });
      }
    },

    /** 新玩法：当前阶段长时间未命中（不抢占动作口令） */
    pointMiss(action, hint) {
      this.speak(hint || '碰到发光的点', { rate: 1.05, pitch: 0.95 });
    },

    /** 新玩法：碰到了非当前点位（不抢占动作口令） */
    wrongPoint() {
      this.speak('注意发光的点', { rate: 1.05, pitch: 0.95 });
    },

    /** 新玩法：阶段结束播报（走串行延后调度；若紧接着换段，会被下一段 force 覆盖而不起音半句） */
    phaseResult(stats) {
      if (!stats || !stats.expected) return;
      if (stats.perfect) {
        this.speak('全中！太棒了！', { rate: 1.25, pitch: 1.2, priority: 'high' });
      } else if (!stats.hits) {
        this.speak('继续加油', { rate: 1.05, pitch: 0.9, priority: 'high' });
      } else {
        this.speak(`拿到 ${stats.hits} 次奖励`, { rate: 1.1, priority: 'high' });
      }
    },

    /** 收集宝石 */
    gem() {
      // 不播报（太频繁），保留给音效
    },

    /** 跳跃触发 */
    jump() {
      // 不播报
    },

    /** 关卡完成 */
    levelComplete(stars, score) {
      this.cancel();
      const starText = stars === 3 ? '三颗星！太棒了！'
                    : stars === 2 ? '两颗星，很不错！'
                    : stars === 1 ? '一颗星，继续加油！'
                    : '完成了，再接再厉！';
      this.speak(`关卡完成！${starText} 本次得分 ${score}`, {
        priority: 'high', rate: 1.1, pitch: 1.1,
      });
    },

    /** 每日打卡完成 */
    dailyDone(streak) {
      this.speak(`今日打卡成功！连续 ${streak} 天了，继续保持！`, {
        priority: 'high', rate: 1.1, pitch: 1.1,
      });
    },

    /** 开局准备：只清上一局遗留队列，不排队播报（首段动作口令由 nextAction 抢占直达） */
    ready(levelName) {
      this.cancel();
    },
  };

  MF.Voice = Voice;

  // 模块加载后自动初始化
  if (typeof window !== 'undefined') {
    window.addEventListener('DOMContentLoaded', () => Voice.init());
  }

})(typeof window !== 'undefined' ? window : globalThis);
