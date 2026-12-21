/** _hair_proto.cjs —— 给后脑椭球加程序化发束起伏，试参数。*/
const fs=require('fs');const boot=require('./cdp-boot.cjs');
const SEG_U=40, SEG_V=28;
// 基础头骨 N4
const BASE={c:[0,-0.17,-0.39],r:[0.34,0.30,0.43],top:0.72,taper:0.55};
// 发束参数：N=条数, amp=起伏深度, phase=起始角
const cases=[
 {n:'H0',N:0,  amp:0.0},
 {n:'H1',N:12, amp:0.012},
 {n:'H2',N:16, amp:0.018},
 {n:'H3',N:20, amp:0.014},
 {n:'H4',N:14, amp:0.024},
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
if(mode==='front')av._camera.position.set(cc.x,1.80,cc.z+1.3);
av._camera.lookAt(cc.x,1.78,cc.z);av._camera.updateProjectionMatrix();};
var o=null;if(av._targetHeadBone)av._targetHeadBone.traverse(function(x){if(x.name==='node_0_2')o=x;});
window.__shell=o;return o?('OK'):'NO';})()`).then(r=>console.log('[init]',r));

for(const c of cases){
  const r=await ev(`(function(){var o=window.__shell,pos=o.geometry.attributes.position;
    var SU=${SEG_U},SV=${SEG_V},cx=${BASE.c[0]},cy=${BASE.c[1]},cz=${BASE.c[2]},rx=${BASE.r[0]},ry=${BASE.r[1]},rz=${BASE.r[2]},top=${BASE.top},taper=${BASE.taper};
    var N=${c.N},amp=${c.amp};
    var k=0;
    for(var j=0;j<=SV;j++){var v=j/SV,th=v*Math.PI,st=Math.sin(th),ct=Math.cos(th);
      for(var i=0;i<=SU;i++){var u=i/SU,ph=u*2*Math.PI,sp=Math.sin(ph),cp=Math.cos(ph);
        var ux=st*cp,uy=ct,uz=st*sp;
        var kz=uz<0?top:1.0;
        var kt=uz>0?(1-taper*uz):1.0;
        // 发束沟槽：绕纵轴(uy轴)的经度 phi 做周期起伏，越靠发旋(uy->1)起伏越弱
        var groove = N>0 ? Math.cos(ph*N) : 0;
        var fade = Math.pow(Math.max(0,1-Math.abs(uy)),0.5); // 顶部/底部减弱
        var disp = groove*amp*fade;
        var rr = 1 + disp;  // 径向起伏
        pos.setXYZ(k++, cx+ux*rx*kt*rr, cy+uy*ry, cz+uz*rz*kz*rr);
      }}
    pos.needsUpdate=true;o.geometry.computeBoundingSphere();o.geometry.computeVertexNormals();
    return 'ok';})()`);
  for(const v of ['side','back']){
    await ev(`window.__cam('${v}');MF.GLBAvatar._renderer.render(MF.GLBAvatar._scene,MF.GLBAvatar._camera);`);
    await boot.sleep(150);
    const s=await send('Page.captureScreenshot',{format:'png'});
    if(s&&s.result)fs.writeFileSync('G:/tmp/hair-'+c.n+'-'+v+'.png',Buffer.from(s.result.data,'base64'));
  }
  console.log('['+c.n+']',r);
}
await ws.close();boot.cleanup();})().catch(e=>{console.error('FAIL:',e.message);process.exitCode=1;});
