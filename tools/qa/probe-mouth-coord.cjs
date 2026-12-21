/**
 * probe-mouth-coord.cjs —— 精确定位嘴角阴影对应的贴图像素（headless，不占真机）
 * 编码贴图用 canvas + THREE.Texture，flipY=false / NoColorSpace，加载方式与
 *   preview-texture-flat.cjs 的原始 JPEG 完全一致 → 编码像素(col,row)的屏幕落点
 *   == JPEG 像素(col,row)的落点。
 * 渲染三遍：
 *   Pass1 掩码：头=红
 *   Pass2 坐标编码（无光照）：从 framebuffer 解出每个屏幕像素的 (tx,ty)
 *   Pass3 原始贴图无光照渲染：用于 flipY 校验（lin 比较）
 *   Pass4 原始贴图正常光照渲染（与 A 图一致，参考）
 * 输出 G:/tmp/mouth-coord-grid.json：{sx,sy,onHead,rgbLit,rgbUnlit,tx,ty}
 * 用法：node tools/qa/probe-mouth-coord.cjs
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');
(async () => {
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: process.env.PAGE_URL || boot.DEFAULT_PAGE });
  await boot.sleep(4500);

  const res = await ev(`(async function(){
    var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
    if(!av.isReady()){av.setGender('male');await av.init(c,'male');}
    var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,300));}
    document.querySelectorAll('.screen').forEach(function(x){x.style.display='none';});
    var g=document.getElementById('screen-game');if(g){g.style.display='flex';g.classList.add('active');}
    ['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
    var hud=document.querySelector('.hud');if(hud)hud.style.display='none';
    var st=c.parentNode;if(st)st.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
    av.setVisible(true);c.style.display='block';c.classList.add('active');
    av.resize(innerWidth,innerHeight);
    av.reset();av._poseActive=true;if(av._mixer)av._mixer.setTime(0);
    var cc=av._modelCenter||{x:0,z:0};
    av._camera.position.set(cc.x||0,1.86,(cc.z||0)+0.95);
    av._camera.lookAt(cc.x||0,1.84,cc.z||0);av._camera.updateProjectionMatrix();

    var THREE=await import('three');
    var S=512, cv=document.createElement('canvas');cv.width=S;cv.height=S;
    var ctx=cv.getContext('2d'), idat=ctx.createImageData(S,S);
    for(var row=0;row<S;row++)for(var col=0;col<S;col++){
      var i=(row*S+col)*4;
      idat.data[i]=col&255; idat.data[i+1]=row&255;
      idat.data[i+2]=((col>>8)*16)+(row>>8); idat.data[i+3]=255;
    }
    ctx.putImageData(idat,0,0);
    var enc=new THREE.Texture(cv); enc.needsUpdate=true;
    enc.flipY=false; enc.colorSpace=THREE.NoColorSpace;
    enc.magFilter=THREE.NearestFilter; enc.minFilter=THREE.NearestFilter; enc.generateMipmaps=false;

    var headMeshes=[]; av._newHead.traverse(function(o){if(o.isMesh)headMeshes.push(o);});
    var saved=headMeshes.map(function(o){return {o:o,wasArr:Array.isArray(o.material),mat:o.material};});
    // 记录原始贴图
    var origMap=null;
    saved.forEach(function(s){var arr=Array.isArray(s.mat)?s.mat:[s.mat];arr.forEach(function(m){if(m&&m.map&&!origMap)origMap=m.map;});});

    var gl=av._renderer.getContext();
    var W=gl.drawingBufferWidth,H=gl.drawingBufferHeight;
    function readFB(){var b=new Uint8Array(W*H*4);gl.readPixels(0,0,W,H,gl.RGBA,gl.UNSIGNED_BYTE,b);return b;}
    var outCS=av._renderer.outputColorSpace;
    av._renderer.outputColorSpace=THREE.LinearSRGBColorSpace;

    // Pass1 掩码
    saved.forEach(function(s){var mk=function(){return new THREE.MeshBasicMaterial({color:0xff0000,side:THREE.DoubleSide,toneMapped:false});};s.o.material=s.wasArr?s.mat.map(mk):mk();});
    av._renderer.render(av._scene,av._camera); var mask=readFB();

    // Pass2 坐标编码
    saved.forEach(function(s){var arr=Array.isArray(s.mat)?s.mat:[s.mat];var na=arr.map(function(m){if(m&&m.map)return new THREE.MeshBasicMaterial({map:enc,side:m.side,toneMapped:false});return new THREE.MeshBasicMaterial({color:0x000000,side:THREE.DoubleSide,toneMapped:false});});s.o.material=s.wasArr?na:na[0];});
    av._renderer.render(av._scene,av._camera); var coord=readFB();

    // Pass3 原始贴图无光照（用于 flip 校验）
    saved.forEach(function(s){var arr=Array.isArray(s.mat)?s.mat:[s.mat];var na=arr.map(function(m){if(m&&m.map)return new THREE.MeshBasicMaterial({map:m.map,side:m.side,toneMapped:false});return new THREE.MeshBasicMaterial({color:0x000000,side:THREE.DoubleSide,toneMapped:false});});s.o.material=s.wasArr?na:na[0];});
    av._renderer.render(av._scene,av._camera); var unlit=readFB();

    // Pass4 原样（正常光照）
    saved.forEach(function(s){s.o.material=s.mat;});
    av._renderer.outputColorSpace=outCS;
    av._renderer.render(av._scene,av._camera); var lit=readFB();

    // 导出 unlit 原贴图渲染整帧（左下原点 RGBA）供 Python 转图
    window.__dumpBufs={W:W,H:H,unlit:Array.from(unlit),lit:Array.from(lit),mask:Array.from(mask)};
    function idx(sx,sy){var gx=Math.round(sx*W/innerWidth),gy=Math.round((innerHeight-1-sy)*H/innerHeight);return (gy*W+gx)*4;}
    var grid=[];
    for(var sy=545;sy<=605;sy+=2)for(var sx=160;sx<=340;sx+=2){
      var i=idx(sx,sy);
      var onHead=(mask[i]>200&&mask[i+1]<60&&mask[i+2]<60)?1:0;
      var cr=coord[i],cg=coord[i+1],cb=coord[i+2];
      var tx=(cr&255)+(((cb>>4)&1)*256), ty=(cg&255)+((cb&15)*256);
      var valid=(tx<512&&ty<512)?1:0;
      grid.push([sx,sy,onHead,lit[i],lit[i+1],lit[i+2],unlit[i],unlit[i+1],unlit[i+2],valid?tx:-1,valid?ty:-1]);
    }
    return JSON.stringify({W:W,H:H,cw:innerWidth,ch:innerHeight,grid:grid,dump:window.__dumpBufs});
  })()`);
  const obj = JSON.parse(res);
  console.log('[meta]', obj.W, obj.H, 'grid', obj.grid.length);
  fs.writeFileSync('G:/tmp/mouth-coord-grid.json', JSON.stringify(obj));
  console.log('[json] G:/tmp/mouth-coord-grid.json');
  ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
