/**
 * probe-gray-collar.cjs —— 定位下巴两侧灰白残余领片的世界坐标（headless）
 * 网格统计 vanguard_Mesh 顶点：y 1.74~1.86 × |x| 0.05~0.25，按 (x桶,y桶) 收集
 * z 范围与数量，用于设计"下巴后方灰白残余圆领"的定向裁剪盒，不伤蓝领圈/白V护领。
 */
const boot = require('./cdp-boot.cjs');
(async () => {
  let ws;
  try {
    const base = await boot.ensure({ base: process.env.CDP_BASE || 'http://127.0.0.1:9414' });
    const { ws: w, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
    ws = w;
    await send('Runtime.enable'); await send('Page.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    let ok = false;
    for (let i = 0; i < 30; i++) { await boot.sleep(1000); try { ok = await ev(`!!(window.MF&&MF.GLBAvatar)`); } catch (e) {} if (ok) break; }
    if (!ok) { console.log('FAIL'); return; }
    const info = await ev(`(async function(){
      var av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(document.getElementById('three-canvas'),'male'); }
      var t0=Date.now(); while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,400));}
      av._poseActive=true; if(av._mixer)av._mixer.setTime(0); av._model.updateMatrixWorld(true);
      var V=av._camera.position.constructor;
      var body=null; av._model.traverse(function(o){if(o.isMesh&&o.name==='vanguard_Mesh')body=o;});
      var out={rows:[]};
      if(body){
        var pos=body.geometry.getAttribute('position');
        // 按 |x| 桶(0.02) 与 y 桶(0.02) 分格；只统计前侧 z>0 的点（面罩/领片在前）
        var grid={};
        for(var i=0;i<pos.count;i++){
          var v=new V(pos.getX(i),pos.getY(i),pos.getZ(i)); body.localToWorld(v);
          if(v.y<1.74||v.y>1.86) continue;
          var ax=Math.abs(v.x); if(ax<0.04||ax>0.26) continue;
          if(v.z<0.0) continue;  // 只看朝屏幕前侧
          var xk=(Math.round(ax*50)/50).toFixed(2), yk=(Math.round(v.y*50)/50).toFixed(2);
          var k=xk+'|'+yk;
          if(!grid[k])grid[k]={ax:+xk,n:0,zmin:9,zmax:-9};
          var g=grid[k]; g.n++; g.zmin=Math.min(g.zmin,v.z); g.zmax=Math.max(g.zmax,v.z);
        }
        Object.keys(grid).forEach(function(k){out.rows.push(Object.assign({k:k},grid[k]));});
        out.rows.sort(function(a,b){return b.y-a.y||a.ax-b.ax;});
      }
      // 顺带给出当前 cut 在若干 x 的保留高度
      var C=MF.HEAD_SWAP_CONFIG.helmetClip;
      out.cut=[]; for(var x=0;x<=0.24;x+=0.04){out.cut.push({x:+x.toFixed(2),h:+(C.neckCutHeight-x*x*C.sideCurveFactor).toFixed(3)});}
      return JSON.stringify(out);
    })()`);
    console.log(info);
  } catch (e) { console.error('FAIL:', e && e.message); process.exitCode = 1; }
  finally { try { if (ws) ws.close(); } catch (e) {} try { boot.cleanup(); } catch (e) {} process.exit(process.exitCode || 0); }
})();
