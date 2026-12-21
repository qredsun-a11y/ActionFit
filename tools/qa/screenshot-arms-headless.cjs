/** 截 headless 3D 角色正面（隐藏 UI/GUI），验证双臂完整。 */
const fs=require('fs');const boot=require('./cdp-boot.cjs');
(async()=>{const base=await boot.ensure();const {ws,send,ev}=await boot.connect(base,{urlMatch:/8765/});
await send('Runtime.enable');await send('Page.enable');await send('Network.setCacheDisabled',{cacheDisabled:true});
await send('Page.reload',{ignoreCache:true});
for(let i=0;i<30;i++){await boot.sleep(1000);try{if(await ev(`!!(window.MF&&MF.GLBAvatar)`))break;}catch(e){}}
await ev(`(async function(){var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
if(!av.isReady()){av.setGender('male');await av.init(c,'male');}
var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,300));}
document.querySelectorAll('.screen').forEach(function(s){s.style.display='none';});
var g=document.getElementById('screen-game');if(g){g.style.display='flex';g.classList.add('active');}
['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
var hud=document.querySelector('.hud');if(hud)hud.style.display='none';
var st=c.parentNode;if(st)st.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
av.reset();av.setVisible(true);c.style.display='block';c.classList.add('active');
try{av.resize(innerWidth,innerHeight);}catch(e){}
var cc=av._modelCenter||{x:0,z:0};av._camera.position.set(cc.x,1.80,Math.min(av._camera.position.z,cc.z+1.3));av._camera.lookAt(cc.x,1.78,cc.z);av._camera.updateProjectionMatrix();

av._poseActive=true;if(av._mixer)av._mixer.setTime(0);av._model.updateMatrixWorld(true);
window.__hideGui=setInterval(function(){document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});},100);
av._renderer.render(av._scene,av._camera);
return 'OK';})()`);
await boot.sleep(500);
const shot=await send('Page.captureScreenshot',{format:'png'});
if(shot&&shot.result)fs.writeFileSync('G:/tmp/v7-final.png',Buffer.from(shot.result.data,'base64'));
console.log('saved G:/tmp/v7-final.png');
await ws.close();boot.cleanup();
})().catch(e=>{console.error(e.message);process.exitCode=1;});
