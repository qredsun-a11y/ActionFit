'use strict';
const WebSocket = require('ws'), http = require('http');
function list() { return new Promise((r, j) => { http.get({ host: '127.0.0.1', port: 19222, path: '/json/list' }, x => { let d = ''; x.on('data', c => d += c); x.on('end', () => r(JSON.parse(d))); }).on('error', j); }); }
function ev(u, e) { return new Promise((r, j) => { const w = new WebSocket(u, { perMessageDeflate: false, maxPayload: 512 * 1024 }); const t = setTimeout(() => { try { w.close(); } catch (x) {} r(null); }, 12000); w.on('open', () => w.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: e, returnByValue: true, awaitPromise: true } }))); w.on('message', m => { let k; try { k = JSON.parse(m); } catch (x) { return; } if (k.id === 1) { clearTimeout(t); try { w.close(); } catch (x) {} if (k.result.exceptionDetails) return { EXC: JSON.stringify(k.result.exceptionDetails).slice(0, 500) }; r(k.result.result.value); } }); w.on('error', () => r(null)); }); }
(async () => {
  const ts = await list();
  const p = ts.find(t => t.type === 'page' && /神州行|8443/.test((t.url || '') + (t.title || '')));
  const e = `(function(){
    try {
      var RP=window.MF.RewardPoints, lay=RP._layout;
      var rc=document.getElementById('reward-canvas'), w=rc.width, h=rc.height;
      var pts=[{id:'leftFoot',anchor:'torso',joint:27,dx:-0.050,dy:0.192,rx:0.030,ry:0.055},
               {id:'rightFoot',anchor:'torso',joint:28,dx:0.016,dy:0.192,rx:0.030,ry:0.055}];
      var out={w:w,h:h,scale:lay.scale,torso:lay.torsoBase,foot:{}};
      pts.forEach(function(p){
        var s=RP._pointScale(p, lay.torsoBase, lay.scale);
        var x=lay.torsoBase.x+p.dx*s, y=lay.torsoBase.y+p.dy*s;
        out.foot[p.id]={norm:{x:+x.toFixed(4),y:+y.toFixed(4)},
          px:{x:+(x*w).toFixed(1),y:+(y*h).toFixed(1)},
          r:{x:+(p.rx*w*s).toFixed(1),y:+(p.ry*h*s).toFixed(1)},s:+s.toFixed(3)};
      });
      var L=out.foot.leftFoot,R=out.foot.rightFoot;
      out.gap=+Math.abs(L.px.x-R.px.x).toFixed(1);
      out.overlap=+((L.r.x+R.r.x)-out.gap).toFixed(1);
      return out;
    } catch(e){ return {EXC: e.message+' | '+e.stack}; }
  })()`;
  console.log(JSON.stringify(await ev(p.webSocketDebuggerUrl, e), null, 2));
})();
