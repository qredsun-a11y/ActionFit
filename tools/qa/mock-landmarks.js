/**
 * mock-landmarks.js —— 【方案原型·未接入产品】按地区地标的关卡背景
 * ---------------------------------------------------------------------------
 * 这是给「关卡背景改用地标建筑」这一需求做的**可评审原型**：
 *   - 每关一套低饱和天空/地面配色（战斗区饱和度 ≤ 0.35）；
 *   - 用各地真实地标替换当前通用的「卡通都市天际线」；
 *   - 地标只出现在上半部与左右边带，中央战斗区保持安静；
 *   - 战斗区加一层径向柔化（压亮度/降饱和），让青色奖励点跳出来。
 *
 * 本文件**不参与产品运行**，仅由 tools/qa/mock-level-landmarks.cjs 注入页面渲染。
 * 方案确认后，绘制逻辑会移植进 js/scenes.js（结构一致，接口对齐）。
 */
(function (global) {
  'use strict';

  // ── 每关配色：天空三段 + 地面 + 地标剪影色 ──────────────────────────────
  //   原则：① 天空保持明亮饱和（MovePlay 风格），但把**地平线以下**压暗降饱和；
  //        ② 地标用深色剪影，与亮天空形成清晰轮廓；
  //        ③ 地面用地区专属色（沙/草/雪/水），让「站在哪儿」一眼可辨。
  const PAL = {
    hainan:     { sky: ['#c9ece6', '#8fd2dd', '#57a9c6'], ground: '#e8d8ab', lm: '#1f4a55', cloud: 0.85 },
    donghai:    { sky: ['#fbe1e8', '#f6b3c4', '#8f8fd0'], ground: '#d5dce4', lm: '#2c3350', cloud: 0.75 },
    jiangnan:   { sky: ['#e8ecea', '#cbd4ce', '#a9b6b0'], ground: '#b9c6bd', lm: '#2f3c3c', cloud: 0.95 },
    guilin:     { sky: ['#e4f0e8', '#c3dfcd', '#8fbfa6'], ground: '#a8c4b2', lm: '#26483f', cloud: 0.7 },
    huabei:     { sky: ['#fdf0d4', '#f2dda4', '#d9b878'], ground: '#dcbf7a', lm: '#4a3d21', cloud: 0.5 },
    xibei:      { sky: ['#fbe9d2', '#f0cfa2', '#dda875'], ground: '#e0ba86', lm: '#4b3324', cloud: 0.35 },
    neimenggu:  { sky: ['#e2f0d9', '#c5dcb2', '#9cc487'], ground: '#b6ca8c', lm: '#2f4430', cloud: 0.55 },
    qingzang:   { sky: ['#ddeaf6', '#bcd2e6', '#93aec9'], ground: '#ccd9e4', lm: '#2b3646', cloud: 0.8 },
    changbai:   { sky: ['#eaf1f9', '#d1dfee', '#b1c5da'], ground: '#e6edf4', lm: '#3b4757', cloud: 0.65 },
    sichuan:    { sky: ['#e2eade', '#c7d4c2', '#a3b7a4'], ground: '#b9c6b0', lm: '#33402f', cloud: 0.9 },
  };

  // ── 配色工具 ─────────────────────────────────────────────────────────────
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

  // ── 地标绘制基元 ─────────────────────────────────────────────────────────
  function pagoda(ctx, x, y, w, h, col, tiers) {
    // 砖塔：台基 + 逐层收分的塔身 + 塔刹
    ctx.fillStyle = col;
    ctx.fillRect(x - w * 0.62, y - h * 0.06, w * 1.24, h * 0.06);
    for (let i = 0; i < tiers; i++) {
      const t = i / tiers;
      const tw = w * (1 - t * 0.42);
      const y0 = y - h * (t * 0.82 + 0.06);
      const y1 = y - h * ((i + 1) / tiers * 0.82 + 0.06);
      ctx.fillRect(x - tw / 2, y1, tw, y0 - y1);
      // 出檐
      ctx.fillRect(x - tw * 0.72, y1 - h * 0.018, tw * 1.44, h * 0.018);
    }
    ctx.fillRect(x - w * 0.05, y - h * 1.02, w * 0.1, h * 0.17);
  }

  function upturnedRoof(ctx, x, y, w, h, col) {
    // 江南坡屋顶（两端起翘）
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(x - w / 2, y);
    ctx.quadraticCurveTo(x - w * 0.34, y - h * 0.5, x - w * 0.12, y - h * 0.82);
    ctx.quadraticCurveTo(x, y - h * 1.0, x + w * 0.12, y - h * 0.82);
    ctx.quadraticCurveTo(x + w * 0.34, y - h * 0.5, x + w / 2, y);
    ctx.closePath(); ctx.fill();
    ctx.fillRect(x - w * 0.42, y, w * 0.84, h * 0.18);
  }

  function karst(ctx, x, y, w, h, col) {
    // 喀斯特峰：底部略宽、顶部浑圆
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(x - w / 2, y);
    ctx.quadraticCurveTo(x - w * 0.46, y - h * 0.55, x - w * 0.16, y - h * 0.88);
    ctx.quadraticCurveTo(x, y - h * 1.06, x + w * 0.16, y - h * 0.88);
    ctx.quadraticCurveTo(x + w * 0.46, y - h * 0.55, x + w / 2, y);
    ctx.closePath(); ctx.fill();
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
    // 冷杉/松：三角层叠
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
    // 蒙古包：椭圆穹顶 + 门廊 + 烟囱
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.ellipse(x, y, 34 * s, 26 * s, 0, Math.PI, 0);
    ctx.fill();
    ctx.fillRect(x - 34 * s, y - 1 * s, 68 * s, 3 * s);
    ctx.fillRect(x - 8 * s, y - 12 * s, 16 * s, 12 * s);
    ctx.fillRect(x + 12 * s, y - 34 * s, 6 * s, 12 * s);
  }

  function banner(ctx, x, y, s, col) {
    // 经幡：一条挂绳 + 若干小旗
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
    hainan(ctx, w, h, p, sc, horizon) {
      const baseY = horizon;
      ctx.fillStyle = alpha(p.lm, 0.30);
      // 远海
      ctx.fillRect(0, baseY - 26 * sc, w, 26 * sc);
      // 帆船
      ctx.beginPath();
      ctx.moveTo(w * 0.68, baseY - 26 * sc); ctx.lineTo(w * 0.70, baseY - 54 * sc);
      ctx.lineTo(w * 0.73, baseY - 26 * sc); ctx.closePath(); ctx.fill();
      // 椰林
      coconut(ctx, w * 0.12, baseY, 1.0 * sc, alpha(p.lm, 0.55));
      coconut(ctx, w * 0.22, baseY + 6 * sc, 0.78 * sc, alpha(p.lm, 0.40));
      coconut(ctx, w * 0.86, baseY + 4 * sc, 0.9 * sc, alpha(p.lm, 0.48));
    },

    // 东海：灯塔 + 防波堤 + 渔船桅杆
    donghai(ctx, w, h, p, sc, horizon) {
      const baseY = horizon;
      ctx.fillStyle = alpha(p.lm, 0.26);
      ctx.fillRect(0, baseY - 18 * sc, w, 18 * sc);
      // 灯塔
      const lx = w * 0.78;
      ctx.beginPath();
      ctx.moveTo(lx - 13 * sc, baseY); ctx.lineTo(lx - 8 * sc, baseY - 62 * sc);
      ctx.lineTo(lx + 8 * sc, baseY - 62 * sc); ctx.lineTo(lx + 13 * sc, baseY);
      ctx.closePath(); ctx.fill();
      ctx.fillRect(lx - 12 * sc, baseY - 74 * sc, 24 * sc, 12 * sc);
      ctx.beginPath();
      ctx.moveTo(lx - 12 * sc, baseY - 74 * sc); ctx.lineTo(lx, baseY - 86 * sc);
      ctx.lineTo(lx + 12 * sc, baseY - 74 * sc); ctx.closePath(); ctx.fill();
      // 渔船桅杆
      ctx.fillRect(w * 0.18, baseY - 46 * sc, 2.5 * sc, 46 * sc);
      ctx.beginPath();
      ctx.moveTo(w * 0.13, baseY - 8 * sc); ctx.lineTo(w * 0.24, baseY - 8 * sc);
      ctx.lineTo(w * 0.21, baseY); ctx.lineTo(w * 0.16, baseY); ctx.closePath(); ctx.fill();
    },

    // 江南：白墙黛瓦 + 塔 + 拱桥 + 柳
    jiangnan(ctx, w, h, p, sc, horizon) {
      const baseY = horizon;
      ctx.fillStyle = alpha(p.lm, 0.24);
      // 水面
      ctx.fillRect(0, baseY - 10 * sc, w, 12 * sc);
      // 民居
      upturnedRoof(ctx, w * 0.20, baseY - 10 * sc, 66 * sc, 26 * sc, alpha(p.lm, 0.42));
      ctx.fillStyle = alpha(p.lm, 0.34);
      ctx.fillRect(w * 0.20 - 27 * sc, baseY - 10 * sc + 4 * sc, 54 * sc, 16 * sc);
      upturnedRoof(ctx, w * 0.34, baseY - 8 * sc, 48 * sc, 20 * sc, alpha(p.lm, 0.36));
      // 塔
      pagoda(ctx, w * 0.60, baseY - 10 * sc, 26 * sc, 96 * sc, alpha(p.lm, 0.46), 6);
      // 拱桥
      ctx.strokeStyle = alpha(p.lm, 0.40); ctx.lineWidth = 6 * sc;
      ctx.beginPath();
      ctx.arc(w * 0.45, baseY - 2 * sc, 34 * sc, Math.PI, 0);
      ctx.stroke();
      // 柳
      ctx.strokeStyle = alpha(p.lm, 0.34); ctx.lineWidth = 2.5 * sc;
      ctx.beginPath(); ctx.moveTo(w * 0.88, baseY - 6 * sc);
      ctx.quadraticCurveTo(w * 0.86, baseY - 34 * sc, w * 0.90, baseY - 44 * sc); ctx.stroke();
    },

    // 桂林：峰林 + 漓江 + 竹筏
    guilin(ctx, w, h, p, sc, horizon) {
      const baseY = horizon;
      ctx.fillStyle = alpha(p.lm, 0.18);
      karst(ctx, w * 0.14, baseY, 54 * sc, 88 * sc, alpha(p.lm, 0.20));
      karst(ctx, w * 0.26, baseY, 44 * sc, 66 * sc, alpha(p.lm, 0.26));
      ctx.fillStyle = alpha(p.lm, 0.30);
      karst(ctx, w * 0.80, baseY, 62 * sc, 104 * sc, alpha(p.lm, 0.30));
      karst(ctx, w * 0.90, baseY, 40 * sc, 58 * sc, alpha(p.lm, 0.22));
      // 江面
      ctx.fillStyle = alpha(p.lm, 0.22);
      ctx.fillRect(0, baseY - 4 * sc, w, 16 * sc);
      // 竹筏
      ctx.fillRect(w * 0.40, baseY - 4 * sc, 40 * sc, 3 * sc);
      ctx.fillRect(w * 0.56, baseY - 16 * sc, 2 * sc, 13 * sc);
      ctx.beginPath();
      ctx.moveTo(w * 0.58, baseY - 16 * sc); ctx.lineTo(w * 0.62, baseY - 6 * sc); ctx.closePath(); ctx.fill();
    },

    // 华北：粮仓圆囤 + 麦垛 + 电线杆 + 麦田
    huabei(ctx, w, h, p, sc, horizon) {
      const baseY = horizon;
      ctx.fillStyle = alpha(p.lm, 0.30);
      // 圆囤
      ctx.beginPath(); ctx.ellipse(w * 0.72, baseY - 22 * sc, 26 * sc, 24 * sc, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.moveTo(w * 0.72 - 26 * sc, baseY - 22 * sc);
      ctx.lineTo(w * 0.72, baseY - 46 * sc); ctx.lineTo(w * 0.72 + 26 * sc, baseY - 22 * sc); ctx.closePath(); ctx.fill();
      // 麦垛
      ctx.beginPath(); ctx.ellipse(w * 0.22, baseY - 14 * sc, 20 * sc, 16 * sc, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(w * 0.30, baseY - 9 * sc, 13 * sc, 11 * sc, 0, 0, Math.PI * 2); ctx.fill();
      // 电线杆
      ctx.fillRect(w * 0.46, baseY - 54 * sc, 3 * sc, 54 * sc);
      ctx.fillRect(w * 0.46 - 10 * sc, baseY - 50 * sc, 23 * sc, 2.5 * sc);
    },

    // 西北：莫高窟崖壁 + 佛塔 + 胡杨 + 沙丘
    xibei(ctx, w, h, p, sc, horizon) {
      const baseY = horizon;
      // 沙丘
      ctx.fillStyle = alpha(p.lm, 0.16);
      ctx.beginPath();
      ctx.moveTo(0, baseY);
      ctx.quadraticCurveTo(w * 0.3, baseY - 34 * sc, w * 0.62, baseY - 6 * sc);
      ctx.quadraticCurveTo(w * 0.82, baseY + 8 * sc, w, baseY);
      ctx.closePath(); ctx.fill();
      // 崖壁 + 洞窟
      ctx.fillStyle = alpha(p.lm, 0.34);
      ctx.fillRect(w * 0.10, baseY - 58 * sc, 96 * sc, 58 * sc);
      ctx.fillStyle = alpha(p.lm, 0.50);
      for (let r = 0; r < 3; r++) for (let c = 0; c < 5; c++) {
        ctx.beginPath();
        ctx.arc(w * 0.10 + 12 * sc + c * 19 * sc, baseY - 44 * sc + r * 16 * sc, 5.5 * sc, Math.PI, 0);
        ctx.fill();
      }
      // 佛塔
      ctx.fillStyle = alpha(p.lm, 0.42);
      ctx.beginPath();
      ctx.moveTo(w * 0.66, baseY); ctx.lineTo(w * 0.66, baseY - 30 * sc);
      ctx.quadraticCurveTo(w * 0.66, baseY - 40 * sc, w * 0.72, baseY - 42 * sc);
      ctx.quadraticCurveTo(w * 0.78, baseY - 40 * sc, w * 0.78, baseY - 30 * sc);
      ctx.lineTo(w * 0.78, baseY); ctx.closePath(); ctx.fill();
      // 胡杨
      ctx.fillStyle = alpha(p.lm, 0.38);
      ctx.fillRect(w * 0.88, baseY - 34 * sc, 3 * sc, 34 * sc);
      ctx.beginPath(); ctx.arc(w * 0.90, baseY - 40 * sc, 14 * sc, 0, Math.PI * 2); ctx.fill();
    },

    // 内蒙古：蒙古包 + 经幡 + 敖包
    neimenggu(ctx, w, h, p, sc, horizon) {
      const baseY = horizon;
      yurt(ctx, w * 0.30, baseY, 1.15 * sc, alpha(p.lm, 0.44));
      yurt(ctx, w * 0.46, baseY + 4 * sc, 0.75 * sc, alpha(p.lm, 0.30));
      banner(ctx, w * 0.66, baseY, 1.0 * sc, alpha(p.lm, 0.40));
      // 敖包
      ctx.fillStyle = alpha(p.lm, 0.46);
      ctx.beginPath();
      ctx.moveTo(w * 0.84, baseY); ctx.quadraticCurveTo(w * 0.86, baseY - 26 * sc, w * 0.87, baseY - 30 * sc);
      ctx.quadraticCurveTo(w * 0.88, baseY - 26 * sc, w * 0.90, baseY); ctx.closePath(); ctx.fill();
    },

    // 青藏：布达拉宫 + 经幡 + 雪峰
    qingzang(ctx, w, h, p, sc, horizon) {
      const baseY = horizon;
      // 雪峰
      ctx.fillStyle = alpha(p.lm, 0.16);
      ctx.beginPath();
      ctx.moveTo(w * 0.04, baseY); ctx.lineTo(w * 0.14, baseY - 78 * sc); ctx.lineTo(w * 0.24, baseY); ctx.closePath(); ctx.fill();
      ctx.beginPath();
      ctx.moveTo(w * 0.80, baseY); ctx.lineTo(w * 0.90, baseY - 64 * sc); ctx.lineTo(w * 1.0, baseY); ctx.closePath(); ctx.fill();
      // 布达拉宫：阶梯白墙
      ctx.fillStyle = alpha(p.lm, 0.42);
      ctx.fillRect(w * 0.36, baseY - 34 * sc, 96 * sc, 34 * sc);
      ctx.fillRect(w * 0.44, baseY - 54 * sc, 58 * sc, 20 * sc);
      ctx.fillRect(w * 0.50, baseY - 70 * sc, 32 * sc, 16 * sc);
      // 宫顶
      ctx.fillStyle = alpha(p.lm, 0.56);
      ctx.fillRect(w * 0.48, baseY - 74 * sc, 36 * sc, 5 * sc);
      ctx.fillRect(w * 0.52, baseY - 82 * sc, 26 * sc, 4 * sc);
      banner(ctx, w * 0.22, baseY, 0.9 * sc, alpha(p.lm, 0.38));
    },

    // 长白山：天池 + 雪峰 + 冷杉
    changbai(ctx, w, h, p, sc, horizon) {
      const baseY = horizon;
      ctx.fillStyle = alpha(p.lm, 0.16);
      ctx.beginPath();
      ctx.moveTo(w * 0.02, baseY); ctx.lineTo(w * 0.13, baseY - 86 * sc);
      ctx.lineTo(w * 0.26, baseY - 20 * sc); ctx.closePath(); ctx.fill();
      ctx.beginPath();
      ctx.moveTo(w * 0.74, baseY); ctx.lineTo(w * 0.86, baseY - 72 * sc);
      ctx.lineTo(w * 0.98, baseY); ctx.closePath(); ctx.fill();
      // 天池
      ctx.fillStyle = alpha(p.lm, 0.24);
      ctx.fillRect(0, baseY - 6 * sc, w, 20 * sc);
      pine(ctx, w * 0.32, baseY - 2 * sc, 0.9 * sc, alpha(p.lm, 0.40));
      pine(ctx, w * 0.42, baseY + 2 * sc, 0.65 * sc, alpha(p.lm, 0.30));
      pine(ctx, w * 0.62, baseY, 0.75 * sc, alpha(p.lm, 0.34));
    },

    // 四川：都江堰鱼嘴 + 宝瓶口 + 塔 + 竹林
    sichuan(ctx, w, h, p, sc, horizon) {
      const baseY = horizon;
      // 山与鱼嘴
      ctx.fillStyle = alpha(p.lm, 0.18);
      ctx.beginPath();
      ctx.moveTo(w * 0.30, baseY); ctx.quadraticCurveTo(w * 0.42, baseY - 54 * sc, w * 0.56, baseY);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = alpha(p.lm, 0.40);
      ctx.beginPath();
      ctx.moveTo(w * 0.50, baseY); ctx.lineTo(w * 0.50, baseY - 16 * sc);
      ctx.lineTo(w * 0.60, baseY - 8 * sc); ctx.lineTo(w * 0.60, baseY); ctx.closePath(); ctx.fill();
      // 宝瓶口
      ctx.fillRect(w * 0.26, baseY - 22 * sc, 16 * sc, 22 * sc);
      // 塔
      pagoda(ctx, w * 0.70, baseY, 22 * sc, 74 * sc, alpha(p.lm, 0.42), 5);
      // 竹林
      ctx.fillStyle = alpha(p.lm, 0.34);
      for (let i = 0; i < 5; i++) {
        const bx = w * 0.08 + i * 7 * sc;
        ctx.fillRect(bx, baseY - 40 * sc - i * 3 * sc, 2.5 * sc, 40 * sc + i * 3 * sc);
      }
    },
  };

  // ── 战斗区柔化：中央下方压暗 + 降饱和，保证奖励点跳出来 ──────────────────
  //   ★ 关键量化结论（tools/qa/mock-level-landmarks.cjs）：
  //     奖励点主色是「亮青」（相对亮度 0.535），亮背景与它的对比度天然很低，
  //     只降饱和不压暗几乎无效（原型一版 <3:1 覆盖率反而 37% → 97%）。
  //     必须把战斗区明度压下去，青色的亮度对比才成立。
  //   形态上不用「中心黑团」（像舞台聚光灯），改成【地平线以下整体压暗 + 四角暗角】，
  //   这样既压住战斗区亮度，又不会在画面中间留下一坨脏影。
  function battleScrim(ctx, w, h, p, strength) {
    const k = strength === undefined ? 1 : strength;
    // 1) 地平线以下纵向压暗（越靠近脚下越暗）
    const gy = h * 0.62;
    const g = ctx.createLinearGradient(0, gy - h * 0.06, 0, h);
    g.addColorStop(0, 'rgba(9,13,20,0)');
    g.addColorStop(0.35, `rgba(9,13,20,${0.16 * k})`);
    g.addColorStop(1, `rgba(9,13,20,${0.38 * k})`);
    ctx.fillStyle = g; ctx.fillRect(0, gy - h * 0.06, w, h - gy + h * 0.06);
    // 2) 脚下局部再压一档（奖励区正下方）
    const cx = w * 0.5, cy = h * 0.74;
    const rg = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.42);
    rg.addColorStop(0, `rgba(9,13,20,${0.20 * k})`);
    rg.addColorStop(1, 'rgba(9,13,20,0)');
    ctx.fillStyle = rg; ctx.fillRect(0, 0, w, h);
    // 3) 四角暗角
    const v = ctx.createRadialGradient(w / 2, h * 0.46, Math.min(w, h) * 0.34, w / 2, h * 0.46, Math.max(w, h) * 0.82);
    v.addColorStop(0, 'rgba(6,8,14,0)');
    v.addColorStop(1, `rgba(6,8,14,${0.30 * k})`);
    ctx.fillStyle = v; ctx.fillRect(0, 0, w, h);
  }

  /** 画一整幅「方案原型」背景 */
  function drawMockScene(ctx, w, h, level, opt) {
    opt = opt || {};
    const p = PAL[level && level.id] || PAL.hainan;
    const sc = (opt.scale || 1) * 1.55;     // 地标整体放大，避免被模型压住
    const strength = opt.strength === undefined ? 1 : opt.strength;
    const horizon = h * 0.64;

    // 天空
    const sky = ctx.createLinearGradient(0, 0, 0, horizon + h * 0.04);
    sky.addColorStop(0, p.sky[0]);
    sky.addColorStop(0.55, p.sky[1]);
    sky.addColorStop(1, p.sky[2]);
    ctx.fillStyle = sky; ctx.fillRect(0, 0, w, horizon + h * 0.04);

    // 远山（低对比，只做层次）
    ctx.fillStyle = alpha(p.lm, 0.13);
    ctx.beginPath();
    ctx.moveTo(0, horizon);
    for (let i = 0; i <= 10; i++) {
      const x = (i / 10) * w;
      ctx.lineTo(x, horizon - Math.abs(Math.sin(i * 0.9)) * 40 * sc);
    }
    ctx.lineTo(w, horizon + 6); ctx.lineTo(0, horizon + 6); ctx.closePath(); ctx.fill();

    // 云（只在战斗区以上，给天空留呼吸感）
    ctx.fillStyle = `rgba(255,255,255,${p.cloud})`;
    [[0.18, 0.12, 34], [0.52, 0.08, 26], [0.82, 0.15, 30]].forEach(function (c) {
      const cx = c[0] * w, cy = c[1] * h, r = c[2];
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.arc(cx + r * 0.9, cy + 5, r * 0.8, 0, Math.PI * 2);
      ctx.arc(cx - r * 0.9, cy + 7, r * 0.7, 0, Math.PI * 2);
      ctx.arc(cx + r * 0.4, cy - r * 0.7, r * 0.85, 0, Math.PI * 2);
      ctx.fill();
    });

    // 地标层（视差：scrollX 缓慢右移）
    const lm = LANDMARKS[level && level.id] || LANDMARKS.hainan;
    ctx.save();
    ctx.translate(-((opt.scrollX || 0) * 0.08) % (w * 0.4), 0);
    lm(ctx, w, h, p, sc, horizon);
    ctx.restore();

    // 地面（地区专属色）
    const gy = horizon;
    const gg = ctx.createLinearGradient(0, gy, 0, h);
    gg.addColorStop(0, mix(p.ground, '#ffffff', 0.26));
    gg.addColorStop(0.40, p.ground);
    gg.addColorStop(1, mix(p.ground, '#16202c', 0.30));
    ctx.fillStyle = gg; ctx.fillRect(0, gy, w, h - gy);

    // 战斗区柔化
    battleScrim(ctx, w, h, p, strength);
  }

  // ── 奖励点「双描边」新样式（原型）：深色外圈 + 亮色主圈 + 白色内核 ────────
  //   动机：亮青主圈在亮背景上必然低对比（见上）。深色外圈提供「反差边界」，
  //   亮色主圈在暗背景上提供「亮度对比」，白芯负责「一眼看到中心」。
  function drawPointsHalo(ctx, rp, lm, w, h, opt) {
    opt = opt || {};
    const CY = 'rgba(34,211,238,0.98)';
    const HALO = 'rgba(3,7,18,0.88)';
    const RED = 'rgba(248,113,113,0.98)';
    const GRAY = 'rgba(148,163,184,0.34)';

    function ellipseHalo(x, y, rx, ry, core, coreW) {
      ctx.save();
      // 深色外圈只给「激活点」——未激活点不需要外圈，否则满屏黑环
      if (coreW >= 2.4) {
        ctx.strokeStyle = HALO; ctx.lineWidth = coreW + 3.5;
        ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.strokeStyle = core; ctx.lineWidth = coreW;
      ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    }

    // 活动区域椭圆
    if (rp._layout && rp._layout.ankleMid) {
      const c = rp._layout.zoneCenter || rp._layout.ankleMid;
      const zx = c.x * w, zy = c.y * h, rx = 0.12 * w, ry = 0.10 * h;
      const inside = rp._zoneInside !== false;
      ctx.save();
      ctx.strokeStyle = HALO; ctx.lineWidth = 6.5;
      ctx.setLineDash(inside ? [10, 8] : [6, 5]);
      ctx.beginPath(); ctx.ellipse(zx, zy, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = inside ? 'rgba(34,211,238,0.9)' : RED; ctx.lineWidth = inside ? 2.5 : 3.5;
      ctx.beginPath(); ctx.ellipse(zx, zy, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = inside ? 'rgba(34,211,238,0.10)' : 'rgba(248,113,113,0.14)';
      ctx.beginPath(); ctx.ellipse(zx, zy, rx, ry, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = inside ? '#e0f2fe' : '#fee2e2';
      ctx.font = '13px system-ui'; ctx.textAlign = 'center';
      ctx.strokeStyle = HALO; ctx.lineWidth = 3;
      ctx.strokeText(inside ? '活动区域' : '请回到活动区域！', zx, zy - ry - 10);
      ctx.fillText(inside ? '活动区域' : '请回到活动区域！', zx, zy - ry - 10);
      ctx.restore();
    }

    // 各奖励点
    const group = rp._activeGroup;
    const ids = opt.ids || ['leftFoot', 'rightFoot', 'lowCenter', 'highCenter',
      'leftUpper', 'rightUpper', 'bothLeftUp', 'bothRightUp', 'leftSide', 'rightSide'];
    ids.forEach(function (id) {
      const p = POINTS_STUB.find(function (q) { return q.id === id; });
      if (!p) return;
      const pos = rp._pointPos(p, lm);
      if (!pos) return;
      const x = pos.x * w, y = pos.y * h;
      const s = pos.s || 1;
      const rx = p.rx * w * s, ry = p.ry * h * s;
      const active = group && p.group === group;
      ellipseHalo(x, y, rx, ry, active ? CY : GRAY, active ? 3 : 1.4);
      if (active) {
        // 白色内核
        ctx.save();
        ctx.fillStyle = '#ffffff';
        ctx.shadowColor = 'rgba(34,211,238,0.9)'; ctx.shadowBlur = 10;
        ctx.beginPath(); ctx.arc(x, y, Math.max(3, Math.min(rx, ry) * 0.30), 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        // 标签：深色描边 + 亮字
        ctx.font = '12px system-ui'; ctx.textAlign = 'center';
        ctx.strokeStyle = HALO; ctx.lineWidth = 3;
        ctx.strokeText(p.label, x, y - ry - 8);
        ctx.fillStyle = '#e0f2fe';
        ctx.fillText(p.label, x, y - ry - 8);
      }
    });
  }

  // 与 js/reward-points.js 一致的点位表（几何/锚点必须同源，颜色是新的）
  const POINTS_STUB = [
    { id: 'leftUpper',   group: 'leftUpper',  anchor: 'model', joint: 15, dx: -0.150, dy: -0.140, rx: 0.075, ry: 0.055, label: '左上点' },
    { id: 'rightUpper',  group: 'rightUpper', anchor: 'model', joint: 16, dx:  0.140, dy: -0.175, rx: 0.075, ry: 0.050, label: '右上点' },
    { id: 'bothLeftUp',  group: 'bothUpper', anchor: 'model', joint: 15, dx: -0.150, dy: -0.200, rx: 0.075, ry: 0.050, label: '双左上点' },
    { id: 'bothRightUp', group: 'bothUpper', anchor: 'model', joint: 16, dx:  0.100, dy: -0.210, rx: 0.075, ry: 0.050, label: '双右上点' },
    { id: 'leftSide',    group: 'sidePair',   anchor: 'torso', joint: 15, dx: -0.200, dy: -0.054, rx: 0.070, ry: 0.060, label: '左侧点' },
    { id: 'rightSide',   group: 'sidePair',   anchor: 'torso', joint: 16, dx:  0.185, dy: -0.054, rx: 0.070, ry: 0.060, label: '右侧点' },
    { id: 'leftFoot',    group: 'foot',       anchor: 'torso', joint: 27, dx: -0.050, dy:  0.192, rx: 0.030, ry: 0.055, label: '左脚点' },
    { id: 'rightFoot',   group: 'foot',       anchor: 'torso', joint: 28, dx:  0.016, dy:  0.192, rx: 0.030, ry: 0.055, label: '右脚点' },
    { id: 'lowCenter',   group: 'low',        anchor: 'ground', joint: 'hipMid', dx: 0, dy: -0.145, rx: 0.075, ry: 0.075, label: '低点' },
    { id: 'highCenter',  group: 'high',       anchor: 'ground', joint: 0, dx: 0, dy: -0.572, rx: 0.075, ry: 0.060, label: '高点' },
  ];

  global.MF = global.MF || {};
  global.MF.MockScenes = { drawMockScene, drawPointsHalo, PAL, LANDMARKS, POINTS_STUB };
})(typeof window !== 'undefined' ? window : globalThis);
