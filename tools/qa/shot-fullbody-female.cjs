/**
 * shot-fullbody-female.cjs —— 女性模型全身正面 / 侧面展示照（headless，零真人）
 * ★ female_head.glb 是 49MB 图生3D头、3 张 PNG PBR 贴图，加载慢（>30s）。
 *   单个 Runtime.evaluate 有 30s 硬超时 → 拆成「快速触发 + Node 侧短轮询」，
 *   每次 ev 都很快返回，避免 TIMEOUT。
 *   等 _currentHeadGender==='female' && !_newHeadLoading && _headSwapMounted
 *   且带贴图材质的 map.image 就绪，否则会截到白模（早期脚本的坑）。
 * 输出：tools/qa/screen-captures/fullbody-female-front.png / fullbody-female-side.png
 * 用法：node tools/qa/shot-fullbody-female.cjs
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
const OUT = 'G:/StudyS/TraeGame/tools/qa/screen-captures';
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.navigate', { url: process.env.PAGE_URL || boot.DEFAULT_PAGE });
  await boot.sleep(4500);

  // ① 快速触发：init + setGender + 舞台布置（立即返回，不等待贴图）
  const trig = await ev(`(async function(){
    var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
    if(!av.isReady()){ await av.init(c,'male'); }
    av.setGender('female');
    document.querySelectorAll('.screen').forEach(function(s){s.style.display='none';});
    var game=document.getElementById('screen-game'); if(game){game.style.display='flex';game.classList.add('active');}
    ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
    var hud=document.querySelector('.hud'); if(hud)hud.style.display='none';
    document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});
    var stage=c.parentNode; if(stage)stage.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
    av.setVisible(true); c.style.display='block'; c.classList.add('active');
    return 'triggered';
  })()`);
  console.log('[trigger]', trig);

  // ② 先固定预热 9s（49MB GLB + 4096² PNG 解码慢，实测 9s 后材质就绪），
  //    再 Node 侧短轮询兜底（每次 ev 很快，累计可 >30s）。
  //    就绪判据额外要求头节点是女性头 node_0（单材质），避免撞上 male 回退/竞态。
  await boot.sleep(9000);
  let st = {}, ready = false;
  for (let i = 0; i < 100; i++) {
    await boot.sleep(700);
    st = JSON.parse(await ev(`(function(){
      var av=MF.GLBAvatar, mats=[], all=[];
      if(av._newHead){ av._newHead.traverse(function(o){
        if(!o.isMesh)return; var ms=Array.isArray(o.material)?o.material:[o.material];
        ms.forEach(function(m){ all.push(m?m.name:'null');
          if(m&&m.map){ mats.push({name:o.name,hasImg:!!(m.map.image&&m.map.image.width),
            w:m.map.image&&m.map.image.width,emap:!!m.emissiveMap,i:m.emissiveIntensity}); } });
      }); }
      return JSON.stringify({g:av._currentHeadGender,loading:av._newHeadLoading,mount:!!av._headSwapMounted,
        hasHead:!!av._newHead,mats:mats,all:all});
    })()`));
    // 女性头 = 单个 node_0 材质（male 头是 node_0_1 + 4×BackHeadShell）
    const femaleHead = st.mats.length === 1 && st.mats[0].name === 'node_0';
    const mapReady = st.mats.length > 0 && st.mats.every(x => x.hasImg);
    ready = st.g === 'female' && !st.loading && st.mount && mapReady && femaleHead;
    if (i % 5 === 0 || ready) {
      console.log(`[poll ${i}] g=${st.g} loading=${st.loading} mount=${st.mount} all=${JSON.stringify(st.all)} mapReady=${mapReady} femaleHead=${femaleHead}`);
    }
    if (ready) break;
  }
  if (!ready) { console.error('[FATAL] 女性头贴图未就绪'); ws.close(); boot.cleanup(); process.exitCode = 1; return; }
  console.log('[setup]', JSON.stringify(st));
  await boot.sleep(800);   // 就绪后再稳定一小段，让首帧完成上传

  // ③ 最终舞台复位（待机姿态）
  await ev(`(function(){
    var av=MF.GLBAvatar,c=document.getElementById('three-canvas');
    av.reset(); av.setVisible(true); c.style.display='block'; c.classList.add('active');
    av.resize(innerWidth, innerHeight); return 1;
  })()`);
  await boot.sleep(600);

  const place = async (mode) => {
    const cam = await ev(`(function(){
      var av=MF.GLBAvatar, Box=av._modelBox.constructor, V=av._model.position.constructor;
      av._model.updateMatrixWorld(true);
      var box=new Box().setFromObject(av._model);
      var c=box.getCenter(new V()), size=box.getSize(new V());
      var fov=av._camera.fov*Math.PI/180;
      var dist=size.y/(2*Math.tan(fov/2))*1.15;
      if('${mode}'==='front') av._camera.position.set(c.x, c.y, c.z+dist);
      else                   av._camera.position.set(c.x+dist, c.y, c.z);
      av._camera.lookAt(c.x, c.y, c.z);
      av._camera.updateProjectionMatrix();
      av._renderer.render(av._scene, av._camera);
      return JSON.stringify({mode:'${mode}',center:[+c.x.toFixed(3),+c.y.toFixed(3),+c.z.toFixed(3)],
        size:[+size.x.toFixed(3),+size.y.toFixed(3),+size.z.toFixed(3)],dist:+dist.toFixed(3)});
    })()`);
    console.log('[cam]', cam);
    await boot.sleep(400);
    const s = await send('Page.captureScreenshot', { format: 'png' });
    const out = `${OUT}/fullbody-female-${mode}.png`;
    if (s && s.result) fs.writeFileSync(out, Buffer.from(s.result.data, 'base64'));
    console.log('[shot]', out);
  };
  await place('front');
  await place('side');
  ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
