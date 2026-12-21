/**
 * diag-spike-phone.cjs —— 定位白色护颈尖刺的精确世界坐标
 * dump vanguard_Mesh 在 y∈[1.65,1.95] 区间的顶点，按 x 分桶统计，找左右伸出最远的顶点
 */
const boot = require('./cdp-boot.cjs');
const BASE = `http://127.0.0.1:${process.env.CDP_PORT || '19222'}`;
(async () => {
  let ws;
  try {
    const { send, ev, ws: w } = await boot.connect(BASE, { urlMatch: /8443/ });
    ws = w; await send('Runtime.enable');
    const out = await ev(`(function(){
      var av=MF.GLBAvatar, V=av._model.position.constructor, r={buckets:{},extremes:[]};
      var body=null; av._model.traverse(function(m){ if(m.isMesh&&m.name==='vanguard_Mesh') body=m; });
      if(!body) return 'NO_BODY_MESH';
      body.updateWorldMatrix(true,false);
      var pos=body.geometry.attributes.position, pts=[];
      for(var i=0;i<pos.count;i++){
        var v=new V(pos.getX(i),pos.getY(i),pos.getZ(i)).applyMatrix4(body.matrixWorld);
        if(v.y>1.78&&v.y<1.90&&Math.abs(v.x)>0.10 && Math.abs(v.x)<0.20){
          pts.push({x:+v.x.toFixed(3),y:+v.y.toFixed(3),z:+v.z.toFixed(3)});
          var key=Math.round(v.y*20)/20;
          r.buckets[key]=(r.buckets[key]||0)+1;
        }
      }
      pts.sort(function(a,b){ return Math.abs(b.x)-Math.abs(a.x); });
      r.extremes=pts.slice(0,20);
      r.total=pts.length;
      r.headBB=(function(){var B=av._modelBox.constructor; var b=new B().setFromObject(av._newHead); return {ymin:+b.min.y.toFixed(3),xmin:+b.min.x.toFixed(3),xmax:+b.max.x.toFixed(3)};})();
      return JSON.stringify(r);
    })()`);
    console.log(out);
  } catch(e){ console.error('FAIL',e.message); process.exitCode=1; }
  finally { try{ if(ws)ws.close(); }catch(e){} }
})();
