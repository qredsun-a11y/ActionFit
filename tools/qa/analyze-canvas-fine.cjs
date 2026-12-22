/**
 * analyze-canvas-fine.cjs —— 只读像素级：精细分析 reward-canvas 青色脚点
 * 用 x 轴直方图（1px 精度）找两个激活脚点的真实中心与间隙，不用会误合并的 cluster。
 */
'use strict';
const WebSocket = require('ws'), http = require('http');
function list() { return new Promise((r, j) => { http.get({ host: '127.0.0.1', port: 19222, path: '/json/list' }, x => { let d = ''; x.on('data', c => d += c); x.on('end', () => r(JSON.parse(d))); }).on('error', j); }); }
function ev(u, e) { return new Promise((r, j) => { const w = new WebSocket(u, { perMessageDeflate: false, maxPayload: 100 * 1024 * 1024 }); const t = setTimeout(() => { try { w.close(); } catch (x) {} r(null); }, 15000); w.on('open', () => w.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: e, returnByValue: true } }))); w.on('message', m => { let k; try { k = JSON.parse(m); } catch (x) { return; } if (k.id === 1) { clearTimeout(t); try { w.close(); } catch (x) {} r(k.result.result.value); } }); w.on('error', () => r(null)); }); }
(async () => {
  const ts = await list();
  const p = ts.find(t => t.type === 'page' && /神州行|8443/.test((t.url || '') + (t.title || '')));
  const e = `(function(){
    var rc=document.getElementById('reward-canvas'); if(!rc)return {err:'no rc'};
    var w=rc.width,h=rc.height,ctx=rc.getContext('2d');var d=ctx.getImageData(0,0,w,h).data;
    // 青色激活点 rgb(34,211,238)
    var colX=new Array(w).fill(0), colY=new Array(w).fill(0);
    var count=0;
    for(var y=0;y<h;y++)for(var x=0;x<w;x++){var i=(y*w+x)*4,r=d[i],g=d[i+1],b=d[i+2];
      if(Math.abs(r-34)<42&&Math.abs(g-211)<42&&Math.abs(b-238)<42){colX[x]++;colY[x]+=y;count++;}}
    // 找连续有青色的 x 段
    var segs=[],cur=null;
    for(var x=0;x<w;x++){if(colX[x]>0){if(!cur)cur={x0:x,x1:x,n:0,ys:0};cur.x1=x;cur.n+=colX[x];cur.ys+=colY[x];}
      else if(cur){cur.cy=Math.round(cur.ys/cur.n);segs.push(cur);cur=null;}}
    if(cur){cur.cy=Math.round(cur.ys/cur.n);segs.push(cur);}
    segs=segs.filter(function(s){return s.n>20;});
    return {w:w,h:h,cyanCount:count,segments:segs.map(function(s){return {x0:s.x0,x1:s.x1,width:s.x1-s.x0+1,n:s.n,cy:s.cy};})};
  })()`;
  console.log(JSON.stringify(await ev(p.webSocketDebuggerUrl, e), null, 2));
})();
