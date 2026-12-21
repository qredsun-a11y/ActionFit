/**
 * scan-headneck-cut.cjs —— 运行时实验：给 new_head 材质注入世界 y 裁剪，扫描阈值
 * 找能切掉下巴两侧灰白残余领片、又保住下巴尖的阈值。截图对比，不改源码。
 * 灰角顶点 y≈1.82~1.84 |x|≈0.08~0.12；下巴尖 y≈1.80~1.84 居中。
 * 用「y < cutY 且 |x| > sideX」的盒式裁剪：只切两侧低片，保住正中下巴。
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9419' });
    const { ws: w, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
    ws = w;
    await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    let mounted = false;
    for (let i = 0; i < 30; i++) { await boot.sleep(1000); try { mounted = await ev(`!!(window.MF&&MF.GLBAvatar)`); } catch (e) {} if (mounted) break; }
    if (!mounted) { console.log('FAIL'); return; }
    // 主动 init 并等新头挂载（页面默认停菜单）
    await ev(`(async function(){
      var av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(document.getElementById('three-canvas'),'male'); }
      var t0=Date.now(); while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,400));}
      return 'OK mounted='+!!av._headSwapMounted;
    })()`);
    for (let i = 0; i < 20; i++) {
      try { if (await ev(`!!(window.MF&&MF.GLBAvatar&&MF.GLBAvatar._headSwapMounted&&MF.GLBAvatar._newHead)`)) break; } catch (e) {}
      await boot.sleep(500);
    }
    console.log('[inject]', await ev(`(function(){
      var av=MF.GLBAvatar;
      if(!av._newHead) return 'NO_HEAD';
      // 世界坐标盒裁剪 uniform：cutY 高度线；sideX 外侧阈值；cutZ 后方 z 阈值（z<cutZ 才切）
      window.__cutU={value:99}; window.__sideU={value:99}; window.__innerU={value:-99};
      var mesh=null; av._newHead.traverse(function(o){if(o.isMesh&&o.geometry)mesh=o;});
      if(!mesh) return 'NO_MESH';
      var m=Array.isArray(mesh.material)?mesh.material[0]:mesh.material;
      var prev=m.onBeforeCompile;
      var NL=String.fromCharCode(10);
      m.onBeforeCompile=function(shader,r){
        if(prev)prev(shader,r);
        shader.uniforms.uCutY=window.__cutU; shader.uniforms.uSideX=window.__sideU; shader.uniforms.uInnerCutY=window.__innerU; // uInnerCutY 复用为 cutZ
        shader.vertexShader='varying vec3 vHeadW;'+NL+shader.vertexShader;
        shader.vertexShader=shader.vertexShader.replace('#include <begin_vertex>',
          ['#include <begin_vertex>',' vHeadW=(modelMatrix*vec4(transformed,1.0)).xyz;'].join(NL));
        shader.fragmentShader=['uniform float uCutY;uniform float uSideX;uniform float uInnerCutY;varying vec3 vHeadW;',shader.fragmentShader].join(NL);
        shader.fragmentShader=shader.fragmentShader.replace('void main() {',
          ['void main() {',' float ax=abs(vHeadW.x);',' float line=(ax>uSideX)?uCutY:uInnerCutY;',' if(vHeadW.y<line && vHeadW.z<uInnerCutY) discard;'].join(NL));
      };
      m.customProgramCacheKey=function(){return 'headneckcut-exp';};
      m.needsUpdate=true;
      return 'OK';
    })()`));
    // 先做一次离屏初始化（避免首帧编译卡住扫描）
    await boot.sleep(1500);

    // inner 复用为 cutZ：只有 z<cutZ 的后方低片才切；下巴尖 z≈0.19 保留
    const levels = [
      { tag:'none',     cutY:99,   sideX:99, inner:-99 },
      { tag:'z10y184',  cutY:1.84, sideX:0.06, inner:0.10 },
      { tag:'z13y184',  cutY:1.84, sideX:0.06, inner:0.13 },
      { tag:'z15y184',  cutY:1.84, sideX:0.06, inner:0.15 },
      { tag:'z13sx9',   cutY:1.86, sideX:0.09, inner:0.13 },
    ];
    // 先设好取景/GUI 隐藏
    await ev(`(function(){
      var av=MF.GLBAvatar;
      document.querySelectorAll('.screen').forEach(function(s){s.style.display='none';});
      var g=document.getElementById('screen-game'); if(g){g.style.display='flex';g.classList.add('active');}
      ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
      var hud=document.querySelector('.hud'); if(hud)hud.style.display='none';
      var c=document.getElementById('three-canvas'), st=c.parentNode; if(st)st.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.reset(); av.setVisible(true); c.style.display='block'; c.classList.add('active');
      try{av.resize(innerWidth,innerHeight);}catch(e){}
      av._poseActive=true; if(av._mixer)av._mixer.setTime(0); av._model.updateMatrixWorld(true);
      window.__hideGui=setInterval(function(){document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});},100);
      av._camera.position.set(0,1.82,0.78); av._camera.lookAt(0,1.80,0); av._camera.updateProjectionMatrix();
      if(av._mechanicalCollar) av._mechanicalCollar.visible=false;
      return 1;
    })()`);
    for (const lv of levels) {
      await ev(`(function(){window.__cutU.value=${lv.cutY};window.__sideU.value=${lv.sideX};window.__innerU.value=${lv.inner};return 1;})()`);
      await boot.sleep(500);
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      if (shot && shot.result && shot.result.data) {
        const out = `G:/tmp/headcut-${lv.tag}.png`;
        fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
        console.log('[shot]', out, `cutY=${lv.cutY} sideX=${lv.sideX} cutZ=${lv.inner}`);
      }
    }
    await ev(`clearInterval(window.__hideGui)`);
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally { try { if (ws) ws.close(); } catch (e) {} try { boot.cleanup(); } catch (e) {} process.exit(process.exitCode || 0); }
})();
