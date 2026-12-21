/**
 * verify-head-pitch-headless.cjs —— L3 headless 验证头部俯仰修复（不占真人）
 * ============================================================
 * 自举 HTTP + headless Chrome（软件 WebGL），初始化 GLBAvatar，
 * 直接喂 stand-far.json（远景骨架，对应真人1.5~2m）给 updateFromPose，
 * 读 mixamorigHead 骨骼世界 +Y 朝向：
 *   - 修复后头颈解耦 → +Y 应接近竖直（y 分量高，前倾角小）
 *   - 若仍被鼻尖深度带偏 → +Y 会明显前倾（y 分量低、z 分量高）
 * 同时验证左右映射：喂「只抬真人右手」的合成骨架，看模型左臂是否抬起。
 *
 * 用法：node tools/qa/verify-head-pitch-headless.cjs
 */
const boot = require('./cdp-boot.cjs');
const fs = require('fs');
const path = require('path');

const FAR = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/stand-far.json'), 'utf8')).landmarks;
const PAGE_URL = process.env.PAGE_URL || boot.DEFAULT_PAGE;
const CDP_BASE = process.env.CDP_BASE || boot.DEFAULT_BASE;

const R = { pass: 0, fail: 0 };
const chk = (name, ok, detail) => {
  ok ? R.pass++ : R.fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail !== undefined ? '  → ' + detail : ''}`);
};

(async () => {
  console.log('=== L3 headless:头部俯仰 + 左右映射 ===');
  console.log('PAGE_URL =', PAGE_URL, ' CDP_BASE =', CDP_BASE);
  await boot.ensure({ base: CDP_BASE, pageUrl: PAGE_URL });
  const { ws, send, ev, errors } = await boot.connect(CDP_BASE, { urlMatch: /8765|8443/ });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: PAGE_URL });
  await boot.sleep(4500);

  // 初始化 GLBAvatar（若页面尚未自动初始化）
  const ready = await ev(`(async function(){
    var av = window.MF && MF.GLBAvatar;
    if (!av) return {err:'NO_GlbAvatar'};
    var c = document.getElementById('three-canvas');
    if (!av.isReady()) { try { await av.init(c, 'male'); } catch(e){ return {err:'INIT:'+e.message}; } }
    for (var i=0;i<30 && !av.isReady();i++) await new Promise(r=>setTimeout(r,200));
    return { ready: !!av.isReady(), bones: Object.keys(av._bones||{}).length };
  })()`);
  console.log('   init:', JSON.stringify(ready));
  chk('GLBAvatar 初始化就绪', !!(ready && ready.ready), JSON.stringify(ready));
  if (!ready || !ready.ready) { ws.close(); boot.cleanup(); process.exitCode = 1; return; }

  // 喂远景骨架，读头骨朝向
  const headRes = await ev(`(function(){
    var av = MF.GLBAvatar;
    var lm = ${JSON.stringify(FAR)};
    // updateFromPose 期望镜像后坐标；fixture 落盘已按运行时 x→1-x 规则处理，直接喂
    // 多喂几帧让平滑/死区收敛
    for (var i=0;i<10;i++) av.updateFromPose(lm);
    var hb = av._bones['mixamorigHead'];
    if (!hb) return {err:'NO_HEAD_BONE'};
    av._model.updateMatrixWorld(true);
    var Q = hb.quaternion.constructor;
    var V = av._model.position.constructor;
    var q = hb.getWorldQuaternion(new Q());
    var up = new V(0,1,0).applyQuaternion(q);      // 骨骼局部 +Y 在世界中的方向
    var fwd = new V(0,0,1).applyQuaternion(q);
    // 前倾角：up 偏离世界 +Y 的角度
    var tilt = Math.acos(Math.max(-1,Math.min(1, up.y))) * 180/Math.PI;
    return {
      up: [ +up.x.toFixed(3), +up.y.toFixed(3), +up.z.toFixed(3) ],
      fwd: [ +fwd.x.toFixed(3), +fwd.y.toFixed(3), +fwd.z.toFixed(3) ],
      tiltDeg: +tilt.toFixed(1),
      localQ: [ +hb.quaternion.x.toFixed(3), +hb.quaternion.y.toFixed(3), +hb.quaternion.z.toFixed(3), +hb.quaternion.w.toFixed(3) ]
    };
  })()`);
  console.log('   远景头骨:', JSON.stringify(headRes));
  if (headRes && headRes.tiltDeg !== undefined) {
    // 修复后头颈保持 bind：up 应接近竖直。bind 头骨本身可能有小前倾(rotationOffset 在网格层非骨骼层)，
    // 骨骼 up.y 应 > 0.85（前倾 <~32°），远好于修复前的 57°。
    chk('远景头骨未被引擎压成低头 (up.y>0.85)', headRes.up[1] > 0.85, 'up.y=' + headRes.up[1] + ' tilt=' + headRes.tiltDeg + '°');
  } else {
    chk('读到头骨朝向', false, JSON.stringify(headRes));
  }

  // 左右映射：构造「真人抬右手」的合成骨架 —— 以 stand-a 为基底，把右手腕抬高过肩
  const mapRes = await ev(`(function(){
    try {
    var av = MF.GLBAvatar;
    var base = ${JSON.stringify(JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/stand-a.json'), 'utf8')).landmarks)};
    var lm = base.map(function(p){ return p ? {x:p.x,y:p.y,z:p.z,visibility:p.visibility} : {x:0.5,y:0.5,z:0,visibility:0}; });
    // 先中立 30 帧收敛
    for (var i=0;i<30;i++) av.updateFromPose(lm);
    var qL0 = av._bones['mixamorigLeftArm'].quaternion.clone();
    var qR0 = av._bones['mixamorigRightArm'].quaternion.clone();
    // 抬高真人右手腕(index16)到肩上方：真人右手 = 镜像后 landmark 的 RW
    lm[16] = { x: lm[12].x, y: lm[11].y - 0.35, z: lm[12].z, visibility: 1 };
    lm[14] = { x: (lm[12].x+lm[16].x)/2, y: (lm[11].y+lm[16].y)/2, z: lm[12].z, visibility: 1 };
    for (var i=0;i<30;i++) av.updateFromPose(lm);
    var qL1 = av._bones['mixamorigLeftArm'].quaternion;
    var qR1 = av._bones['mixamorigRightArm'].quaternion;
    // 四元数夹角 = 2*acos(|dot|)
    var dq = function(a,b){ return 2*Math.acos(Math.min(1,Math.abs(a.dot(b)))) * 180/Math.PI; };
    var dL = dq(qL0,qL1), dR = dq(qR0,qR1);
    return { dL:+dL.toFixed(1), dR:+dR.toFixed(1) };
    } catch(e) { return {err: e.message + ' @ ' + (e.stack||'').split('\\n')[1]}; }
  })()`);
  console.log('   抬真人右手后骨骼转角:', JSON.stringify(mapRes));
  if (mapRes && mapRes.dL !== undefined) {
    // 左右镜像映射：真人右手(RW index16) 应驱动 模型左臂(mixamorigLeftArm)
    chk('真人抬右手 → 模型左臂动 (dL>dR)', mapRes.dL > mapRes.dR, `dL=${mapRes.dL}° dR=${mapRes.dR}°`);
    chk('模型左臂确实产生可观转角 (dL>10°)', mapRes.dL > 10, 'dL=' + mapRes.dL + '°');
  } else {
    chk('读到左右映射转角', false, JSON.stringify(mapRes));
  }

  const errFatal = errors.filter(e => /SyntaxError|ReferenceError|TypeError/.test(e));
  chk('无 JS 运行时错误', errFatal.length === 0, errFatal.slice(0,2).join(' | '));

  console.log(`\n=== 结果: ${R.pass} PASS / ${R.fail} FAIL ===`);
  ws.close();
  boot.cleanup();
  if (R.fail) process.exitCode = 1;
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
