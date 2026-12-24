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

  // 动作 → 差异化口令（播报用，走/跑在识别上靠抬腿幅度+节奏区分，需明确提示差异）
  // 🔧 走/跑在识别上靠「抬腿幅度 + 左右交替节奏」区分，光说动作名玩家不知道差别在哪，
  //   实测按「原地踏步」提示做时抬腿幅度可低到 0.03 躯干高以下（判不出走）。
  //   提示要明确给出与「跑」的差异：走=中等抬腿+平稳节奏，跑=高抬腿+快节奏。
  const ACTION_HINT = {
    walk: '抬腿到中等高度，节奏平稳',
    run: '抬腿要高，节奏要快',
  };

  const Voice = {
    _enabled: true,       // 总开关
    _lastVoices: null,    // 缓存的语音列表
    _rate: 1.15,          // 语速（正常偏快）
    _pitch: 1.0,          // 音调
    _volume: 1.0,         // 音量
    _lastText: '',        // 上一句播报文本（同句节流用）
    _lastAt: 0,           // 上一句播报时间
    _lastCancelAt: 0,     // 上次 cancel() 时间（防连续 cancel 吞掉紧随其后的 speak）
    _ttsUnlocked: false,  // 真实用户手势已解锁 TTS（onstart 置位）
    _ttsError: null,      // 最近一次 TTS 错误（诊断用，如 not-allowed）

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
     *  纯 volume=0 静音 utterance 在 Android Chrome 上不会建立 speechSynthesis 的用户激活。 */
    _warmUp() {
      if (!this._enabled || this._ttsUnlocked) return;
      try {
        const u = new SpeechSynthesisUtterance('开始');
        u.lang = 'zh-CN';
        u.rate = 1.2;
        u.volume = 0.01;
        const v = this._pickZhVoice();
        if (v) u.voice = v;
        u.onstart = () => { this._ttsUnlocked = true; this._ttsError = null; };
        u.onerror = (e) => { this._ttsError = (e && e.error) || 'unknown'; };
        window.speechSynthesis.speak(u);
      } catch (e) {}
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

    /** 播报主入口 */
    speak(text, opts) {
      if (!this._enabled) return;
      if (!('speechSynthesis' in window)) return;
      opts = opts || {};

      // 防御：同一句话短时间内不重复入队。
      // 帧循环里若误触发多次（如「最后3秒」），没有这层保护会把队列塞满。
      const now = (typeof performance !== 'undefined' && performance.now)
        ? performance.now() : Date.now();
      if (text === this._lastText && now - this._lastAt < 800) return;
      this._lastText = text;
      this._lastAt = now;

      try {
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'zh-CN';
        u.rate = opts.rate != null ? opts.rate : this._rate;
        u.pitch = opts.pitch != null ? opts.pitch : this._pitch;
        u.volume = opts.volume != null ? opts.volume : this._volume;

        // 选语音
        const v = this._pickZhVoice();
        if (v) u.voice = v;

        // 优先级高的打断队列（如 "糟糕" 打断 "非常好"）。
        // ★ Android Chrome 上连续 cancel() 会连同紧随其后的 speak() 一起吞掉，
        //   故加 350ms 节流：同帧重复 cancel 不执行，保证新句能真正入队发声。
        if (opts.priority === 'high' && now - this._lastCancelAt > 350) {
          window.speechSynthesis.cancel();
          this._lastCancelAt = now;
        }
        u.onstart = () => { this._ttsUnlocked = true; this._ttsError = null; };
        u.onerror = (e) => { this._ttsError = (e && e.error) || 'unknown'; };
        window.speechSynthesis.speak(u);
      } catch (e) {
        console.warn('[Voice] 播报失败:', e.message);
      }
    },

    /** 清空队列 */
    cancel() {
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    },

    // ============ 具体场景调用 ============

    /** 倒计时：3、2、1、出发！ */
    countdown(n) {
      if (n > 0) this.speak(String(n), { priority: 'high', rate: 0.9 });
      else this.speak('出发！', { priority: 'high', rate: 1.3, pitch: 1.2 });
    },

    /** 新 segment 开始：下一个动作提示 */
    nextAction(action, remaining) {
      const zh = MF.Actions.say(action);
      const hint = ACTION_HINT[action];
      const tail = hint ? '，' + hint : '';
      if (remaining != null && remaining < 5) {
        // 高优先级：打断遗留播报，保证这句唯一且准时
        this.speak(`${zh}${tail}，最后${remaining}秒`, { rate: 1.0, priority: 'high' });
      } else {
        this.speak(`好，下一段：${zh}${tail}`, { rate: 1.0 });
      }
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

    /** 新玩法：触碰奖励点（里程碑式播报，避免频繁吵闹） */
    pointHit(combo) {
      if (combo === 1) {
        this.speak('命中！', { rate: 1.3, pitch: 1.2 });
      } else if (combo === 3) {
        this.speak('漂亮，三连击！', { rate: 1.25, pitch: 1.2 });
      } else if (combo === 6) {
        this.speak('完美，六连击！', { rate: 1.3, pitch: 1.25 });
      } else if (combo >= 9 && combo % 3 === 0) {
        this.speak(`${combo}连击，太强了！`, { rate: 1.3, pitch: 1.25 });
      }
    },

    /** 新玩法：当前阶段长时间未命中 */
    pointMiss(action, hint) {
      this.speak(hint || '碰到发光的点', { rate: 1.05, pitch: 0.95 });
    },

    /** 新玩法：碰到了非当前点位 */
    wrongPoint() {
      this.speak('注意看发光的点', { rate: 1.0, pitch: 0.95 });
    },

    /** 新玩法：阶段结束播报 */
    phaseResult(stats) {
      if (!stats || !stats.expected) return;
      if (stats.perfect) {
        this.speak('全中！太棒了！', { rate: 1.25, pitch: 1.2, priority: 'high' });
      } else if (!stats.hits) {
        this.speak('这一段没拿到奖励，继续加油', { rate: 1.0, pitch: 0.9 });
      } else {
        this.speak(`这一段拿到 ${stats.hits} 次奖励`, { rate: 1.1 });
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

    /** 热身 / 开始提示 */
    ready(levelName) {
      // 重玩/换关时清空上一局遗留队列，避免旧语音延后播出造成「同一句连播」
      this.cancel();
      this.speak(`准备好，进入 ${levelName || '关卡'}`, { rate: 1.0, pitch: 1.05 });
    },
  };

  MF.Voice = Voice;

  // 模块加载后自动初始化
  if (typeof window !== 'undefined') {
    window.addEventListener('DOMContentLoaded', () => Voice.init());
  }

})(typeof window !== 'undefined' ? window : globalThis);
