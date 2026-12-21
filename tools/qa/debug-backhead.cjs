const boot = require('./cdp-boot.cjs');
(async () => {
  const base = await boot.ensure();
  const { ws, send, ev, errors } = await boot.connect(base, { urlMatch: /8765/ });
  await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.reload', { ignoreCache: true });
  for (let i=0;i<30;i++){await boot.sleep(1000);try{if(await ev('!!(window.MF&&MF.GLBAvatar)'))break;}catch(e){}}
  console.log('init', await ev(`(async function(){var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
    if(!av.isReady()){try{av.setGender('male');await av.init(c,'male');}catch(e){return 'INIT_ERR '+e.message;}}
    var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,300));}
    return 'OK ready='+av.isReady()+' mounted='+av._headSwapMounted;})()`));
  await boot.sleep(1500);
  const probes = [
    ['bhExists', `!!MF.GLBAvatar._backHeadMesh`],
    ['bhDetail', `(function(){var m=MF.GLBAvatar._backHeadMesh;if(!m)return 'NULL';return JSON.stringify({name:m.name,parent:m.parent&&m.parent.name,scale:[m.scale.x,m.scale.y,m.scale.z],pos:[m.position.x,m.position.y,m.position.z],geo:m.geometry&&m.geometry.type,col:m.material&&m.material.color.getHexString(),rough:m.material&&m.material.roughness,metal:m.material&&m.material.metalness,cast:m.castShadow});})()`],
    ['headMats', `(function(){var a=[];MF.GLBAvatar._newHead&&MF.GLBAvatar._newHead.traverse(function(o){if(o.isMesh&&o.material)a.push({n:o.name,side:o.material.side,ck:o.material.customProgramCacheKey?o.material.customProgramCacheKey():null,keys:Object.keys(o.material.userData||{})});});return JSON.stringify(a);})()`],
    ['guiFolders', `(function(){var g=MF.GLBAvatar._headGui;return g&&g.folders?JSON.stringify(g.folders.map(function(f){return {t:f.title,p:(f.controllers||[]).map(function(c){return c.property;})};})):'NOGUI';})()`],
    ['cfgBack', `JSON.stringify(MF.HEAD_SWAP_CONFIG.backHead)`],
  ];
  for (const [tag, expr] of probes) {
    try { console.log(tag, await ev(expr)); }
    catch(e) { console.log(tag, 'EVAL_ERR', (e && e.message || '').slice(0,400)); }
  }
  console.log('errors', JSON.stringify(errors.slice(0,8)));
  await ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL', e && e.message); process.exitCode = 1; });
