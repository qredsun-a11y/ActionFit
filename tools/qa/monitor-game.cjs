/**
 * monitor-game.cjs —— 只读：连续监控游戏状态、真人踝中点、zone 判定、得分
 * 用法：node tools/qa/monitor-game.cjs [秒数] [间隔ms]
 */
'use strict';
const WebSocket = require('ws'), http = require('http');
const SEC = parseInt(process.argv[2] || '30', 10), GAP = parseInt(process.argv[3] || '2000', 10);
function list() { return new Promise((r, j) => { http.get({ host: '127.0.0.1', port: 19222, path: '/json/list' }, x => { let d = ''; x.on('data', c => d += c); x.on('end', () => r(JSON.parse(d))); }).on('error', j); }); }
function ev(u, e) { return new Promise((r, j) => { const w = new WebSocket(u, { perMessageDeflate: false, maxPayload: 512 * 1024 }); const t = setTimeout(() => { try { w.close(); } catch (x) {} r(null); }, 12000); w.on('open', () => w.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: e, returnByValue: true } }))); w.on('message', m => { let k; try { k = JSON.parse(m); } catch (x) { return; } if (k.id === 1) { clearTimeout(t); try { w.close(); } catch (x) {} r(k.result.result.value); } }); w.on('error', () => r(null)); }); }
const EXPR = `(function(){
  var MF=window.MF, pose=MF&&MF.App&&MF.App.pose, g=MF&&MF.App&&MF.App.game, rp=MF&&MF.RewardPoints;
  var lm=pose&&pose.lastLandmarks;
  var la=lm&&rp?rp._joint(27,lm):null, ra=lm&&rp?rp._joint(28,lm):null;
  var mid=la&&ra?{x:(la.x+ra.x)/2,y:(la.y+ra.y)/2}:null;
  var lay=rp&&rp._layout;
  var zone=rp&&rp.inZone?rp.inZone(lm):null;
  return {state:g?g.state:null,score:g?g.score:null,seg:g?g.segmentIndex:null,
    elapsed:g&&g.elapsed?+g.elapsed.toFixed(1):null,
    action:rp?rp._activeAction:null,group:rp?rp._activeGroup:null,
    mid:mid?{x:+mid.x.toFixed(3),y:+mid.y.toFixed(3)}:null,
    anchor:lay&&lay.ankleMid?{x:+lay.ankleMid.x.toFixed(3),y:+lay.ankleMid.y.toFixed(3)}:null,
    zone:zone,lm:lm?lm.length:0};
})()`;
(async () => {
  const ts = await list();
  const p = ts.find(t => t.type === 'page' && /神州行|8443/.test((t.url || '') + (t.title || '')));
  if (!p) { console.error('no page'); process.exit(1); }
  const url = p.webSocketDebuggerUrl;
  const start = Date.now();
  console.log('监控 ' + SEC + 's：状态 / 得分 / 段 / 踝中点 / zone');
  while (Date.now() - start < SEC * 1000) {
    const s = await ev(url, EXPR);
    console.log('t=' + ((Date.now() - start) / 1000).toFixed(0).padStart(3) + 's  ' + JSON.stringify(s));
    await new Promise(r => setTimeout(r, GAP));
  }
})();
