/**
 * three-avatar.js —— WebGL 3D 角色层（骨架实时驱动）
 * ============================================================
 * 角色形象：原创「神州警官兔」——深藏青大檐警帽 + 原创六边形麦穗警徽 +
 *   藏青制服（翻领/肩章/金扣/腰带）+ 暖沙棕毛 + 长耳门牙 + 胡萝卜胸针。
 *   只取「兔子警官」通用概念，刻意规避《疯狂动物城》朱迪警官的标志性元素
 *   （灰紫配色 / 星形警徽 / 录音笔 / 耳斑），做独立原创角色。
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
  // 🔧 方案A（2026-12-05）：移除肩横杆/髋横杆/两根躯干骨这 4 根「内部骨」。
  // 躯干由 _body 椭球渲染，头由独立 head Group 渲染，这 4 根本就是多余的连线。
  // 近距离时骨架被放大，它们裸露成横杆/竖杆，把兔子框成「木架」（真机确认）。
  // 只保留 8 根四肢骨。NOSE→SHOULDER 两根颈骨此前已移除（头顶倒三角根因）。
  const BONES = [
    ['LEFT_SHOULDER', 'LEFT_ELBOW'],       // 左上臂
    ['LEFT_ELBOW', 'LEFT_WRIST'],          // 左前臂
    ['RIGHT_SHOULDER', 'RIGHT_ELBOW'],     // 右上臂
    ['RIGHT_ELBOW', 'RIGHT_WRIST'],        // 右前臂
    ['LEFT_HIP', 'LEFT_KNEE'],             // 左大腿
    ['LEFT_KNEE', 'LEFT_ANKLE'],           // 左小腿
    ['RIGHT_HIP', 'RIGHT_KNEE'],           // 右大腿
    ['RIGHT_KNEE', 'RIGHT_ANKLE'],         // 右小腿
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
    _lostFrames: 0,        // 连续骨架丢失帧数（避免偶发低可见度抖动触发回退）
    _enabled: false,
    _w: 0,
    _h: 0,
    _visible: false,
    _pulse: 0,
    _mergedOnce: false,
    _gender: 'male',   // 角色性别：'male' | 'female'，进入游戏前由入口设置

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
        // 初值；竖屏黄金构图由 resize() 覆盖（z=5.92 / lookAt y=1.32）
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

    /** 用基础几何体拼装原创「神州警官兔」角色
     *  原创设计：藏青大檐警帽 + 六边形麦穗警徽 + 藏青制服 + 暖沙棕毛 + 长耳门牙 + 胡萝卜胸针。
     *  刻意规避动画 IP（朱迪警官）的灰紫制服/星形警徽/录音笔/耳斑等标志元素。
     *  关节与骨骼数量、骨架驱动逻辑保持不变。
     */
    /** 精细 3D 角色：蓝白分块运动风（替换原「神州警官兔」）
     *  设计：卡通精致五官 + 宝蓝层次护甲 + 蓝白分块肌肉，MeshStandard 材质带高光质感。
     *  ⚠️ 骨架驱动接口保持不变：joints / boneMeshes / sleeves / limbCovers / head / body / glow / groundRing。
     */
    _buildAvatar() {
      const root = this._root = new THREE.Group();
      this._scene.add(root);

      // ===== 材质（PBR 质感：护甲带高光反射，皮肤柔和）=====
      const std = (color, rough, metal) => new THREE.MeshStandardMaterial({
        color, roughness: rough == null ? 0.55 : rough,
        metalness: metal == null ? 0.0 : metal,
      });
      const bodyBase  = std(0xe3e9f2, 0.62, 0.05); // 浅灰白：躯干基底
      const skinFace  = std(0xf6d9bd, 0.85, 0.0);  // 卡通暖肤
      const blueDeep  = std(0x1b3a86, 0.32, 0.35); // 宝蓝护甲：金属高光
      const blueMid   = std(0x2f5fc4, 0.38, 0.25);
      const blueLight = std(0x86b0f5, 0.40, 0.15); // 浅蓝：胸甲/小腿
      const white     = std(0xffffff, 0.35, 0.1);  // 白色分块线/眼白
      const dark      = std(0x22201e, 0.7, 0.0);   // 五官深色
      const hairMat   = std(0x16306e, 0.45, 0.12); // 头发深蓝
      const shineMat  = new THREE.MeshBasicMaterial({ color: 0xffffff });
      const blushMat  = std(0xef9a9a, 0.9, 0.0);
      const lipMat    = std(0xc96b6b, 0.7, 0.0);
      const outline   = new THREE.MeshBasicMaterial({ color: 0x0e1a33, side: THREE.BackSide });

      // 兼容别名（旧引用名不遗漏）
      const fur = bodyBase, furLight = bodyBase, earIn = bodyBase;
      const uniform = bodyBase, uniform2 = blueDeep, khaki = blueDeep;
      const olive = blueDeep, gold = white, badgeBg = blueDeep;
      const straw = blueDeep, strawBd = white;
      const carrot = blueLight, leaf = blueLight, moss = bodyBase;

      // 工具：给一个 mesh 生成描边壳（背面放大法），返回描边 mesh
      const addOutline = (mesh, scale) => {
        const o = new THREE.Mesh(mesh.geometry, outline);
        o.position.copy(mesh.position);
        o.rotation.copy(mesh.rotation);
        o.scale.copy(mesh.scale).multiplyScalar(scale || 1.06);
        return o;
      };

      // ===== 关节球（15 个）：索引不变 =====
      const joints = this._joints = {};
      Object.keys(L).forEach(k => {
        const isCore = k === 'LEFT_HIP' || k === 'RIGHT_HIP' ||
                       k === 'LEFT_SHOULDER' || k === 'RIGHT_SHOULDER' || k === 'NOSE';
        const isFoot = k.indexOf('KNEE') >= 0 || k.indexOf('ANKLE') >= 0;
        const geo = new THREE.SphereGeometry(isCore ? 0.095 : 0.082, 12, 10);
        const mat = isFoot ? khaki : fur;
        const m = new THREE.Mesh(geo, mat);
        m.userData.isCore = isCore;
        joints[k] = m;
        root.add(m);
      });

      // ===== 骨骼圆柱：大腿宝蓝 / 小腿浅蓝 / 手臂灰白 =====
      this._boneMeshes = BONES.map(pair => {
        const isArm = pair[0].indexOf('SHOULDER') >= 0 && pair[1].indexOf('ELBOW') >= 0 ||
                      pair[0].indexOf('ELBOW') >= 0 && pair[1].indexOf('WRIST') >= 0;
        const isLeg = pair[0].indexOf('HIP') >= 0 || pair[0].indexOf('KNEE') >= 0 ||
                      pair[1].indexOf('KNEE') >= 0 || pair[1].indexOf('ANKLE') >= 0;
        const isThigh = pair[0].indexOf('HIP') >= 0;
        const isShin = pair[0].indexOf('KNEE') >= 0;
        const color = isThigh ? 0x1b3a86 : isShin ? 0x86b0f5 : 0xe3e9f2;
        const geo = isLeg
          ? new THREE.CylinderGeometry(0.075, 0.12, 1, 12)
          : new THREE.CylinderGeometry(0.088, 0.088, 1, 12);
        geo.translate(0, 0.5, 0);
        const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.12 }));
        m.userData.pair = pair;
        root.add(m);
        return m;
      });

      // 袖肩球
      this._sleeves = [-1, 1].map(() => {
        const m = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 10), uniform);
        m.visible = false;
        root.add(m);
        return m;
      });

      // 四肢覆盖件：手臂灰白 / 大腿宝蓝 / 小腿浅蓝（分段更高，圆润）
      this._limbCovers = BONES.map(pair => {
        const isUpperArm = pair[0].indexOf('SHOULDER') >= 0 && pair[1].indexOf('ELBOW') >= 0;
        const isForearm = pair[0].indexOf('ELBOW') >= 0 && pair[1].indexOf('WRIST') >= 0;
        const isThigh = pair[0].indexOf('HIP') >= 0;
        const isShin = pair[0].indexOf('KNEE') >= 0;
        const isLeg = isThigh || isShin;
        if (!isUpperArm && !isForearm && !isLeg) return null;
        const mat = isUpperArm || isForearm ? bodyBase : isThigh ? blueDeep : blueLight;
        const radius = isUpperArm || isForearm ? 0.105 : isThigh ? 0.135 : 0.10;
        const geo = new THREE.CapsuleGeometry(radius, 1, 6, 12);
        const m = new THREE.Mesh(geo, mat);
        m.userData.pair = pair;
        if (isForearm) m.userData.frac = 0.45;
        m.visible = false;
        root.add(m);
        return m;
      });

      // ===== 头部：精致卡通脸 + 层次发型 =====
      const head = new THREE.Group();
      this._head = head;
      head.scale.set(0.653, 0.653, 0.653);
      const female = this._gender === 'female';

      // 脸型：球体压出下巴（女更尖）
      const faceGeo = new THREE.SphereGeometry(0.29, 24, 20);
      const fp = faceGeo.attributes.position;
      for (let i = 0; i < fp.count; i++) {
        const y = fp.getY(i);
        if (y < 0) { // 下半部收窄成下巴
          const k = 1 + (y / 0.29) * (female ? 0.20 : 0.14);
          fp.setX(i, fp.getX(i) * k);
          fp.setZ(i, fp.getZ(i) * k);
        }
      }
      faceGeo.computeVertexNormals();
      const face = new THREE.Mesh(faceGeo, skinFace);
      face.scale.set(1.02, female ? 1.0 : 0.98, 0.92);
      head.add(face);

      // 耳
      [-1, 1].forEach(s => {
        const ear = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 10), skinFace);
        ear.scale.set(0.55, 1, 0.7);
        ear.position.set(0.28 * s, -0.02, 0);
        head.add(ear);
      });

      // 头发：顶层盖 + 分缕
      if (female) {
        const cap = new THREE.Mesh(new THREE.SphereGeometry(0.305, 24, 18, 0, Math.PI * 2, 0, Math.PI * 0.60), hairMat);
        cap.position.y = 0.02; head.add(cap);
        [-1, 1].forEach(s => {
          const side = new THREE.Mesh(new THREE.CapsuleGeometry(0.09, 0.38, 6, 12), hairMat);
          side.position.set(0.27 * s, -0.10, -0.02);
          side.rotation.z = -0.07 * s; head.add(side);
          // 发梢束
          const tip = new THREE.Mesh(new THREE.SphereGeometry(0.085, 12, 10), hairMat);
          tip.position.set(0.28 * s, -0.30, -0.02); head.add(tip);
        });
        const back = new THREE.Mesh(new THREE.SphereGeometry(0.265, 18, 14), hairMat);
        back.scale.set(1, 1.15, 0.7); back.position.set(0, -0.05, -0.15); head.add(back);
        // 刘海分缕
        for (let i = -1; i <= 1; i++) {
          const bang = new THREE.Mesh(new THREE.CapsuleGeometry(0.045, 0.13, 4, 10), hairMat);
          bang.position.set(i * 0.10, 0.17, 0.235);
          bang.rotation.z = 0.18 * i; head.add(bang);
        }
      } else {
        const cap = new THREE.Mesh(new THREE.SphereGeometry(0.305, 24, 18, 0, Math.PI * 2, 0, Math.PI * 0.50), hairMat);
        cap.position.y = 0.04; head.add(cap);
        // 短发分缕（额前）
        for (let i = -2; i <= 2; i++) {
          const tuft = new THREE.Mesh(new THREE.CapsuleGeometry(0.05, 0.11, 4, 10), hairMat);
          tuft.position.set(i * 0.085, 0.15 - Math.abs(i) * 0.012, 0.225);
          tuft.rotation.z = 0.28 * i; head.add(tuft);
        }
      }

      // 眼睛：眼眶 + 眼白 + 虹膜 + 瞳孔 + 高光 + 眼线 + 眉
      const eyeWhite = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.25 });
      const irisMat = new THREE.MeshStandardMaterial({ color: female ? 0x6b4a2f : 0x3a4a6b, roughness: 0.35 });
      const pupilMat = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.2 });
      const lineMat = new THREE.MeshStandardMaterial({ color: 0x2e2a26, roughness: 0.6 });
      [-1, 1].forEach(s => {
        const ex = 0.115 * s, ey = 0.025;
        // 眼眶（深色底盘）
        const socket = new THREE.Mesh(new THREE.SphereGeometry(0.082, 16, 12), skinFace);
        socket.scale.set(1, 1.15, 0.4);
        socket.position.set(ex, ey, 0.255); head.add(socket);
        // 眼白
        const eyeball = new THREE.Mesh(new THREE.SphereGeometry(0.072, 16, 12), eyeWhite);
        eyeball.scale.set(1, 1.18, 0.55);
        eyeball.position.set(ex, ey, 0.272); head.add(eyeball);
        // 虹膜 + 瞳孔 + 高光
        const iris = new THREE.Mesh(new THREE.SphereGeometry(0.044, 14, 10), irisMat);
        iris.scale.set(1, 1, 0.5); iris.position.set(ex, ey, 0.306); head.add(iris);
        const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.024, 12, 8), pupilMat);
        pupil.scale.set(1, 1, 0.5); pupil.position.set(ex, ey, 0.318); head.add(pupil);
        const shine = new THREE.Mesh(new THREE.SphereGeometry(0.016, 10, 8), shineMat);
        shine.position.set(ex - 0.016, ey + 0.022, 0.33); head.add(shine);
        const shine2 = new THREE.Mesh(new THREE.SphereGeometry(0.007, 8, 6), shineMat);
        shine2.position.set(ex + 0.014, ey - 0.012, 0.33); head.add(shine2);
        // 上眼线
        const lid = new THREE.Mesh(new THREE.TorusGeometry(0.072, 0.010, 6, 16, Math.PI), lineMat);
        lid.scale.set(1, 1.15, 1); lid.position.set(ex, ey + 0.005, 0.30); head.add(lid);
        // 眉
        const brow = new THREE.Mesh(new THREE.CapsuleGeometry(0.016, 0.10, 4, 8), hairMat);
        brow.rotation.z = Math.PI / 2 - 0.12 * s;
        brow.position.set(ex, 0.13, 0.275); head.add(brow);
        // 腮红（女）
        if (female) {
          const blush = new THREE.Mesh(new THREE.SphereGeometry(0.042, 12, 10),
            new THREE.MeshStandardMaterial({ color: 0xef9a9a, roughness: 0.9, transparent: true, opacity: 0.7 }));
          blush.scale.set(1, 0.55, 0.3); blush.position.set(0.185 * s, -0.075, 0.235); head.add(blush);
        }
      });

      // 鼻（立体锥）
      const nose = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.07, 12), skinFace);
      nose.rotation.x = Math.PI / 2.6; nose.position.set(0, -0.055, 0.305); head.add(nose);
      // 嘴：上唇弧 + 微笑
      const mouth = new THREE.Mesh(new THREE.TorusGeometry(0.05, 0.011, 8, 18, Math.PI), lineMat);
      mouth.rotation.z = Math.PI; mouth.position.set(0, -0.13, 0.278); head.add(mouth);
      const lip = new THREE.Mesh(new THREE.SphereGeometry(0.018, 10, 8),
        new THREE.MeshStandardMaterial({ color: 0xd98a8a, roughness: 0.6 }));
      lip.scale.set(1.4, 0.5, 0.4); lip.position.set(0, -0.142, 0.282); head.add(lip);

      this._ears = [];
      root.add(head);

      // ===== 躯干：连贯肌肉体积 + 分层护甲 =====
      const body = new THREE.Group();
      this._body = body;
      // 基底（基准半宽 0.432 = 0.36×1.2，驱动层依赖，勿改）
      const shirt = new THREE.Mesh(new THREE.SphereGeometry(0.36, 24, 20), bodyBase);
      shirt.scale.set(1.2, 0.80, 0.60); shirt.position.y = 0.10; body.add(shirt);
      const pants = new THREE.Mesh(new THREE.SphereGeometry(0.34, 24, 20), blueDeep);
      pants.scale.set(1.2, 0.8, 0.60); pants.position.y = -0.26; body.add(pants);

      const armorMat = new THREE.MeshStandardMaterial({ color: 0x2a52be, metalness: 0.35, roughness: 0.35 });
      const armorLightMat = new THREE.MeshStandardMaterial({ color: 0x93b4f5, metalness: 0.25, roughness: 0.4 });
      const edgeMat = new THREE.MeshStandardMaterial({ color: 0xeaf1ff, metalness: 0.5, roughness: 0.25 });

      // 胸肌：两片立体护甲 + 描边高光
      [-1, 1].forEach(s => {
        const pec = new THREE.Mesh(new THREE.SphereGeometry(0.175, 20, 16), armorLightMat);
        pec.scale.set(1.0, 0.74, 0.5);
        pec.position.set(0.17 * s, 0.20, 0.175); pec.rotation.z = -0.06 * s;
        body.add(pec);
        const rim = new THREE.Mesh(new THREE.TorusGeometry(0.135, 0.009, 6, 22, Math.PI * 0.9), edgeMat);
        rim.rotation.z = 0.1 * s; rim.position.set(0.17 * s, 0.255, 0.24); body.add(rim);
        // 锁骨
        const clav = new THREE.Mesh(new THREE.CapsuleGeometry(0.012, 0.16, 4, 8), edgeMat);
        clav.rotation.z = Math.PI / 2 - 0.10 * s; clav.position.set(0.17 * s, 0.32, 0.225); body.add(clav);
      });

      // 腹肌：6 块，立体 + 中线
      for (let row = 0; row < 3; row++) {
        [-1, 1].forEach(s => {
          const ab = new THREE.Mesh(new THREE.SphereGeometry(0.08, 16, 12), edgeMat);
          ab.scale.set(0.95, 0.7, 0.42);
          ab.position.set(0.085 * s, 0.055 - row * 0.082, 0.19 - row * 0.012);
          body.add(ab);
        });
      }
      const midline = new THREE.Mesh(new THREE.CapsuleGeometry(0.008, 0.30, 4, 8), armorMat);
      midline.position.set(0, 0.06, 0.19); body.add(midline);

      // 肩甲：分层（底甲 + 高光边）
      [-1, 1].forEach(s => {
        const sh = new THREE.Mesh(new THREE.SphereGeometry(0.15, 18, 14), armorMat);
        sh.scale.set(1.15, 0.9, 1.0); sh.position.set(0.30 * s, 0.30, 0.02); body.add(sh);
        const trim = new THREE.Mesh(new THREE.TorusGeometry(0.135, 0.012, 8, 22, Math.PI), edgeMat);
        trim.rotation.z = Math.PI / 2; trim.rotation.y = 0.1 * s;
        trim.position.set(0.335 * s, 0.30, 0.02); body.add(trim);
      });

      // 腰带 + 扣
      const waist = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.065, 24), armorMat);
      waist.scale.set(1, 1, 0.62); waist.position.y = -0.02; body.add(waist);
      const waistLine = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.010, 8, 28), edgeMat);
      waistLine.rotation.x = Math.PI / 2; waistLine.scale.set(1, 0.62, 1);
      waistLine.position.y = 0.012; body.add(waistLine);
      const buckle = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.02, 6), edgeMat);
      buckle.rotation.x = Math.PI / 2; buckle.position.set(0, -0.02, 0.225); body.add(buckle);

      root.add(body);

      // 命中光环
      this._glow = new THREE.Mesh(
        new THREE.RingGeometry(0.75, 0.95, 32),
        new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0,
          side: THREE.DoubleSide, depthWrite: false })
      );
      this._glow.position.z = -0.5;
      root.add(this._glow);

      // 脚底光圈
      this._groundRing = new THREE.Group();
      const ringOuter = new THREE.Mesh(
        new THREE.RingGeometry(0.55, 0.62, 40),
        new THREE.MeshBasicMaterial({ color: 0x7ba7f0, transparent: true, opacity: 0.45,
          side: THREE.DoubleSide, depthWrite: false })
      );
      const ringInner = new THREE.Mesh(
        new THREE.RingGeometry(0.22, 0.25, 32),
        new THREE.MeshBasicMaterial({ color: 0x7ba7f0, transparent: true, opacity: 0.3,
          side: THREE.DoubleSide, depthWrite: false })
      );
      ringOuter.rotation.x = -Math.PI / 2; ringInner.rotation.x = -Math.PI / 2;
      this._groundRing.add(ringOuter, ringInner);
      this._groundRing.position.y = -0.72;
      this._scene.add(this._groundRing);

      // 初始站姿
      this._applyDefaultPose();
    },

    /** 坐标映射常量：真实骨架与默认站姿必须共用，杜绝坐标系漂移导致四肢蜘蛛化
     *  🔧 黄金比例（2026-12-07）：x 轴按部位分区缩放，一次调整同时解决
     *    「躯干横宽像蘑菇」与「双腿并拢像筷子」——上肢收窄 14%（肩点内收），
     *    下肢放宽 22%（髋/膝/踝外移，拉开头距）。只作用于显示层，
     *    pose.js 的动作判定读原始归一化 landmarks，完全不受影响。
     */
    _MAP: {
      SCALE: 3.4, ANCHOR_X: 0.5, ANCHOR_Y: 0.88, GROUND_Y: -0.62,
      UPPER_X: 0.72,   // 肩/肘/腕：再收窄 16%（0.86→0.72），消除肩宽超出正常比例
      LOWER_X: 1.22,   // 髋/膝/踝：放宽，拉开双腿间距
    },

    /** 归一化 landmarks → 3D 关节坐标（唯一的映射入口）
     *  🔧 修复：旧版默认站姿硬编码了另一套坐标，与这里的映射不兼容，
     *  骨架丢失时两套坐标混用 → 骨骼错乱成蜘蛛状。现在真实骨架与默认站姿
     *  都走这个函数，坐标系永远一致。
     */
    _lmToPoints(lm, ok) {
      const M = this._MAP;
      // 部位分区 x 系数：上肢收窄 / 下肢放宽，中间部位（鼻）不缩放
      const UPPER = [L.LEFT_SHOULDER, L.RIGHT_SHOULDER, L.LEFT_ELBOW, L.RIGHT_ELBOW,
                     L.LEFT_WRIST, L.RIGHT_WRIST];
      const LOWER = [L.LEFT_HIP, L.RIGHT_HIP, L.LEFT_KNEE, L.RIGHT_KNEE,
                     L.LEFT_ANKLE, L.RIGHT_ANKLE];
      const to3D = (idx) => {
        const q = lm[idx];
        if (!q || (ok && !ok(idx))) return null;
        // z：MediaPipe 相对深度，轻微前后倾
        const z = -(q.z || 0) * M.SCALE * 0.35;
        const fx = UPPER.indexOf(idx) >= 0 ? M.UPPER_X
                 : LOWER.indexOf(idx) >= 0 ? M.LOWER_X : 1;
        return [
          (q.x - M.ANCHOR_X) * M.SCALE * fx,
          (M.ANCHOR_Y - q.y) * M.SCALE + M.GROUND_Y,
          z,
        ];
      };
      const p = {};
      Object.keys(L).forEach(k => { p[k] = to3D(L[k]); });
      return p;
    },

    /** 无骨架数据时的默认站姿 —— 用归一化 landmarks 走同一套映射 */
    _applyDefaultPose() {
      // 典型站立姿态的 MediaPipe 归一化坐标（x 右为正、y 下为正）
      const stand = [];
      const put = (i, x, y) => { stand[i] = { x, y, z: 0, visibility: 1 }; };
      put(L.NOSE, 0.5, 0.30);
      put(L.LEFT_SHOULDER, 0.44, 0.36); put(L.RIGHT_SHOULDER, 0.56, 0.36);
      put(L.LEFT_ELBOW, 0.42, 0.48);   put(L.RIGHT_ELBOW, 0.58, 0.48);
      put(L.LEFT_WRIST, 0.41, 0.60);   put(L.RIGHT_WRIST, 0.59, 0.60);
      put(L.LEFT_HIP, 0.46, 0.55);     put(L.RIGHT_HIP, 0.54, 0.55);
      put(L.LEFT_KNEE, 0.46, 0.70);    put(L.RIGHT_KNEE, 0.54, 0.70);
      put(L.LEFT_ANKLE, 0.46, 0.86);   put(L.RIGHT_ANKLE, 0.54, 0.86);
      this._applyPoints(this._lmToPoints(stand));
      // 静态合批只做一次：烘焙默认站姿下 head/body Group 的 matrixWorld 到顶点。
      // 后续 reset() 重入时，子 mesh 已换成合并产物，不再触发。
      if (!this._mergedOnce) { this._mergeStaticMeshes(); this._mergedOnce = true; }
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
        // 🔧 平滑回退：连续丢失超过阈值帧才切默认站姿，偶发低可见度抖动时保持上一帧姿态
        this._lostFrames = (this._lostFrames || 0) + 1;
        if (this._lostFrames >= 8) this._applyDefaultPose();
        return;
      }
      this._lostFrames = 0;
      this._lastLandmarks = lm;

      // 用统一映射入口（真实骨架与默认站姿共用同一坐标系）
      const p = this._lmToPoints(lm, ok);

      // 关键关节缺失时用对称点或默认值补齐
      //
      // 🔧 下蹲蜘蛛化修复：旧版各自独立 fallback，当下蹲时膝/肘可见度掉到 0.4 以下，
      // p.KNEE 被替成髋点，但 p.ANKLE 仍是真实低位的踝 → 「假膝连真踝」被拉成
      // 横跨画面的超长腿（手臂同理）。改为「链式」：中间关节缺失时，把远端关节
      // 一并拉回同一个近端点，宁可短一截，也不产生蜘蛛状长条。
      const fallback = (k, d) => { if (!p[k]) p[k] = p[d] ? p[d].slice() : [0, 1, 0]; };
      // 链式：中间关节缺失 → 远端也跟到同一近端，骨骼长度为 0，不会拉长
      const chain = (mid, end, root) => {
        if (!p[mid]) { p[mid] = p[root] ? p[root].slice() : [0, 1, 0]; }
        if (!p[end] || !p[mid]) p[end] = p[mid].slice();
      };
      fallback('NOSE', 'LEFT_SHOULDER');
      chain('LEFT_ELBOW', 'LEFT_WRIST', 'LEFT_SHOULDER');
      chain('RIGHT_ELBOW', 'RIGHT_WRIST', 'RIGHT_SHOULDER');
      chain('LEFT_KNEE', 'LEFT_ANKLE', 'LEFT_HIP');
      chain('RIGHT_KNEE', 'RIGHT_ANKLE', 'RIGHT_HIP');
      if (!p.NOSE || p.NOSE[1] < p.LEFT_SHOULDER[1]) {
        p.NOSE = [p.LEFT_SHOULDER[0] * 0.5 + p.RIGHT_SHOULDER[0] * 0.5,
                  p.LEFT_SHOULDER[1] + 0.34, 0];
      }

      this._applyPoints(p);
    },

    /** 把关节坐标写入 Three.js 对象 */
    _applyPoints(p) {
      const J = this._joints;
      // 躯干四基准点 + 躯干高：关节球/骨骼异常钳制的共同标尺
      const hlq = p.LEFT_HIP, hrq = p.RIGHT_HIP, slq = p.LEFT_SHOULDER, srq = p.RIGHT_SHOULDER;
      const torsoH = (hlq && hrq && slq && srq)
        ? Math.abs((slq[1] + srq[1]) / 2 - (hlq[1] + hrq[1]) / 2) : 0;
      // 🔧 方案A：统一骨架尺度标尺。玩家靠近摄像头 → 归一化躯干高变大 → grow 变大，
      // 头/四肢圆柱/关节球按 grow 等比放大，消除「头小身宽像木架」。
      // 只放大不缩小（下限 1）：远距离 grow=1，完全保持用户定档的 0.9 头比例，零回归。
      const grow = torsoH > 0 ? Math.max(1, Math.min(1.5, torsoH / 0.98)) : 1;
      // 关节球坐标范围基准（躯干中点 + 合理半径），异常跳变的关节球直接隐藏
      let jcx = 0, jcy = 0, jr = 3;
      if (torsoH > 0) {
        jcx = (hlq[0] + hrq[0] + slq[0] + srq[0]) / 4;
        jcy = (hlq[1] + hrq[1] + slq[1] + srq[1]) / 4;
        // 🔧 方案A回归修复：范围随 grow 放宽，近距离正常四肢关节不再被误判隐藏
        jr = Math.max(1.6, torsoH * 2.2 * grow);
      }
      Object.keys(L).forEach(k => {
        const v = p[k];
        if (!v || !J[k]) return;
        if (Math.abs(v[0] - jcx) > jr || Math.abs(v[1] - jcy) > jr) {
          J[k].visible = false; return;
        }
        // 🔧 核心关节球（肩/髋）恒隐藏：藏在制服椭球内，避免近距放大后裸露成悬空圆球。
        // 手臂/腿圆柱仍以这些关节为起点，只是不再画出球体，根部自然接进制服。
        if (J[k].userData.isCore) { J[k].visible = false; return; }
        J[k].visible = true;
        J[k].position.set(v[0], v[1], v[2]);
        // 🔧 方案A：关节球随骨架尺度等比放大，近距离不再显得头小关节细
        J[k].scale.setScalar(grow);
      });

      // 骨骼：定位到起点，朝向终点，长度按比例缩放
      // 🔧 蛛化兜底：以躯干高为标尺，单条骨骼超过合理上限即视为异常跳变并隐藏，
      // 宁可缺一段肢体，也不让错误坐标拉出横跨画面的长条。
      // 🔧 方案A回归修复：骨长阈值必须随 grow 一起放大。近距离人体骨骼坐标变大，
      // 旧阈值 torsoH×1.25 会把正常长腿(髋→膝→踝)误判为蜘蛛条隐藏 → 只剩一条腿。
      // 乘上 grow 后，近距离阈值同比例放宽；真正的蜘蛛化异常跳变仍远超阈值被拦。
      let maxBone = 2.2; // 默认上限（3D 单位）
      if (torsoH > 0) {
        maxBone = Math.max(0.9, Math.min(3.0, torsoH * 1.8 * grow));
      }
      this._boneMeshes.forEach(mesh => {
        const [a, b] = mesh.userData.pair;
        const pa = p[a], pb = p[b];
        if (!pa || !pb) { mesh.visible = false; return; }
        const dx = pb[0] - pa[0], dy = pb[1] - pa[1], dz = pb[2] - pa[2];
        const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (len > maxBone || len < 0.01) { mesh.visible = false; return; }
        mesh.visible = true;
        mesh.position.set(pa[0], pa[1], pa[2]);
        // 🔧 方案A：半径随骨架尺度放大（x/z=y 保持圆柱截面等比），近距离不再细如木棍。
        // y 仍是骨长，由 len 独立控制，不受 grow 影响。
        mesh.scale.set(grow, len, grow);
        mesh.quaternion.setFromUnitVectors(
          new THREE.Vector3(0, 1, 0),
          new THREE.Vector3(dx / len, dy / len, dz / len)
        );
      });

      // 🔧 P0 覆盖件（袖筒/腿裤）：与 _boneMeshes 同款定位，但 Capsule 原点在几何中心，
      //   所以 position 用线段中点；scale.y=len 把 length=1 的胶囊拉到骨段长，
      //   两端的球帽正好盖住关节缝隙。截面随 grow，段长由骨架独立控制。
      if (this._limbCovers) {
        this._limbCovers.forEach(mesh => {
          if (!mesh) return;
          const [a, b] = mesh.userData.pair;
          const pa = p[a], pb = p[b];
          if (!pa || !pb) { mesh.visible = false; return; }
          const dx = pb[0] - pa[0], dy = pb[1] - pa[1], dz = pb[2] - pa[2];
          const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (len > maxBone || len < 0.01) { mesh.visible = false; return; }
          mesh.visible = true;
          // 前臂短袖只盖近肘 frac 段：起点仍是 pa（肘），长度 = len×frac，
          // 中心 = pa + 方向×(len×frac/2)。远端露毛手腕。
          const frac = mesh.userData.frac || 1;
          const segLen = len * frac;
          mesh.position.set(
            pa[0] + dx / len * segLen / 2,
            pa[1] + dy / len * segLen / 2,
            pa[2] + dz / len * segLen / 2
          );
          mesh.scale.set(grow, segLen, grow);
          mesh.quaternion.setFromUnitVectors(
            new THREE.Vector3(0, 1, 0),
            new THREE.Vector3(dx / len, dy / len, dz / len)
          );
        });
      }

      // 🔧 袖肩球：盖住手臂根部 ↔ 制服上沿的缝隙（极端肩宽时手臂根悬空）。
      //   球心放在肩点稍靠躯干中心、略低处（埋进制服），半径 ≈ 手臂圆柱 ×1.6。
      //   正常肩宽时肩点本就在制服内，球被制服遮住 → 外观零影响。
      const sl = p.LEFT_SHOULDER, sr = p.RIGHT_SHOULDER;
      if (this._sleeves) {
        [sl, sr].forEach((sh, i) => {
          const ball = this._sleeves[i];
          if (!sh || !hlq || !hrq) { ball.visible = false; return; }
          const hipMidX = (hlq[0] + hrq[0]) / 2;
          // 🔧 袖肩球收小埋进制服：肩点内收 UPPER_X=0.72 后，原 1.7 倍球会从制服
          //   侧面露出成「泡芙袖」。缩到 1.15 倍并再下压 0.28×grow，正常肩宽完全藏住，
          //   极端肩宽仍够填手臂根缝隙。
          const bx = sh[0] + (hipMidX - sh[0]) * 0.12;
          const by = sh[1] - 0.28 * grow;
          ball.visible = true;
          ball.position.set(bx, by, sh[2] || 0);
          ball.scale.setScalar(grow * 1.15);
        });
      }

      // 头 / 躯干
      // 🔧 头放在「颈点」（两肩中点上方）而非鼻尖：鼻尖在 anchors 换算后位置偏高，
      // 头 Group 再叠加耳朵/帽子会冲出画面顶部。颈点定位让头稳稳落在肩上。
      if (sl && sr) {
        const neckX = (sl[0] + sr[0]) / 2;
        // 🔧 黄金头身比：0.653 × grow（头:躯干=1:1.618 定档）。
        // ⚠️ 与 _buildAvatar 里 head.scale.set(0.653) 同口径，两处必须同步。
        this._head.scale.setScalar(0.653 * grow);
        // 🔧 头位：头缩到 0.653×grow（黄金头身比）后，头半径从 0.21×grow 降到
        //   0.27×0.95×0.653≈0.168×grow，头底相对上移 0.044×grow → neckY 系数
        //   从 0.20 下调到 0.156 补偿，头底重新接上制服顶（gap≈0.02）。
        //   ⚠️ 与 head scale 0.653 联动：改头大小必须同步调这里。
        const neckY = Math.max(sl[1], sr[1]) + 0.156 * grow;
        const neckZ = ((sl[2] || 0) + (sr[2] || 0)) / 2;
        this._head.position.set(neckX, neckY, neckZ);
        // 头随颈部倾斜（兔子耳朵跟着晃，动作同步更生动）
        const tilt = Math.atan2(sr[1] - sl[1], sr[0] - sl[0]);
        this._head.rotation.z = tilt * 0.35;
        // 耳朵惯性：侧倾时反向摆一点，跳跃时上扬
        if (this._ears) {
          this._ears.forEach((ear, i) => {
            const side = ear.userData.side || (i === 0 ? -1 : 1);
            // 耳朵收起：向两侧倒下贴头（张角 0.95rad≈54°），跟随倾斜幅度不变
            ear.rotation.z = -0.95 * side - tilt * 0.5;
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
        // 🔧 方案A：上限 1.35→1.5，与四肢/头的 grow 上限同步。近距离四肢已放大到
        // 1.4x，躯干若仍卡在 1.35 就盖不住肩关节，手臂根部裸露成"悬空木棍"。
        // 远距离 s<1 时走下限 0.6，不受影响 → 定档外观零回归。
        const torsoH = Math.abs(shoulderMidY - hipMidY);
        const s = Math.max(0.6, Math.min(1.5, torsoH / 0.98));
        // 🔧 极端肩宽兜底：肩点 X 由 (q.x-0.5)×3.4 决定，与 torsoH 无关。
        //   极近距真人肩宽 0.46 归一化 → 经 UPPER_X=0.86 内收后肩点半宽 0.672，
        //   而均匀缩放 s≈1.39 时躯干半宽 0.36×1.2×1.39≈0.60 → 仍会裸露。
        //   只在肩点超出躯干时单独撑宽 X（Y/Z 保持 s），正常肩宽零影响。
        //   0.432 = 制服上衣基准半宽 0.36×1.2（随椭球收窄同步下调）；1.06 留包裹余量。
        //   ⚠️ 与 shirt.scale.x 同口径，改椭球宽度必须同步改这里。
        const shoulderHalfX = Math.max(Math.abs(sl[0] - cx), Math.abs(sr[0] - cx));
        const needX = shoulderHalfX * 1.06 / 0.432;
        const sx = Math.max(s, Math.min(1.7, needX));
        this._body.position.set(cx, cy, cz);
        this._body.scale.set(sx, s, s);
      }
    },

    /** 设置角色性别（'male' | 'female'）
     *  入口在进入游戏前调用：此时 3D 未 init，仅记录性别，init 时自动采用。
     *  若已 init（运行中运行切换），则安全销毁旧角色后按新性别重建。
     */
    setGender(g) {
      const next = g === 'female' ? 'female' : 'male';
      if (this._gender === next && this._root) return;
      this._gender = next;
      if (!this._enabled || !this._scene) return;   // 未初始化：记录即可
      // 已初始化：移除旧角色根节点与地面光圈，重置合批标记后重建
      if (this._root) { this._scene.remove(this._root); this._root = null; }
      if (this._groundRing) { this._scene.remove(this._groundRing); this._groundRing = null; }
      this._boneMeshes = [];
      this._ears = [];
      this._mergedOnce = false;
      this._lastLandmarks = null;
      this._buildAvatar();
      if (this._w && this._h) this.resize(this._w, this._h);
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
      // 🔧 近距离自适应：真人靠近摄像头时 grow>1（头/四肢/躯干等比放大），
      //   固定相机+z=6.09 会让 near 档耳朵被裁、腿出画（截图确认）。
      //   按 grow 后移相机保持角色完整入镜；lookAt y 同步上移维持腰线≈0.618。
      //   grow = head.scale.x/0.653（与定档同口径），平滑钳制到 1~1.5。
      if (this._camBaseZ && !this._manualCamera) {
        // 取 head grow 与 body 躯干缩放的较大者：near 档肩宽兜底会把 body 撑到 1.65，
        // 超过 head grow 1.388，只看 head 会导致腿仍被裁。
        const headGrow = this._head.scale.x / 0.653;
        const bodyGrow = Math.max(this._body.scale.y, this._body.scale.x / 1.2);
        // near 档躯干被肩宽兜底撑到 1.65（X），比 Y 的 1.388 更大；取 X/Y 较大者
        // 再乘 1.12 余量，保证极端站姿下耳朵/脚底完整入镜。
        const g = Math.max(1, Math.min(2.2, Math.max(headGrow, bodyGrow) * 1.12));
        this._camera.position.z = this._camBaseZ * g;
        this._camera.position.y = this._camLookY * g;
        this._camera.lookAt(0, this._camLookY * g, 0);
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
      this._renderer.setPixelRatio(Math.min(global.devicePixelRatio || 1, 1.5));
      this._renderer.setSize(w, h, false);
      this._camera.aspect = w / h;
      // 🔧 黄金构图（竖屏）：角色总高占屏 0.618、腰线对齐自上而下 0.618 分割线。
      //   实测 .stage 522×856、fov42°、耳朵收起后角色世界高 2.704：
      //     z=5.92 / lookAt y=1.32 → 占屏 0.594 / 腰 0.614 / 脚底 0.996。
      //   ⚠️ 耳朵倒下后角色变矮，严格 0.618 会让脚底到 1.017（裁脚）；
      //      取 0.594 保脚完整入镜——「不裁切」优先于目标占比值。
      //   横屏维持原值 6.2，避免破坏宽屏构图。
      const aspect = w / h;
      const portrait = aspect < 0.8;
      this._portrait = portrait;
      this._camBaseZ = portrait ? 5.92 : 6.2;
      this._camLookY = portrait ? 1.32 : 0.1;
      this._camera.position.z = this._camBaseZ;
      this._camera.position.y = this._camLookY;
      this._camera.lookAt(0, this._camLookY, 0);
      this._camera.updateProjectionMatrix();
    },

    /** 重置到默认站姿 */
    reset() {
      this._lastLandmarks = null;
      this._pulse = 0;
      if (this._joints) this._applyDefaultPose();
    },

    /** 静态件按材质合并，减少 draw call。
     *  合并规则：保留动态 mesh（关节、骨骼、光环、耳朵 Group、尾巴），
     *  对 head/body Group 内的静态子 mesh 按材质分组合并。
     *  只处理 position + normal + index 三种属性，适用于本项目的 MeshLambertMaterial。
     *  调用时机：_applyDefaultPose 内，_applyPoints 之后（matrixWorld 已就绪）。
     */
    _mergeStaticMeshes() {
      this._mergeByMaterial(this._head, 'head');
      this._mergeByMaterial(this._body, 'body');
    },

    /** 按材质分组合并 Group 内的静态 mesh
     *  跳过：嵌套 Group（如耳朵 Group，其 rotation.z 由 _applyPoints 每帧修改）。
     *  保留：单 mesh 材质组（单独存在的 mesh 不动，省一次克隆开销）。
     */
    _mergeByMaterial(parentGroup, name) {
      if (!parentGroup) return;
      parentGroup.updateMatrixWorld(true);

      // 按材质分组（材质对象做 Map key — MeshLambertMaterial 实例唯一时天然有效）
      const groups = new Map();
      parentGroup.children.forEach(m => {
        if (m.type === 'Group') return;      // 跳过嵌套 Group（耳朵）
        if (!m.material) return;
        const matKey = m.material;
        if (!groups.has(matKey)) groups.set(matKey, []);
        groups.get(matKey).push(m);
      });

      const newMeshes = [];
      groups.forEach((meshes, mat) => {
        if (meshes.length <= 1) return;      // 无需合并
        const geos = meshes.map(m => {
          const g = m.geometry.clone();
          // 🔧 用相对父 Group 的局部变换，不要用 matrixWorld：
          //   合并产物会被 parentGroup.add() 挂回同一个父节点，父节点每帧的
          //   scale/position（updateFromPose 驱动）会再作用一次。若这里烘焙世界变换，
          //   就变成 parentGroup.matrixWorld × (matrixWorld × vertex) 二次变换 ——
          //   帽子飞到头顶上方、徽章/纽扣错位、头身分离（静默视觉回归，无 JS 错误）。
          //   parentGroup.updateMatrixWorld(true) 已刷新 m.matrix，直接用即可。
          g.applyMatrix4(m.matrix);
          return g;
        });
        const merged = this._simpleMerge(geos);
        newMeshes.push(new THREE.Mesh(merged, mat));
      });

      if (newMeshes.length === 0) return;

      // 一次性移除原 mesh、加入合并产物（newMeshes 的数量 = 被合并的材质组数）
      const toRemove = [];
      groups.forEach(meshes => { if (meshes.length > 1) toRemove.push(...meshes); });
      toRemove.forEach(m => parentGroup.remove(m));
      newMeshes.forEach(m => parentGroup.add(m));
    },

    /** 极简几何体合并：只处理 position + normal + index。
     *  依赖 Three.js r152+ 的 indexed geometry（r160 内置满足）。
     */
    _simpleMerge(geos) {
      if (geos.length === 0) return new THREE.BufferGeometry();
      if (geos.length === 1) return geos[0];

      const totalVerts = geos.reduce((s, g) => s + g.attributes.position.count, 0);
      const allIndexed = geos.every(g => g.index !== null);

      const posArr = new Float32Array(totalVerts * 3);
      const normArr = new Float32Array(totalVerts * 3);
      let idxArr = null;
      if (allIndexed) {
        const total = geos.reduce((s, g) => s + g.index.count, 0);
        idxArr = new Uint32Array(total);
      }

      let vOff = 0, iOff = 0;
      geos.forEach(g => {
        const pos = g.attributes.position, norm = g.attributes.normal;
        posArr.set(pos.array, vOff * 3);
        normArr.set(norm.array, vOff * 3);
        if (allIndexed) {
          const idx = g.index.array;
          for (let i = 0; i < idx.length; i++) idxArr[iOff + i] = idx[i] + vOff;
          iOff += idx.length;
        }
        vOff += pos.count;
      });

      const result = new THREE.BufferGeometry();
      result.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
      result.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
      if (allIndexed && idxArr) result.setIndex(new THREE.BufferAttribute(idxArr, 1));
      return result;
    },

    isEnabled() { return this._enabled; },
  };

  MF.Avatar3D = Avatar3D;
  // 角色方案开关：true = B 方案精细 3D；false = A 方案 2D 立绘（默认，视觉更优）。
  // 对比切换：控制台执行 `MF.useAvatar3D = true; MF.App._initAvatar3D()`（B）
  //           或 `MF.useAvatar3D = false; MF.App._initAvatar3D()`（A）。
  if (MF.useAvatar3D === undefined) MF.useAvatar3D = false;

})(typeof window !== 'undefined' ? window : globalThis);
