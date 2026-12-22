/**
 * shot-foot-points.cjs —— 踏步/跑奖励点（右脚点左移后）画面截图（L3 headless，零真人）
 * ---------------------------------------------------------------------------
 * 用真机采集的站立 fixture 驱动产品代码 + GLB，把模型与奖励点画到同一帧，
 * 并叠加【调整前】的旧点位置（橙色虚线）便于前后对比。
 *
 * 2026-12-23：右脚点 dx +0.030 → +0.016（让模型脚落点落进判定椭圆），
 *   「调整前」参考值同步更新为上一版（左 -0.050 / 右 +0.030）。
 *
 * 输出：tools/qa/screen-captures/foot-points-align-a.png
 * 用法：node tools/qa/shot-foot-points.cjs
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const fs = require('fs');
const path = require('path');

const PAGE_URL = process.env.PAGE_URL || boot.DEFAULT_PAGE;
const sleep = boot.sleep;
const FIXDIR = path.join(__dirname, 'fixtures');
const OUT = path.join(__dirname, 'screen-captures', 'foot-points-align-a.png');
const VW = 540, VH = 1080;

// 调整前（12-22 左移贴小腿那一版）的脚点参数，仅用于对比标注
const OLD = { leftFoot: -0.050, rightFoot: 0.030 };
// 现行（12-23 右脚点再左移后）参数
const NEW = { leftFoot: -0.050, rightFoot: 0.016 };

(async () => {
  const base = await boot.ensure({ base: boot.DEFAULT_BASE, pageUrl: PAGE_URL });
  const { send, ev, errors } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: VW, height: VH, deviceScaleFactor: 1, mobile: true });
  await send('Page.navigate', { url: PAGE_URL });
  await sleep(3500);
  await ev("(function(){ MF.App.showGame(MF.Levels.all[0].id); MF.App._initAvatar3D(); })()");
  let ready = false;
  for (let i = 0; i < 30; i++) {
    ready = await ev("(function(){var g=MF.GLBAvatar;return !!(g&&g.isReady&&g.isReady()&&g._visible)})()") === true;
    if (ready) break;
    await sleep(400);
  }
  if (!ready) { console.log('模型未 ready'); boot.cleanup(); process.exit(2); }

  // 取 walk fixture 的站立段（真实站距与体型）
  const j = JSON.parse(fs.readFileSync(path.join(FIXDIR, 'points-walk-2026-12-21.json'), 'utf8'));
  const still = (j.frames || []).filter(f => f.still)
    .map(f => f.p.map(q => ({ x: q[0], y: q[1], z: q[2], visibility: q[3] })));
  const torsoH = j.gold && j.gold.baseline && j.gold.baseline.torsoHeight || 0.133;

  const info = await ev(`(function(){
    var g = MF.GLBAvatar, rp = MF.RewardPoints, D = ${JSON.stringify(still)};
    var OLD = ${JSON.stringify(OLD)}, NEW = ${JSON.stringify(NEW)};
    // 让两个画布进入可见状态（产品里由 game.render / GLB 回调加 .active）
    var tc = document.getElementById('three-canvas');
    var rc = document.getElementById('reward-canvas');
    if (tc) { tc.classList.add('active'); tc.style.display = ''; }
    if (rc) rc.classList.add('active');
    var mcard = document.getElementById('mission-card');
    if (mcard) mcard.classList.add('hidden');   // 关掉任务卡，露出舞台
    g.reset(); rp.reset();
    // ★ 口径修正（2026-12-23）：lockLayout() 内部会无参调 setBodyScale() 读
    //   detector.baseline.torsoHeight；必须先注入基线再 lockLayout，
    //   否则锁定的 lay.scale 停在 1 → 椭圆被画在膝盖高度（失真画面）。
    try {
      if (!MF.App.pose.detector) MF.App.pose.detector = {};
      MF.App.pose.detector.baseline = { torsoHeight: ${JSON.stringify(torsoH)} };
    } catch (e) {}
    for (var r = 0; r < 3; r++) D.forEach(function(lm){ g.updateFromPose(lm); });
    var lm = D[D.length - 1];
    rp.setBodyScale(${torsoH});
    rp.lockLayout(lm);
    g.updateFromPose(lm);
    rp.beginPhase('walk', 20, ${torsoH});   // 激活 foot 组
    rp.update(lm, 'walk', 0.016);          // 缓存骨架供 draw()
    var w = rc.clientWidth, h = rc.clientHeight;
    rp.draw(rc, w, h);
    // 叠加「调整前」旧点位置（橙色虚线）+ 文字说明
    var ctx = rc.getContext('2d');
    ctx.save();
    ctx.setLineDash([6, 5]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(251,191,36,0.95)';
    ctx.font = '12px system-ui';
    ctx.textAlign = 'center';
    [['leftFoot', OLD.leftFoot], ['rightFoot', OLD.rightFoot]].forEach(function(pair){
      var id = pair[0], dx = pair[1];
      var p = { id: id, anchor: 'torso', joint: id === 'leftFoot' ? 27 : 28,
                dx: dx, dy: 0.192, rx: 0.030, ry: 0.055 };
      var pos = rp._pointPos(p, lm);
      if (!pos) return;
      var sc = pos.s || 1;
      ctx.beginPath();
      ctx.ellipse(pos.x * w, pos.y * h, 0.030 * w * sc, 0.055 * h * sc, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(251,191,36,0.98)';
      ctx.fillText('调整前', pos.x * w, pos.y * h + 0.055 * h * sc + 18);
    });
    // 图例
    ctx.setLineDash([]);
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(34,211,238,0.98)';
    ctx.fillText('调整后（右脚点左移 +0.016）', 12, 30);
    ctx.strokeStyle = 'rgba(251,191,36,0.95)';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 5]);
    ctx.beginPath(); ctx.moveTo(12, 46); ctx.lineTo(52, 46); ctx.stroke();
    ctx.fillStyle = 'rgba(251,191,36,0.98)';
    ctx.fillText('调整前', 58, 50);
    ctx.restore();
    // 读回当前点与模型小腿投影，供日志
    var out = { w: w, h: h, scale: rp._scale, rows: [] };
    ['leftFoot', 'rightFoot'].forEach(function(id){
      var p = { id: id, anchor: 'torso', joint: id === 'leftFoot' ? 27 : 28,
                dx: id === 'leftFoot' ? NEW.leftFoot : NEW.rightFoot, dy: 0.192, rx: 0.030, ry: 0.055 };
      var pos = rp._pointPos(p, lm);
      var knee = g.landmarkScreen(id === 'leftFoot' ? 25 : 26);
      var ankle = g.landmarkScreen(id === 'leftFoot' ? 27 : 28);
      out.rows.push({ id: id, pos: pos, knee: knee, ankle: ankle });
    });
    out.group = rp._activeGroup;
    // 统计 three-canvas 非黑像素，判断 3D 是否真的画出来了
    try {
      var c2 = document.createElement('canvas');
      c2.width = tc.width; c2.height = tc.height;
      var g2 = c2.getContext('2d');
      g2.drawImage(tc, 0, 0);
      var d = g2.getImageData(0, 0, c2.width, c2.height).data;
      var lit = 0, total = c2.width * c2.height;
      for (var i = 0; i < d.length; i += 4 * 37) {
        if (d[i] + d[i + 1] + d[i + 2] > 30) lit++;
      }
      out.threeLit = +(lit / (total / 37) * 100).toFixed(1);
      out.threeSize = [tc.width, tc.height];
    } catch (e) { out.threeLit = 'ERR ' + e.message; }
    return JSON.stringify(out);
  })()`);
  const r = JSON.parse(info);
  console.log('canvas', r.w + 'x' + r.h, 'scale=' + r.scale.toFixed(2), 'group=' + r.group);
  r.rows.forEach(row => {
    const sx = (row.knee.x + row.ankle.x) / 2;
    const dxPx = (row.pos.x - sx) * VW;
    console.log(`  ${row.id}: 点=(${row.pos.x.toFixed(3)},${row.pos.y.toFixed(3)}) 小腿中点x=${sx.toFixed(3)} 水平偏移=${dxPx >= 0 ? '+' : ''}${dxPx.toFixed(0)}px`);
  });

  await sleep(800);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const data = shot && shot.result ? shot.result.data : null;
  if (!data) { console.log('截图失败', JSON.stringify(shot).slice(0, 200)); boot.cleanup(); process.exit(2); }
  fs.writeFileSync(OUT, Buffer.from(data, 'base64'));
  console.log('[shot]', OUT);

  // 局部放大：腿部区域（相对 reward-canvas 坐标 → 页面坐标）
  const ZOOM = path.join(__dirname, 'screen-captures', 'foot-points-align-a-zoom.png');
  const zoom = await send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: 120, y: 520, width: 300, height: 260, scale: 2.4 }
  });
  const zdata = zoom && zoom.result ? zoom.result.data : null;
  if (zdata) { fs.writeFileSync(ZOOM, Buffer.from(zdata, 'base64')); console.log('[shot]', ZOOM); }

  const realErrors = errors.filter(e => !/favicon|Failed to load resource/i.test(e));
  if (realErrors.length) console.log('页面异常:', realErrors.slice(0, 3).join(' | '));
  boot.cleanup();
  process.exit(0);
})().catch(e => { console.error('FATAL', e); boot.cleanup(); process.exit(2); });
