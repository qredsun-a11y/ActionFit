/**
 * diag-neck-phone.cjs —— 真机 dump 脖子/颈环/头部几何体世界包围盒，定位遮不住尖刺的原因
 */
const boot = require('./cdp-boot.cjs');
const BASE = `http://127.0.0.1:${process.env.CDP_PORT || '19222'}`;
(async () => {
  let ws;
  try {
    const { send, ev, ws: w } = await boot.connect(BASE, { urlMatch: /8443/ });
    ws = w;
    await send('Runtime.enable');
    const out = await ev(`(function(){
      var av=MF.GLBAvatar, B=av._modelBox.constructor, V=av._model.position.constructor, r={};
      function bb(o){ if(!o)return null; o.updateWorldMatrix(true,true); var b=new B().setFromObject(o);
        return {xmin:+b.min.x.toFixed(3),xmax:+b.max.x.toFixed(3),ymin:+b.min.y.toFixed(3),ymax:+b.max.y.toFixed(3),zmin:+b.min.z.toFixed(3),zmax:+b.max.z.toFixed(3)}; }
      r.headBB=bb(av._newHead);
      r.neckLinerBB=bb(av._neckLiner);
      r.collarRingBB=bb(av._collarRing);
      var bone=av._targetHeadBone;
      if(bone){ bone.updateWorldMatrix(true,false); var p=bone.getWorldPosition(new V());
        var ws=bone.getWorldScale(new V());
        r.bonePos={x:+p.x.toFixed(3),y:+p.y.toFixed(3),z:+p.z.toFixed(3)};
        r.boneWorldScale={x:+ws.x.toFixed(4),y:+ws.y.toFixed(4),z:+ws.z.toFixed(4)}; }
      var ms=av._model.getWorldScale(new V()); var mp=av._model.getWorldPosition(new V()); r.modelScale={x:+ms.x.toFixed(4),y:+ms.y.toFixed(4),z:+ms.z.toFixed(4)}; r.modelPos={x:+mp.x.toFixed(3),y:+mp.y.toFixed(3),z:+mp.z.toFixed(3)}; r.cfg=JSON.parse(JSON.stringify(MF.HEAD_SWAP_CONFIG));
      return JSON.stringify(r);
    })()`);
    console.log(out);
  } catch(e){ console.error('FAIL',e.message); process.exitCode=1; }
  finally { try{ if(ws)ws.close(); }catch(e){} }
})();
