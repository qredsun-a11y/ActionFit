/** _hair_proto3.cjs —— 发束几何 + 顶点颜色渐变（隆起亮/沟槽暗），匹配原刘海明暗层次。*/
const fs=require('fs');const boot=require('./cdp-boot.cjs');
const BASE={c:[0,-0.17,-0.39],r:[0.34,0.30,0.43],top:0.72,taper:0.55};
const N=14, AMP=0.020;
// 顶点颜色：暗色基 + 亮色渐变。lo/hi 为线性 rgb
const cases=[
 {n:'V0',lo:[0.016,0.0252,0.0561],hi:[0.016,0.0252,0.0561]}, // 无渐变对照
 {n:'V1',lo:[0.016,0.0252,0.0561],hi:[0.045,0.075,0.145]},
 {n:'V2',lo:[0.016,0.0252,0.0561],hi:[0.070,0.110,0.195]},
 {n:'V3',lo:[0.022,0.042,0.095], hi:[0.085,0.130,0.220]},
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

// 高细分球面 + 顶点色属性
await ev(`(function(){var o=window.__shell,SU=96,SV=48;var pos=[],idx=[],uv=[],unit=[];
  for(var j=0;j<=SV;j++){var v=j/SV,th=v*Math.PI,st=Math.sin(th),ct=Math.cos(th);
    for(var i=0;i<=SU;i++){var u=i/SU,ph=u*2*Math.PI,sp=Math.sin(ph),cp=Math.cos(ph);
      var ux=st*cp,uy=ct,uz=st*sp;unit.push(ux,uy,uz);pos.push(ux,uy,uz);uv.push(u,v);}}
  for(var j=0;j<SV;j++)for(var i=0;i<SU;i++){var a=j*(SU+1)+i,b=a+SU+1;idx.push(a,b,a+1,b,b+1,a+1);}
  var g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  g.setAttribute('color',new THREE.Float32BufferAttribute(new Float32Array(pos.length),3));
  g.setIndex(idx);o.geometry.dispose();o.geometry=g;
  window.__unit=Float32Array.from(unit);
  o.material.vertexColors=true;o.material.color.setRGB(1,1,1);o.material.needsUpdate=true;
  return 'verts='+pos.length/3;})()`).then(r=>console.log('[geo]',r));

for(const c of cases){
  const r=await ev(`(function(){var o=window.__shell,g=o.geometry,pos=g.attributes.position,col=g.attributes.color,unit=window.__unit;
    var cx=${BASE.c[0]},cy=${BASE.c[1]},cz=${BASE.c[2]},rx=${BASE.r[0]},ry=${BASE.r[1]},rz=${BASE.r[2]},top=${BASE.top},taper=${BASE.taper};
    var N=${N},amp=${AMP},lo=${JSON.stringify(c.lo)},hi=${JSON.stringify(c.hi)};
    for(var k=0;k<pos.count;k++){
      var ux=unit[k*3],uy=unit[k*3+1],uz=unit[k*3+2];
      var kz=uz<0?top:1.0,kt=uz>0?(1-taper*uz):1.0;
      var az=Math.atan2(ux,uy),groove=Math.cos(az*N);
      var fade=Math.pow(Math.max(0,1-Math.abs(uz)),0.35);
      var rr=1+groove*amp*fade;
      pos.setXYZ(k,cx+ux*rx*kt*rr,cy+uy*ry*kt*rr,cz+uz*rz*kz);
      // 顶点色：groove 从 -1(沟槽,暗) 到 1(隆起,亮)
      var t=(groove*0.5+0.5)*fade + (1-fade)*0.5;
      col.setXYZ(k, lo[0]+(hi[0]-lo[0])*t, lo[1]+(hi[1]-lo[1])*t, lo[2]+(hi[2]-lo[2])*t);
    }
    pos.needsUpdate=true;col.needsUpdate=true;g.computeBoundingSphere();g.computeVertexNormals();
    return 'ok';})()`);
  for(const v of ['side','back']){
    await ev(`window.__cam('${v}');MF.GLBAvatar._renderer.render(MF.GLBAvatar._scene,MF.GLBAvatar._camera);`);
    await boot.sleep(150);
    const s=await send('Page.captureScreenshot',{format:'png'});
    if(s&&s.result)fs.writeFileSync('G:/tmp/hair3-'+c.n+'-'+v+'.png',Buffer.from(s.result.data,'base64'));
  }
  console.log('['+c.n+']',r);
}
await ws.close();boot.cleanup();})().catch(e=>{console.error('FAIL:',e.message);process.exitCode=1;});
