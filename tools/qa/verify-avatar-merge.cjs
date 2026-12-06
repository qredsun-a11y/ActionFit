/**
 * verify-avatar-merge.cjs —— 静态合批是否破坏警官兔视觉的 A/B 判定（零真人）
 * =============================================================================
 * 背景：
 *   three-avatar.js 在制优化新增 `_mergeStaticMeshes()`：把 head/body Group 内静态子
 *   mesh 按材质合并，用 `g.applyMatrix4(m.matrixWorld)` 把各自 transform 烘焙进顶点。
 *   但 head/body Group 每帧还会被 `updateFromPose()` 施加 scale/position ——
 *   已烘焙顶点被二次变换 → 帽子飞到画面顶部、徽章/纽扣错位、头身分离。
 *   这是**静默视觉回归**：不抛 JS 错误，常规 QA 抓不到。
 *
 * 判定方法（可量化，不靠肉眼）：
 *   注入 near 骨架后，读 head Group 的材质分组包围盒世界坐标：
 *     - 头部（毛色 d2a679）应在 y≈1.26~1.75
 *     - 帽子（藏青 162b47 / 金 e3b64e）应与头部重叠（帽檐戴在头顶）
 *   若帽子部件的 minY 比头部 maxY 还高出一大截（>0.3）→ 合批烘焙错位 → FAIL。
 *   再用注入空实现禁用合批跑一遍作为正确基线（B）。
 *
 * 用法：node tools/qa/verify-avatar-merge.cjs
 * 前置：无（脚本自举 HTTP + headless Chrome + 软件 WebGL）
 */
const fs = require('fs');
const path = require('path');
const boot = require('./cdp-boot.cjs');

const SHOT_DIR = path.join(boot.ROOT, '.screenshots', '.tmp');

const NEAR_PROBE = `(function(){
  var sw=0.46,sh=0.42,hip=0.82;
  function put(lm,i,x,y){lm[i]={x:x,y:y,z:0,visibility:0.99};}
  var lm=[];put(lm,0,0.5,sh-0.14);
  put(lm,11,0.5-sw/2,sh);put(lm,12,0.5+sw/2,sh);
  put(lm,13,0.5-sw/2-0.06,sh+0.12);put(lm,14,0.5+sw/2+0.06,sh+0.12);
  put(lm,15,0.5-sw/2-0.10,sh+0.22);put(lm,16,0.5+sw/2+0.10,sh+0.22);
  put(lm,23,0.5-sw/3,hip);put(lm,24,0.5+sw/3,hip);
  put(lm,25,0.5-sw/3,hip+0.13);put(lm,26,0.5+sw/3,hip+0.13);
  put(lm,27,0.5-sw/3,hip+0.26);put(lm,28,0.5+sw/3,hip+0.26);
  var a=MF.Avatar3D;a.updateFromPose(lm);a.render(0.016);
  a._head.updateMatrixWorld(true);
  var fur=null,capDark=[],capGold=[];
  a._head.children.forEach(function(m){
    if(!m.geometry||!m.geometry.attributes.position)return;
    var col=(m.material&&m.material.color)?m.material.color.getHexString():'';
    var g=m.geometry;g.computeBoundingBox();
    var bb=g.boundingBox.clone();bb.applyMatrix4(m.matrixWorld);
    var box={minY:+bb.min.y.toFixed(3),maxY:+bb.max.y.toFixed(3)};
    if(col==='d2a679') fur=box;                 // 兔毛
    if(col==='162b47'||col==='2d4a6b') capDark.push(box);  // 帽墙藏青
    if(col==='e3b64e') capGold.push(box);       // 金色帽徽/包边
  });
  var caps=capDark.concat(capGold);
  return JSON.stringify({
    merged:a._mergedOnce, headChildren:a._head.children.length,
    fur:fur, capYMin:caps.length?Math.min.apply(null,caps.map(function(c){return c.minY;})):null,
    capYMax:caps.length?Math.max.apply(null,caps.map(function(c){return c.maxY;})):null,
  });
})()`;

async function run(disableMerge) {
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable'); await send('Page.enable');
  if (disableMerge) {
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `document.addEventListener('DOMContentLoaded',function(){
        if(window.MF&&MF.Avatar3D){ MF.Avatar3D._mergeStaticMeshes=function(){}; }
      },true);`
    });
  }
  await send('Page.reload', { ignoreCache: true });
  await boot.sleep(2200);
  await ev(`(function(){
    var a=MF.Avatar3D,c=document.getElementById('three-canvas');
    if(!c)return 'NO_CANVAS';if(!a._renderer)a.init(c);
    ['screen-home','screen-result','screen-map','screen-calendar'].forEach(function(i){var e=document.getElementById(i);if(e)e.style.display='none';});
    var sc=document.getElementById('screen-game');if(sc){sc.style.display='flex';sc.classList.add('active');}
    var st=c.parentNode;a.resize(st.clientWidth||540,st.clientHeight||1080);a.setVisible(true);c.style.display='block';c.classList.add('active');
    return 'OK';
  })()`);
  const info = JSON.parse(await ev(NEAR_PROBE));
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.writeFileSync(path.join(SHOT_DIR, disableMerge ? 'merge-off-near.png' : 'merge-on-near.png'),
    Buffer.from((r.result && r.result.data) || r.data, 'base64'));
  ws.close();
  return info;
}

(async () => {
  console.log('=== 静态合批视觉回归 A/B 判定（零真人，可量化） ===');
  const on = await run(false);
  const off = await run(true);
  console.log('合批开启(A): ' + JSON.stringify(on));
  console.log('合批关闭(B): ' + JSON.stringify(off));

  const checks = [];
  const check = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail }); console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${name} → ${detail}`); };

  // B（禁用合批）是正确基线：帽子整体必须贴着头顶（最高点不超过头 maxY + 0.3）
  const headTopB = off.fur ? off.fur.maxY : 0;
  const headTopA = on.fur ? on.fur.maxY : 0;
  check('B基线 帽子整体贴头顶', off.capYMax != null && off.capYMax <= headTopB + 0.3,
    `帽 maxY=${off.capYMax} vs 头 maxY=${headTopB}`);
  check('A合批 帽子未飞离头部', on.capYMax != null && on.capYMax <= headTopA + 0.3,
    `帽 maxY=${on.capYMax} vs 头 maxY=${headTopA}`);
  check('A/B 帽子最高点一致（合批无二次变换）',
    on.capYMax != null && off.capYMax != null && Math.abs(on.capYMax - off.capYMax) < 0.2,
    `A=${on.capYMax} vs B=${off.capYMax}`);

  const bad = checks.filter(c => !c.ok);
  console.log('\n================= SUMMARY =================');
  console.log(`断言 ${checks.length} 项，PASS ${checks.length - bad.length} / FAIL ${bad.length}`);
  if (bad.length) {
    console.log('\n⚠️  静态合批存在视觉回归：_mergeByMaterial 用 applyMatrix4(m.matrixWorld) 把');
    console.log('    子 mesh 的世界变换烘焙进顶点，但 head/body Group 每帧仍施加 scale/position，');
    console.log('    已烘焙顶点被二次变换 → 帽子/徽章/纽扣飞离头部。');
    console.log('    修法：烘焙改用 m.matrix（相对父 Group 的局部变换），或勿对 head/body 合批。');
    console.log('    截图：.screenshots/.tmp/merge-on-near.png（错） vs merge-off-near.png（对）');
  }
  boot.cleanup(); process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error('FATAL:', e.message); boot.cleanup(); process.exit(1); });
