/**
 * probe-head-material.cjs —— 检查头部材质所有贴图/属性与灯光，定位阴影真正来源
 * 用法：node tools/qa/probe-head-material.cjs
 */
const boot = require('./cdp-boot.cjs');
(async () => {
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765|8443/ });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: process.env.PAGE_URL || boot.DEFAULT_PAGE });
  await boot.sleep(4500);
  const res = await ev(`(async function(){
    var c=document.getElementById('three-canvas'),av=MF.GLBAvatar;
    if(!av.isReady()){av.setGender('male');await av.init(c,'male');}
    var t0=Date.now();while(!av._headSwapMounted&&Date.now()-t0<15000){await new Promise(r=>setTimeout(r,300));}
    var info={meshes:[],lights:[],renderer:{}};
    av._newHead.traverse(function(o){
      if(!o.isMesh)return;
      var arr=Array.isArray(o.material)?o.material:[o.material];
      var mats=arr.map(function(m){
        if(!m)return null;
        var d={type:m.type,color:m.color?m.color.getHexString():null,
          vertexColors:m.vertexColors, flatShading:m.flatShading,
          transparent:m.transparent, side:m.side, roughness:m.roughness, metalness:m.metalness,
          maps:{}};
        ['map','normalMap','aoMap','bumpMap','displacementMap','roughnessMap','metalnessMap','emissiveMap','alphaMap','lightMap','envMap'].forEach(function(k){
          if(m[k])d.maps[k]={name:m[k].name,flipY:m[k].flipY,cs:m[k].colorSpace};
        });
        return d;
      });
      var g=o.geometry||{};
      info.meshes.push({name:o.name,mats:mats,
        hasColorAttr:!!g.getAttribute('color'), hasNormal:!!g.getAttribute('normal'),
        vertexCount:g.getAttribute('position')?g.getAttribute('position').count:0});
    });
    av._scene.traverse(function(o){
      if(o.isLight)info.lights.push({type:o.type,intensity:o.intensity,color:o.color?o.color.getHexString():null,
        castShadow:o.castShadow,pos:o.position?[o.position.x,o.position.y,o.position.z]:null});
    });
    info.renderer={shadowMapEnabled:av._renderer.shadowMap.enabled,
      shadowMapType:av._renderer.shadowMap.type,
      toneMapping:av._renderer.toneMapping, outputCS:av._renderer.outputColorSpace};
    return JSON.stringify(info);
  })()`);
  const o = JSON.parse(res);
  console.log(JSON.stringify(o, null, 2));
  ws.close(); boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
