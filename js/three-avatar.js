/**
 * three-avatar.js —— WebGL 3D 角色层（骨架实时驱动）
 * ============================================================
 * 角色形象：原创「田园男性兔子」——稻草宽檐帽 + 卡其背带裤 +
 *   暖沙棕毛 + 长耳门牙 + 胡萝卜胸针。只取田园兔通用意象，
 *   刻意规避任何现有动画 IP 的制服/徽章/道具等标志元素。
 *
 * 设计原则：
 *   - 叠加在现有 Canvas 2D 场景之上，不替换原有画面与游戏逻辑
 *   - 13 个关节由 MediaPipe landmarks 逐帧驱动（不是预设动画切换）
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

    /** 用基础几何体拼装「田园男性兔子」角色
     *  原创设计：稻草帽 + 卡其背带裤 + 暖沙棕毛 + 长耳门牙 + 胡萝卜胸针。
     *  刻意规避动画 IP 的警服/警徽/道具等标志元素，只取田园兔的通用意象。
     *  关节与骨骼数量、骨架驱动逻辑保持不变。
     */
    _buildAvatar() {
      const root = this._root = new THREE.Group();
      this._scene.add(root);

      // 田园大地色系
      const fur      = new THREE.MeshLambertMaterial({ color: 0xd2a679 }); // 暖沙棕毛
      const furLight = new THREE.MeshLambertMaterial({ color: 0xead9c2 }); // 口鼻/肚皮浅毛
      const earIn    = new THREE.MeshLambertMaterial({ color: 0xe8a0a6 }); // 内耳粉
      const khaki    = new THREE.MeshLambertMaterial({ color: 0x8b7355 }); // 卡其背带裤
      const moss     = new THREE.MeshLambertMaterial({ color: 0x5d7c4a }); // 苔绿上衣
      const straw    = new THREE.MeshLambertMaterial({ color: 0xe3c16f }); // 稻草帽
      const strawBd  = new THREE.MeshLambertMaterial({ color: 0x9a6b3f }); // 帽带
      const carrot   = new THREE.MeshLambertMaterial({ color: 0xea580c }); // 胡萝卜胸针
      const leaf     = new THREE.MeshLambertMaterial({ color: 0x4d9f4a }); // 萝卜叶
      const dark     = new THREE.MeshLambertMaterial({ color: 0x2e2a26 }); // 五官深色

      // 关节球（15 个）—— 索引不变，仅换毛色
      const joints = this._joints = {};
      const jointKeys = Object.keys(L);
      jointKeys.forEach(k => {
        const isCore = k === 'LEFT_HIP' || k === 'RIGHT_HIP' ||
                       k === 'LEFT_SHOULDER' || k === 'RIGHT_SHOULDER';
        const isFoot = k.indexOf('KNEE') >= 0 || k.indexOf('ANKLE') >= 0;
        const geo = new THREE.SphereGeometry(isCore ? 0.1 : 0.085, 10, 8);
        const mat = isFoot ? khaki : fur;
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
        const color = isLeg ? 0x8b7355 : isArm ? 0xd2a679 : 0x5d7c4a;
        const geo = new THREE.CylinderGeometry(0.09, 0.09, 1, 8);
        geo.translate(0, 0.5, 0); // 原点移到底部，便于缩放
        const mat = new THREE.MeshLambertMaterial({ color });
        const m = new THREE.Mesh(geo, mat);
        m.userData.pair = pair;
        root.add(m);
        return m;
      });

      // ===== 头部 Group：兔子头 + 长耳 + 五官 + 稻草帽 =====
      // 用 Group 承载，_applyPoints 只移动 group.position，所有部件跟随
      const head = new THREE.Group();
      this._head = head;

      // 头颅（略宽，偏方下颌 → 男性化）
      const skull = new THREE.Mesh(new THREE.SphereGeometry(0.27, 16, 14), fur);
      skull.scale.set(1.05, 0.95, 1.0);
      head.add(skull);

      // 口鼻（前突，浅毛）
      const muzzle = new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 10), furLight);
      muzzle.position.set(0, -0.10, 0.22);
      muzzle.scale.set(1, 0.8, 0.9);
      head.add(muzzle);

      // 粉鼻
      const nose = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), earIn);
      nose.position.set(0, -0.06, 0.35);
      head.add(nose);

      // 门牙（兔子标志）
      const toothGeo = new THREE.BoxGeometry(0.075, 0.065, 0.025);
      [-1, 1].forEach(s => {
        const t = new THREE.Mesh(toothGeo, new THREE.MeshLambertMaterial({ color: 0xfffdf5 }));
        t.position.set(0.043 * s, -0.17, 0.325);
        head.add(t);
      });

      // 眼睛 + 粗眉（男性化）
      [-1, 1].forEach(s => {
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.038, 10, 8), dark);
        eye.position.set(0.11 * s, 0.03, 0.245);
        head.add(eye);
        const brow = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.028, 0.025), dark);
        brow.position.set(0.11 * s, 0.105, 0.25);
        brow.rotation.z = -0.16 * s; // 眉毛略压低，坚毅感
        head.add(brow);
      });

      // 长耳朵（左右各一，内耳粉色；骨架驱动时随头部整体移动）
      this._ears = [];
      [-1, 1].forEach(s => {
        const ear = new THREE.Group();
        const outer = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 10), fur);
        outer.scale.set(0.8, 4.2, 0.6);
        ear.add(outer);
        const inner = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 8), earIn);
        inner.scale.set(0.7, 3.8, 0.45);
        inner.position.set(0, 0.01, 0.045);
        ear.add(inner);
        ear.position.set(0.22 * s, 0.48, 0.12);
        ear.rotation.z = -0.24 * s;
        ear.userData.side = s;
        head.add(ear);
        this._ears.push(ear);
      });

      // 稻草宽檐帽（压在耳根，田园标志）
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.028, 18), straw);
      brim.position.y = 0.16;
      head.add(brim);
      const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.2, 0.17, 14), straw);
      crown.position.y = 0.25;
      head.add(crown);
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.202, 0.202, 0.04, 14), strawBd);
      band.position.y = 0.19;
      head.add(band);

      root.add(head);

      // ===== 躯干 Group：苔绿上衣 + 卡其背带裤 =====
      const body = new THREE.Group();
      this._body = body;

      // 🔧 躯干改圆润椭球（原硬边 Box 在骨架尺度下像木桶背心）
      const shirt = new THREE.Mesh(new THREE.SphereGeometry(0.36, 14, 12), moss);
      shirt.scale.set(1, 0.85, 0.62);
      shirt.position.y = 0.14;
      body.add(shirt);

      const pants = new THREE.Mesh(new THREE.SphereGeometry(0.34, 14, 12), khaki);
      pants.scale.set(1, 0.72, 0.62);
      pants.position.y = -0.2;
      body.add(pants);

      // 背带（两条）
      [-1, 1].forEach(s => {
        const strap = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.42, 0.025), khaki);
        strap.position.set(0.17 * s, 0.06, 0.172);
        body.add(strap);
        const btn = new THREE.Mesh(new THREE.SphereGeometry(0.025, 8, 6), straw);
        btn.position.set(0.17 * s, -0.14, 0.175);
        body.add(btn);
      });

      // 胡萝卜胸针（田园劳作符号，非动画 IP 道具）
      const carrotMesh = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.14, 7), carrot);
      carrotMesh.position.set(-0.19, 0.2, 0.175);
      carrotMesh.rotation.x = 0.22;
      body.add(carrotMesh);
      const leafMesh = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.07, 5), leaf);
      leafMesh.position.set(-0.19, 0.29, 0.175);
      body.add(leafMesh);

      // 浅色肚皮
      const belly = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), furLight);
      belly.scale.set(0.9, 1.2, 0.4);
      belly.position.set(0, -0.1, 0.17);
      body.add(belly);

      root.add(body);

      // 绒球尾巴（固定在髋部后方）
      this._tail = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), furLight);
      this._tail.position.set(0, 0.74, -0.3);
      root.add(this._tail);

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

      // 🔧 比例修复：MediaPipe 坐标是相对整幅画面的归一化值（人越远数值跨度越小）。
      // 旧版用「0.62/肩宽」做尺度，人离摄像头远时肩宽仅 0.12 → scale 飙到 5.18，
      // 角色暴涨、头顶冲出画面、身体被二次拉伸成木桶、骨骼拉成木棍。
      // 改用固定尺度：把归一化坐标直接线性映射到 3D，角色在画面里的占比与真人一致，
      // 远近变化自然反映为角色大小变化，不再被肩宽绑架。
      const SCALE = 3.4;          // 固定映射尺度：人体高约0.66 → 3D高约2.24（视野4.76，占比合理）
      const ANCHOR_X = 0.5;       // 画面水平中心
      const ANCHOR_Y = 0.52;      // 画面垂直锚点（略偏下，给头顶耳朵/帽子留空间）
      const GROUND_Y = -0.62;     // 脚底在 3D 中的落点（对齐画面跑道，避免角色悬空；略下移给长耳留空间）
      const anchorVisibleY = 0.88; // 锚点对应的人体归一化 y（约髋部位置）
      const to3D = (idx) => {
        const q = lm[idx];
        if (!q || !ok(idx)) return null;
        // z：MediaPipe 相对深度，轻微前后倾
        let z = -(q.z || 0) * SCALE * 0.35;
        return [
          (q.x - ANCHOR_X) * SCALE,
          (anchorVisibleY - q.y) * SCALE + GROUND_Y,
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
      const sl = p.LEFT_SHOULDER, sr = p.RIGHT_SHOULDER;
      // 🔧 头放在「颈点」（两肩中点上方）而非鼻尖：鼻尖在 anchors 换算后位置偏高，
      // 头 Group 再叠加耳朵/帽子会冲出画面顶部。颈点定位让头稳稳落在肩上。
      if (sl && sr) {
        const neckX = (sl[0] + sr[0]) / 2;
        const neckY = Math.max(sl[1], sr[1]) + 0.06;
        const neckZ = ((sl[2] || 0) + (sr[2] || 0)) / 2;
        this._head.position.set(neckX, neckY, neckZ);
        // 头随颈部倾斜（兔子耳朵跟着晃，动作同步更生动）
        const tilt = Math.atan2(sr[1] - sl[1], sr[0] - sl[0]);
        this._head.rotation.z = tilt * 0.35;
        // 耳朵惯性：侧倾时反向摆一点，跳跃时上扬
        if (this._ears) {
          this._ears.forEach((ear, i) => {
            const side = ear.userData.side || (i === 0 ? -1 : 1);
            ear.rotation.z = -0.20 * side - tilt * 0.5;
          });
        }
      }
      const hl = p.LEFT_HIP, hr = p.RIGHT_HIP;
      if (sl && sr && hl && hr) {
        const shoulderMidY = (sl[1] + sr[1]) / 2;
        const hipMidY = (hl[1] + hr[1]) / 2;
        const cx = (sl[0] + sr[0] + hl[0] + hr[0]) / 4;
        const cy = (shoulderMidY + hipMidY) / 2;
        const cz = (sl[2] + sr[2] + hl[2] + hr[2]) / 4;
        // 🔧 均匀缩放：旧版 x/y 分别按肩宽/躯干高拉伸（1.26/1.88）造成木桶。
        // 身体模型基准高约 0.98，按躯干高度等比缩放并钳制范围，保持正常体态。
        const torsoH = Math.abs(shoulderMidY - hipMidY);
        const s = Math.max(0.6, Math.min(1.35, torsoH / 0.98));
        this._body.position.set(cx, cy, cz);
        this._body.scale.set(s, s, s);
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
