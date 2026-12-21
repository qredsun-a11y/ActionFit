/**
 * diag-all-clips-arm.cjs —— 扫描 body.glb 全部动画 clip，量测每个 clip 的手臂摆动幅度
 * 逐个 clip 建独立 mixer，冻结 rAF，逐相位采样左右上臂外张角 + 手腕位置，
 * 输出每个 clip 的角变化范围 / 手腕位移，据此挑一个能让手臂真实摆动的待机动画。
 * headless 零真人。输出 G:/tmp/clip-{name}-{phase}.png（每 clip 首/中两帧）
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9391' });
    const { ws: w, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
    ws = w;
    await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    let ok = false;
    for (let i = 0; i < 30; i++) { await boot.sleep(1000); try { ok = await ev(`!!(window.MF&&MF.GLBAvatar)`); } catch (e) {} if (ok) break; }
    if (!ok) { console.log('FAIL'); return; }
    await ev(`(async function(){
      var av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(document.getElementById('three-canvas'),'male'); }
      var t0=Date.now(); while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,400));}
      av._poseActive=true;
      document.querySelectorAll('.screen').forEach(function(s){s.style.display='none';});
      var g=document.getElementById('screen-game'); if(g){g.style.display='flex';g.classList.add('active');}
      ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
      var hud=document.querySelector('.hud'); if(hud)hud.style.display='none';
      window.__kill=setInterval(function(){document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});},100);
      var c=document.getElementById('three-canvas'); c.style.cssText='width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.setVisible(true); c.style.display='block'; c.classList.add('active');
      try{av.resize(innerWidth,innerHeight);}catch(e){}
      return 'OK';
    })()`);

    // 需要 gltf.animations：从 loader 缓存的 clip 集合取。avatar 只存了 idleAction.getClip()，
    // 但 mixer 的 _actions 未必含全部。用 GLTFLoader 重新解析一次 glb 拿全部 clip 太重，
    // 改用已知 clip 名列表（历史诊断确认 Soldier.glb = Idle/Run/TPose/Walk），逐个 clipAction 采样。
    const result = await ev(`(function(){
      var av=MF.GLBAvatar, THREE_Mixer=av._mixer.constructor;
      var clip=av._idleAction.getClip();
      // 用 idleAction 的 clip 所属 gltf：从 _model.userData 或 mixer 缓存里找不到，
      // 但 clip 是 AnimationClip，可复制改名试。真正全量 clip 需重新 load。
      // 这里返回一个信号，交给脚本侧决定是否重新 load。
      return JSON.stringify({
        idleClipName: clip.name,
        idleDuration: clip.duration,
        note: 'need full clip list via re-load'
      });
    })()`);
    console.log('[probe]', result);

    // 重新加载 Soldier.glb 拿全部 clip（在页面内用已加载的 loader）
    const names = await ev(`(async function(){
      try{
        var mods = await Promise.all([
          import('three'),
          import('three/addons/GLTFLoader.js')
        ]);
        var loader = new mods[1].GLTFLoader();
        var gltf = await new Promise(function(res,rej){ loader.load('./assets/models/Soldier.glb', res, undefined, rej); });
        window.__gltf = gltf;
        return JSON.stringify(gltf.animations.map(function(a){return {name:a.name,dur:+a.duration.toFixed(3)};}));
      }catch(e){ return 'ERR '+e.message; }
    })()`);
    console.log('[allClips]', names);

    let nl; try { nl = JSON.parse(names); } catch (e) { console.log('FAIL parse clips'); return; }
    if (!Array.isArray(nl)) { console.log('FAIL: clips 非数组', names); return; }

    // 逐个 clip：用独立 mixer 驱动 _model，采样手臂角
    const report = await ev(`(function(){
      var av=MF.GLBAvatar, gltf=window.__gltf, Mixer=av._mixer.constructor;
      var V=av._camera.position.constructor, Q=av._bones['mixamorigHips'].quaternion.constructor;
      function armAngle(bn){
        var b=av._bones[bn]; if(!b) return null;
        var q=b.getWorldQuaternion(new Q());
        var dir=new V(0,1,0).applyQuaternion(q).normalize();
        return +(Math.acos(Math.max(-1,Math.min(1,dir.dot(new V(0,-1,0)))))*180/Math.PI).toFixed(1);
      }
      function wrist(bn){ var b=av._bones[bn]; return b?b.getWorldPosition(new V()):null; }
      var out=[];
      gltf.animations.forEach(function(clip){
        var m=new Mixer(av._model), a=m.clipAction(clip); a.play();
        var N=12, samples=[];
        for(var i=0;i<=N;i++){
          m.setTime(clip.duration*i/N); av._model.updateMatrixWorld(true);
          samples.push({L:armAngle('mixamorigLeftArm'), R:armAngle('mixamorigRightArm'),
                        lw:wrist('mixamorigLeftHand'), rw:wrist('mixamorigRightHand')});
        }
        function rng(key){ var v=samples.map(function(s){return s[key];}).filter(function(x){return x!=null;});
          return v.length? [Math.min.apply(null,v), Math.max.apply(null,v)]:null; }
        function wristTravel(which){
          var ps=samples.map(function(s){return s[which];}).filter(Boolean); if(!ps.length) return 0;
          var r=0; for(var i=1;i<ps.length;i++) r+=ps[i].distanceTo(ps[i-1]); return +r.toFixed(3);
        }
        out.push({name:clip.name, dur:+clip.duration.toFixed(3),
          L:rng('L'), R:rng('R'),
          Ltravel:+(Math.max.apply(null,samples.map(function(s){return s.L||0;}))-Math.min.apply(null,samples.map(function(s){return s.L||0;}))).toFixed(1),
          Rtravel:+(Math.max.apply(null,samples.map(function(s){return s.R||0;}))-Math.min.apply(null,samples.map(function(s){return s.R||0;}))).toFixed(1),
          lwTravel:wristTravel('lw'), rwTravel:wristTravel('rw')});
        m.stopAllAction();
      });
      // 恢复 idle 相位
      av._idleAction.play(); av._mixer.setTime(0); av._model.updateMatrixWorld(true);
      return JSON.stringify(out);
    })()`);
    console.log('[report]', report);
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally { try { if (ws) ws.close(); } catch (e) {} try { boot.cleanup(); } catch (e) {} process.exit(process.exitCode || 0); }
})();
