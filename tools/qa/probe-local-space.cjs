/**
 * probe-local-space.cjs —— 探测 vanguard_Mesh 的坐标系：局部 position 范围 vs 世界 bind 范围（headless）
 * 决定 3D box 裁剪的 vLocalPos 用哪个坐标系、GUI 滑块范围与初值。
 */
const boot = require('./cdp-boot.cjs');
(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9431' });
    const { ws: w, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
    ws = w;
    await send('Runtime.enable'); await send('Page.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    let ok = false;
    for (let i = 0; i < 30; i++) { await boot.sleep(1000); try { ok = await ev(`!!(window.MF&&MF.GLBAvatar)`); } catch (e) {} if (ok) break; }
    if (!ok) { console.log('FAIL'); return; }
    await ev(`(async function(){var av=MF.GLBAvatar;if(!av.isReady()){av.setGender('male');await av.init(document.getElementById('three-canvas'),'male');}var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,400));}av._poseActive=true;if(av._mixer)av._mixer.setTime(0);av._model.updateMatrixWorld(true);return 1;})()`);
    const info = await ev(`(function(){
      var av=MF.GLBAvatar, body=null;
      av._model.traverse(function(o){if(o.isMesh&&o.name==='vanguard_Mesh')body=o;});
      if(!body) return JSON.stringify({err:'NO_BODY'});
      var g=body.geometry, pos=g.getAttribute('position'), V=av._camera.position.constructor;
      var out={isSkinned:!!body.isSkinnedMesh, name:body.name, verts:pos.count};
      // matrixWorld 分解
      var wp=new V(), wq=body.quaternion.constructor?new body.quaternion.constructor():null, ws=new V();
      body.matrixWorld.decompose(wp, wq||new THREE.Quaternion(), ws);
      out.matrixWorldPos=[+wp.x.toFixed(4),+wp.y.toFixed(4),+wp.z.toFixed(4)];
      out.matrixWorldScale=[+ws.x.toFixed(4),+ws.y.toFixed(4),+ws.z.toFixed(4)];
      // 局部 position 各轴范围 + 世界 bind 范围（仅胸口区 y世界1.45~1.95,|x世界|<0.3）
      var lb=[9,9,9], ub=[-9,-9,-9];       // 局部全网格
      var lc=[9,9,9], uc=[-9,-9,-9];       // 局部（胸口区对应的顶点）
      var wb=[9,9,9], ubw=[-9,-9,-9];      // 世界 bind（胸口区）
      var chestN=0;
      for(var i=0;i<pos.count;i++){
        var lx=pos.getX(i), ly=pos.getY(i), lz=pos.getZ(i);
        lb[0]=Math.min(lb[0],lx);lb[1]=Math.min(lb[1],ly);lb[2]=Math.min(lb[2],lz);
        ub[0]=Math.max(ub[0],lx);ub[1]=Math.max(ub[1],ly);ub[2]=Math.max(ub[2],lz);
        var v=new V(lx,ly,lz); v.applyMatrix4(body.matrixWorld);
        if(v.y<1.45||v.y>1.95||Math.abs(v.x)>0.30) continue;
        chestN++;
        wb[0]=Math.min(wb[0],v.x);wb[1]=Math.min(wb[1],v.y);wb[2]=Math.min(wb[2],v.z);
        ubw[0]=Math.max(ubw[0],v.x);ubw[1]=Math.max(ubw[1],v.y);ubw[2]=Math.max(ubw[2],v.z);
        lc[0]=Math.min(lc[0],lx);lc[1]=Math.min(lc[1],ly);lc[2]=Math.min(lc[2],lz);
        uc[0]=Math.max(uc[0],lx);uc[1]=Math.max(uc[1],ly);uc[2]=Math.max(uc[2],lz);
      }
      out.localAll={min:lb.map(function(x){return +x.toFixed(3);}),max:ub.map(function(x){return +x.toFixed(3);})};
      out.chestN=chestN;
      out.localChest={min:lc.map(function(x){return +x.toFixed(3);}),max:uc.map(function(x){return +x.toFixed(3);})};
      out.worldChest={min:wb.map(function(x){return +x.toFixed(3);}),max:ubw.map(function(x){return +x.toFixed(3);})};
      return JSON.stringify(out);
    })()`);
    console.log(info);
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally { try { if (ws) ws.close(); } catch (e) {} try { boot.cleanup(); } catch (e) {} process.exit(process.exitCode || 0); }
})();
