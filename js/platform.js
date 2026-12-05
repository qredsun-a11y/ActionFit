/**
 * PlatformAdapter
 * ---------------------------------------------------------------
 * 平台抽象层 —— 核心游戏逻辑只依赖本模块接口，不直接调用
 * localStorage / getUserMedia / HTMLCanvasElement 等平台 API。
 *
 * 浏览器 Demo 用 BrowserPlatform 实现；
 * 迁移抖音小游戏时新增 DouyinPlatform，内部用 tt.* API 替换即可。
 *
 * 接口：
 *   camera  - 打开/关闭摄像头，返回 video 媒体对象
 *   canvas  - 创建/管理 Canvas 与 2D 上下文
 *   storage - 本地持久化（key/value，纯字符串）
 *   persist - 页面生命周期（hidden 事件清理等）
 */
(function (global) {
  'use strict';

  // ============================================================
  // BrowserPlatform —— 浏览器实现（Demo 默认）
  // ============================================================
  const BrowserPlatform = {
    name: 'browser',

    // ---------- camera ----------
    camera: {
      _stream: null,
      _video: null,

      /** 打开前置摄像头，返回一个 <video> 元素（已开始播放） */
      async open(constraints) {
        const c = Object.assign({
          video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
          audio: false,
        }, constraints || {});

        // 安全上下文检测 —— HTTP 非 localhost 时 mediaDevices 为 undefined
        const isSecure = window.isSecureContext ||
                         location.hostname === 'localhost' ||
                         location.hostname === '127.0.0.1' ||
                         location.protocol === 'https:';

        if (!isSecure) {
          throw new Error(
            '当前页面不安全（非 HTTPS / 非 localhost），浏览器拒绝访问摄像头。\n\n' +
            '请用以下任一方式启动：\n' +
            '  ① 本地电脑: http://localhost:8000\n' +
            '  ② 局域网手机: 运行 run-https.ps1 起 HTTPS 服务\n' +
            '     然后手机访问 https://<你的IP>:8443\n\n' +
            '详细说明见 run-https-README.md'
          );
        }

        // 新 API: navigator.mediaDevices.getUserMedia (现代浏览器)
        if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
          this._stream = await navigator.mediaDevices.getUserMedia(c);
        }
        // 旧 API 降级: navigator.getUserMedia (老 Android/WebView)
        else if (navigator.getUserMedia) {
          this._stream = await new Promise((resolve, reject) => {
            navigator.getUserMedia(c, resolve, reject);
          });
        } else {
          throw new Error('当前浏览器不支持摄像头 API（navigator.mediaDevices 与 navigator.getUserMedia 均不可用）');
        }

        // 🔧 真机踩坑：**同一个 MediaStream 最好只由一个 video 消费**。
        //   原实现这里 createElement('video') 造了个"孤儿" video（不入 DOM），
        //   随后 main.js 又把同一个 srcObject 赋给 DOM 里的 #cal-video / #video
        //   → 两个 video 同时消费一个流 → Android Chrome 上解码/纹理资源竞争，
        //     MediaPipe 的 wasm 推理图可能拿到失效帧源。
        //   修法：**全局只保留一个 video 消费者**。
        //   这里新建的 video 会入 DOM（脱离文档会导致部分浏览器暂停解码），
        //   随后 main.js 校准页会把它 move 到 #cal-video 的位置（replaceChild），
        //   进关卡时再 move 到 #video 的位置 —— 始终是同一个元素，不产生第二个消费者。
        let video = this._video;
        if (!video) {
          video = document.createElement('video');
          video.id = 'camera-video';
          video.playsInline = true;
          video.muted = true;
          video.setAttribute('playsinline', '');
          video.setAttribute('muted', '');
          video.style.cssText = 'position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;left:-9999px;';
          document.body.appendChild(video);
        }
        video.srcObject = this._stream;
        await video.play().catch(() => {});  // 某些 iOS 首次需要用户交互
        this._video = video;
        return video;
      },

      close() {
        if (this._stream) {
          this._stream.getTracks().forEach(t => t.stop());
          this._stream = null;
        }
        if (this._video) {
          try { this._video.srcObject = null; } catch (e) {}
          this._video = null;
        }
      },

      getVideo() { return this._video; },
    },

    // ---------- canvas ----------
    canvas: {
      /** 从 DOM 中取一个 canvas 元素 */
      get(id) {
        return document.getElementById(id);
      },
      /** 创建离屏 canvas */
      create(width, height) {
        const c = document.createElement('canvas');
        c.width = width;
        c.height = height;
        return c;
      },
      /** 获取 2D 上下文 */
      ctx(canvas) {
        return canvas.getContext('2d');
      },
    },

    // ---------- storage ----------
    storage: {
      get(key) {
        try { return localStorage.getItem(key); } catch (e) { return null; }
      },
      set(key, value) {
        try { localStorage.setItem(key, value); } catch (e) { /* 忽略 quota */ }
      },
      remove(key) {
        try { localStorage.removeItem(key); } catch (e) {}
      },
      /** 获取所有 key（带可选前缀过滤） */
      keys(prefix) {
        const arr = [];
        try {
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (!prefix || k.indexOf(prefix) === 0) arr.push(k);
          }
        } catch (e) {}
        return arr;
      },
    },

    // ---------- persist ----------
    persist: {
      onHidden(cb) {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'hidden') cb();
        });
      },
    },
  };

  // ============================================================
  // DouyinPlatform —— 抖音小游戏占位（TODO 迁移时实现）
  // ============================================================
  const DouyinPlatform = {
    name: 'douyin',

    camera: {
      _camera: null,
      async open() {
        // TODO: const cam = tt.createCamera();
        // TODO: await cam.start('front', false);
        // TODO: 返回 camera 对象（配合 MediaPipe 的 video 抽象）
        throw new Error('DouyinPlatform.camera.open() 尚未实现');
      },
      close() { /* TODO: this._camera && this._camera.stop() */ },
      getVideo() { /* TODO */ return null; },
    },

    canvas: {
      get(id) { /* TODO: 抖音小游戏只有一个主 canvas，用 tt.createCanvas() */ return null; },
      create() { /* TODO */ return null; },
      ctx(canvas) { return canvas && canvas.getContext && canvas.getContext('2d'); },
    },

    storage: {
      get(key) { try { return tt.getStorageSync(key); } catch (e) { return null; } },
      set(key, v) { try { tt.setStorageSync(key, v); } catch (e) {} },
      remove(key) { try { tt.removeStorageSync(key); } catch (e) {} },
      keys() { return []; },
    },

    persist: {
      onHidden(cb) {
        try { tt.onHide(() => cb()); } catch (e) {}
      },
    },
  };

  // ============================================================
  // 导出：默认 BrowserPlatform；若检测到 tt 对象则自动切换
  // ============================================================
  const isDouyin = typeof global.tt !== 'undefined';
  const active = isDouyin ? DouyinPlatform : BrowserPlatform;

  global.MF = global.MF || {};
  global.MF.Platform = active;
  global.MF.PlatformImpl = { BrowserPlatform, DouyinPlatform };

})(typeof window !== 'undefined' ? window : globalThis);
