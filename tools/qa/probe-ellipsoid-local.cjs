/**
 * probe-ellipsoid-local.cjs —— 计算"世界后移 0.06"对应的椭球局部顶点位移，
 * 并输出重建 GLB 需要的新 center。
 */
const boot = require('./cdp-boot.cjs');
(async () => {
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.reload', { ignoreCache: true });
  for (let i=0;i<30;i++){await boot.sleep(1000);try{if(await ev('!!(window.MF&&MF.GLBAvatar)'))break;}catch(e){}}
  const r = await ev(`(async function(){var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
    if(!av.isReady()){av.setGender('male');await av.init(c,'male');}
    var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,300));}
    var o=null;if(av._targetHeadBone)av._targetHeadBone.traverse(function(x){if(x.name==='node_0_2')o=x;});
    o.updateWorldMatrix(true,false);
    var M=o.matrixWorld, e=M.elements;
    // 世界位移向量 d=(0,0,-0.06)。求局部位移 = M^-1 * d（只取线性部分）
    // M 为上 3x3 列主序: e[0],e[1],e[2] 第0列; e[4..6]第1列; e[8..10]第2列
    var a00=e[0],a10=e[1],a20=e[2],a01=e[4],a11=e[5],a21=e[6],a02=e[8],a12=e[9],a22=e[10];
    // 求逆矩阵 (3x3)
    var A=a11*a22-a12*a21, B=-(a01*a22-a02*a21), C=a01*a12-a02*a11;
    var det=a00*A+a10*B+a20*C;
    var i00=A/det, i10=-(a10*a22-a12*a20)/det, i20=(a10*a21-a11*a20)/det;
    var i01=B/det, i11=(a00*a22-a02*a20)/det, i21=-(a00*a21-a01*a20)/det;
    var i02=C/det, i12=-(a00*a12-a01*a10)/det, i22=(a00*a11-a01*a10)/det;
    var dx=0,dy=0,dz=-0.06;
    var lx=i00*dx+i01*dy+i02*dz;
    var ly=i10*dx+i11*dy+i12*dz;
    var lz=i20*dx+i21*dy+i22*dz;
    // 椭球当前局部 bbox 中心
    var pos=o.geometry.attributes.position;
    var xmin=1e9,xmax=-1e9,ymin=1e9,ymax=-1e9,zmin=1e9,zmax=-1e9;
    for(var i=0;i<pos.count;i++){var x=pos.getX(i),y=pos.getY(i),z=pos.getZ(i);
      if(x<xmin)xmin=x;if(x>xmax)xmax=x;if(y<ymin)ymin=y;if(y>ymax)ymax=y;if(z<zmin)zmin=z;if(z>zmax)zmax=z;}
    var cx=(xmin+xmax)/2,cy=(ymin+ymax)/2,cz=(zmin+zmax)/2;
    return JSON.stringify({localDelta:[+lx.toFixed(4),+ly.toFixed(4),+lz.toFixed(4)],
      curCenter:[+cx.toFixed(4),+cy.toFixed(4),+cz.toFixed(4)],
      newCenter:[+(cx+lx).toFixed(4),+(cy+ly).toFixed(4),+(cz+lz).toFixed(4)],
      radii:[+((xmax-xmin)/2).toFixed(4),+((ymax-ymin)/2).toFixed(4),+((zmax-zmin)/2).toFixed(4)],
      mScale:[+Math.sqrt(e[0]*e[0]+e[1]*e[1]+e[2]*e[2]).toFixed(4),+Math.sqrt(e[4]*e[4]+e[5]*e[5]+e[6]*e[6]).toFixed(4),+Math.sqrt(e[8]*e[8]+e[9]*e[9]+e[10]*e[10]).toFixed(4)]});})()`);
  console.log('[probe]', r);
  await ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL:', e && e.message); process.exitCode = 1; });
