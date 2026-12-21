/**
 * diag-idle-arm-phase.cjs —— 诊断 Idle 动画中双臂外张/贴身随相位的变化（headless，零真人）
 * 冻结 rAF 的 mixer 更新，逐相位 mixer.setTime(t) 采样左右上臂骨骼的世界方向，
 * 换算「上臂与竖直向下夹角」= 外张角（越大越外张/手臂抬起，越小越贴身下垂）。
 * 输出：
 *   - 每相位 t / 左角 / 右角 / 左手腕距身体中线 x / 右手腕 x
 *   - 最贴身相位、最外张相位
 *   - 关键相位截图 G:/tmp/armphase-{t}.png（默认 0 / 1/4 / 1/2 / 3/4 周期）
 * 用法：CDP_BASE=http://127.0.0.1:93xx node tools/qa/diag-idle-arm-phase.cjs
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');

(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9381' });
    const { ws: w, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
    ws = w;
    await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    let mounted = false;
    for (let i = 0; i < 30; i++) {
      await boot.sleep(1000);
      try { mounted = await ev(`!!(window.MF&&MF.GLBAvatar)`); } catch (e) {}
      if (mounted) break;
    }
    if (!mounted) { console.log('FAIL: 未挂载'); return; }

    console.log('[init]', await ev(`(async function(){
      var av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(document.getElementById('three-canvas'),'male'); }
      var t0=Date.now(); while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,400));}
      return 'OK clip='+(av._idleAction&&av._idleAction.getClip()?av._idleAction.getClip().name:'none');
    })()`));

    // 冻结 rAF mixer 更新 + 藏 UI/GUI + 固定相机
    await ev(`(function(){
      var av=MF.GLBAvatar;
      av._poseActive=true;   // 让 tick 跳过 mixer.update，避免覆盖手动 setTime
      document.querySelectorAll('.screen').forEach(function(s){s.style.display='none';});
      var g=document.getElementById('screen-game'); if(g){g.style.display='flex';g.classList.add('active');}
      ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
      var hud=document.querySelector('.hud'); if(hud)hud.style.display='none';
      window.__killGui=setInterval(function(){document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});},100);
      var c=document.getElementById('three-canvas'); c.style.cssText='width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.setVisible(true); c.style.display='block'; c.classList.add('active');
      try{av.resize(innerWidth,innerHeight);}catch(e){}
      return 'frozen';
    })()`);

    // 采样整个周期 24 点
    const samples = await ev(`(function(){
      var av=MF.GLBAvatar, mx=av._mixer, act=av._idleAction;
      if(!mx||!act) return 'NO_MIXER';
      var clip=act.getClip(), dur=clip.duration, N=24;
      var V=av._camera.position.constructor, Q=av._bones['mixamorigHips'].quaternion.constructor;
      // 交叉验证：clip 里是否有手臂骨骼轨道
      var armTracks=clip.tracks.filter(function(tr){return /LeftArm|RightArm|LeftForeArm|RightForeArm/.test(tr.name);}).map(function(tr){return tr.name;});
      function armAngle(boneName){
        var b=av._bones[boneName]; if(!b) return null;
        var q=b.getWorldQuaternion(new Q());
        // 上臂长轴：Mixamo 骨骼局部 +Y 指向子骨骼（前臂）。转到世界后与竖直向下(0,-1,0)夹角=外张角
        var dir=new V(0,1,0).applyQuaternion(q).normalize();
        var down=new V(0,-1,0);
        var dot=Math.max(-1,Math.min(1,dir.dot(down)));
        return +(Math.acos(dot)*180/Math.PI).toFixed(1);   // 0=完全垂下贴身，越大越外张/抬起
      }
      function wristX(boneName){
        var b=av._bones[boneName]; if(!b) return null;
        var p=b.getWorldPosition(new V()); return +p.x.toFixed(3);
      }
      act.play(); act.paused=false;   // ⚠ 不能 paused：Three.js setTime 在 paused 时不推进，会读到同一姿态
      var out=[];
      for(var i=0;i<=N;i++){
        var t=dur*i/N;
        mx.setTime(t); av._model.updateMatrixWorld(true);
        out.push({t:+t.toFixed(3), at:+act.time.toFixed(3),
          L:armAngle('mixamorigLeftArm'), R:armAngle('mixamorigRightArm'),
          lw:wristX('mixamorigLeftHand'), rw:wristX('mixamorigRightHand')});
      }
      return JSON.stringify({dur:+dur.toFixed(3), armTracks:armTracks, samples:out});
    })()`);
    console.log('[samples]', samples);

    let sd; try { sd = JSON.parse(samples); } catch (e) { console.log('FAIL: samples 非 JSON', samples); return; }
    if (sd.samples && sd.samples.length) {
      const byL = [...sd.samples].filter(s=>s.L!=null).sort((a,b)=>a.L-b.L);
      const byR = [...sd.samples].filter(s=>s.R!=null).sort((a,b)=>a.R-b.R);
      console.log('[summary]', JSON.stringify({
        duration: sd.dur,
        leftMostTight: byL[0], leftMostSpread: byL[byL.length-1],
        rightMostTight: byR[0], rightMostSpread: byR[byR.length-1],
        L_range: [byL[0].L, byL[byL.length-1].L],
        R_range: [byR[0].R, byR[byR.length-1].R]
      }));
    }

    // 关键相位截图：0 / 1/4 / 1/2 / 3/4 周期
    const marks = [0, 0.25, 0.5, 0.75];
    for (const f of marks) {
      await ev(`(function(){var av=MF.GLBAvatar,mx=av._mixer,a=av._idleAction,d=a.getClip().duration;mx.setTime(${f}*d);av._model.updateMatrixWorld(true);return ${f};})()`);
      await boot.sleep(400);
      const s = await send('Page.captureScreenshot', { format: 'png' });
      if (s && s.result && s.result.data) {
        const out = `G:/tmp/armphase-${String(f).replace('.','_')}.png`;
        fs.writeFileSync(out, Buffer.from(s.result.data, 'base64'));
        console.log('[shot]', out);
      }
    }
    console.log('[errors-done]');
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally {
    try { if (ws) ws.close(); } catch (e) {}
    try { boot.cleanup(); } catch (e) {}
    process.exit(process.exitCode || 0);
  }
})();
