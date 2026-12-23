/**
 * MovePlay 风格 —— 横版 3D 跑道 + 卡通男孩
 * ============================================================
 * 视觉参考：MovePlay "步伐冒险"
 *   - 透视跑道向远方消失
 *   - 云朵漂浮、远景山脉
 *   - 传送门光环、障碍、收集宝石
 *   - 蓝色连帽衫卡通男孩，跑步/跳跃帧动画
 */
(function (global) {
  'use strict';
  const MF = global.MF = global.MF || {};
  const Actions = MF.Actions;   // 八个动作单一数据源（见 js/actions.js）

  // ==========================================================
  // 1. 关卡场景 —— 天空 + 远景 + 跑道 + 装饰
  // ==========================================================
  // 6 种关卡的天空配色（MovePlay 风格：明亮饱和）
  const PALETTES = {
    hainan:  { top:'#a8edea', mid:'#60a5fa', bottom:'#1e3a8a', sun:'#fef3c7', mountain:'#374151' },
    donghai: { top:'#fce7f3', mid:'#fda4af', bottom:'#1e40af', sun:'#fb923c', mountain:'#334155' },
    jiangnan:{ top:'#cbd5e1', mid:'#94a3b8', bottom:'#334155', sun:'#f8fafc', mountain:'#475569' },
    guilin:  { top:'#fef9c3', mid:'#fde68a', bottom:'#ca8a04', sun:'#fbbf24', mountain:'#15803d' },
    huabei:  { top:'#fef3c7', mid:'#fde68a', bottom:'#a16207', sun:'#fbbf24', mountain:'#713f12' },
    xibei:   { top:'#fed7aa', mid:'#fb923c', bottom:'#7c2d12', sun:'#fde047', mountain:'#9a3412' },
  };

  function _palette(levelId) {
    return PALETTES[levelId] || PALETTES.hainan;
  }

  // ==========================================================
  // 1b. 关卡位图背景（2026-12-23，方案 B：地区地标插画）
  // ---------------------------------------------------------
  // 每关一张预渲染插画（assets/backgrounds/<id>.webp，母版 tools/qa/backdrop-art.js），
  // 内容 = 天空 + 云 + 远山 + 【该地区地标建筑】+ 地面。
  // 相比原先「所有关卡共用一套卡通都市天际线」，位图背景做到了：
  //   ① 地标与地区一一对应（椰林/灯塔/江南塔/峰林/粮仓/莫高窟…）；
  //   ② 画面里没有与主题冲突的现代楼群与高频霓虹窗光；
  //   ③ 素材体积小（6 张合计约 86 KB WebP），首屏无压力。
  //
  // ★ 跨机型一致的关键：**地平线锚定**。
  //   位图按 cover 铺开后，把「图内地平线（level.scene.horizon）」对齐到
  //   「舞台 64% 高度」——3D 角色脚底固定在舞台 72.5% 附近，
  //   于是无论设备比例如何，地平线始终落在角色脚下同一相对位置。
  //   图外露出的缝隙用 level.scene.sky / ground 补齐（与图边缘同色，无缝）。
  //
  // ★ 位图未加载完成时回退到原来的程序化场景（_drawProcedural），
  //   不会出现黑屏或空白舞台。
  const BACKDROP_CACHE = {};      // levelId → HTMLImageElement

  function _backdropImg(level) {
    if (!level || !level.scene || !level.scene.img) return null;
    let img = BACKDROP_CACHE[level.id];
    if (img) return img;
    img = new Image();
    img.decoding = 'async';
    img.src = level.scene.img;
    BACKDROP_CACHE[level.id] = img;
    return img;
  }

  /**
   * 预载关卡位图背景（2026-12-23）
   * 进入关卡时提前把位图拉进缓存，避免第一帧闪一下「程序化回退背景」。
   * 素材总计仅约 86 KB（6 张 WebP），预载成本可忽略。
   */
  function preloadLevel(level) {
    const img = _backdropImg(level);
    if (img && img.complete) return true;
    return false;
  }

  /** 画位图背景层；返回 true 表示已绘制（否则调用方回退程序化场景） */
  function _drawBackdrop(ctx, w, h, level, scrollX) {
    const sc = level && level.scene;
    if (!sc || !sc.img) return false;
    const img = _backdropImg(level);
    if (!img || !img.complete || !img.naturalWidth) return false;

    const iw = img.naturalWidth, ih = img.naturalHeight;
    const scale = Math.max(w / iw, h / ih);       // cover
    const dw = iw * scale, dh = ih * scale;
    const horizonPx = (sc.horizon === undefined ? 0.62 : sc.horizon) * dh;

    // 水平：cover 后剩余的空间做极慢的左右微摆（不换图、不跳变）
    const slack = Math.max(0, dw - w);
    const sway = Math.sin((scrollX || 0) * 0.0008) * Math.min(slack, w * 0.08) * 0.5;
    const dx = (w - dw) / 2 + sway;
    // 垂直：把图内地平线锚到舞台 64%
    const dy = h * 0.64 - horizonPx;

    // 图外缝隙补齐（颜色取自位图边缘，视觉无缝）
    if (dy > 0) { ctx.fillStyle = sc.sky || '#dff0ee'; ctx.fillRect(0, 0, w, dy + 1); }
    if (dy + dh < h) { ctx.fillStyle = sc.ground || '#c9c2ae'; ctx.fillRect(0, dy + dh - 1, w, h - dy - dh + 1); }

    ctx.drawImage(img, dx, dy, dw, dh);
    return true;
  }

  /**
   * 战斗区柔化（2026-12-23）
   * ---------------------------------------------------------------
   * 位图背景整体偏亮，3D 角色（深蓝机甲）与奖励点会糊在背景里。
   * 这里分两层处理：
   *   ① 舞台地面：地平线以下压成【暗色舞台地面】（保留一点地区色相）——
   *      这不是装饰，是**可见性刚需**：奖励点主色是亮青（相对亮度 0.535），
   *      只有背景亮度降到 ≤0.145，对比度才能到 3:1。
   *      旧程序化背景的地面就是深藏青，脚下点对比度 4.44；位图地面偏亮时
   *      同样的点只有 1.5~1.9 —— 所以这里把地面压回同等亮度。
   *   ② 整体柔化：地平线以下纵向压暗 + 脚下局部压暗 + 四角暗角，
   *      让角色轮廓与地面层次读得出来。幅度刻意控制，避免变成"舞台聚光灯"。
   * 只影响绘制，不参与任何判定。
   */
  function _battleScrim(ctx, w, h, level) {
    const horizonY = h * 0.64;                 // 与位图的地平线锚定一致
    const sc = (level && level.scene) || null;

    // ① 舞台地面：地平线以下迅速压暗（过渡带只有 4% 屏高，脚下点才够得到 3:1）
    const g = ctx.createLinearGradient(0, horizonY, 0, h);
    g.addColorStop(0, 'rgba(7,10,18,0.30)');
    g.addColorStop(0.045, 'rgba(7,10,18,0.88)');
    g.addColorStop(0.35, 'rgba(7,10,18,0.92)');
    g.addColorStop(1, 'rgba(5,7,13,0.95)');
    ctx.fillStyle = g;
    ctx.fillRect(0, horizonY, w, h - horizonY);

    // 地面与天空交界处补一条地区色（保留"站在哪种地面上"的提示）
    if (sc && sc.ground) {
      ctx.save();
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = sc.ground;
      ctx.fillRect(0, horizonY, w, Math.max(2, h * 0.008));
      ctx.globalAlpha = 0.10;
      ctx.fillRect(0, horizonY + h * 0.008, w, h * 0.05);
      ctx.restore();
    }

    // ② 整体柔化
    const gy = h * 0.62;
    const g2 = ctx.createLinearGradient(0, gy - h * 0.06, 0, h);
    g2.addColorStop(0, 'rgba(9,13,20,0)');
    g2.addColorStop(0.35, 'rgba(9,13,20,0.10)');
    g2.addColorStop(1, 'rgba(9,13,20,0.24)');
    ctx.fillStyle = g2; ctx.fillRect(0, gy - h * 0.06, w, h - gy + h * 0.06);

    const cx = w * 0.5, cy = h * 0.74;
    const rg = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.42);
    rg.addColorStop(0, 'rgba(9,13,20,0.16)');
    rg.addColorStop(1, 'rgba(9,13,20,0)');
    ctx.fillStyle = rg; ctx.fillRect(0, 0, w, h);

    const v = ctx.createRadialGradient(w / 2, h * 0.46, Math.min(w, h) * 0.34, w / 2, h * 0.46, Math.max(w, h) * 0.82);
    v.addColorStop(0, 'rgba(6,8,14,0)');
    v.addColorStop(1, 'rgba(6,8,14,0.30)');
    ctx.fillStyle = v; ctx.fillRect(0, 0, w, h);
  }

  /** 画完整横版场景（背景随玩家运动变换）
   *  opt: { scrollX, time, action, combo, inAir, progress, intensity }
   *  变换维度：视差速度 / 地平线高度 / 暖色调偏移 / 风线 / 举臂光效
   */
  function drawScene(ctx, w, h, level, opt) {
    opt = opt || {};
    const pal = _palette(level && level.id);
    const t = (opt.time || 0) * 0.001;
    const action = opt.action || 'idle';
    const combo = opt.combo || 0;
    const inAir = !!opt.inAir;
    const progress = opt.progress || 0;

    // 运动强度：跑/走快，跳/蹲特殊，举臂中等
    const isRun = action === Actions.ACTION.RUN;
    const isWalk = action === Actions.ACTION.WALK;
    const isJump = action === Actions.ACTION.JUMP || inAir;
    const isSquat = action === Actions.ACTION.SQUAT;
    // 上肢动作统一按 kind==='arm' 判定（原来靠 /raise|armstretch/ 正则匹配 id，
    // 新增动作时容易漏改；kind 来自单一数据源）
    const isRaise = Actions.kind(action) === 'arm';
    const speedMul = isRun ? 2.2 : isWalk ? 1.5 : isJump ? 1.8 : 1.0;
    // 连击越高，暖色偏移越强（最高 0.18）
    const heat = Math.min(0.18, Math.max(0, combo - 1) * 0.03);
    // 蹲下压低地平线，跳起抬升
    const horizonShift = isSquat ? h * 0.06 : isJump ? -h * 0.05 : 0;

    ctx.save();

    // 1~4. 背景层（2026-12-23）：优先用关卡位图背景（地区地标插画），
    //      位图未加载完成时回退到原来的程序化场景（天空/远山/都市天际线/云）。
    const usedBackdrop = _drawBackdrop(ctx, w, h, level, opt.scrollX || 0);
    if (usedBackdrop) {
      // 位图背景自带天空/云/远山/地标/地面，这里只补战斗区柔化
      _battleScrim(ctx, w, h, level);
    } else {
      // 1. 天空渐变（随关卡进度加深 + 连击暖色偏移）
      const sky = ctx.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, _tint(pal.top, heat, progress));
      sky.addColorStop(0.55, _tint(pal.mid, heat, progress));
      sky.addColorStop(1, _tint(pal.bottom, heat * 0.5, progress));
      ctx.fillStyle = sky; ctx.fillRect(0, 0, w, h);

      // 连击时边缘暖辉光
      if (heat > 0.02) {
        const glow = ctx.createRadialGradient(w/2, h*0.6, h*0.2, w/2, h*0.6, h*0.9);
        glow.addColorStop(0, 'rgba(251,146,60,0)');
        glow.addColorStop(1, `rgba(251,146,60,${heat})`);
        ctx.fillStyle = glow; ctx.fillRect(0, 0, w, h);
      }

      // 2. 太阳/月亮（跳跃时上移）
      _sun(ctx, w * 0.78, h * 0.22 + horizonShift * 0.3, 55 + (isRaise ? 8 : 0), pal.sun);

      // 3. 远山（3 层视差，随速度倍率移动）
      ctx.save();
      ctx.translate(0, horizonShift);
      _mountains(ctx, w, h, pal.mountain);
      ctx.restore();

      // 3.5 卡通都市天际线（中景剪影，随关卡主题变化；保留神州地理主题，不照搬任何 IP 地标）
      ctx.save();
      ctx.translate(0, horizonShift);
      _citySkyline(ctx, w, h, level, (opt.scrollX || 0) * 0.16 * speedMul, t, combo);
      ctx.restore();

      // 4. 云朵（速度随运动强度变化）
      const cloudOffset = (opt.scrollX || 0) * 0.1 * speedMul;
      for (let i = 0; i < 5; i++) {
        const cx = ((i * 280 - cloudOffset) % (w + 300) + w + 300) % (w + 300) - 150;
        const cy = h * 0.1 + ((i * 37) % (h * 0.2)) + horizonShift * 0.5;
        _cloud(ctx, cx, cy, 35 + (i % 3) * 10);
      }
    }

    // 5. 速度线（跑/跳时从远处射出，强化疾驰感）
    if (isRun || isJump) _speedLines(ctx, w, h, t, isRun ? 14 : 8, speedMul);

    // 6. 举臂光效（伸展/举手时上浮光点）
    if (isRaise) _raiseSparkles(ctx, w, h, t);

    // 7. 跑道（透视梯形，随地平线偏移）
    // 新玩法（原地触碰点位）不再需要向前延伸的跑道，仅在 opt.showRunway 时绘制；
    // 旧玩法（轨道前进拾取）回退时仍保留。默认关闭。
    if (opt.showRunway) {
      ctx.save();
      ctx.translate(0, horizonShift);
      _runway(ctx, w, h, level);
      ctx.restore();
    }

    // 8. 装饰（视差速度随运动）—— 位图背景自带地标装饰，避免重复叠加
    if (!usedBackdrop) {
      _sideDecor(ctx, w, h, level, (opt.scrollX || 0) * speedMul);
    }

    // 9. 蹲下暗角（压迫感）
    if (isSquat) {
      const vig = ctx.createRadialGradient(w/2, h/2, h*0.25, w/2, h/2, h*0.8);
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, 'rgba(0,0,0,0.28)');
      ctx.fillStyle = vig; ctx.fillRect(0, 0, w, h);
    }

    ctx.restore();
  }

  /** 色调微调：heat=暖色偏移, progress=随关卡进度轻微加深 */
  function _tint(hex, heat, progress) {
    const h = String(hex).replace('#', '');
    if (h.length < 6) return hex;
    let r = parseInt(h.substring(0,2), 16);
    let g = parseInt(h.substring(2,4), 16);
    let b = parseInt(h.substring(4,6), 16);
    // 连击偏暖：加红减蓝
    r = Math.min(255, Math.round(r + heat * 180));
    b = Math.max(0, Math.round(b - heat * 120));
    // 进度加深
    const k = 1 - progress * 0.12;
    r = Math.round(r * k); g = Math.round(g * k); b = Math.round(b * k);
    return `rgb(${r},${g},${b})`;
  }

  /** 速度线：从中心向外的短射线 */
  function _speedLines(ctx, w, h, t, count, mul) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1.5;
    const cx = w / 2, cy = h * 0.62;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + t * 0.2;
      const r0 = 60 + ((t * 220 * mul + i * 47) % (w * 0.45));
      const r1 = r0 + 24;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0 * 0.55);
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1 * 0.55);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** 举臂光效：上浮的暖色光点 */
  function _raiseSparkles(ctx, w, h, t) {
    ctx.save();
    for (let i = 0; i < 12; i++) {
      const x = (i * 137.5) % w;
      const y = h * 0.85 - ((t * 90 + i * 53) % (h * 0.8));
      const a = 0.25 + 0.25 * Math.sin(t * 3 + i);
      ctx.fillStyle = `rgba(253,224,71,${a})`;
      ctx.beginPath(); ctx.arc(x, y, 2.5 + (i % 3), 0, Math.PI*2); ctx.fill();
    }
    ctx.restore();
  }

  /** 太阳 */
  function _sun(ctx, x, y, r, color) {
    ctx.save();
    ctx.shadowColor = color; ctx.shadowBlur = 30;
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI*2); ctx.fill();
    ctx.restore();
  }

  /** 三层山脉（视差） */
  function _mountains(ctx, w, h, baseColor) {
    // 远层（浅）
    ctx.fillStyle = baseColor + '40';
    ctx.beginPath();
    ctx.moveTo(0, h * 0.55);
    for (let i = 0; i <= 12; i++) {
      const x = (i / 12) * w;
      const y = h * 0.55 - Math.abs(Math.sin(i * 0.9)) * 50;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h * 0.7); ctx.lineTo(0, h * 0.7); ctx.closePath(); ctx.fill();
    // 中层（中）
    ctx.fillStyle = baseColor + '70';
    ctx.beginPath();
    ctx.moveTo(0, h * 0.62);
    for (let i = 0; i <= 10; i++) {
      const x = (i / 10) * w;
      const y = h * 0.62 - Math.abs(Math.sin(i * 1.3 + 1)) * 40;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h * 0.75); ctx.lineTo(0, h * 0.75); ctx.closePath(); ctx.fill();
    // 近层（深）
    ctx.fillStyle = baseColor + 'a0';
    ctx.beginPath();
    ctx.moveTo(0, h * 0.68);
    for (let i = 0; i <= 8; i++) {
      const x = (i / 8) * w;
      const y = h * 0.68 - Math.abs(Math.sin(i * 1.7 + 2)) * 25;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h * 0.8); ctx.lineTo(0, h * 0.8); ctx.closePath(); ctx.fill();
  }

  /** 卡通都市天际线剪影 —— 中景层
   *  通用「神州巡游都市」意象：高低错落的楼群 + 发光窗 + 霓虹顶。
   *  按关卡主题色着色，保留神州地理辨识度；不照搬任何动画 IP 的具体地标。
   *  确定性伪随机（sin 哈希）保证建筑形状固定、滚动时不闪烁。
   */
  function _citySkyline(ctx, w, h, level, scrollX, t, combo) {
    const neon = (level && level.bgColor) || '#3b82f6';
    const baseY = h * 0.67;               // 建筑基线（地平线附近）
    const layers = [
      { depth: 0.35, alpha: 0.18, hMin: 0.04, hRand: 0.06, wBase: 42, gap: 22 }, // 远景淡
      { depth: 0.65, alpha: 0.34, hMin: 0.06, hRand: 0.10, wBase: 50, gap: 26 }, // 中景
      { depth: 1.0,  alpha: 0.58, hMin: 0.07, hRand: 0.16, wBase: 58, gap: 30 }, // 近景深（高度差更大）
    ];
    // 连击越高窗户越亮
    const winGlow = Math.min(1, 0.45 + (combo || 0) * 0.08);

    ctx.save();
    layers.forEach((L, li) => {
      const off = scrollX * L.depth;
      const span = L.wBase + L.gap;
      const n = Math.ceil(w / span) + 3;
      const startIdx = Math.floor(off / span);
      const frac = ((off % span) + span) % span;

      for (let k = -1; k <= n; k++) {
        const idx = startIdx + k;
        // 确定性伪随机：同一 idx 永远得到同样的建筑
        const rnd = (seed) => { const v = Math.sin(idx * 12.9898 + seed * 78.233 + li * 37.7) * 43758.5453; return v - Math.floor(v); };
        const bw = L.wBase * (0.72 + rnd(1) * 0.5);
        // 约 1/4 建筑取矮值，拉开天际线层次（避免齐平似城墙）
        const hFactor = rnd(5) < 0.28 ? 0.45 : 1;
        const bh = h * (L.hMin + rnd(2) * L.hRand) * hFactor;
        const x = k * span - frac - bw / 2;
        const top = baseY - bh;

        // 楼体剪影
        ctx.globalAlpha = L.alpha;
        ctx.fillStyle = li === 2 ? '#12203a' : li === 1 ? '#1b2c4a' : '#2a3d5e';
        ctx.fillRect(x, top, bw, bh);

        // 屋顶造型（尖顶/圆顶/平顶，确定性）
        const roof = rnd(3);
        if (roof > 0.78) {
          ctx.beginPath();
          ctx.moveTo(x - 2, top); ctx.lineTo(x + bw / 2, top - bh * 0.22); ctx.lineTo(x + bw + 2, top);
          ctx.closePath(); ctx.fill();
        } else if (roof > 0.58) {
          ctx.beginPath();
          ctx.arc(x + bw / 2, top, bw / 2, Math.PI, 0);
          ctx.fill();
        }

        // 发光窗户（近景才画，避免过密）
        if (li === 2) {
          ctx.globalAlpha = winGlow;
          const cols = Math.max(2, Math.floor(bw / 12));
          const rows = Math.max(1, Math.floor(bh / 18));
          for (let c = 0; c < cols; c++) {
            for (let rr = 0; rr < rows; rr++) {
              const lit = rnd(4 + c * 0.7 + rr * 1.3);
              if (lit < 0.42) continue; // 部分窗户不亮
              ctx.fillStyle = lit > 0.82 ? neon : 'rgba(255,214,140,0.85)';
              ctx.fillRect(x + 5 + c * 12, top + 8 + rr * 18, 4, 6);
            }
          }
          // 楼顶霓虹灯带
          if (rnd(9) > 0.6) {
            ctx.globalAlpha = winGlow * 0.9;
            ctx.fillStyle = neon;
            ctx.fillRect(x + 2, top - 2, bw - 4, 2.5);
          }
        }
      }
    });
    ctx.restore();
  }

  /** 云朵 */
  function _cloud(ctx, x, y, r) {
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI*2);
    ctx.arc(x + r * 0.9, y + 5, r * 0.8, 0, Math.PI*2);
    ctx.arc(x - r * 0.9, y + 5, r * 0.7, 0, Math.PI*2);
    ctx.arc(x + r * 0.4, y - r * 0.7, r * 0.85, 0, Math.PI*2);
    ctx.fill();
  }

  /** 透视跑道（梯形） */
  function _runway(ctx, w, h, level) {
    // 跑道梯形参数
    const topY = h * 0.62;       // 远端消失线
    const bottomY = h * 0.95;    // 近端
    const topHalf = w * 0.12;    // 远端半宽
    const bottomHalf = w * 0.42; // 近端半宽

    // 地面底色（跑道周围）
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(w/2 - topHalf, topY);
    ctx.lineTo(w/2 + topHalf, topY);
    ctx.lineTo(w/2 + bottomHalf, bottomY);
    ctx.lineTo(w/2 - bottomHalf, bottomY);
    ctx.closePath();

    // 跑道颜色（关卡主题色）
    const c = level && level.bgColor || '#3b82f6';
    const g = ctx.createLinearGradient(0, topY, 0, bottomY);
    g.addColorStop(0, _darken(c, 0.4));
    g.addColorStop(1, c);
    ctx.fillStyle = g;
    ctx.fill();

    // 跑道高亮（发光效果）
    ctx.strokeStyle = 'rgba(255,255,255,0.4)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 跑道中心虚线（运动指示）
    ctx.setLineDash([18, 12]);
    ctx.lineDashOffset = -((Date.now() * 0.1) % 30);
    ctx.beginPath();
    ctx.moveTo(w/2, topY); ctx.lineTo(w/2, bottomY);
    ctx.strokeStyle = 'rgba(255,255,255,0.6)';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.setLineDash([]);

    // 两侧发光边缘
    ctx.strokeStyle = c; ctx.globalAlpha = 0.7;
    ctx.lineWidth = 4; ctx.shadowColor = c; ctx.shadowBlur = 20;
    ctx.beginPath();
    ctx.moveTo(w/2 - topHalf, topY); ctx.lineTo(w/2 - bottomHalf, bottomY);
    ctx.moveTo(w/2 + topHalf, topY); ctx.lineTo(w/2 + bottomHalf, bottomY);
    ctx.stroke();
    ctx.globalAlpha = 1; ctx.shadowBlur = 0;
    ctx.restore();
  }

  /** 跑道两侧关卡装饰 */
  function _sideDecor(ctx, w, h, level, scrollX) {
    const id = level && level.id;
    const s = scrollX * 0.3;

    // 跑道近端两侧（大）
    // 左侧
    if (id === 'hainan') {
      _palm(ctx, w * 0.02, h * 0.88, 1.4);
      _palm(ctx, w * 0.95, h * 0.90, 1.3);
    } else if (id === 'donghai') {
      _lighthouse(ctx, w * 0.92, h * 0.72);
    } else if (id === 'jiangnan') {
      _house(ctx, w * 0.05, h * 0.74);
      _house(ctx, w * 0.90, h * 0.74);
    } else if (id === 'guilin') {
      _peak(ctx, w * 0.05, h * 0.58);
      _peak(ctx, w * 0.95, h * 0.60);
    } else if (id === 'huabei') {
      _haystack(ctx, w * 0.06, h * 0.90);
      _haystack(ctx, w * 0.93, h * 0.92);
    } else if (id === 'xibei') {
      _cactus(ctx, w * 0.04, h * 0.92);
      _poplar(ctx, w * 0.95, h * 0.88);
    } else {
      _tree(ctx, w * 0.03, h * 0.90, '#166534');
      _tree(ctx, w * 0.96, h * 0.91, '#166534');
    }
  }

  function _palm(ctx, x, y, s) {
    ctx.save(); ctx.translate(x, y); ctx.scale(s, s);
    ctx.fillStyle = '#78350f'; ctx.fillRect(-3, -70, 6, 70);
    ctx.fillStyle = '#15803d';
    for (let i = 0; i < 7; i++) {
      ctx.save(); ctx.translate(0, -70); ctx.rotate((i / 7) * Math.PI * 2 - Math.PI / 2);
      ctx.beginPath(); ctx.ellipse(28, 0, 32, 9, 0, 0, Math.PI*2); ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }
  function _lighthouse(ctx, x, y) {
    ctx.fillStyle = '#f5f5f4'; ctx.fillRect(x - 14, y - 90, 28, 90);
    ctx.fillStyle = '#dc2626'; ctx.fillRect(x - 14, y - 90, 28, 22);
    ctx.fillRect(x - 14, y - 50, 28, 10);
    ctx.fillStyle = '#fbbf24';
    ctx.beginPath(); ctx.arc(x, y - 100, 9, 0, Math.PI*2); ctx.fill();
  }
  function _house(ctx, x, y) {
    ctx.fillStyle = '#f1f5f9'; ctx.fillRect(x - 20, y - 40, 40, 40);
    ctx.fillStyle = '#1f2937';
    ctx.beginPath();
    ctx.moveTo(x - 26, y - 40); ctx.lineTo(x, y - 65); ctx.lineTo(x + 26, y - 40);
    ctx.closePath(); ctx.fill();
  }
  function _peak(ctx, x, y) {
    ctx.fillStyle = '#16a34a';
    ctx.beginPath();
    ctx.moveTo(x - 50, y); ctx.lineTo(x, y - 100); ctx.lineTo(x + 50, y); ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.beginPath();
    ctx.moveTo(x - 15, y - 72); ctx.lineTo(x, y - 80); ctx.lineTo(x + 15, y - 72);
    ctx.lineTo(x + 5, y - 65); ctx.lineTo(x - 5, y - 65); ctx.closePath();
    ctx.fill();
  }
  function _haystack(ctx, x, y) {
    ctx.fillStyle = '#d97706';
    ctx.beginPath(); ctx.arc(x, y - 12, 14, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = '#a16207';
    ctx.beginPath(); ctx.arc(x - 5, y - 8, 10, 0, Math.PI*2); ctx.fill();
  }
  function _cactus(ctx, x, y) {
    ctx.fillStyle = '#166534';
    ctx.fillRect(x - 4, y - 45, 8, 45);
    ctx.fillRect(x - 12, y - 30, 6, 20);
    ctx.fillRect(x + 6, y - 25, 6, 18);
  }
  function _poplar(ctx, x, y) {
    ctx.fillStyle = '#78350f'; ctx.fillRect(x - 3, y - 60, 6, 60);
    ctx.fillStyle = '#a16207';
    ctx.beginPath(); ctx.arc(x, y - 60, 18, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = '#65a30d';
    ctx.beginPath(); ctx.arc(x, y - 60, 14, 0, Math.PI*2); ctx.fill();
  }
  function _tree(ctx, x, y, color) {
    ctx.fillStyle = '#78350f'; ctx.fillRect(x - 3, y - 40, 6, 40);
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(x, y - 48, 20, 0, Math.PI*2); ctx.fill();
  }

  function _darken(hex, amt) {
    const h = hex.replace('#', '');
    const r = parseInt(h.substring(0,2), 16);
    const g = parseInt(h.substring(2,4), 16);
    const b = parseInt(h.substring(4,6), 16);
    return `rgb(${Math.round(r*amt)}, ${Math.round(g*amt)}, ${Math.round(b*amt)})`;
  }

  // ==========================================================
  // 2. MovePlay 风格卡通男孩 —— 蓝色连帽衫 + 跑步帧动画
  // ==========================================================
  function drawCharacter(ctx, w, h, pose, bgColor, frame, runDistance, inAir) {
    ctx.save();

    // 玩家在画布的固定位置（跑道左侧 1/3 处）
    const playerX = w * 0.25;
    const baseY = h * 0.78;  // 脚底位置

    const t = (frame || 0) * 0.15;
    let scale = 1.0;

    // 按动作调整姿态参数
    let bobY = 0;        // 上下弹跳
    let rotOffset = 0;   // 旋转
    let armSwing = 0;
    let legSwing = 0;

    const isRunning = pose === Actions.ACTION.RUN || pose === Actions.ACTION.WALK;
    const isJumping = pose === Actions.ACTION.JUMP || inAir;
    const isSquatting = pose === Actions.ACTION.SQUAT;

    if (isRunning) {
      bobY = -Math.abs(Math.sin(t)) * 4;
      armSwing = Math.sin(t) * 14;
      legSwing = Math.sin(t) * 18;
    } else if (isJumping) {
      bobY = -Math.abs(Math.sin(t)) * 20 - 25;
      armSwing = -20;  // 举起
      legSwing = -8;
      // 跳跃时略微旋转（腾空感）
      rotOffset = Math.sin(t) * 0.1;
    } else if (isSquatting) {
      scale = 0.75;
      bobY = 22;
    } else if (pose === Actions.ACTION.BOTHRAISE) {
      armSwing = -45;
    } else if (pose === Actions.ACTION.LEFTRASE) {
      armSwing = -45;
    } else if (pose === Actions.ACTION.RIGHTRASE) {
      armSwing = 45;
    } else if (pose === Actions.ACTION.ARMSTRETCH) {
      armSwing = 0;
    } else {
      // idle
      bobY = -Math.sin(t * 0.6) * 2;
    }

    ctx.translate(playerX, baseY + bobY);
    ctx.rotate(rotOffset);
    ctx.scale(scale, scale);

    // —— 画身体 ——
    const bodyH = 52;
    const bodyW = 34;
    const topY = -bodyH - 30;  // 头顶上方 30px 是头顶，留空间给头发

    // 腿 —— 卡其色短裤 + 白球鞋
    ctx.strokeStyle = '#a16207'; ctx.lineWidth = 14; ctx.lineCap = 'round';
    const legOffsetL = legSwing * 0.6;
    const legOffsetR = -legSwing * 0.6;
    ctx.beginPath();
    ctx.moveTo(-8, -bodyH - 2);
    ctx.lineTo(-10 + legOffsetL, 0);
    ctx.moveTo(8, -bodyH - 2);
    ctx.lineTo(10 + legOffsetR, 0);
    ctx.stroke();

    // 短裤
    ctx.fillStyle = '#92400e';
    ctx.fillRect(-17, -bodyH - 20, 34, 20);
    ctx.strokeStyle = '#78350f'; ctx.lineWidth = 1.5;
    ctx.strokeRect(-17, -bodyH - 20, 34, 20);

    // 球鞋（白 + 蓝鞋底）
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.ellipse(-10 + legOffsetL, 4, 12, 6, 0, 0, Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(10 + legOffsetR, 4, 12, 6, 0, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = '#2563eb';
    ctx.fillRect(-22 + legOffsetL, 2, 24, 3);
    ctx.fillRect(-2 + legOffsetR, 2, 24, 3);

    // 手臂 —— 肤色
    ctx.strokeStyle = '#fcd34d'; ctx.lineWidth = 12; ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-bodyW/2 + 2, -bodyH + 4);
    ctx.lineTo(-bodyW/2 - 14 + armSwing * 0.4, -bodyH + 12 + armSwing * 0.5);
    ctx.moveTo(bodyW/2 - 2, -bodyH + 4);
    ctx.lineTo(bodyW/2 + 14 - armSwing * 0.4, -bodyH + 12 - armSwing * 0.5);
    ctx.stroke();
    // 手掌
    ctx.fillStyle = '#fcd34d';
    ctx.beginPath();
    ctx.arc(-bodyW/2 - 14 + armSwing * 0.4, -bodyH + 12 + armSwing * 0.5, 7, 0, Math.PI*2); ctx.fill();
    ctx.beginPath();
    ctx.arc(bodyW/2 + 14 - armSwing * 0.4, -bodyH + 12 - armSwing * 0.5, 7, 0, Math.PI*2); ctx.fill();

    // 连帽衫（蓝色）
    ctx.fillStyle = '#2563eb';
    ctx.beginPath();
    ctx.moveTo(-bodyW/2 - 2, -bodyH + 4);
    ctx.lineTo(-bodyW/2 - 2, -bodyH - 20);
    ctx.quadraticCurveTo(0, -bodyH - 28, bodyW/2 + 2, -bodyH - 20);
    ctx.lineTo(bodyW/2 + 2, -bodyH + 4);
    ctx.closePath(); ctx.fill();

    // 连帽衫白色拉链
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(0, -bodyH - 18); ctx.lineTo(0, -bodyH + 2); ctx.stroke();
    // 口袋
    ctx.fillStyle = '#1d4ed8';
    ctx.fillRect(-12, -bodyH + 6, 24, 10);

    // 脖子
    ctx.fillStyle = '#fcd34d';
    ctx.fillRect(-5, -bodyH - 20, 10, 8);

    // 头（圆）
    const headCY = -bodyH - 36;
    const headR = 22;
    ctx.fillStyle = '#fcd34d';
    ctx.beginPath();
    ctx.arc(0, headCY, headR, 0, Math.PI*2); ctx.fill();

    // 头发（棕色，略蓬松）
    ctx.fillStyle = '#7c2d12';
    ctx.beginPath();
    ctx.arc(0, headCY - 8, headR + 2, Math.PI + 0.2, Math.PI * 2 - 0.2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(-headR * 0.9, headCY - 4, 10, 0, Math.PI*2); ctx.fill();
    ctx.beginPath();
    ctx.arc(headR * 0.9, headCY - 4, 10, 0, Math.PI*2); ctx.fill();

    // 眼睛（大一些，可爱）
    ctx.fillStyle = '#1f2937';
    ctx.beginPath(); ctx.arc(-7, headCY + 2, 3.5, 0, Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.arc(7, headCY + 2, 3.5, 0, Math.PI*2); ctx.fill();
    // 眼睛高光
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(-5.5, headCY + 0.5, 1.2, 0, Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.arc(8.5, headCY + 0.5, 1.2, 0, Math.PI*2); ctx.fill();

    // 腮红
    ctx.fillStyle = 'rgba(248,113,113,0.45)';
    ctx.beginPath(); ctx.ellipse(-12, headCY + 8, 5, 3, 0, 0, Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(12, headCY + 8, 5, 3, 0, 0, Math.PI*2); ctx.fill();

    // 嘴巴（微笑）
    ctx.strokeStyle = '#1f2937'; ctx.lineWidth = 2; ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(0, headCY + 9, 5, 0.15 * Math.PI, 0.85 * Math.PI); ctx.stroke();

    ctx.restore();
  }

  /** 角色阴影（地面投影） */
  function drawPlayerShadow(ctx, w, h) {
    const playerX = w * 0.25;
    const baseY = h * 0.95;
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath();
    ctx.ellipse(playerX, baseY, 28, 6, 0, 0, Math.PI*2);
    ctx.fill();
    ctx.restore();
  }

  // Polyfill
  if (typeof CanvasRenderingContext2D !== 'undefined' && !CanvasRenderingContext2D.prototype.roundRect) {
    CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, r) {
      r = Math.min(r, w/2, h/2);
      this.beginPath();
      this.moveTo(x + r, y);
      this.lineTo(x + w - r, y); this.quadraticCurveTo(x + w, y, x + w, y + r);
      this.lineTo(x + w, y + h - r); this.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      this.lineTo(x + r, y + h); this.quadraticCurveTo(x, y + h, x, y + h - r);
      this.lineTo(x, y + r); this.quadraticCurveTo(x, y, x + r, y);
      this.closePath();
      return this;
    };
  }

  MF.Scenes = { drawScene, drawCharacter, drawPlayerShadow, preloadLevel };

})(typeof window !== 'undefined' ? window : globalThis);
