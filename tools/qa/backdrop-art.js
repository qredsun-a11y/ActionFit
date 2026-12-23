/**
 * backdrop-art.js —— 关卡位图背景的【美术母版】（tools/qa 专用，不参与产品运行）
 * ---------------------------------------------------------------------------
 * 方案 B（位图地标背景）的素材来源：本文件是每关背景插画的唯一母版，
 * 由 tools/qa/render-backdrop-assets.cjs 在 headless 里按 1440×1920 渲染成
 * assets/backgrounds/<levelId>.webp，运行时由 js/scenes.js 直接加载位图。
 *
 * 母版约定（改这里 → 重跑渲染脚本 → 位图更新）：
 *   ① 地平线固定在图高的 62%（运行时按此锚定到舞台 64% 高度，跨机型一致）；
 *   ② 图底 38% 是地面/水面（运行时若舞台更宽会按地面色补齐）；
 *   ③ 战斗区（下方中央）保持低频、无高对比细节 —— 3D 角色与奖励点都落在这里；
 *   ④ 每关一套天空/地面配色 + 一组地标建筑剪影，不画人物、不写字。
 */
(function (global) {
  'use strict';

  // ── 每关配色与地标 ───────────────────────────────────────────────────────
  //   sky: 天/海三段 · ground: 地面主色 · lm: 地标剪影色 · cloud: 云量 · sun: 光源
  const PAL = {
    hainan:     { sky: ['#d8f0ea', '#93d6df', '#4fa3c4'], ground: '#efdcae', lm: '#1d4b56', cloud: 0.92, sun: '#fff3c4', sunPos: [0.78, 0.18] },
    donghai:    { sky: ['#fde3e9', '#f7b4c4', '#7f8fd0'], ground: '#d9e0e8', lm: '#2a3150', cloud: 0.8,  sun: '#ffb26b', sunPos: [0.74, 0.26] },
    jiangnan:   { sky: ['#eaeeec', '#d3dbd6', '#aab7b1'], ground: '#bcc8c0', lm: '#2c3938', cloud: 0.98, sun: '#f6f8f7', sunPos: [0.7, 0.16] },
    guilin:     { sky: ['#e6f1e9', '#c6e0ce', '#8cbda4'], ground: '#a9c5b3', lm: '#22453c', cloud: 0.72, sun: '#fff6cf', sunPos: [0.8, 0.15] },
    huabei:     { sky: ['#fdf1d8', '#f2dda6', '#d6b274'], ground: '#e0c47e', lm: '#463a20', cloud: 0.5,  sun: '#ffd469', sunPos: [0.76, 0.2] },
    xibei:      { sky: ['#fcead4', '#f2d2a4', '#dda875'], ground: '#e6c08c', lm: '#483125', cloud: 0.32, sun: '#ffe27a', sunPos: [0.82, 0.22] },
    neimenggu:  { sky: ['#e4f1da', '#c8dfb4', '#9cc487'], ground: '#b9cd90', lm: '#2d4230', cloud: 0.55, sun: '#fff0b0', sunPos: [0.79, 0.14] },
    qingzang:   { sky: ['#dfebf7', '#bfd4e8', '#93aec9'], ground: '#cfdbe6', lm: '#293446', cloud: 0.85, sun: '#ffffff', sunPos: [0.72, 0.13] },
    changbai:   { sky: ['#ecf2fa', '#d4e2f0', '#b2c6db'], ground: '#e9eff5', lm: '#394554', cloud: 0.7,  sun: '#fdfdff', sunPos: [0.7, 0.12] },
    sichuan:    { sky: ['#e4ece0', '#cad7c4', '#a4b8a6'], ground: '#bcc8b2', lm: '#313e2e', cloud: 0.95, sun: '#f4f8f0', sunPos: [0.76, 0.15] },
  };

  const HORIZON = 0.62;   // 地平线在图中的位置（母版与运行时共用）

  // ── 颜色工具 ─────────────────────────────────────────────────────────────
  function hex2rgb(h) {
    const s = h.replace('#', '');
    return [parseInt(s.substring(0, 2), 16), parseInt(s.substring(2, 4), 16), parseInt(s.substring(4, 6), 16)];
  }
  function mix(a, b, t) {
    const A = hex2rgb(a), B = hex2rgb(b);
    return `rgb(${Math.round(A[0] + (B[0] - A[0]) * t)},${Math.round(A[1] + (B[1] - A[1]) * t)},${Math.round(A[2] + (B[2] - A[2]) * t)})`;
  }
  function alpha(hex, a) {
    const c = hex2rgb(hex);
    return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
  }

  // ── 通用元件 ─────────────────────────────────────────────────────────────
  function pagoda(ctx, x, y, w, h, col, tiers) {
    ctx.fillStyle = col;
    ctx.fillRect(x - w * 0.66, y - h * 0.05, w * 1.32, h * 0.05);
    for (let i = 0; i < tiers; i++) {
      const t = i / tiers;
      const tw = w * (1 - t * 0.44);
      const y0 = y - h * (t * 0.82 + 0.05);
      const y1 = y - h * ((i + 1) / tiers * 0.82 + 0.05);
      ctx.fillRect(x - tw / 2, y1, tw, y0 - y1);
      // 出檐 + 栏杆
      ctx.fillRect(x - tw * 0.74, y1 - h * 0.020, tw * 1.48, h * 0.020);
      ctx.fillRect(x - tw * 0.52, y1 + (y0 - y1) * 0.55, tw * 1.04, h * 0.006);
      // 每层开一扇小窗
      ctx.save();
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = mix(col, '#ffffff', 0.35);
      ctx.fillRect(x - tw * 0.10, y1 + (y0 - y1) * 0.25, tw * 0.20, (y0 - y1) * 0.34);
      ctx.restore();
    }
    // 塔刹
    ctx.fillRect(x - w * 0.05, y - h * 1.06, w * 0.10, h * 0.18);
    ctx.beginPath(); ctx.arc(x, y - h * 1.08, w * 0.08, 0, Math.PI * 2); ctx.fill();
  }

  function upturnedRoof(ctx, x, y, w, h, col) {
    // 江南坡屋顶：两坡 + 微微起翘的檐角（不是圆顶）
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(x - w * 0.54, y - h * 0.18);            // 左檐角（起翘）
    ctx.quadraticCurveTo(x - w * 0.44, y - h * 0.34, x - w * 0.30, y - h * 0.52);
    ctx.lineTo(x - w * 0.05, y - h);                     // 左坡到脊
    ctx.lineTo(x + w * 0.05, y - h);                     // 脊
    ctx.lineTo(x + w * 0.30, y - h * 0.52);
    ctx.quadraticCurveTo(x + w * 0.44, y - h * 0.34, x + w * 0.54, y - h * 0.18);
    ctx.lineTo(x + w * 0.46, y - h * 0.04);             // 右檐口
    ctx.lineTo(x - w * 0.46, y - h * 0.04);             // 左檐口
    ctx.closePath(); ctx.fill();
    // 屋脊压顶
    ctx.fillRect(x - w * 0.09, y - h * 1.04, w * 0.18, h * 0.07);
  }

  function karst(ctx, x, y, w, h, col, alphaV) {
    ctx.save();
    ctx.globalAlpha = alphaV === undefined ? 1 : alphaV;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(x - w / 2, y);
    ctx.quadraticCurveTo(x - w * 0.46, y - h * 0.55, x - w * 0.16, y - h * 0.88);
    ctx.quadraticCurveTo(x, y - h * 1.06, x + w * 0.16, y - h * 0.88);
    ctx.quadraticCurveTo(x + w * 0.46, y - h * 0.55, x + w / 2, y);
    ctx.closePath(); ctx.fill();
    ctx.restore();
  }

  function coconut(ctx, x, y, s, col) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(x - 3 * s, y);
    ctx.quadraticCurveTo(x - 1 * s, y - 40 * s, x + 1 * s, y - 58 * s);
    ctx.lineTo(x + 3 * s, y);
    ctx.closePath(); ctx.fill();
    for (let i = 0; i < 6; i++) {
      const a = -Math.PI * 0.92 + i * 0.42;
      ctx.beginPath();
      ctx.ellipse(x + Math.cos(a) * 15 * s, y - 58 * s + Math.sin(a) * 9 * s,
        17 * s, 5 * s, a * 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function pine(ctx, x, y, s, col) {
    ctx.fillStyle = col;
    ctx.fillRect(x - 2 * s, y - 12 * s, 4 * s, 12 * s);
    for (let i = 0; i < 3; i++) {
      const w = (34 - i * 8) * s, h = (26 - i * 5) * s;
      const yy = y - 12 * s - i * 16 * s;
      ctx.beginPath();
      ctx.moveTo(x - w / 2, yy); ctx.lineTo(x, yy - h); ctx.lineTo(x + w / 2, yy);
      ctx.closePath(); ctx.fill();
    }
  }

  function yurt(ctx, x, y, s, col) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.ellipse(x, y, 34 * s, 26 * s, 0, Math.PI, 0);
    ctx.fill();
    ctx.fillRect(x - 34 * s, y - 1 * s, 68 * s, 3 * s);
    ctx.fillRect(x - 8 * s, y - 12 * s, 16 * s, 12 * s);
    ctx.fillRect(x + 12 * s, y - 34 * s, 6 * s, 12 * s);
  }

  function banner(ctx, x, y, s, col) {
    ctx.strokeStyle = col; ctx.lineWidth = 2 * s;
    ctx.beginPath();
    ctx.moveTo(x - 34 * s, y - 40 * s);
    ctx.quadraticCurveTo(x, y - 26 * s, x + 34 * s, y - 40 * s);
    ctx.stroke();
    for (let i = 0; i < 6; i++) {
      const t = i / 5;
      const bx = x - 34 * s + 68 * s * t;
      const by = y - 40 * s + 14 * s * (1 - Math.pow(2 * t - 1, 2));
      ctx.fillRect(bx - 4 * s, by, 8 * s, 11 * s);
    }
  }

  // ── 各地地标 ─────────────────────────────────────────────────────────────
  const LANDMARKS = {
    // 海南：椰林 + 海平线 + 帆船
    hainan(ctx, w, h, p, sc, baseY) {
      ctx.fillStyle = alpha(p.lm, 0.30);
      ctx.fillRect(0, baseY - 26 * sc, w, 26 * sc);
      // 远岛
      ctx.fillStyle = alpha(p.lm, 0.18);
      ctx.beginPath();
      ctx.moveTo(w * 0.02, baseY - 26 * sc);
      ctx.quadraticCurveTo(w * 0.10, baseY - 44 * sc, w * 0.20, baseY - 26 * sc);
      ctx.closePath(); ctx.fill();
      // 帆船
      ctx.fillStyle = alpha(p.lm, 0.42);
      ctx.beginPath();
      ctx.moveTo(w * 0.66, baseY - 26 * sc); ctx.lineTo(w * 0.685, baseY - 58 * sc);
      ctx.lineTo(w * 0.72, baseY - 26 * sc); ctx.closePath(); ctx.fill();
      ctx.fillRect(w * 0.64, baseY - 26 * sc, w * 0.10, 4 * sc);
      // 椰林
      coconut(ctx, w * 0.11, baseY + 8 * sc, 1.15 * sc, alpha(p.lm, 0.58));
      coconut(ctx, w * 0.23, baseY + 16 * sc, 0.85 * sc, alpha(p.lm, 0.40));
      coconut(ctx, w * 0.88, baseY + 12 * sc, 1.0 * sc, alpha(p.lm, 0.50));
    },

    // 东海：灯塔 + 防波堤 + 渔船桅杆
    donghai(ctx, w, h, p, sc, baseY) {
      ctx.fillStyle = alpha(p.lm, 0.24);
      ctx.fillRect(0, baseY - 20 * sc, w, 20 * sc);
      // 堤岸石块
      ctx.fillStyle = alpha(p.lm, 0.34);
      for (let i = 0; i < 9; i++) {
        ctx.beginPath();
        ctx.ellipse(w * 0.06 + i * w * 0.11, baseY - 3 * sc, 22 * sc, 8 * sc, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      // 灯塔
      const lx = w * 0.76;
      ctx.fillStyle = alpha(p.lm, 0.56);
      ctx.beginPath();
      ctx.moveTo(lx - 14 * sc, baseY); ctx.lineTo(lx - 8 * sc, baseY - 64 * sc);
      ctx.lineTo(lx + 8 * sc, baseY - 64 * sc); ctx.lineTo(lx + 14 * sc, baseY);
      ctx.closePath(); ctx.fill();
      ctx.fillRect(lx - 13 * sc, baseY - 78 * sc, 26 * sc, 14 * sc);
      ctx.beginPath();
      ctx.moveTo(lx - 13 * sc, baseY - 78 * sc); ctx.lineTo(lx, baseY - 92 * sc);
      ctx.lineTo(lx + 13 * sc, baseY - 78 * sc); ctx.closePath(); ctx.fill();
      // 光柱
      ctx.save();
      ctx.globalAlpha = 0.16; ctx.fillStyle = '#fff7d6';
      ctx.beginPath();
      ctx.moveTo(lx, baseY - 82 * sc);
      ctx.lineTo(lx + 90 * sc, baseY - 120 * sc); ctx.lineTo(lx + 90 * sc, baseY - 50 * sc);
      ctx.closePath(); ctx.fill();
      ctx.restore();
      // 渔船
      ctx.fillStyle = alpha(p.lm, 0.44);
      ctx.fillRect(w * 0.15, baseY - 9 * sc, 2.5 * sc, 48 * sc);
      ctx.beginPath();
      ctx.moveTo(w * 0.10, baseY - 8 * sc); ctx.lineTo(w * 0.22, baseY - 8 * sc);
      ctx.lineTo(w * 0.19, baseY); ctx.lineTo(w * 0.13, baseY); ctx.closePath(); ctx.fill();
    },

    // 江南：白墙黛瓦 + 塔 + 拱桥 + 垂柳
    jiangnan(ctx, w, h, p, sc, baseY) {
      ctx.fillStyle = alpha(p.lm, 0.22);
      ctx.fillRect(0, baseY - 12 * sc, w, 14 * sc);
      // 民居群
      const house = (x, wv, hv, a) => {
        ctx.save(); ctx.globalAlpha = a;
        ctx.fillStyle = mix(p.lm, '#f4f6f4', 0.72);
        ctx.fillRect(x - wv * 0.5, baseY - 12 * sc - hv, wv, hv);
        upturnedRoof(ctx, x, baseY - 12 * sc - hv, wv * 1.22, hv * 0.62, p.lm);
        ctx.restore();
      };
      house(w * 0.14, 92 * sc, 54 * sc, 0.85);
      house(w * 0.27, 68 * sc, 40 * sc, 0.7);
      house(w * 0.83, 80 * sc, 48 * sc, 0.8);
      house(w * 0.93, 58 * sc, 34 * sc, 0.62);
      // 塔
      pagoda(ctx, w * 0.62, baseY - 12 * sc, 30 * sc, 104 * sc, alpha(p.lm, 0.5), 6);
      // 拱桥：桥身 + 拱洞 + 桥面
      ctx.fillStyle = alpha(p.lm, 0.40);
      ctx.beginPath();
      ctx.moveTo(w * 0.32, baseY - 10 * sc);
      ctx.lineTo(w * 0.56, baseY - 10 * sc);
      ctx.lineTo(w * 0.56, baseY - 18 * sc);
      ctx.quadraticCurveTo(w * 0.44, baseY - 40 * sc, w * 0.32, baseY - 18 * sc);
      ctx.closePath(); ctx.fill();
      ctx.fillRect(w * 0.31, baseY - 22 * sc, w * 0.26, 4 * sc);
      // 垂柳：树干 + 树冠 + 垂枝
      ctx.strokeStyle = alpha(p.lm, 0.34); ctx.lineWidth = 4 * sc;
      ctx.beginPath();
      ctx.moveTo(w * 0.72, baseY - 10 * sc);
      ctx.quadraticCurveTo(w * 0.71, baseY - 40 * sc, w * 0.74, baseY - 56 * sc);
      ctx.stroke();
      ctx.fillStyle = alpha(p.lm, 0.30);
      ctx.beginPath(); ctx.ellipse(w * 0.74, baseY - 62 * sc, 26 * sc, 13 * sc, 0, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = alpha(p.lm, 0.26); ctx.lineWidth = 2.4 * sc;
      for (let i = 0; i < 6; i++) {
        const dx = (i - 2.5) * 7 * sc;
        ctx.beginPath();
        ctx.moveTo(w * 0.74 + dx * 0.5, baseY - 66 * sc);
        ctx.quadraticCurveTo(w * 0.74 + dx, baseY - 46 * sc, w * 0.74 + dx * 1.1, baseY - 26 * sc);
        ctx.stroke();
      }
    },

    // 桂林：喀斯特峰林 + 漓江 + 竹筏
    guilin(ctx, w, h, p, sc, baseY) {
      karst(ctx, w * 0.12, baseY, 60 * sc, 96 * sc, alpha(p.lm, 0.22));
      karst(ctx, w * 0.24, baseY, 46 * sc, 68 * sc, alpha(p.lm, 0.30));
      karst(ctx, w * 0.82, baseY, 66 * sc, 110 * sc, alpha(p.lm, 0.34));
      karst(ctx, w * 0.92, baseY, 42 * sc, 60 * sc, alpha(p.lm, 0.24));
      // 江面
      ctx.fillStyle = alpha(p.lm, 0.20);
      ctx.fillRect(0, baseY - 4 * sc, w, 18 * sc);
      // 倒影
      ctx.save();
      ctx.globalAlpha = 0.16; ctx.fillStyle = p.lm;
      ctx.beginPath();
      ctx.moveTo(w * 0.82 - 33 * sc, baseY + 14 * sc);
      ctx.lineTo(w * 0.82 + 33 * sc, baseY + 14 * sc);
      ctx.lineTo(w * 0.82 + 20 * sc, baseY + 44 * sc);
      ctx.lineTo(w * 0.82 - 20 * sc, baseY + 44 * sc);
      ctx.closePath(); ctx.fill();
      ctx.restore();
      // 竹筏
      ctx.fillStyle = alpha(p.lm, 0.5);
      ctx.fillRect(w * 0.38, baseY - 5 * sc, 46 * sc, 4 * sc);
      ctx.fillRect(w * 0.56, baseY - 19 * sc, 2.5 * sc, 15 * sc);
      ctx.beginPath();
      ctx.moveTo(w * 0.585, baseY - 19 * sc); ctx.lineTo(w * 0.635, baseY - 7 * sc);
      ctx.lineTo(w * 0.585, baseY - 7 * sc); ctx.closePath(); ctx.fill();
    },

    // 华北：粮仓圆囤 + 麦垛 + 电线杆
    huabei(ctx, w, h, p, sc, baseY) {
      // 圆囤
      ctx.fillStyle = alpha(p.lm, 0.34);
      ctx.beginPath(); ctx.ellipse(w * 0.70, baseY - 26 * sc, 30 * sc, 28 * sc, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath();
      ctx.moveTo(w * 0.70 - 30 * sc, baseY - 26 * sc);
      ctx.lineTo(w * 0.70, baseY - 54 * sc);
      ctx.lineTo(w * 0.70 + 30 * sc, baseY - 26 * sc); ctx.closePath(); ctx.fill();
      ctx.save(); ctx.globalAlpha = 0.35; ctx.fillStyle = mix(p.lm, '#ffffff', 0.4);
      ctx.fillRect(w * 0.70 - 30 * sc, baseY - 26 * sc, 60 * sc, 4 * sc); ctx.restore();
      // 麦垛
      ctx.fillStyle = alpha(p.lm, 0.30);
      ctx.beginPath(); ctx.ellipse(w * 0.20, baseY - 16 * sc, 24 * sc, 18 * sc, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(w * 0.30, baseY - 10 * sc, 15 * sc, 12 * sc, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(w * 0.40, baseY - 7 * sc, 10 * sc, 8 * sc, 0, 0, Math.PI * 2); ctx.fill();
      // 电线杆 + 电线
      ctx.fillStyle = alpha(p.lm, 0.44);
      ctx.fillRect(w * 0.50, baseY - 60 * sc, 3.5 * sc, 60 * sc);
      ctx.fillRect(w * 0.50 - 12 * sc, baseY - 55 * sc, 27 * sc, 3 * sc);
      ctx.strokeStyle = alpha(p.lm, 0.26); ctx.lineWidth = 1.6 * sc;
      ctx.beginPath();
      ctx.moveTo(w * 0.42, baseY - 52 * sc); ctx.quadraticCurveTo(w * 0.50, baseY - 46 * sc, w * 0.58, baseY - 52 * sc);
      ctx.stroke();
    },

    // 西北：莫高窟崖壁 + 佛塔 + 胡杨 + 沙丘
    xibei(ctx, w, h, p, sc, baseY) {
      ctx.fillStyle = alpha(p.lm, 0.14);
      ctx.beginPath();
      ctx.moveTo(0, baseY);
      ctx.quadraticCurveTo(w * 0.30, baseY - 40 * sc, w * 0.62, baseY - 8 * sc);
      ctx.quadraticCurveTo(w * 0.84, baseY + 10 * sc, w, baseY);
      ctx.closePath(); ctx.fill();
      // 崖壁 + 洞窟
      ctx.fillStyle = alpha(p.lm, 0.32);
      ctx.beginPath();
      ctx.moveTo(w * 0.06, baseY);
      ctx.lineTo(w * 0.08, baseY - 66 * sc);
      ctx.quadraticCurveTo(w * 0.18, baseY - 74 * sc, w * 0.30, baseY - 66 * sc);
      ctx.lineTo(w * 0.30, baseY);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = alpha(p.lm, 0.52);
      for (let r = 0; r < 4; r++) for (let c = 0; c < 5; c++) {
        ctx.beginPath();
        ctx.arc(w * 0.11 + c * 20 * sc, baseY - 52 * sc + r * 15 * sc, 6 * sc, Math.PI, 0);
        ctx.fill();
      }
      // 佛塔
      ctx.fillStyle = alpha(p.lm, 0.46);
      ctx.beginPath();
      ctx.moveTo(w * 0.66, baseY); ctx.lineTo(w * 0.66, baseY - 34 * sc);
      ctx.quadraticCurveTo(w * 0.66, baseY - 46 * sc, w * 0.73, baseY - 48 * sc);
      ctx.quadraticCurveTo(w * 0.80, baseY - 46 * sc, w * 0.80, baseY - 34 * sc);
      ctx.lineTo(w * 0.80, baseY); ctx.closePath(); ctx.fill();
      ctx.fillRect(w * 0.72, baseY - 60 * sc, 3 * sc, 14 * sc);
      // 胡杨
      ctx.fillStyle = alpha(p.lm, 0.40);
      ctx.fillRect(w * 0.89, baseY - 38 * sc, 3.5 * sc, 38 * sc);
      ctx.beginPath(); ctx.arc(w * 0.91, baseY - 46 * sc, 16 * sc, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(w * 0.86, baseY - 34 * sc, 11 * sc, 0, Math.PI * 2); ctx.fill();
    },

    // 内蒙古：蒙古包 + 经幡 + 敖包
    neimenggu(ctx, w, h, p, sc, baseY) {
      yurt(ctx, w * 0.26, baseY, 1.25 * sc, alpha(p.lm, 0.48));
      yurt(ctx, w * 0.44, baseY + 6 * sc, 0.8 * sc, alpha(p.lm, 0.32));
      banner(ctx, w * 0.64, baseY, 1.1 * sc, alpha(p.lm, 0.42));
      ctx.fillStyle = alpha(p.lm, 0.48);
      ctx.beginPath();
      ctx.moveTo(w * 0.86, baseY); ctx.quadraticCurveTo(w * 0.88, baseY - 30 * sc, w * 0.89, baseY - 34 * sc);
      ctx.quadraticCurveTo(w * 0.90, baseY - 30 * sc, w * 0.92, baseY); ctx.closePath(); ctx.fill();
      ctx.fillRect(w * 0.885, baseY - 44 * sc, 2.5 * sc, 12 * sc);
    },

    // 青藏：布达拉宫 + 经幡 + 雪峰
    qingzang(ctx, w, h, p, sc, baseY) {
      ctx.fillStyle = alpha(p.lm, 0.16);
      ctx.beginPath();
      ctx.moveTo(w * 0.02, baseY); ctx.lineTo(w * 0.13, baseY - 84 * sc); ctx.lineTo(w * 0.25, baseY); ctx.closePath(); ctx.fill();
      ctx.beginPath();
      ctx.moveTo(w * 0.78, baseY); ctx.lineTo(w * 0.89, baseY - 70 * sc); ctx.lineTo(w * 1.0, baseY); ctx.closePath(); ctx.fill();
      // 布达拉宫：阶梯白墙 + 红顶
      ctx.fillStyle = alpha(p.lm, 0.40);
      ctx.fillRect(w * 0.34, baseY - 36 * sc, 104 * sc, 36 * sc);
      ctx.fillRect(w * 0.43, baseY - 58 * sc, 62 * sc, 22 * sc);
      ctx.fillRect(w * 0.50, baseY - 76 * sc, 34 * sc, 18 * sc);
      ctx.fillStyle = alpha(p.lm, 0.60);
      ctx.fillRect(w * 0.32, baseY - 39 * sc, 108 * sc, 6 * sc);
      ctx.fillRect(w * 0.41, baseY - 61 * sc, 66 * sc, 5 * sc);
      ctx.fillRect(w * 0.48, baseY - 79 * sc, 38 * sc, 5 * sc);
      // 窗
      ctx.save(); ctx.globalAlpha = 0.4; ctx.fillStyle = mix(p.lm, '#ffffff', 0.4);
      for (let i = 0; i < 7; i++) ctx.fillRect(w * 0.38 + i * 14 * sc, baseY - 26 * sc, 6 * sc, 11 * sc);
      ctx.restore();
      banner(ctx, w * 0.19, baseY, 1.0 * sc, alpha(p.lm, 0.40));
    },

    // 长白山：天池 + 雪峰 + 冷杉
    changbai(ctx, w, h, p, sc, baseY) {
      ctx.fillStyle = alpha(p.lm, 0.14);
      ctx.beginPath();
      ctx.moveTo(w * 0.0, baseY); ctx.lineTo(w * 0.12, baseY - 92 * sc);
      ctx.lineTo(w * 0.26, baseY - 22 * sc); ctx.closePath(); ctx.fill();
      ctx.beginPath();
      ctx.moveTo(w * 0.72, baseY); ctx.lineTo(w * 0.85, baseY - 78 * sc);
      ctx.lineTo(w * 0.98, baseY); ctx.closePath(); ctx.fill();
      // 天池
      ctx.fillStyle = alpha(p.lm, 0.20);
      ctx.fillRect(0, baseY - 6 * sc, w, 22 * sc);
      pine(ctx, w * 0.30, baseY - 2 * sc, 1.0 * sc, alpha(p.lm, 0.42));
      pine(ctx, w * 0.41, baseY + 4 * sc, 0.7 * sc, alpha(p.lm, 0.30));
      pine(ctx, w * 0.62, baseY, 0.8 * sc, alpha(p.lm, 0.36));
    },

    // 四川：都江堰鱼嘴 + 宝瓶口 + 塔 + 竹林
    sichuan(ctx, w, h, p, sc, baseY) {
      ctx.fillStyle = alpha(p.lm, 0.16);
      ctx.beginPath();
      ctx.moveTo(w * 0.26, baseY); ctx.quadraticCurveTo(w * 0.42, baseY - 60 * sc, w * 0.58, baseY);
      ctx.closePath(); ctx.fill();
      // 鱼嘴
      ctx.fillStyle = alpha(p.lm, 0.44);
      ctx.beginPath();
      ctx.moveTo(w * 0.48, baseY); ctx.lineTo(w * 0.48, baseY - 18 * sc);
      ctx.lineTo(w * 0.59, baseY - 9 * sc); ctx.lineTo(w * 0.59, baseY); ctx.closePath(); ctx.fill();
      // 宝瓶口
      ctx.fillRect(w * 0.24, baseY - 24 * sc, 18 * sc, 24 * sc);
      ctx.fillRect(w * 0.20, baseY - 28 * sc, 26 * sc, 5 * sc);
      // 塔
      pagoda(ctx, w * 0.70, baseY, 26 * sc, 84 * sc, alpha(p.lm, 0.44), 5);
      // 廊桥
      ctx.strokeStyle = alpha(p.lm, 0.36); ctx.lineWidth = 4 * sc;
      ctx.beginPath();
      ctx.moveTo(w * 0.78, baseY - 6 * sc); ctx.quadraticCurveTo(w * 0.86, baseY - 24 * sc, w * 0.94, baseY - 6 * sc);
      ctx.stroke();
      // 竹林
      ctx.fillStyle = alpha(p.lm, 0.34);
      for (let i = 0; i < 7; i++) {
        const bx = w * 0.05 + i * 8 * sc;
        ctx.fillRect(bx, baseY - 44 * sc - i * 4 * sc, 3 * sc, 44 * sc + i * 4 * sc);
      }
    },
  };

  // ── 云 ───────────────────────────────────────────────────────────────────
  function cloud(ctx, x, y, r, alphaV) {
    ctx.save();
    ctx.globalAlpha = alphaV;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.arc(x + r * 0.9, y + 5, r * 0.82, 0, Math.PI * 2);
    ctx.arc(x - r * 0.9, y + 7, r * 0.72, 0, Math.PI * 2);
    ctx.arc(x + r * 0.4, y - r * 0.7, r * 0.86, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // ── 地面纹理 ─────────────────────────────────────────────────────────────
  function groundTexture(ctx, w, h, p, baseY, sc, key) {
    ctx.save();
    if (key === 'grass') {
      ctx.strokeStyle = alpha(p.lm, 0.22); ctx.lineWidth = 2 * sc;
      for (let i = 0; i < 90; i++) {
        const x = (i * 137.5) % w, y = baseY + ((i * 53) % 100) / 100 * (h - baseY);
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 2 * sc, y - 7 * sc); ctx.stroke();
      }
    } else if (key === 'sand') {
      ctx.strokeStyle = alpha(p.lm, 0.16); ctx.lineWidth = 2.4 * sc;
      for (let i = 0; i < 7; i++) {
        const y = baseY + 24 * sc + i * 26 * sc;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.quadraticCurveTo(w * 0.5, y - 16 * sc, w, y + 4 * sc);
        ctx.stroke();
      }
    } else if (key === 'snow') {
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      for (let i = 0; i < 40; i++) {
        const x = (i * 197.3) % w, y = baseY + ((i * 71) % 100) / 100 * (h - baseY);
        ctx.beginPath(); ctx.ellipse(x, y, 26 * sc, 7 * sc, 0, 0, Math.PI * 2); ctx.fill();
      }
    } else if (key === 'water') {
      ctx.strokeStyle = alpha(p.lm, 0.14); ctx.lineWidth = 2 * sc;
      for (let i = 0; i < 10; i++) {
        const y = baseY + 10 * sc + i * 20 * sc;
        ctx.beginPath();
        ctx.moveTo(w * 0.05, y);
        ctx.bezierCurveTo(w * 0.3, y - 8 * sc, w * 0.6, y + 8 * sc, w * 0.95, y);
        ctx.stroke();
      }
    } else if (key === 'field') {
      ctx.strokeStyle = alpha(p.lm, 0.18); ctx.lineWidth = 2.2 * sc;
      for (let i = 0; i < 9; i++) {
        const y = baseY + 18 * sc + i * 24 * sc;
        ctx.beginPath();
        ctx.moveTo(0, y); ctx.quadraticCurveTo(w * 0.5, y - 10 * sc, w, y + 2 * sc);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  const GROUND_KIND = {
    hainan: 'sand', donghai: 'water', jiangnan: 'water', guilin: 'water',
    huabei: 'field', xibei: 'sand', neimenggu: 'grass', qingzang: 'rock',
    changbai: 'snow', sichuan: 'grass',
  };

  /** 画一整幅背景插画（不含战斗区压暗，那是运行时叠加） */
  function drawBackdrop(ctx, w, h, level) {
    const p = PAL[level && level.id] || PAL.hainan;
    const baseY = h * HORIZON;
    // 地标基线略高于地平线，避免剪影被地面裁掉
    const sc = (w / 1440) * 3.15;      // 以 1440 宽为设计基准

    // 天空
    const sky = ctx.createLinearGradient(0, 0, 0, baseY + h * 0.05);
    sky.addColorStop(0, p.sky[0]);
    sky.addColorStop(0.55, p.sky[1]);
    sky.addColorStop(1, p.sky[2]);
    ctx.fillStyle = sky; ctx.fillRect(0, 0, w, baseY + h * 0.05);

    // 光源
    if (p.sun) {
      const sx = p.sunPos[0] * w, sy = p.sunPos[1] * h, sr = 46 * sc;
      ctx.save();
      const hg = ctx.createRadialGradient(sx, sy, sr * 0.2, sx, sy, sr * 2.4);
      hg.addColorStop(0, alpha(p.sun, 0.42));
      hg.addColorStop(1, alpha(p.sun, 0));
      ctx.fillStyle = hg;
      ctx.beginPath(); ctx.arc(sx, sy, sr * 2.4, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 0.85; ctx.fillStyle = p.sun;
      ctx.beginPath(); ctx.arc(sx, sy, sr, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    // 云
    const clouds = [[0.16, 0.12, 40], [0.44, 0.07, 30], [0.72, 0.13, 36], [0.9, 0.06, 24]];
    clouds.forEach((c, i) => {
      cloud(ctx, c[0] * w, c[1] * h, c[2] * sc, p.cloud * (i % 2 ? 0.7 : 0.95));
    });

    // 远山
    ctx.fillStyle = alpha(p.lm, 0.12);
    ctx.beginPath();
    ctx.moveTo(0, baseY);
    for (let i = 0; i <= 12; i++) {
      const x = (i / 12) * w;
      ctx.lineTo(x, baseY - Math.abs(Math.sin(i * 0.9 + 0.4)) * 46 * sc);
    }
    ctx.lineTo(w, baseY + 4); ctx.lineTo(0, baseY + 4); ctx.closePath(); ctx.fill();

    // 中景低频带：沿地平线的树丛/岩石剪影（避开画面中央，保持通透）
    ctx.fillStyle = alpha(p.lm, 0.13);
    for (let i = 0; i < 26; i++) {
      const x = (i * 91.7) % w;
      if (x > w * 0.34 && x < w * 0.66) continue;      // 中央留空
      const r = (14 + ((i * 37) % 22)) * sc;
      ctx.beginPath();
      ctx.ellipse(x, baseY + 2 * sc, r * 1.5, r * 0.75, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // 地标
    const lm = LANDMARKS[level && level.id] || LANDMARKS.hainan;
    lm(ctx, w, h, p, sc, baseY);

    // 地面
    const gg = ctx.createLinearGradient(0, baseY - 6, 0, h);
    gg.addColorStop(0, mix(p.ground, '#ffffff', 0.26));
    gg.addColorStop(0.35, p.ground);
    gg.addColorStop(1, mix(p.ground, '#16202c', 0.34));
    ctx.fillStyle = gg; ctx.fillRect(0, baseY - 6, w, h - baseY + 6);

    groundTexture(ctx, w, h, p, baseY, sc, GROUND_KIND[level && level.id] || 'field');
  }

  global.MF = global.MF || {};
  global.MF.BackdropArt = { drawBackdrop, PAL, HORIZON, GROUND_KIND };
})(typeof window !== 'undefined' ? window : globalThis);
