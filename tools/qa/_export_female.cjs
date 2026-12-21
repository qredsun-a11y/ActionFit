const fs=require('fs');const boot=require('./cdp-boot.cjs');
(async()=>{const base=await boot.ensure();const {ws,send,ev}=await boot.connect(base,{urlMatch:/8765/});
await send('Runtime.enable');await send('Page.enable');await send('Network.setCacheDisabled',{cacheDisabled:true});
await send('Page.reload',{ignoreCache:true});
for(let i=0;i<30;i++){await boot.sleep(1000);try{if(await ev('!!(window.MF&&MF.GLBAvatar)'))break;}catch(e){}}
await ev(`(async function(){var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
if(!av.isReady()){av.setGender('female');await av.init(c,'female');}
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
window.__cam=function(mode){var cc=av._modelCenter||{x:0,z:0};var hy=1.82,cy=1.81;
  if(mode==='front')av._camera.position.set(cc.x,hy,cc.z+1.05);
  if(mode==='front3q')av._camera.position.set(cc.x+0.42,hy,cc.z+0.92);
  if(mode==='side')av._camera.position.set(0.80,hy+0.14,cc.z+0.58);
  if(mode==='back')av._camera.position.set(cc.x,hy,cc.z-1.05);
  av._camera.lookAt(cc.x,cy,cc.z);av._camera.updateProjectionMatrix();};
return 'OK';})()`);
await ev(`(async function(){var av=MF.GLBAvatar;av.setGender('female');
  var t0=Date.now();while(av._currentHeadGender!=='female'&&Date.now()-t0<8000){await new Promise(r=>setTimeout(r,200));}
  av._poseActive=false;if(av._mixer)av._mixer.setTime(0);
  await new Promise(r=>requestAnimationFrame(r));return av._currentHeadGender;})()`);
for(const v of ['front','front3q','side','back']){
  await ev(`window.__cam('${v}');MF.GLBAvatar._renderer.render(MF.GLBAvatar._scene,MF.GLBAvatar._camera);`);
  await boot.sleep(180);const s=await send('Page.captureScreenshot',{format:'png'});
  if(s&&s.result)fs.writeFileSync('G:/tmp/female-avatar-'+v+'.png',Buffer.from(s.result.data,'base64'));
}
console.log('[done] female avatar');
await ws.close();boot.cleanup();})().catch(e=>{console.error('FAIL:',e.message);process.exitCode=1;});
