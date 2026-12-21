/** _hair_proto2.cjs —— 发束沿 local Z(上下)延伸：经度用 atan2(ux,uy) 绕 Z 轴；提高细分。*/
const fs=require('fs');const boot=require('./cdp-boot.cjs');
const BASE={c:[0,-0.17,-0.39],r:[0.34,0.30,0.43],top:0.72,taper:0.55};
const cases=[
 {n:'G0',N:0, amp:0.0},
 {n:'G1',N:14, amp:0.020},
 {n:'G2',N:18, amp:0.030},
 {n:'G3',N:22, amp:0.028},
 {n:'G4',N:16, amp:0.040},
];
(async()=>{const base=await boot.ensure();const {ws,send,ev}=await boot.connect(base,{urlMatch:/8765/});
await send('Runtime.enable');await send('Page.enable');await send('Network.setCacheDisabled',{cacheDisabled:true});
await send('Page.reload',{ignoreCache:true});
for(let i=0;i<30;i++){await boot.sleep(1000);try{if(await ev('!!(window.MF&&MF.GLBAvatar)'))break;}catch(e){}}
await ev(`(async function(){var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
if(!av.isReady()){av.setGender('male');await av.init(c,'male');}
var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,300));}
document.querySelectorAll('.screen').forEach(function(x){x.style.display='none';});
var g=document.getElementById('screen-game');if(g){g.style.display='flex';g.classList.add('active');}
['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
var hud=document.querySelector('.hud');if(hud)hud.style.display='none';
var st=c.parentNode;if(st)st.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
av.reset();av.setVisible(true);c.style.display='block';c.classList.add('active');
try{av.resize(innerWidth,innerHeight);}catch(e){}
av._poseActive=false;if(av._mixer)av._mixer.setTime(0);
if(!window.__hideGui)window.__hideGui=setInterval(function(){document.querySelectorAll('.lil-gui').forEach(function(e){e.style.display='none';});},100);
window.__cam=function(mode){var cc=av._modelCenter||{x:0,z:0};
if(mode==='side')av._camera.position.set(0.95,1.80,0.72);
if(mode==='back')av._camera.position.set(cc.x,1.80,cc.z-1.3);
av._camera.lookAt(cc.x,1.78,cc.z);av._camera.updateProjectionMatrix();};
var o=null;if(av._targetHeadBone)av._targetHeadBone.traverse(function(x){if(x.name==='node_0_2')o=x;});
window.__shell=o;return o?('OK'):'NO';})()`).then(r=>console.log('[init]',r));

// 生成高细分球面顶点（96x48），替换椭球 geometry
await ev(`(function(){var o=window.__shell;var SU=96,SV=48;var pos=[],idx=[],uv=[];
  for(var j=0;j<=SV;j++){var v=j/SV,th=v*Math.PI,st=Math.sin(th),ct=Math.cos(th);
    for(var i=0;i<=SU;i++){var u=i/SU,ph=u*2*Math.PI,sp=Math.sin(ph),cp=Math.cos(ph);
      pos.push(st*cp,ct,st*sp);uv.push(u,v);}}
  for(var j=0;j<SV;j++)for(var i=0;i<SU;i++){var a=j*(SU+1)+i,b=a+SU+1;idx.push(a,b,a+1,b,b+1,a+1);}
  var g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  g.setIndex(idx);o.geometry.dispose();o.geometry=g;
  window.__unit=Float32Array.from(pos);return 'verts='+pos.length/3;})()`).then(r=>console.log('[geo]',r));

for(const c of cases){
  const r=await ev(`(function(){var o=window.__shell,pos=o.geometry.attributes.position,unit=window.__unit;
    var cx=${BASE.c[0]},cy=${BASE.c[1]},cz=${BASE.c[2]},rx=${BASE.r[0]},ry=${BASE.r[1]},rz=${BASE.r[2]},top=${BASE.top},taper=${BASE.taper};
    var N=${c.N},amp=${c.amp};
    for(var k=0;k<pos.count;k++){
      var ux=unit[k*3],uy=unit[k*3+1],uz=unit[k*3+2];
      var kz=uz<0?top:1.0;
      var kt=uz>0?(1-taper*uz):1.0;
      // 发束：绕 local Z 轴(uz) 的方位角 atan2(ux,uy)，发束沿 Z(上下)延伸
      var az=Math.atan2(ux,uy);
      var groove=Math.cos(az*N);
      var fade=Math.pow(Math.max(0,1-Math.abs(uz)),0.35); // 头顶/底部减弱
      var rr=1+groove*amp*fade;
      pos.setXYZ(k, cx+ux*rx*kt*rr, cy+uy*ry*kt*rr, cz+uz*rz*kz);
    }
    pos.needsUpdate=true;o.geometry.computeBoundingSphere();o.geometry.computeVertexNormals();
    return 'ok';})()`);
  for(const v of ['side','back']){
    await ev(`window.__cam('${v}');MF.GLBAvatar._renderer.render(MF.GLBAvatar._scene,MF.GLBAvatar._camera);`);
    await boot.sleep(150);
    const s=await send('Page.captureScreenshot',{format:'png'});
    if(s&&s.result)fs.writeFileSync('G:/tmp/hair2-'+c.n+'-'+v+'.png',Buffer.from(s.result.data,'base64'));
  }
  console.log('['+c.n+']',r);
}
await ws.close();boot.cleanup();})().catch(e=>{console.error('FAIL:',e.message);process.exitCode=1;});
