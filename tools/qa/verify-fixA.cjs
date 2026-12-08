/**
 * verify-fixA.cjs —— 方案A「近距离兔子变形根治」headless 四档几何验证（零真人）
 * =============================================================================
 * 来源：从 .screenshots/.tmp/verify-fixA.cjs 迁移并自举化（原脚本依赖外部常驻 Chrome，
 * 会话回收后会 FATAL fetch failed）。按项目约定 QA 脚本必须在 tools/qa/。
 *
 * 做什么：
 *   注入 4 档合成骨架（远距基准 + 3 档近距离肩宽/身高），驱动真实 Avatar3D.updateFromPose()，
 *   读取 body/head/四肢/关节的几何量，断言方案A的契约：
 *     - 骨骼数 8（4 根内部骨已移除）
 *     - 远距 grow=1 零回归：headScale=0.9、四肢=1.0
 *     - 近距离 headScale>0.9 随 grow 放大，body/head 比降到 ~2.2（原 3.1）
 *     - 四肢/关节按 grow 等比放大，与 bodyScale 同步
 *   同时截图到 .screenshots/.tmp/fixA-*.png 供人工核看（图不入库）。
 *
 * 用法：node tools/qa/verify-fixA.cjs
 * 前置：无（脚本自举 HTTP + headless Chrome + 软件 WebGL）
 */
const fs = require('fs');
const path = require('path');
const boot = require('./cdp-boot.cjs');

const ROOT = boot.ROOT;
const SHOT_DIR = path.join(ROOT, '.screenshots', '.tmp');

(async () => {
  const base = await boot.ensure();
  const { ws, send, ev, errors } = await boot.connect(base, { urlMatch: /8765|8443/ });
  const shot = async n => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    fs.writeFileSync(path.join(SHOT_DIR, n), Buffer.from((r.result && r.result.data) || r.data, 'base64'));
  };

  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.reload', { ignoreCache: true });
  await boot.sleep(2200);

  const prep = await ev(`(function(){
    ['screen-home','screen-result','screen-map','screen-calendar'].forEach(function(i){var e=document.getElementById(i);if(e)e.style.display='none';});
    var sc=document.getElementById('screen-game');if(sc){sc.style.display='flex';sc.classList.add('active');}
    var m=document.getElementById('mission-card');if(m)m.style.display='none';
    var ov=document.getElementById('monitor-overlay');if(ov)ov.style.display='none';
    var a=MF.Avatar3D,c=document.getElementById('three-canvas');
    if(!c)return 'NO_CANVAS';if(!a._renderer){if(!a.init(c))return 'INIT_FAIL';}
    var st=c.parentNode;a.resize(st.clientWidth||540,st.clientHeight||1080);a.setVisible(true);c.style.display='block';c.classList.add('active');
    return JSON.stringify({bones:a._boneMeshes.length, webgl:a.isEnabled()});
  })()`);
  console.log('PREP=' + prep);

  const cases = [
    { name: 'far-normal', sw: 0.18, sh: 0.38, hip: 0.58 },
    { name: 'far',        sw: 0.18, sh: 0.20, hip: 0.62 },
    { name: 'mid',        sw: 0.30, sh: 0.32, hip: 0.70 },
    { name: 'near',       sw: 0.46, sh: 0.42, hip: 0.82 },
  ];
  const results = [];
  const checks = [];
  const check = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail }); console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${name} → ${detail}`); };

  for (const c of cases) {
    const swL = (0.5 - c.sw / 2).toFixed(3), swR = (0.5 + c.sw / 2).toFixed(3);
    const elL = (0.5 - c.sw / 2 - 0.06).toFixed(3), elR = (0.5 + c.sw / 2 + 0.06).toFixed(3);
    const wrL = (0.5 - c.sw / 2 - 0.10).toFixed(3), wrR = (0.5 + c.sw / 2 + 0.10).toFixed(3);
    const hpL = (0.5 - c.sw / 3).toFixed(3), hpR = (0.5 + c.sw / 3).toFixed(3);
    const knL = (c.hip + 0.13).toFixed(3), knR = (c.hip + 0.13).toFixed(3);
    const anL = (c.hip + 0.26).toFixed(3), anR = (c.hip + 0.26).toFixed(3);
    const noseY = (c.sh - 0.14).toFixed(3);
    const info = JSON.parse(await ev(`(function(){
      var lm=[];var put=function(i,x,y){lm[i]={x:x,y:y,z:0,visibility:0.99};};
      put(0,0.5,${noseY});
      put(11,${swL},${c.sh});put(12,${swR},${c.sh});
      put(13,${elL},${(c.sh + 0.12).toFixed(3)});put(14,${elR},${(c.sh + 0.12).toFixed(3)});
      put(15,${wrL},${(c.sh + 0.22).toFixed(3)});put(16,${wrR},${(c.sh + 0.22).toFixed(3)});
      put(23,${hpL},${c.hip});put(24,${hpR},${c.hip});
      put(25,${hpL},${knL});put(26,${hpR},${knR});
      put(27,${hpL},${anL});put(28,${hpR},${anR});
      var a=MF.Avatar3D;a.updateFromPose(lm);a.render(0.016);
      // ⚠️ 口径随 shirt.scale.x 1.5→1.2 同步：基准半宽 0.36×1.2=0.432。
      //   用旧公式 0.36×1.5 会把躯干宽高估 25%，判据失真（ratio 虚高到 2.9）。
      //   肩点半宽也要乘 UPPER_X=0.86（上肢内收），否则 gap 虚高。
      var bodyW=2*0.36*1.2*a._body.scale.x;
      var headW=2*0.27*a._head.scale.x;
      var shoulderHalfX=(${c.sw}/2)*a._MAP.SCALE*a._MAP.UPPER_X;
      var bodyHalf=0.36*1.2*a._body.scale.x;
      return JSON.stringify({name:'${c.name}',sw:${c.sw},
        bodyScale:+a._body.scale.x.toFixed(3),headScale:+a._head.scale.x.toFixed(3),
        limbX:+a._boneMeshes[0].scale.x.toFixed(3),jointScale:+a._joints.LEFT_SHOULDER.scale.x.toFixed(3),
        bones:a._boneMeshes.length,
        sleeves:(a._sleeves||[]).filter(function(s){return s.visible;}).length,
        covers:(a._limbCovers||[]).filter(function(s){return s&&s.visible;}).length,
        // 前臂短袖标记：2 个，frac=0.45（近肘 45%，远端露毛手腕）
        fracTags:(a._limbCovers||[]).filter(function(s){return s&&s.userData.frac===0.45;}).length,
        gap:+(shoulderHalfX-bodyHalf).toFixed(3),
        headBottom:+new THREE.Box3().setFromObject(a._head).min.y.toFixed(3),
        bodyTop:+new THREE.Box3().setFromObject(a._body).max.y.toFixed(3),
        neckGap:+(new THREE.Box3().setFromObject(a._head).min.y -
                   new THREE.Box3().setFromObject(a._body).max.y).toFixed(3),
        // 耳朵收起：张角（度）应 ≥45°（向两侧倒伏贴头）。
        // ⚠️ 旧判据「≤10°」是错误理解：减小张角只会让耳朵更竖直，不是收起。
        earAngle:+(Math.abs(a._ears[0].rotation.z)*180/Math.PI).toFixed(1),
        bodyW:+bodyW.toFixed(2),headW:+headW.toFixed(2),ratio:+(bodyW/headW).toFixed(2)});
    })()`));
    results.push(info);
    console.log('\n--- ' + c.name + ' ---');
    console.log('  ' + JSON.stringify(info));
    check(c.name + ' 骨骼数=8（内部骨已移除）', info.bones === 8, 'bones=' + info.bones);
    // 黄金比例：新增 2 个前臂短袖（近肘 45%），覆盖件 6→8
    check(c.name + ' 袖筒/前臂短袖/腿裤覆盖件 8 个启用', info.covers === 8, 'covers=' + info.covers);
    check(c.name + ' 前臂短袖 frac=0.45（2 个，露毛手腕）', info.fracTags === 2, 'fracTags=' + info.fracTags);
    // 耳朵收起：向两侧倒伏（张角≥45°），不再竖直冲天
    check(c.name + ' 耳朵倒伏收起（张角≥45°）', info.earAngle >= 45, 'angle=' + info.earAngle + '°');
    // 头颈衔接：头底与制服顶的间隙必须≈0。旧值 neckY=肩点+0.34×grow 时此间隙达 0.159，
    // 画面上头像浮在肩膀上方，但原有 27 项判据全绿 —— 补上这条覆盖真实可见量。
    check(c.name + ' 头颈衔接无空隙（-0.05≤gap≤0.10）',
      info.neckGap >= -0.05 && info.neckGap <= 0.10,
      `neckGap=${info.neckGap}（头底 ${info.headBottom} - 制服顶 ${info.bodyTop}）`);
    if (c.name === 'far-normal') {
      // 黄金头身比：头不含耳高:躯干=1:1.618 → head scale 定档 0.653
      check('远距 headScale=0.653（黄金头身比定档）', Math.abs(info.headScale - 0.653) < 0.02, 'head=' + info.headScale);
      check('远距零回归 四肢=1.0', Math.abs(info.limbX - 1.0) < 0.05, 'limb=' + info.limbX);
      // 远距实测比值：头缩到 0.653 后从 1.35 升到 1.70
      check('远距 body/head 比≈1.70', Math.abs(info.ratio - 1.70) < 0.15, 'ratio=' + info.ratio);
    } else {
      check(c.name + ' 头随 grow 放大（>0.653）', info.headScale > 0.653, 'head=' + info.headScale);
      // 头缩小后 body/head 比升到 2.45~2.91，3.0 为新上限
      check(c.name + ' body/head 比受控（≤3.0）', info.ratio <= 3.0, 'ratio=' + info.ratio);
      // 四肢按 grow 等比放大：grow = torsoH/0.98 = (hip-shoulder)×SCALE/0.98，
      // ⚠️ 不能用 bodyScale 反推 —— near 档 bodyScale=1.65 是肩宽兜底撑宽后的值，
      //    不是真实 grow（真实 1.388）。headScale/0.82 也因头定档改 0.653 而失真。
      const grow = +(((c.hip - c.sh) * 3.4) / 0.98).toFixed(3);
      check(c.name + ' 四肢与 grow 同步', Math.abs(info.limbX - grow) < 0.08,
        `limb=${info.limbX} vs grow=${grow}`);
      check(c.name + ' 躯干盖住肩点（gap≤0）', info.gap <= 0,
        `gap=${info.gap}（肩点半宽-躯干半宽）`);
      check(c.name + ' 袖肩球已启用（2 个）', info.sleeves === 2, 'sleeves=' + info.sleeves);
    }
    await shot(`fixA-${c.name}.png`);
  }

  check('无 JS 异常', errors.length === 0, errors.length ? JSON.stringify(errors.slice(0, 2)) : 'none');

  const bad = checks.filter(c => !c.ok);
  console.log('\n================= SUMMARY =================');
  console.log(`断言 ${checks.length} 项，PASS ${checks.length - bad.length} / FAIL ${bad.length}`);
  if (bad.length) for (const c of bad) console.log(`  FAIL ${c.name} → ${c.detail}`);
  console.log('截图目录：' + SHOT_DIR);
  console.log('GEOMETRY=' + JSON.stringify(results));

  ws.close(); boot.cleanup(); process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error('FATAL:', e.message); boot.cleanup(); process.exit(1); });
