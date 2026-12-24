/**
 * bench-female-head-load.cjs —— L3 headless 女性头加载耗时对比（零真人）
 * 对比优化版 female_head.glb（1024² JPEG 贴图，19MB）与原版备份
 * female_head.pre-20261224.glb（4096² PNG 贴图，49.5MB）。
 * 指标：① 纯下载 fetch+arrayBuffer ② 端到端 updateCharacterHead -> 挂载+贴图就绪。
 * 注意：单个 Runtime.evaluate 有 30s 硬超时，故采用「快速触发 + Node 侧短轮询」。
 * 用法：node tools/qa/bench-female-head-load.cjs
 */
const boot = require('./cdp-boot.cjs');

(async () => {
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.reload', { ignoreCache: true });
  for (let i = 0; i < 30; i++) {
    await boot.sleep(1000);
    try { if (await ev('!!(window.MF&&MF.GLBAvatar)')) break; } catch (e) {}
  }
  // 预热 body，排除 Soldier.glb 干扰
  await ev(`(async function(){
    var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
    if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); }
    var t0=Date.now(); while(!av._headSwapMounted && Date.now()-t0<15000){ await new Promise(r=>setTimeout(r,200)); }
    return 1;
  })()`);

  const cases = [
    { tag: 'optimized', url: './assets/models/female_head.glb?v=20261224a' },
    { tag: 'original', url: './assets/models/female_head.pre-20261224.glb' },
  ];
  const out = [];
  for (const c of cases) {
    const dl = JSON.parse(await ev(`(async function(){
      var t0=performance.now(), r=await fetch('${c.url}',{cache:'no-store'}), b=await r.arrayBuffer();
      return JSON.stringify({bytes:b.byteLength, ms:Math.round(performance.now()-t0)});
    })()`));
    await ev(`(function(){
      var av=MF.GLBAvatar, cfg=MF.HEAD_SWAP_CONFIG.GENDER_HEAD_CONFIG.female;
      cfg.url='${c.url}'; av._headCache=new Map();
      window.__BENCH_T0=performance.now();
      av.updateCharacterHead('female');
      return 1;
    })()`);
    let ready = false, mountMs = 0;
    for (let i = 0; i < 300; i++) {
      await boot.sleep(100);
      const st = JSON.parse(await ev(`(function(){
        var av=MF.GLBAvatar, texOk=true;
        if(av._newHead) av._newHead.traverse(function(o){
          if(o.isMesh && o.material && o.material.map && !(o.material.map.image && o.material.map.image.width)) texOk=false;
        });
        return JSON.stringify({done:!av._newHeadLoading && av._headSwapMounted && av._currentHeadGender==='female' && texOk,
          ms:Math.round(performance.now()-window.__BENCH_T0)});
      })()`));
      if (st.done) { ready = true; mountMs = st.ms; break; }
    }
    out.push({ tag: c.tag, bytes: dl.bytes, fetchMs: dl.ms, mountMs, ready });
    console.log('[bench]', JSON.stringify(out[out.length - 1]));
  }
  await ev(`(function(){
    var av=MF.GLBAvatar, cfg=MF.HEAD_SWAP_CONFIG.GENDER_HEAD_CONFIG.female;
    cfg.url='./assets/models/female_head.glb?v=20261224a'; av._headCache=new Map(); av.updateCharacterHead('female'); return 1;
  })()`);
  const opt = out[0], orig = out[1];
  if (opt && orig && opt.ready && orig.ready) {
    console.log('[summary] size ' + (orig.bytes / opt.bytes).toFixed(2) + 'x smaller; fetch '
      + (orig.fetchMs / opt.fetchMs).toFixed(2) + 'x faster; mount '
      + (orig.mountMs / opt.mountMs).toFixed(2) + 'x faster');
  }
  await ws.close(); boot.cleanup();
  if (!out.every(x => x.ready)) process.exitCode = 1;
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
