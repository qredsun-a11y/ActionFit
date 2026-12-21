const fs=require('fs');const boot=require('./cdp-boot.cjs');
(async()=>{const base=await boot.ensure();const {ws,send}=await boot.connect(base,{});
await send('Runtime.enable');await send('Page.enable');
await send('Page.navigate',{url:'http://127.0.0.1:8765/assets/models/generated_model_viewer.html'});
await boot.sleep(10000);
await send('Runtime.evaluate',{expression:'window.scrollTo(0,0)'});
const shot=await send('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width:522,height:928,scale:1}});
if(shot&&shot.result)fs.writeFileSync('G:/StudyS/TraeGame/viewer-preview.png',Buffer.from(shot.result.data,'base64'));
console.log('saved viewer-preview.png');await ws.close();boot.cleanup();})().catch(e=>{console.error('FAIL:',e.message);process.exitCode=1;});
