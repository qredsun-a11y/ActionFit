/** 中景机位扫描 box 档位：同时看脸 + 双臂。 */
const fs=require('fs');const boot=require('./cdp-boot.cjs');
const levels=[
 {tag:'off',on:false,b:[0.16,1.78,2.0,0.02],w:0},
 {tag:'v6base',on:true,b:[0.16,1.78,2.0,0.02],w:0},
 {tag:'h176z02',on:true,b:[0.16,1.76,2.0,0.02],w:0},
 {tag:'h176z10',on:true,b:[0.16,1.76,2.0,0.10],w:0},
 {tag:'h176z18',on:true,b:[0.16,1.76,2.0,0.18],w:0},
 {tag:'h174z02',on:true,b:[0.16,1.74,2.0,0.02],w:0},
 {tag:'h174z10',on:true,b:[0.16,1.74,2.0,0.10],w:0},
 {tag:'h174z18',on:true,b:[0.16,1.74,2.0,0.18],w:0},
];
(async()=>{const base=await boot.ensure();const {ws,send,ev}=await boot.connect(base,{urlMatch:/8765/});
await send('Runtime.enable');await send('Page.enable');await send('Network.setCacheDisabled',{cacheDisabled:true});
await send('Page.reload',{ignoreCache:true});
for(let i=0;i<30;i++){await boot.sleep(1000);try{if(await ev(`!!(window.MF&&MF.GLBAvatar)`))break;}catch(e){}}
await ev(`(async function(){var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
if(!av.isReady()){av.setGender('male');await av.init(c,'male');}
var t=Date.now();while(!av._headSwapMounted&&Date.now()-t<15000){await new Promise(r=>setTimeout(r,300));}
document.querySelectorAll('.screen').forEach(function(s){s.style.display='none';});
var g=document.getElementById('screen-game');if(g){g.style.display='flex';g.classList.add('active');}
['video','pose-canvas','game-canvas','action-indicator','action-flash'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.display='none';});
var hud=document.querySelector('.hud');if(hud)hud.style.display='none';
var st=c.parentNode;if(st)st.style.cssText='background:#232838;width:100vw;height:100vh;position:fixed;left:0;top:0;';
av.reset();av.setVisible(true);c.style.display='block';c.classList.add('active');
av._poseActive=true;if(av._mixer)av._mixer.setTime(0);av._model.updateMatrixWorld(true);
window.__hideGui=setInterval(function(){document.querySelectorAll('.lil-gui').forEach(function(el){el.style.display='none';});},100);
// 中景机位：同时看脸+双臂
var cc=av._modelCenter||{x:0,z:0};av._camera.position.set(cc.x,1.80,Math.min(av._camera.position.z,cc.z+1.3));av._camera.lookAt(cc.x,1.78,cc.z);av._camera.updateProjectionMatrix();
return 'OK';})()`);
for(const lv of levels){
 await ev(`(function(){var av=MF.GLBAvatar,C=MF.HEAD_SWAP_CONFIG,b=C.maskCutBox,v=${JSON.stringify(lv.b)};
 b.enabled=${lv.on};b.narrowBandX=v[0];b.neckCutHeight=v[1];b.sideCurveFactor=v[2];b.minMaskZ=v[3];
 if(av._syncMaskBoxUniforms)av._syncMaskBoxUniforms();av._model.updateMatrixWorld(true);
 av._renderer.render(av._scene,av._camera);return 1;})()`);
 await boot.sleep(250);
 const shot=await send('Page.captureScreenshot',{format:'png'});
 if(shot&&shot.result){fs.writeFileSync('G:/tmp/fa-'+lv.tag+'.png',Buffer.from(shot.result.data,'base64'));console.log('shot',lv.tag);}
}
await ws.close();boot.cleanup();
})().catch(e=>{console.error(e.message);process.exitCode=1;});
