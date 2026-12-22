/**
 * probe-model-zoom-vs-viewport.cjs —— 量化「模型在屏幕上的缩放」是否随舞台宽高比变化
 * 目的：评估 model 系奖励点（dx/dy 为屏幕归一化固定值）跨设备/跨会话的可移植性。
 * L3 headless，零真人。
 */
'use strict';
const boot = require('./cdp-boot.cjs');

(async () => {
  const base = await boot.ensure();
  const { send, ev } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable'); await send('Page.enable');

  const VIEWPORTS = [[393, 631], [540, 1080], [360, 640], [412, 915], [393, 1200]];
  const rows = [];

  for (const [w, h] of VIEWPORTS) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: true });
    await send('Page.navigate', { url: boot.DEFAULT_PAGE });
    await boot.sleep(2600);
    await ev('(function(){try{MF.App.showGame(MF.Levels.all[0].id);MF.App._initAvatar3D();}catch(e){}})()');
    let ok = false;
    for (let i = 0; i < 22; i++) {
      ok = await ev('!!(MF.GLBAvatar.isReady&&MF.GLBAvatar.isReady()&&MF.GLBAvatar._visible)');
      if (ok) break; await boot.sleep(350);
    }
    const expr = `(function(){
      var g=MF.GLBAvatar;
      function P(k){var s=g.landmarkScreen(k);return s?{x:+s.x.toFixed(4),y:+s.y.toFixed(4)}:null;}
      var sh=P('shoulderMid'),hp=P('hipMid');
      var tb=(sh&&hp)?{x:(sh.x+hp.x)/2,y:(sh.y+hp.y)/2}:null;
      var la=P(27),ra=P(28),lk=P(25),rk=P(26);
      var rb=(g.rootScreenBase&&g.rootScreenBase())||null;
      var box=new THREE.Box3().setFromObject(g._model);
      return JSON.stringify({
        tb:tb, LA:la, RA:ra, LK:lk, RK:rk,
        rootBase: rb?{x:+rb.x.toFixed(4),y:+rb.y.toFixed(4)}:null,
        modelH:+((box.max.y-box.min.y)||0).toFixed(3),
        legNorm: (tb&&la)?+(la.y-tb.y).toFixed(4):null,
        legPx: (tb&&la)?+((la.y-tb.y)*${h}).toFixed(1):null,
        kneeNorm: (tb&&lk)?+(lk.y-tb.y).toFixed(4):null,
        shinNorm: (lk&&la)?+(la.y-lk.y).toFixed(4):null,
        rootToTb: (tb&&rb)?+(rb.y-tb.y).toFixed(4):null,
        aspect:+((${w})/(${h})).toFixed(3)
      });
    })()`;
    const r = await ev(expr);
    const o = JSON.parse(r);
    rows.push({ vp: `${w}x${h}`, aspect: o.aspect, ready: ok, ...o });
    console.log(`viewport ${w}x${h} aspect=${o.aspect} ready=${ok}`);
    console.log('   ', JSON.stringify(o));
  }

  // 汇总：模型小腿（踝→躯干中点）占屏幕高度的比例 = 模型在屏幕上的缩放因子
  console.log('\n=== 汇总：模型屏幕缩放（以 walk fixture 采集时的比例 0.292 为基准）===');
  const baseLeg = 0.292;
  rows.forEach(r => {
    if (!r.legNorm) return;
    console.log(`  ${r.vp.padEnd(10)} aspect=${String(r.aspect).padEnd(6)} 小腿/躯干比=${r.legNorm}  归一化缩放Z=${(r.legNorm / baseLeg).toFixed(3)}  小腿像素=${r.legPx}px  模型世界高度=${r.modelH}`);
  });
  const zs = rows.filter(r => r.legNorm).map(r => r.legNorm / baseLeg);
  if (zs.length) {
    console.log(`  Z 范围：${Math.min(...zs).toFixed(3)} ~ ${Math.max(...zs).toFixed(3)}（跨度 ${(Math.max(...zs) / Math.min(...zs)).toFixed(2)}×）`);
    console.log('  ⇒ model 系的 dx/dy 是「屏幕归一化固定值」，模型缩放一变，点相对模型的位置就漂移。');
  }
  boot.cleanup();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
