/**
 * avatar-glb.js —— ESM 模块：Soldier 精细 3D 角色（B 方案）
 * -----------------------------------------------------------
 * 加载 Soldier.glb（Mixamo 骨架），套蓝白分块贴图，用 MediaPipe 33 点骨架重定向驱动。
 * 独立于 UMD 版 three.min.js：本模块通过 importmap 使用 ESM THREE，渲染到 three-canvas。
 * 通过 MF.GLBAvatar 暴露；MF.useGLBAvatar 开关控制是否启用（默认 true）。
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/GLTFLoader.js';

const MF = (window.MF = window.MF || {});

// MediaPipe 关键点索引
const L = { NOSE:0, LS:11, RS:12, LE:13, RE:14, LW:15, RW:16, LH:23, RH:24, LK:25, RK:26, LA:27, RA:28 };

// 骨骼 → 驱动它的关键点 [起点, 终点]（多关键点用数组取中点）
const BONE_MAP = {
  mixamorigSpine:   [[L.LH,L.RH], [L.LS,L.RS]],
  mixamorigSpine1:  [[L.LH,L.RH], [L.LS,L.RS]],
  mixamorigSpine2:  [[L.LH,L.RH], [L.LS,L.RS]],
  mixamorigNeck:    [[L.LS,L.RS], L.NOSE],
  mixamorigHead:    [[L.LS,L.RS], L.NOSE],
  mixamorigLeftArm: [L.LS, L.LE],
  mixamorigLeftForeArm: [L.LE, L.LW],
  mixamorigRightArm:[L.RS, L.RE],
  mixamorigRightForeArm:[L.RE, L.RW],
  mixamorigLeftUpLeg:[L.LH, L.LK],
  mixamorigLeftLeg: [L.LK, L.LA],
  mixamorigRightUpLeg:[L.RH, L.RK],
  mixamorigRightLeg:[L.RK, L.RA],
};

// 坐标映射：MediaPipe 归一化 → 模型空间（模型面朝 +Z）
const MAP = { SCALE: 3.0, ANCHOR_Y: 0.95, DEPTH: 0.35, MIRROR_X: false };

const GLBAvatar = {
  _ready: false, _loading: false, _failed: false,
  _renderer: null, _scene: null, _camera: null,
  _model: null, _bones: {}, _rest: {}, _boneOrder: [],
  _canvas: null, _gender: 'male', _visible: false, _raf: null,
  _baseScale: 1, _modelBox: null, _modelCenter: null, _lastT: 0,
  // 立绘头部贴片（方案2：用 2D 立绘头替换 GLB 面罩，身体保持 3D）
  _headSprite: null, _visorMesh: null, _headTexMale: null, _headTexFemale: null,
  _headSpriteLocalPos: null, _headSpriteScale: null,   // bind pose 下测量的缓存（测量与创建分离）
  // 根节点跟随与 bind 姿态对齐（见 updateFromPose）
  _baseModelPos: null, _rootRef: null, _rootSmooth: null, _armOffset: null, _lastHipRaw: null,
  _rootCalm: 0,
  // 骨骼旋转平滑：3D 渲染用 MediaPipe 原始关键点（未 EMA 平滑），逐帧抖动会
  // 直接传导到骨骼旋转 → 单腿抬起时双腿都抖。这里缓存每根骨骼的目标局部四元数，
  // 用 slerp 向新目标插值，滤掉高频抖动（首字母直接赋值，避免从 bind 慢转）。
  _boneSmoothQ: {},
  BONE_SMOOTH: 0.35,      // 骨骼旋转 slerp 系数（越小越稳，0.35≈滤掉大部分逐帧抖动且跟手）
  // 🔧 根治静止乱动（2026-12-15）：3D 用的是 MediaPipe 原始帧（带静止噪声）。
  //    单靠输出四元数 slerp 压不住「真人不动、腿仍微抖」。改为在入口对 landmark
  //    做时间平滑（EMA）+ 对骨骼方向加死区（变化小于阈值时保持上一帧）。
  _lmSmooth: null,
  LM_SMOOTH: 0.35,        // landmark 位置 EMA 系数（越小越稳；0.35 静止抖动几乎滤净）
  _boneDir: {},           // 每根骨骼上一帧的目标方向（用于死区）
  DIR_DEADZONE_DEG: 2.0,  // 方向变化小于此角度(°)时视为静止噪声，保持上一帧方向
  // 根节点跟随参数：原地玩法下角色应基本居中，只跟真人重心做小范围平移。
  // 增益 <1 抑制绝对位置映射；死区吃掉检测抖动；强平滑进一步去抖；限幅防止偶发跳变甩飞。
  ROOT_GAIN: 0.10,        // 髋位移映射到模型的比例（原 1.0 太跟手 → 飘）
  ROOT_DEADZONE: 0.04,    // 模型空间 hip 位移死区（抑制呼吸/检测微抖）
  ROOT_SMOOTH: 0.08,      // EMA 平滑系数（原 0.65 几乎不滤抖）
  ROOT_MAX: 0.12,         // 相对基准位置的最大偏移（米），角色基本居中只允许轻微跟随
  ROOT_REF_DRIFT: 0.02,   // 参考 hip 每帧向当前 hip 缓慢漂移（弹簧回中，长期静止时角色回中央）
  ROOT_JUMP_FREEZE: 0.05, // 归一化 hip 帧间跳变超过此值视为检测跳变/换人，冻结跟随（防瞬移甩飞）
  ROOT_CALM_STREAK: 8,    // 连续 N 帧 hip 稳定才标定跟随基准（避开首帧未收敛/跳变帧）

  isReady() { return this._ready; },
  isFailed() { return this._failed; },

  /** 从 2D 立绘裁出头部生成贴图（方案2：立绘头贴片）
   *  立绘 706×1399，头部（含头发/脸/下巴）大致在 x:23%~77%, y:0~14.5%。
   *  🔧 0.175→0.145（2026-12-16）：原裁图底部带进立绘自己的衣领+肩甲，和 3D 护肩
   *     叠成两层肩甲很违和；收紧到下巴略下，只保留头部。
   */
  _makeHeadTexture(gender) {
    const img = MF.App && MF.App.game && MF.App.game._avatarImgs && MF.App.game._avatarImgs[gender];
    if (!img || !img.naturalWidth) return null;
    try {
      const c = document.createElement('canvas');
      const sx = Math.round(img.naturalWidth * 0.23), sy = 0;
      // 🔧 回退裁剪到 0.145（0.158 取到的是立绘自带围巾，不是脖子，很违和）。
      //    脖子改由 3D 圆柱几何体补充（见 _setupHeadSprite 的 _neckMesh）。
      const sw = Math.round(img.naturalWidth * 0.54), sh = Math.round(img.naturalHeight * 0.145);
      c.width = sw; c.height = sh;
      const g = c.getContext('2d');
      g.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.premultiplyAlpha = false;
      return tex;
    } catch (e) { console.warn('[GLBAvatar] 头部裁切失败:', e.message); return null; }
  },

  /** 生成蓝白分块纹理（CanvasTexture） */
  _makeTexture(variant) {
    const c = document.createElement('canvas');
    c.width = 512; c.height = 512;
    const g = c.getContext('2d');
    const female = variant === 'female';
    const DEEP = female ? '#2f5fc4' : '#1b3a86';
    const LIGHT = female ? '#a8c8ff' : '#86b0f5';
    const BASE = '#dfe6f2';
    g.fillStyle = BASE; g.fillRect(0,0,512,512);
    g.fillStyle = DEEP;
    g.fillRect(0,0,512,110); g.fillRect(0,300,512,90);
    g.fillRect(0,0,90,512); g.fillRect(422,0,90,512);
    g.fillStyle = LIGHT;
    g.fillRect(120,140,272,90); g.fillRect(120,250,120,40);
    if (female) { // 粉色点缀区分男女
      g.fillStyle = '#f0a8c0'; g.fillRect(120,140,60,90);
    }
    g.strokeStyle = '#ffffff'; g.lineWidth = 6;
    [110,300,390].forEach(y=>{ g.beginPath(); g.moveTo(0,y); g.lineTo(512,y); g.stroke(); });
    [90,422].forEach(x=>{ g.beginPath(); g.moveTo(x,0); g.lineTo(x,512); g.stroke(); });
    g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 2;
    for(let i=0;i<512;i+=64){ g.beginPath(); g.moveTo(i,0); g.lineTo(i,512); g.stroke(); }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  },

  _refreshGenderLook() {
    const female = this._gender === 'female';
    const tex = female ? this._texFemale : this._texMale;
    this._bodyMats.forEach(m => { m.map = tex; m.color.set(0xffffff); m.needsUpdate = true; });
    if (this._visorMat) { this._visorMat.color.set(female ? 0x2f5fc4 : 0x1b3a86); this._visorMat.needsUpdate = true; }
    this._refreshHeadSpriteTex();   // 方案2：头部贴片随性别切换
    // ⚠️ 必须保留模型归一化缩放：不能直接用 0.94/1.0 覆盖，否则 Soldier 会变成原始尺寸。
    if (this._model) { this._model.scale.setScalar(this._baseScale * (female ? 0.94 : 1.0)); }
  },

  /** 初始化：创建渲染器、加载模型 */
  init(canvas, gender) {
    if (gender) this._gender = gender === 'female' ? 'female' : 'male';
    if (this._ready) { this._attachCanvas(canvas); return Promise.resolve(true); }
    if (this._loading) return this._loadPromise;
    if (!canvas) return Promise.resolve(false);
    this._loading = true;
    this._canvas = canvas;
    this._loadPromise = this._doLoad(canvas);
    return this._loadPromise;
  },

  _attachCanvas(canvas) {
    if (this._canvas === canvas) return;
    // 复用已有 renderer 时切换 canvas 较复杂；通常 canvas 固定为 three-canvas，忽略
  },

  _doLoad(canvas) {
    return new Promise(resolve => {
      try {
        this._renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
        this._renderer.setClearColor(0x000000, 0);
        this._scene = new THREE.Scene();
        this._camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
        this._camera.position.set(0, 1.1, 3.4);
        this._camera.lookAt(0, 1.0, 0);
        this._scene.add(new THREE.AmbientLight(0xffffff, 1.2));
        const key = new THREE.DirectionalLight(0xffffff, 2.0); key.position.set(2,4,5); this._scene.add(key);
        const rim = new THREE.DirectionalLight(0x86b0f5, 1.2); rim.position.set(-3,2,-3); this._scene.add(rim);
      } catch (e) {
        console.warn('[GLBAvatar] WebGL 初始化失败:', e.message);
        this._failed = true; this._loading = false; resolve(false); return;
      }

      new GLTFLoader().load('./assets/models/Soldier.glb', gltf => {
        const model = gltf.scene;
        this._applyTexturesTo(model);
        // 归一化高度到 2.0，脚底对齐 y=0
        const box = new THREE.Box3().setFromObject(model);
        const size = box.getSize(new THREE.Vector3());
        const s = 2.0 / size.y;
        this._baseScale = s;
        model.scale.setScalar(s);
        model.updateMatrixWorld(true);
        const box2 = new THREE.Box3().setFromObject(model);
        const center = box2.getCenter(new THREE.Vector3());
        model.position.x -= center.x;
        model.position.z -= center.z;
        model.position.y -= box2.min.y;
        model.updateMatrixWorld(true);
        // 归一化后的原始位置：根节点跟随以此为基准，reset 也回到这里。
        this._baseModelPos = model.position.clone();
        this._model = model;
        this._scene.add(model);
        // 用 bind pose 的包围盒做取景：竖屏舞台必须按肩宽/臂展算距离，否则 T-pose 双臂会被裁掉。
        this._modelBox = new THREE.Box3().setFromObject(model);
        this._modelCenter = this._modelBox.getCenter(new THREE.Vector3());
        // 建立骨骼表 + 记录 bind pose
        this._bones = {};
        model.traverse(o => { if (o.isBone) this._bones[o.name] = o; });
        this._recordRest();
        this._refreshGenderLook();
        this._armOffset = this._calcBindOffset();
        this._setupHeadSprite();   // 方案2：立绘头部贴片（图未就绪时会在渲染循环重试）
        this._ready = true; this._loading = false;
        this._startLoop();
        resolve(true);
      }, undefined, err => {
        console.warn('[GLBAvatar] 模型加载失败:', err && (err.message || err));
        this._failed = true; this._loading = false; resolve(false);
      });
    });
  },

  _applyTexturesTo(model) {
    const texM = this._makeTexture('male');
    const texF = this._makeTexture('female');
    this._texMale = texM; this._texFemale = texF;
    this._bodyMats = [];
    model.traverse(o => {
      if (!o.isMesh || !o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach(m => {
        const name = (m.name || '').toLowerCase();
        if (name.includes('visor')) {
          this._visorMat = m; m.metalness = 0.6; m.roughness = 0.25;
          this._visorMesh = o;   // 保留引用，方案2 用立绘头部贴片替换时隐藏它
        }
        else { this._bodyMats.push(m); m.metalness = 0.22; m.roughness = 0.5; }
        m.needsUpdate = true;
      });
    });
  },

  /** 方案2：用立绘头部贴片(Sprite)替换 GLB 面罩，身体保持 3D 不动 */
  _setupHeadSprite() {
    // 首次调用时（GLB 加载完成 = bind pose 时刻）先测量缓存：头骨骼局部坐标 + 缩放。
    // 立绘晚到走重试路径时骨骼可能已被重定向旋转，worldToLocal 会算错，必须用缓存。
    if (this._headSpriteLocalPos == null) {
      const head = this._bones['mixamorigHead'];
      if (!head || !this._visorMesh) return;
      this._model.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(this._visorMesh);   // bind pose 的脸位置
      const wc = box.getCenter(new THREE.Vector3());
      this._headSpriteLocalPos = head.worldToLocal(wc.clone());
      // ⚠️ body 是整块蒙皮网格，visor 隐藏后模型自己的白色头盔仍在渲染——贴片必须
      //    放大到完全盖住模型头（模型头 bind pose 高约 0.27 世界单位，取 0.34 留余量），
      //    宽按贴图宽高比（立绘头含两侧头发，横向更宽）。
      // 🔧 头部美化定标（2026-12-16，真机预览选型）：裁图收紧到 0.145(原0.175，去掉立绘
      //    自己的衣领+肩甲，避免与3D护肩叠两层)。
      // 🔧 第2档定标（2026-12-16）：0.276 完全盖住头盔（静态正面）。
      // 🔧 回到 0.145 定标：headWorldH=0.276 完全盖住头盔
      const headWorldH = 0.276;
      const size = box.getSize(new THREE.Vector3());
      const ws = head.getWorldScale(new THREE.Vector3());
      const tex = this._headTexMale || this._headTexFemale;
      const aspect = tex && tex.image.width ? (tex.image.width / tex.image.height) : 1.88;
      this._headSpriteScale = new THREE.Vector3(
        (headWorldH * aspect) / ws.x, headWorldH / ws.y, 1
      );
      // 🔧 世界锚定偏移（2026-12-16 手机真机晃动诊断）：骨骼局部偏移会被头骨骼旋转带歪
      //    （身体倾斜/晃动时贴片甩出头部，dx 偏差达 14cm+），改为渲染循环每帧按固定
      //    世界偏移锚定。
      // 🔧 锚点修正（2026-12-16 二次诊断）：直接复用 bind pose 测量的世界偏移有 z 残留
      //    （T-pose 面朝 -z 时 visor 中心在头骨骼原点 -z 方向 0.146），驱动后模型正面
      //    朝相机，贴片被锚到头的「世界后方」，正面靠置顶渲染掩盖，倾斜/晃动即脱节。
      //    修正为纯上方偏移 headWorldH*0.43≈0.119（头骨骼原点=脖子，头中心在其正上方）。
      this._headSpriteWorldOffset = new THREE.Vector3(0, headWorldH * 0.4, 0);
    }
    if (!this._model || !this._bones['mixamorigHead']) return;
    // 两张头部贴图按需生成（立绘图片由 game.initAvatarImages 预加载）
    if (!this._headTexMale) this._headTexMale = this._makeHeadTexture('male');
    if (!this._headTexFemale) this._headTexFemale = this._makeHeadTexture('female');
    // 立绘可能还没加载完（异步），此时不建 sprite；_refreshGenderLook 会在图到位后重试
    if (!this._headTexMale && !this._headTexFemale) return;
    if (!this._headSprite) {
      // depthTest:false + 高 renderOrder：贴片始终画在 3D 身体之上。
      // 改用 PlaneGeometry 3D 面片替代 Sprite：解决 Billboard 始终朝相机导致的晃动/倾斜时视觉脱节。
      const geom = new THREE.PlaneGeometry(1, 1);
      const mat = new THREE.MeshBasicMaterial({ map: this._headTexMale, transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.name = 'AvatarHeadMesh';
      mesh.renderOrder = 999;
      this._bones['mixamorigHead'].add(mesh);
      mesh.scale.copy(this._headSpriteScale);
      mesh.position.copy(this._headSpriteLocalPos);
      this._headSprite = mesh;   // 复用原字段名保持兼容
      if (this._visorMesh) this._visorMesh.visible = false;   // 隐藏原面罩，避免穿帮

      // 🔧 3D 脖子（2026-12-16 方案A）：立绘下巴到机甲护肩之间补一段肤色圆柱，
      //    解决「头直接长在护肩上」的断层。挂在 head 骨骼下随头部一起动。
      //    上细下粗(0.85→1.0)模拟脖颈到肩根的过渡；顶端贴 head 原点，向下延伸。
      //    世界尺寸换算到骨骼局部要除以 head 骨骼世界缩放（≈0.01）。
      try {
        const neckGeo = new THREE.CylinderGeometry(0.85, 1.0, 1, 14, 1);
        const neckMat = new THREE.MeshBasicMaterial({ color: 0xf2c8a8, side: THREE.DoubleSide });
        const neck = new THREE.Mesh(neckGeo, neckMat);
        neck.name = 'AvatarNeckMesh';
        const nws = this._bones['mixamorigHead'].getWorldScale(new THREE.Vector3());
        const neckR = 0.07, neckH = 0.16;   // 世界半径/高度
        neck.scale.set(neckR / nws.x, neckH / nws.y, neckR / nws.z);
        neck.position.set(0, -neckH / 2 / nws.y, 0);   // 顶端贴 head 原点，向下延伸
        this._bones['mixamorigHead'].add(neck);
        this._neckMesh = neck;
      } catch (e) { console.warn('[GLBAvatar] 3D脖子创建失败:', e.message); }
    }
    this._refreshHeadSpriteTex();
  },

  /** 按当前性别更新头部贴片贴图 */
  _refreshHeadSpriteTex() {
    if (!this._headSprite) return;
    const tex = this._gender === 'female' ? this._headTexFemale : this._headTexMale;
    if (tex && this._headSprite.material.map !== tex) {
      this._headSprite.material.map = tex;
      this._headSprite.material.needsUpdate = true;
    }
    this._headSprite.visible = !!tex;
    if (this._visorMesh) this._visorMesh.visible = !tex;   // 无贴图时回退显示原面罩
  },

  /** 记录 bind pose：每根骨骼的世界四元数 + 指向子骨骼的世界方向 */
  _recordRest() {
    this._rest = {}; this._boneOrder = [];
    const tmpP = new THREE.Vector3(), tmpC = new THREE.Vector3();
    const visit = (bone) => {
      this._boneOrder.push(bone.name);
      const q = bone.getWorldQuaternion(new THREE.Quaternion()).clone();
      bone.getWorldPosition(tmpP);
      const child = bone.children.find(c => c.isBone);
      let dir = new THREE.Vector3(0,1,0), len = 0;
      if (child) {
        child.getWorldPosition(tmpC);
        const v = tmpC.clone().sub(tmpP);
        len = v.length();
        if (len > 1e-8) dir = v.divideScalar(len);
      }
      // quat/dir/len 是世界空间 bind pose；localQuat 用于 reset 恢复局部旋转。
      this._rest[bone.name] = { quat: q, dir, len, localQuat: bone.quaternion.clone() };
      bone.children.forEach(c => { if (c.isBone) visit(c); });
    };
    const root = this._bones['mixamorigHips'];
    if (root) visit(root);
  },

  setGender(g) {
    this._gender = g === 'female' ? 'female' : 'male';
    if (this._ready) {
      this._refreshGenderLook();
      // 缩放变化会改变肩关节世界坐标，重算固定对齐偏移。
      this._rootRef = null; this._rootSmooth = null; this._lastHipRaw = null; this._rootCalm = 0;
      this._boneSmoothQ = {};
      this._lmSmooth = null; this._boneDir = {};
      this._armOffset = this._calcBindOffset();
    }
  },

  setVisible(v) {
    this._visible = !!v;
    if (this._canvas) this._canvas.style.display = this._visible ? 'block' : 'none';
  },

  resize(w, h) {
    if (!this._renderer || !w || !h) return;
    this._renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this._renderer.setSize(w, h, false);
    this._camera.aspect = w / h;

    // 竖屏舞台下 T-pose 的臂展比身高更容易被裁，按「高度 + 宽度」双约束取景。
    if (this._modelBox && this._modelCenter) {
      const size = this._modelBox.getSize(new THREE.Vector3());
      const tan = Math.tan(THREE.MathUtils.degToRad(this._camera.fov) / 2);
      const fitH = size.y / (2 * tan);
      const fitW = size.x / (2 * tan * this._camera.aspect);
      const dist = Math.max(fitH, fitW) * 1.18;
      const c = this._modelCenter;
      this._camera.position.set(c.x, c.y, c.z + dist);
      this._camera.lookAt(c.x, c.y, c.z);
    }
    this._camera.updateProjectionMatrix();
  },

  reset() {
    if (!this._ready) return;
    Object.keys(this._bones).forEach(n => {
      const r = this._rest[n];
      // 恢复的是局部 bind 旋转，不能把世界四元数直接塞给 bone.quaternion。
      if (r && r.localQuat) this._bones[n].quaternion.copy(r.localQuat);
    });
    // 根节点与对齐基准一并复位，下一次 updateFromPose 重新标定。
    this._rootRef = null; this._rootSmooth = null; this._lastHipRaw = null; this._rootCalm = 0;
    this._boneSmoothQ = {};   // 骨骼平滑缓存一并清空，重置后首帧直接落位
    this._lmSmooth = null; this._boneDir = {};  // 输入平滑 + 方向死区状态一并清空
    if (this._baseModelPos) this._model.position.copy(this._baseModelPos);
    this._model.updateMatrixWorld(true);
    this._armOffset = this._calcBindOffset();
  },

  /** MediaPipe 归一化关键点 → 模型空间 3D 点 */
  _toPoints(lm) {
    const P = {};
    for (let i = 0; i < lm.length; i++) {
      const q = lm[i];
      if (!q) continue;
      const x = (MAP.MIRROR_X ? (q.x - 0.5) * -1 : (q.x - 0.5)) * MAP.SCALE;
      const y = (MAP.ANCHOR_Y - q.y) * MAP.SCALE;
      const z = -(q.z || 0) * MAP.SCALE * MAP.DEPTH;
      P[i] = new THREE.Vector3(x, y, z);
    }
    return P;
  },

  _point(P, idx) {
    if (Array.isArray(idx)) {
      let v = null, n = 0;
      idx.forEach(i => { if (P[i]) { v = v ? v.add(P[i]) : P[i].clone(); n++; } });
      return n ? v.divideScalar(n) : null;
    }
    return P[idx] || null;
  },

  /**
   * 用 bind pose + 标准站立 landmark 计算固定对齐偏移。
   * 不用首帧标定：首帧用户姿态任意，会把偏移算歪、把肩顶高。
   * 标准肩点：镜像后 x≈0.43/0.57、y≈0.35 → 映射为 (-0.21,1.80,0)/(0.21,1.80,0)。
   */
  _calcBindOffset() {
    const ls = this._bones['mixamorigLeftArm'];
    const rs = this._bones['mixamorigRightArm'];
    if (!ls || !rs || !this._model) return new THREE.Vector3();
    this._model.updateMatrixWorld(true);
    const lsW = ls.getWorldPosition(new THREE.Vector3());
    const rsW = rs.getWorldPosition(new THREE.Vector3());
    const canonLS = new THREE.Vector3(-0.21, 1.80, 0);
    const canonRS = new THREE.Vector3( 0.21, 1.80, 0);
    return lsW.clone().sub(canonLS).add(rsW.clone().sub(canonRS)).multiplyScalar(0.5);
  },

  /** 骨架重定向：先对齐坐标系与根节点，再逐骨骼把 bind 方向旋到目标方向 */
  updateFromPose(lm) {
    if (!this._ready || !lm || lm.length < 29) return;
    // ⓪ 输入级平滑：3D 用原始帧，静止时 MediaPipe 每帧仍有微抖。
    //    先对 landmark 做 EMA，从源头滤噪；根节点跳变检测仍用原始 lm（见下）。
    if (!this._lmSmooth || this._lmSmooth.length !== lm.length) {
      this._lmSmooth = lm.map(p => p ? { x: p.x, y: p.y, z: p.z, visibility: p.visibility } : null);
    } else {
      for (let i = 0; i < lm.length; i++) {
        const q = lm[i], s = this._lmSmooth[i];
        if (!q) continue;
        if (!s) { this._lmSmooth[i] = { x: q.x, y: q.y, z: q.z, visibility: q.visibility }; continue; }
        s.x += (q.x - s.x) * this.LM_SMOOTH;
        s.y += (q.y - s.y) * this.LM_SMOOTH;
        s.z += (q.z - s.z) * this.LM_SMOOTH;
        s.visibility = q.visibility;
      }
    }
    let P = this._toPoints(this._lmSmooth);

    // ① 固定 bind 对齐偏移：把 landmark 坐标系平移到模型骨架，避免肩/臂整体挂低。
    //    偏移由 bind pose + 标准站立姿态算出，不用首帧标定（首帧姿态任意会算歪）。
    if (this._armOffset) {
      const aligned = {};
      Object.keys(P).forEach(i => { aligned[i] = P[i].clone().add(this._armOffset); });
      P = aligned;
    }

    // ② 根节点跟随：髋中点相对基准的小幅位移驱动 model.position。
    //    原地触碰玩法下角色应基本居中，只跟真人重心做小范围平移；
    //    用「跳变冻结 + 稳定帧标定 + 死区 + 小增益 + 强平滑 + 限幅」消除飘忽。
    const hip = this._point(P, [L.LH, L.RH]);
    let rootFrozen = false;   // 跳变帧：跳过根移动与旋转，保持上一帧姿态
    if (hip) {
      // 归一化 hip 帧间位移识别检测跳变（多人换人/框抖动），真人不可能一帧跨半个画面。
      const rawHip = (lm[23] && lm[24])
        ? new THREE.Vector2((lm[23].x + lm[24].x) / 2, (lm[23].y + lm[24].y) / 2)
        : null;
      const jumped = rawHip && this._lastHipRaw
        && rawHip.distanceTo(this._lastHipRaw) > this.ROOT_JUMP_FREEZE;
      if (rawHip) {
        if (!this._lastHipRaw) this._lastHipRaw = rawHip.clone();
        else this._lastHipRaw.copy(rawHip);
      }
      if (jumped) rootFrozen = true;

      // 稳定帧标定：连续 N 帧 hip 无跳变才锁定基准，避开首帧未收敛/换人瞬移。
      if (!this._rootRef && !jumped) {
        this._rootCalm = (this._rootCalm || 0) + 1;
        if (this._rootCalm >= this.ROOT_CALM_STREAK) {
          this._rootRef = {
            hip: hip.clone(),
            modelPos: (this._baseModelPos || this._model.position).clone(),
          };
          this._rootSmooth = this._rootRef.modelPos.clone();
        }
      } else if (!this._rootRef && jumped) {
        this._rootCalm = 0;
      }

      if (this._rootRef && !jumped) {
        // 髋相对基准的位移（模型空间）；先过死区，再乘增益，最后限幅。
        const d = hip.clone().sub(this._rootRef.hip);
        if (Math.abs(d.x) < this.ROOT_DEADZONE) d.x = 0;
        if (Math.abs(d.y) < this.ROOT_DEADZONE) d.y = 0;
        d.multiplyScalar(MAP.SCALE * this.ROOT_GAIN);
        const max = this.ROOT_MAX;
        d.x = THREE.MathUtils.clamp(d.x, -max, max);
        d.y = THREE.MathUtils.clamp(d.y, -max, max);
        const target = this._rootRef.modelPos.clone().add(d);
        this._rootSmooth.lerp(target, this.ROOT_SMOOTH);
        this._model.position.copy(this._rootSmooth);
      }
      this._model.updateMatrixWorld(true);
      if (rootFrozen) return;   // 跳变帧不更新骨骼旋转
    }

    // ③ 旋转重定向：bind 方向旋到目标方向。
    //    保留方向驱动，不用 IK —— IK 会把上臂转角过大、肩甲被顶高。
    this._boneOrder.forEach(name => {
      const map = BONE_MAP[name];
      const bone = this._bones[name];
      const rest = this._rest[name];
      if (!map || !bone || !rest) return;
      const s = this._point(P, map[0]);
      const e = this._point(P, map[1]);
      if (!s || !e) return;
      const dir = e.clone().sub(s);
      if (dir.lengthSq() < 1e-8) return;
      dir.normalize();
      // 🔧 方向死区：与上一帧方向夹角小于阈值时视为静止噪声，沿用上一帧方向，
      //    彻底消除「真人不动、骨骼仍随 landmark 微抖乱转」。真人大动作不会被锁住。
      const prevDir = this._boneDir[name];
      if (prevDir) {
        const cosA = THREE.MathUtils.clamp(dir.dot(prevDir), -1, 1);
        const angDeg = Math.acos(cosA) * 180 / Math.PI;
        if (angDeg < this.DIR_DEADZONE_DEG) {
          dir.copy(prevDir);
        } else {
          this._boneDir[name] = dir.clone();
        }
      } else {
        this._boneDir[name] = dir.clone();
      }
      // 世界目标四元数 = (bind方向→目标方向) 的旋转  compose bind世界四元数
      const delta = new THREE.Quaternion().setFromUnitVectors(rest.dir, dir);
      const targetQ = delta.multiply(rest.quat);
      // 转局部 = 父当前世界四元数的逆 × 目标世界四元数
      const parentQ = bone.parent
        ? bone.parent.getWorldQuaternion(new THREE.Quaternion())
        : new THREE.Quaternion();
      const localTarget = parentQ.invert().multiply(targetQ);
      // 骨骼旋转 slerp 平滑：首帧直接落位，之后向目标插值滤掉原始关键点抖动。
      const prev = this._boneSmoothQ[name];
      if (prev) {
        bone.quaternion.copy(prev).slerp(localTarget, this.BONE_SMOOTH);
      } else {
        bone.quaternion.copy(localTarget);
      }
      this._boneSmoothQ[name] = bone.quaternion.clone();
      bone.updateMatrixWorld(true);
    });
  },

  /**
   * 把某个 MediaPipe 关节对应的 3D 角色骨骼位置投影到屏幕归一化坐标 (0~1)。
   * 奖励点用它与角色对齐 —— 角色移动时点位跟着走。
   * @returns {{x:number,y:number}|null}
   */
  landmarkScreen(lmIndex) {
    if (!this._ready || !this._camera || !this._model) return null;
    // 关节 → 骨骼。骨骼原点即关节位置。
    const BONE_OF = {
      11: 'mixamorigLeftArm', 12: 'mixamorigRightArm',
      15: 'mixamorigLeftHand', 16: 'mixamorigRightHand',
      13: 'mixamorigLeftForeArm', 14: 'mixamorigRightForeArm',
      23: 'mixamorigLeftUpLeg', 24: 'mixamorigRightUpLeg',
      27: 'mixamorigLeftFoot', 28: 'mixamorigRightFoot',
      25: 'mixamorigLeftLeg', 26: 'mixamorigRightLeg',
    };
    let world;
    if (lmIndex === 0) {
      // 鼻尖：头部骨骼原点 + 向上偏移
      const head = this._bones['mixamorigHead'];
      if (!head) return null;
      world = head.getWorldPosition(new THREE.Vector3());
      world.y += 0.18;
    } else if (lmIndex === 'hipMid') {
      const l = this._bones['mixamorigLeftUpLeg'], r = this._bones['mixamorigRightUpLeg'];
      if (!l || !r) return null;
      world = l.getWorldPosition(new THREE.Vector3()).add(r.getWorldPosition(new THREE.Vector3())).multiplyScalar(0.5);
    } else if (lmIndex === 'shoulderMid') {
      const l = this._bones['mixamorigLeftArm'], r = this._bones['mixamorigRightArm'];
      if (!l || !r) return null;
      world = l.getWorldPosition(new THREE.Vector3()).add(r.getWorldPosition(new THREE.Vector3())).multiplyScalar(0.5);
    } else {
      const b = this._bones[BONE_OF[lmIndex]];
      if (!b) return null;
      world = b.getWorldPosition(new THREE.Vector3());
    }
    this._model.updateMatrixWorld(true);
    const p = world.project(this._camera);   // NDC [-1,1]
    return { x: (p.x + 1) / 2, y: (1 - p.y) / 2 };
  },

  _startLoop() {
    if (this._raf) return;
    let retryTick = 0;
    const tick = (t) => {
      this._raf = requestAnimationFrame(tick);
      if (!this._visible || !this._renderer) return;
      // 立绘异步加载：face mesh 未建成时每 30 帧重试一次，图片到位后自动挂上
      if (!this._headSprite && (++retryTick % 30 === 0)) this._setupHeadSprite();
      this._renderer.render(this._scene, this._camera);
    };
    this._raf = requestAnimationFrame(tick);
  },
};

MF.GLBAvatar = GLBAvatar;
if (MF.useGLBAvatar === undefined) MF.useGLBAvatar = true;
window.dispatchEvent(new CustomEvent('glbavatar-loaded'));
