/**
 * gold-target-art.js —— 「暖金色全息流光能量靶环」原型实现（可行性验证用）
 * ---------------------------------------------------------------------------
 * 按任务需求的四层结构实现，作为可独立调用的绘制函数，便于在真实背景上实测对比度。
 * 若验证通过，此函数可直接搬进 js/reward-points.js 的 draw()。
 *
 * 层序（底→顶）：
 *   L1 深琥珀对比锚边 + 暗晕   rgba(120,53,15,0.75)  6px
 *   L2 内部能量场径向渐变      rgba(251,191,36,0.35) → rgba(245,158,11,0.06)
 *   L3 琥珀金主环 + 呼吸外发光 #FBBF24 3.5px, shadowBlur 14~24
 *   L4 香槟纯白激光高光芯      #FFFBEB 1.5px
 *   附加：旋转流光弧 / 四向准星刻度 / 向心收缩波纹 / 命中外扩波纹
 *
 * variant:
 *   'spec' —— 严格按需求（锚边画在椭圆路径上，带外侧暗晕环，描边宽度固定）
 *   'fix'  —— 修正版（锚边更深、画在环外侧、宽度随半径自适应、地平线以下不画锚边）
 */
(function (global) {
  'use strict';

  const C = {
    anchorSpec: 'rgba(120,53,15,0.75)',   // L1 深琥珀锚边（需求指定）
    anchorFix:  'rgba(41,20,8,0.92)',     // L1 修正版：更深棕
    anchorNear: 'rgba(3,7,18,0.88)',      // L1 近黑锚边（与已验证的双描边同款）
    glowCoreFix: 'rgba(251,191,36,0.20)',// 修正版渐变：降低覆盖，避免角色被暖雾糊住
    glowEdgeFix: 'rgba(245,158,11,0.02)',
    coreGold:  '#FFE9A8',                 // 调优版高光芯：香槟金而非纯白（亮天空下保住对比）
    anchorHalo: 'rgba(120,53,15,0.34)',
    glowCore: 'rgba(251,191,36,0.35)',    // L2 渐变中心
    glowEdge: 'rgba(245,158,11,0.06)',    // L2 渐变边缘
    ring: '#FBBF24',                      // L3 主环
    ringShadow: 'rgba(251,191,36,0.95)',
    core: '#FFFBEB',                      // L4 白芯
    flow: 'rgba(255,251,235,0.95)',
    tick: 'rgba(255,251,235,0.9)',
    ripple: 'rgba(251,191,36,0.85)',
    hitWave: 'rgba(255,251,235,0.9)',
    label: '#FFFBEB'
  };

  const TAU = Math.PI * 2;

  function ellipsePath(ctx, rx, ry) {
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, TAU);
  }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  /**
   * @param {CanvasRenderingContext2D} ctx
   * @param {number} x,y   中心（像素）
   * @param {number} rx,ry 椭圆半径（像素，任意比例）
   * @param {object} o
   *   t:       时间戳(ms)
   *   armed:   是否已就绪（可判定）
   *   hit:     命中特效年龄(ms)，0 表示无
   *   variant: 'spec' | 'fix'
   *   darkBg:  该点背景是否为暗色舞台地面（true → 亮背景锚边不需要）
   *   horizon: 舞台地平线 y（像素），用于 darkBg 判定
   */
  function drawGoldTarget(ctx, x, y, rx, ry, o) {
    o = o || {};
    const t = o.t || 0;
    const variant = o.variant || 'spec';
    const fix = variant === 'fix' || variant === 'near' || variant === 'tuned';
    const near = variant === 'near' || variant === 'tuned';
    const tuned = variant === 'tuned';
    const t0 = performance.now();
    const armed = o.armed !== false;
    const hitAge = o.hit || 0;
    const m = Math.min(rx, ry);

    // 背景明暗判定：点完全落在地平线以下 → 舞台地面（已被 _battleScrim 压暗）→ 暗背景
    const horizon = o.horizon !== undefined ? o.horizon : 1008 * 0.64;
    const darkBg = o.darkBg !== undefined ? o.darkBg : (y - ry * 0.6 > horizon);

    ctx.save();
    ctx.translate(x, y);

    const hitK = hitAge > 0 ? Math.min(1, hitAge / 260) : 0;
    const spin = (o.spinSpeed || 1) * (1 + hitK * 2.2);
    const phase = (t * 0.00055 * spin) % TAU;

    // ── L1 深琥珀对比锚边 + 暗晕 ───────────────────────────────
    let anchorW, anchorR, anchorColor;
    if (fix) {
      anchorColor = near ? C.anchorNear : C.anchorFix;
      anchorW = clamp(m * 0.14, 2.2, 6);
      anchorR = anchorW / 2;                       // 画在环外侧
      if (darkBg) { anchorW = 0; anchorR = 0; }    // 暗背景不需要锚边（也避免小环互相桥接）
    } else {
      anchorColor = C.anchorSpec;
      anchorW = 6;
      anchorR = 0;                                 // 严格按需求：画在椭圆路径上
    }
    if (anchorW > 0) {
      ellipsePath(ctx, rx + anchorR, ry + anchorR);
      ctx.strokeStyle = anchorColor;
      ctx.lineWidth = anchorW;
      ctx.stroke();
      if (!fix) {                                  // 需求里的「暗晕」外环
        ellipsePath(ctx, rx + 9, ry + 9);
        ctx.strokeStyle = C.anchorHalo;
        ctx.lineWidth = 4;
        ctx.stroke();
      } else if (m >= 45) {                       // 修正版：大环才留暗晕
        ellipsePath(ctx, rx + anchorW + 5, ry + anchorW + 5);
        ctx.strokeStyle = near ? 'rgba(3,7,18,0.34)' : 'rgba(41,20,8,0.30)';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
    }

    // ── L2 内部能量场渐变（椭圆径向渐变：靠 scale 变形）────────
    if (rx > 2) {
      ctx.save();
      ellipsePath(ctx, rx, ry);
      ctx.clip();
      ctx.save();
      ctx.scale(1, ry / rx);                      // 圆 → 椭圆
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
      g.addColorStop(0, tuned ? 'rgba(251,191,36,0.14)' : (fix ? C.glowCoreFix : C.glowCore));
      g.addColorStop(1, tuned ? 'rgba(245,158,11,0.01)' : (fix ? C.glowEdgeFix : C.glowEdge));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, TAU);
      ctx.fill();
      ctx.restore();
      ctx.restore();
    }

    // ── L3 琥珀金主环 + 呼吸外发光 ────────────────────────────
    const ringW = fix ? clamp(m * 0.10, 1.8, 3.5) : 3.5;
    const coreW = fix ? clamp(m * 0.045, 0.9, 1.5) : 1.5;
    let breathe = 14 + 10 * (0.5 + 0.5 * Math.sin(t / 620));      // 14 ~ 24
    if (fix) breathe = clamp(m * 0.35, 4, 22);
    if (darkBg) breathe = Math.min(breathe, 4);                   // 暗背景不需要大范围光晕
    if (o.glow === 'none') breathe = 0;

    if (breathe > 0) {
      ctx.shadowColor = C.ringShadow;
      ctx.shadowBlur = breathe;
    }
    ctx.strokeStyle = hitK > 0 ? '#FFFBEB' : C.ring;
    ctx.lineWidth = ringW;
    ellipsePath(ctx, rx, ry);
    ctx.stroke();
    ctx.shadowBlur = 0;

    // ── L4 香槟纯白激光高光芯 ────────────────────────────────
    ctx.strokeStyle = tuned ? C.coreGold : C.core;
    ctx.lineWidth = coreW;
    ellipsePath(ctx, rx, ry);
    ctx.stroke();

    // ── 附加 A：旋转流光弧 ────────────────────────────────────
    ctx.strokeStyle = C.flow;
    ctx.lineWidth = fix ? clamp(m * 0.07, 1.2, 2.5) : 2.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, phase, phase + 0.72);
    ctx.stroke();
    ctx.lineCap = 'butt';

    // ── 附加 B：四向准星刻度（内向指示）───────────────────────
    ctx.strokeStyle = C.tick;
    ctx.lineWidth = fix ? clamp(m * 0.055, 1, 2) : 2;
    const tl = Math.max(4, Math.min(rx, ry) * 0.22);
    ctx.beginPath();
    ctx.moveTo(0, -ry - 6); ctx.lineTo(0, -ry - 6 + tl);
    ctx.moveTo(0, ry + 6);  ctx.lineTo(0, ry + 6 - tl);
    ctx.moveTo(-rx - 6, 0); ctx.lineTo(-rx - 6 + tl, 0);
    ctx.moveTo(rx + 6, 0);  ctx.lineTo(rx + 6 - tl, 0);
    ctx.stroke();

    // ── 附加 C：向心收缩引导波纹（待命中）─────────────────────
    if (armed && hitAge === 0) {
      const cyc = (t % 1400) / 1400;
      const rr = 1 - cyc;
      const k = 1 - cyc;
      ctx.strokeStyle = C.ripple;
      ctx.globalAlpha = 0.15 + 0.55 * k;
      ctx.lineWidth = fix ? clamp(m * 0.05, 1, 1.6) : 1.6;
      ellipsePath(ctx, rx * (0.25 + 0.75 * rr), ry * (0.25 + 0.75 * rr));
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // ── 附加 D：命中外扩金色能量波纹 ──────────────────────────
    if (hitAge > 0 && hitAge < 520) {
      const k = hitAge / 520;
      ctx.strokeStyle = C.hitWave;
      ctx.globalAlpha = Math.max(0, 1 - k);
      ctx.lineWidth = 3 * (1 - k) + 1;
      ellipsePath(ctx, rx * (1 + 1.6 * k), ry * (1 + 1.6 * k));
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    ctx.restore();
    void t0;
  }

  global.GoldTarget = { draw: drawGoldTarget, C: C };
})(typeof window !== 'undefined' ? window : globalThis);
