/**
 * diag-idle-tracks.cjs —— 分析已加载 Idle clip 各 quaternion 轨道旋转幅度（首帧 vs 各关键帧最大夹角）
 */
const boot = require('./cdp-boot.cjs');
const BASE = `http://127.0.0.1:${process.env.CDP_PORT || '19222'}`;
(async () => {
  let ws;
  try {
    const { send, ev, pageUrl, ws: w } = await boot.connect(BASE, { urlMatch: /8443/ });
    ws = w;
    console.log('[cdp]', pageUrl);
    await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.reload', { ignoreCache: true });
    let ready=false;
    for(let i=0;i<30;i++){await boot.sleep(1000);try{ready=await ev(`!!document.getElementById('three-canvas')&&!!window.MF&&!!MF.GLBAvatar`);}catch(e){}if(ready)break;}
    if(!ready){console.log('FAIL');return;}
    const info = await ev(`(async function(){
      var av=MF.GLBAvatar;
      if(!av.isReady()){ av.setGender('male'); await av.init(document.getElementById('three-canvas'),'male'); await new Promise(r=>setTimeout(r,2200)); }
      var clip=av._idleAction?av._idleAction.getClip():null;
      if(!clip) return 'NO_CLIP';
      var T=av._model.position.constructor; // Vector3 ctor (只是占位)
      var out=[];
      clip.tracks.forEach(function(tr){
        if(!/\\.quaternion$/.test(tr.name)) return;
        var q0=null, maxDeg=0;
        for(var i=0;i<tr.values.length;i+=4){
          var q=[tr.values[i],tr.values[i+1],tr.values[i+2],tr.values[i+3]];
          if(!q0){q0=q;continue;}
          var dot=Math.abs(q0[0]*q[0]+q0[1]*q[1]+q0[2]*q[2]+q0[3]*q[3]);
          dot=Math.min(1,dot);
          var deg=2*Math.acos(dot)*180/Math.PI;
          if(deg>maxDeg)maxDeg=deg;
        }
        out.push({bone:tr.name.replace('.quaternion',''),maxDeg:+maxDeg.toFixed(1)});
      });
      out.sort(function(a,b){return b.maxDeg-a.maxDeg;});
      return JSON.stringify(out);
    })()`);
    console.log('[tracks]', info);
  } catch(e){ console.error('FAIL', e.message); process.exitCode=1; }
  finally { try{if(ws)ws.close();}catch(e){} }
})();
