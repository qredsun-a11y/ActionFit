/**
 * three-avatar.js —— WebGL 3D 角色层（骨架实时驱动）
 * ============================================================
 * 设计原则：
 *   - 叠加在现有 Canvas 2D 场景之上，不替换原有画面与游戏逻辑
 *   - 12 个关节由 MediaPipe landmarks 逐帧驱动（不是预设动画切换）
 *   - 髋部中点做锚点、肩宽做尺度归一化 → 不同身高/站位都能对齐
 *   - WebGL 不可用 / 骨架数据缺失时自动隐藏，回退到 2D 角色
 *
 * 依赖：vendor/three/three.min.js（UMD 全局 THREE，r160）
 */
(function (global) {
  'use strict';

  const MF = global.MF = global.MF || {};

  // MediaPipe 关键点索引（与 pose.js 保持一致）
  const L = {
    NOSE: 0,
    LEFT_SHOULDER: 11, RIGHT_SHOULDER: 12,
    LEFT_ELBOW: 13, RIGHT_ELBOW: 14,
    LEFT_WRIST: 15, RIGHT_WRIST: 16,
    LEFT_HIP: 23, RIGHT_HIP: 24,
    LEFT_KNEE: 25, RIGHT_KNEE: 26,
    LEFT_ANKLE: 27, RIGHT_ANKLE: 28,
  };

  // 关节连接（骨骼）
  const BONES = [
    ['LEFT_SHOULDER', 'RIGHT_SHOULDER'],   // 肩
    ['LEFT_HIP', 'RIGHT_HIP'],             // 髋
    ['LEFT_SHOULDER', 'LEFT_HIP'],         // 左躯干
    ['RIGHT_SHOULDER', 'RIGHT_HIP'],       // 右躯干
    ['LEFT_SHOULDER', 'LEFT_ELBOW'],       // 左上臂
    ['LEFT_ELBOW', 'LEFT_WRIST'],          // 左前臂
    ['RIGHT_SHOULDER', 'RIGHT_ELBOW'],     // 右上臂
    ['RIGHT_ELBOW', 'RIGHT_WRIST'],        // 右前臂
    ['LEFT_HIP', 'LEFT_KNEE'],             // 左大腿
    ['LEFT_KNEE', 'LEFT_ANKLE'],           // 左小腿
    ['RIGHT_HIP', 'RIGHT_KNEE'],           // 右大腿
    ['RIGHT_KNEE', 'RIGHT_ANKLE'],         // 右小腿
    ['NOSE', 'LEFT_SHOULDER'],             // 颈左
    ['NOSE', 'RIGHT_SHOULDER'],            // 颈右
  ];

  const Avatar3D = {
    _canvas: null,
    _renderer: null,
    _scene: null,
    _camera: null,
    _root: null,
    _joints: null,
    _boneMeshes: [],
    _head: null,
    _body: null,
    _glow: null,
    _lastLandmarks: null,
    _enabled: false,
    _w: 0,
    _h: 0,
    _visible: false,
    _pulse: 0,

    /** 初始化：在 2D canvas 上层创建透明 WebGL 画布 */
    init(canvas) {
      if (this._renderer) return true;
      if (typeof THREE === 'undefined') {
        console.warn('[Avatar3D] THREE 未加载');
        return false;
      }
      this._canvas = canvas;
      try {
        this._renderer = new THREE.WebGLRenderer({
          canvas: canvas, alpha: true, antialias: true, powerPreference: 'low-power',
        });
        this._renderer.setClearColor(0x000000, 0);
        this._scene = new THREE.Scene();
        this._camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
        // 角色位于原点，相机正面稍偏上
        this._camera.position.set(0, 0.2, 6.2);
        this._camera.lookAt(0, 0.1, 0);

        // 灯光
        this._scene.add(new THREE.AmbientLight(0xffffff, 0.85));
        const key = new THREE.DirectionalLight(0xffffff, 1.1);
        key.position.set(2, 4, 5);
        this._scene.add(key);
        const rim = new THREE.DirectionalLight(0x60a5fa, 0.55);
        rim.position.set(-3, 1, -2);
        this._scene.add(rim);

        this._buildAvatar();
        this._enabled = true;
        return true;
      } catch (e) {
        console.warn('[Avatar3D] WebGL 初始化失败，回退 2D:', e.message);
        this._renderer = null;
        this._enabled = false;
        return false;
      }
    },

    /** 用基础几何体拼装低多边形卡通跑者 */
    _buildAvatar() {
      const root = this._root = new THREE.Group();
      this._scene.add(root);

      const skin = new THREE.MeshLambertMaterial({ color: 0xfcd34d });
      const hoodie = new THREE.MeshLambertMaterial({ color: 0x2563eb });
      const shorts = new THREE.MeshLambertMaterial({ color: 0x92400e });
      const shoe = new THREE.MeshLambertMaterial({ color: 0xf8fafc });

      // 关节球（15 个）
      const joints = this._joints = {};
      const jointKeys = Object.keys(L);
      jointKeys.forEach(k => {
        const isCore = k === 'LEFT_HIP' || k === 'RIGHT_HIP' ||
                       k === 'LEFT_SHOULDER' || k === 'RIGHT_SHOULDER';
        const geo = new THREE.SphereGeometry(isCore ? 0.075 : 0.06, 10, 8);
        const mat = k.indexOf('KNEE') >= 0 || k.indexOf('ANKLE') >= 0 ? shorts : skin;
        const m = new THREE.Mesh(geo, mat);
        joints[k] = m;
        root.add(m);
      });

      // 骨骼圆柱（每帧更新位置/朝向/长度）
      this._boneMeshes = BONES.map(pair => {
        const isArm = pair[0].indexOf('SHOULDER') >= 0 && pair[1].indexOf('ELBOW') >= 0 ||
                      pair[0].indexOf('ELBOW') >= 0 && pair[1].indexOf('WRIST') >= 0;
        const isLeg = pair[0].indexOf('HIP') >= 0 || pair[0].indexOf('KNEE') >= 0 ||
                      pair[1].indexOf('KNEE') >= 0 || pair[1].indexOf('ANKLE') >= 0;
        const color = isLeg ? 0x92400e : isArm ? 0xfcd34d : 0x2563eb;
        const geo = new THREE.CylinderGeometry(0.055, 0.055, 1, 8);
        geo.translate(0, 0.5, 0); // 原点移到底部，便于缩放
        const mat = new THREE.MeshLambertMaterial({ color });
        const m = new THREE.Mesh(geo, mat);
        m.userData.pair = pair;
        root.add(m);
        return m;
      });

      // 头（球）
      this._head = new THREE.Mesh(
        new THREE.SphereGeometry(0.27, 16, 14),
        new THREE.MeshLambertMaterial({ color: 0xfcd34d })
      );
      root.add(this._head);

      // 躯干（连帽衫，稍扁的盒）
      this._body = new THREE.Mesh(
        new THREE.BoxGeometry(0.62, 0.78, 0.34),
        hoodie
      );
      root.add(this._body);

      // 命中光环
      this._glow = new THREE.Mesh(
        new THREE.RingGeometry(0.75, 0.95, 32),
        new THREE.MeshBasicMaterial({
          color: 0x4ade80, transparent: true, opacity: 0,
          side: THREE.DoubleSide, depthWrite: false,
        })
      );
      this._glow.position.z = -0.5;
      root.add(this._glow);

      // 初始站姿
      this._applyDefaultPose();
    },

    /** 无骨架数据时的默认站姿 */
    _applyDefaultPose() {
      const p = {
        NOSE: [0, 1.72, 0],
        LEFT_SHOULDER: [-0.28, 1.38, 0], RIGHT_SHOULDER: [0.28, 1.38, 0],
        LEFT_ELBOW: [-0.36, 1.0, 0], RIGHT_ELBOW: [0.36, 1.0, 0],
        LEFT_WRIST: [-0.4, 0.65, 0], RIGHT_WRIST: [0.4, 0.65, 0],
        LEFT_HIP: [-0.16, 0.72, 0], RIGHT_HIP: [0.16, 0.72, 0],
        LEFT_KNEE: [-0.18, 0.36, 0], RIGHT_KNEE: [0.18, 0.36, 0],
        LEFT_ANKLE: [-0.2, 0.02, 0], RIGHT_ANKLE: [0.2, 0.02, 0],
      };
      this._applyPoints(p);
    },

    /** 骨架关键点 → 3D 关节坐标
     *  归一化：以髋中点做锚、肩宽做尺度，屏蔽身高与远近差异。
     *  x 轴翻转：MediaPipe 镜像后，人体右侧在画面右侧，3D 相机视角保持一致。
     */
    updateFromPose(landmarks) {
      if (!this._enabled || !landmarks || landmarks.length < 29) return;
      const lm = landmarks;
      const ok = (i) => lm[i] && lm[i].visibility != null ? lm[i].visibility > 0.4 : !!lm[i];
      const keyOk = [L.LEFT_SHOULDER, L.RIGHT_SHOULDER, L.LEFT_HIP, L.RIGHT_HIP].every(ok);
      if (!keyOk) {
        this._applyDefaultPose();
        return;
      }
      this._lastLandmarks = lm;

      // 锚点：髋中点
      const hipMid = {
        x: (lm[L.LEFT_HIP].x + lm[L.RIGHT_HIP].x) / 2,
        y: (lm[L.LEFT_HIP].y + lm[L.RIGHT_HIP].y) / 2,
      };
      // 尺度：肩宽（像素比例）→ 3D 单位 0.62
      const shoulderDx = lm[L.RIGHT_SHOULDER].x - lm[L.LEFT_SHOULDER].x;
      const shoulderDy = lm[L.RIGHT_SHOULDER].y - lm[L.LEFT_SHOULDER].y;
      const shoulderW = Math.max(0.01, Math.sqrt(shoulderDx * shoulderDx + shoulderDy * shoulderDy));
      const scale = 0.62 / shoulderW;
      // 屏幕 y 向下 → 3D y 向上
      const to3D = (idx) => {
        const q = lm[idx];
        if (!q || !ok(idx)) return null;
        // 深度：MediaPipe z 为相对值，缩小后做轻微前后倾
        let z = -(q.z || 0) * scale * 0.35;
        return [
          (q.x - hipMid.x) * scale,
          (hipMid.y - q.y) * scale + 0.72,
          z,
        ];
      };

      const p = {};
      Object.keys(L).forEach(k => { p[k] = to3D(L[k]); });

      // 关键关节缺失时用对称点或默认值补齐
      const fallback = (k, d) => { if (!p[k]) p[k] = p[d] ? p[d].slice() : [0, 1, 0]; };
      fallback('NOSE', 'LEFT_SHOULDER');
      fallback('LEFT_ELBOW', 'LEFT_SHOULDER');
      fallback('RIGHT_ELBOW', 'RIGHT_SHOULDER');
      fallback('LEFT_WRIST', 'LEFT_ELBOW');
      fallback('RIGHT_WRIST', 'RIGHT_ELBOW');
      fallback('LEFT_KNEE', 'LEFT_HIP');
      fallback('RIGHT_KNEE', 'RIGHT_HIP');
      fallback('LEFT_ANKLE', 'LEFT_KNEE');
      fallback('RIGHT_ANKLE', 'RIGHT_KNEE');
      if (!p.NOSE || p.NOSE[1] < p.LEFT_SHOULDER[1]) {
        p.NOSE = [p.LEFT_SHOULDER[0] * 0.5 + p.RIGHT_SHOULDER[0] * 0.5,
                  p.LEFT_SHOULDER[1] + 0.34, 0];
      }

      this._applyPoints(p);
    },

    /** 把关节坐标写入 Three.js 对象 */
    _applyPoints(p) {
      const J = this._joints;
      Object.keys(L).forEach(k => {
        const v = p[k];
        if (!v || !J[k]) return;
        J[k].position.set(v[0], v[1], v[2]);
      });

      // 骨骼：定位到起点，朝向终点，长度按比例缩放
      this._boneMeshes.forEach(mesh => {
        const [a, b] = mesh.userData.pair;
        const pa = p[a], pb = p[b];
        if (!pa || !pb) { mesh.visible = false; return; }
        mesh.visible = true;
        const dx = pb[0] - pa[0], dy = pb[1] - pa[1], dz = pb[2] - pa[2];
        const len = Math.max(0.01, Math.sqrt(dx * dx + dy * dy + dz * dz));
        mesh.position.set(pa[0], pa[1], pa[2]);
        mesh.scale.set(1, len, 1);
        mesh.quaternion.setFromUnitVectors(
          new THREE.Vector3(0, 1, 0),
          new THREE.Vector3(dx / len, dy / len, dz / len)
        );
      });

      // 头 / 躯干
      if (p.NOSE) this._head.position.set(p.NOSE[0], p.NOSE[1], p.NOSE[2]);
      const sl = p.LEFT_SHOULDER, sr = p.RIGHT_SHOULDER;
      const hl = p.LEFT_HIP, hr = p.RIGHT_HIP;
      if (sl && sr && hl && hr) {
        const cx = (sl[0] + sr[0] + hl[0] + hr[0]) / 4;
        const cy = (sl[1] + sr[1] + hl[1] + hr[1]) / 4;
        const cz = (sl[2] + sr[2] + hl[2] + hr[2]) / 4;
        const w = Math.abs(sr[0] - sl[0]) + 0.16;
        const hgt = Math.abs((sl[1] + sr[1]) / 2 - (hl[1] + hr[1]) / 2) + 0.18;
        this._body.position.set(cx, cy, cz);
        this._body.scale.set(w / 0.62, hgt / 0.78, 1);
      }
    },

    /** 命中反馈：光环脉冲 */
    flashHit() {
      this._pulse = 1;
    },

    /** 每帧渲染（由 game 的 tick 调用） */
    render(dt) {
      if (!this._enabled || !this._renderer) return;
      if (this._pulse > 0) {
        this._pulse = Math.max(0, this._pulse - (dt || 0.016) * 1.8);
      }
      if (this._glow) {
        this._glow.material.opacity = this._pulse * 0.8;
        const s = 1 + (1 - this._pulse) * 0.4;
        this._glow.scale.set(s, s, s);
      }
      this._renderer.render(this._scene, this._camera);
    },

    /** 显示/隐藏（只在游戏页显示） */
    setVisible(v) {
      this._visible = !!v;
      if (this._canvas) this._canvas.style.display = this._visible ? 'block' : 'none';
    },

    /** 尺寸同步 */
    resize(w, h) {
      if (!this._enabled || !w || !h) return;
      this._w = w; this._h = h;
      this._renderer.setPixelRatio(Math.min(global.devicePixelRatio || 1, 2));
      this._renderer.setSize(w, h, false);
      this._camera.aspect = w / h;
      // 窄屏时拉远相机，保证角色完整入镜
      const aspect = w / h;
      this._camera.position.z = aspect < 0.8 ? 7.6 : 6.2;
      this._camera.updateProjectionMatrix();
    },

    /** 重置到默认站姿 */
    reset() {
      this._lastLandmarks = null;
      this._pulse = 0;
      if (this._joints) this._applyDefaultPose();
    },

    isEnabled() { return this._enabled; },
  };

  MF.Avatar3D = Avatar3D;

})(typeof window !== 'undefined' ? window : globalThis);
