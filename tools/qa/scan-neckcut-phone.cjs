/**
 * scan-neckcut-phone.cjs —— 真机扫描面罩切割线 neckCutHeight + 读新头居中数据
 * =============================================================================
 * 前置：adb forward tcp:19222 localabstract:chrome_devtools_remote；
 *       8443 HTTPS 在跑；手机解锁 + 人站到摄像头前（或本脚本只静态看 bind pose，无人也行）。
 * 流程：禁缓存 reload → init avatar → 等 new_head 挂载 → 读头部/胸甲世界坐标
 *       → 近景相机下扫 neckCutHeight 多档连拍 → 输出 G:/tmp/neckcut-{档}.png。
 * 看截图定哪档「白 V 切净且深蓝高领完整」，把值烘进 avatar-glb.js 的 helmetClip.neckCutHeight。
 *
 * 用法：node tools/qa/scan-neckcut-phone.cjs
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
const BASE = `http://127.0.0.1:${process.env.CDP_PORT || '19222'}`;

async function shot(send, out) {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  if (s && s.result && s.result.data) { fs.writeFileSync(out, Buffer.from(s.result.data, 'base64')); console.log('[shot]', out); }
  else console.log('[shot] FAILED', out);
}

(async () => {
  let ws;
  try {
    const { send, ev, pageUrl, ws: w, errors } = await boot.connect(BASE, { urlMatch: /8443/ });
    ws = w;
    console.log('[cdp]', pageUrl);
    await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });

    let ready = false;
    for (let i = 0; i < 30; i++) {
      await boot.sleep(1000);
      try { ready = await ev(`!!document.getElementById('three-canvas')&&!!window.MF&&!!MF.GLBAvatar`); } catch (e) {}
      if (ready) break;
    }
    if (!ready) { console.log('FAIL: 页面未就绪'); process.exitCode = 1; return; }

    const initRet = await ev(`(async function(){
      var c=document.getElementById('three-canvas'), av=MF.GLBAvatar;
      if(!av) return 'NO_AV';
      if(!av.isReady()){ try{ av.setGender('male'); await av.init(c,'male'); }catch(e){ return 'INIT_ERR '+e.message; } }
      var t0=Date.now(); while(!av._headSwapMounted && Date.now()-t0<20000){ await new Promise(r=>setTimeout(r,400)); }
      // 藏 UI，只留舞台 + 3D
      document.querySelectorAll('.screen').forEach(function(s){s.style.display='none';});
      var game=document.getElementById('screen-game'); if(game){game.style.display='flex';game.classList.add('active');}
      ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
      var hud=document.querySelector('.hud'); if(hud)hud.style.display='none';
      document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});
      var stage=c.parentNode; if(stage)stage.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
      av.reset(); av.setVisible(true); c.style.display='block'; c.classList.add('active');
      try{ av.resize(innerWidth, innerHeight); }catch(e){}   // ★ 缺这步画布/视口不匹配 → 角色挤左上角
      return JSON.stringify({ ready:av.isReady(), mounted:!!av._headSwapMounted });
    })()`);
    console.log('[init]', initRet);

    // 近景固定机位 + 再次隐藏 GUI（lil-gui 异步 import，创建晚于 init 里的隐藏）
    // 机位用「跟随模型中心」而非硬编码 (0,1.8,0)，避免截图取景偏移（产品游戏内用正常 resize 不受影响）
    await ev(`(function(){var av=MF.GLBAvatar;document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});
      var c=av._modelCenter||{x:0,y:1,z:0};
      av._camera.position.set(c.x,1.82,c.z+1.15);av._camera.lookAt(c.x,1.80,c.z);av._camera.updateProjectionMatrix();return 'cam';})()`);
    await boot.sleep(500);

    // 读新头与胸甲的世界坐标，判断居中偏移方向（x>0 偏右 / x<0 偏左）
    const center = await ev(`(function(){
      try{
        var av=MF.GLBAvatar, Vec3=av._camera.position.constructor, Box3=av._modelBox.constructor;
        av._model.updateMatrixWorld(true);
        var head=av._newHead;
        var hb=new Box3().setFromObject(head), hc=hb.getCenter(new Vec3());
        // 胸甲中线：vanguard_Mesh 包围盒中心（含双臂，近似中线）
        var body=null; av._model.traverse(function(o){ if(o.isMesh && o.name==='vanguard_Mesh') body=o; });
        var bb=new Box3().setFromObject(body), bc=bb.getCenter(new Vec3());
        return JSON.stringify({
          headCenter:{x:+hc.x.toFixed(4),y:+hc.y.toFixed(4),z:+hc.z.toFixed(4)},
          bodyCenter:{x:+bc.x.toFixed(4),y:+bc.y.toFixed(4),z:+bc.z.toFixed(4)},
          dx:+(hc.x-bc.x).toFixed(4),
          posOffset:MF.HEAD_SWAP_CONFIG.positionOffset
        });
      }catch(e){ return 'ERR '+e.message; }
    })()`);
    console.log('[center]', center);

    // 扫切割线档位（uniform 直改，等价于 GUI 滑块）
    const levels = [1.74, 1.78, 1.80, 1.84, 1.88];
    for (const h of levels) {
      await ev(`(function(){var av=MF.GLBAvatar;if(av._neckCutUniform)av._neckCutUniform.value=${h};return ${h};})()`);
      await boot.sleep(600);
      await shot(send, `G:/tmp/neckcut-${String(h).replace('.','_')}.png`);
    }
    // 复位到配置值
    await ev(`(function(){var av=MF.GLBAvatar;if(av._neckCutUniform)av._neckCutUniform.value=MF.HEAD_SWAP_CONFIG.helmetClip.neckCutHeight;return 'reset';})()`);
    console.log('[errors]', JSON.stringify(errors));
  } catch (e) {
    console.error('FAIL:', e && e.message);
    console.error('提示: 重建 adb forward / 唤醒手机 / 确认 8443 在前台');
    process.exitCode = 1;
  } finally { try { if (ws) ws.close(); } catch (e) {} }
})();
