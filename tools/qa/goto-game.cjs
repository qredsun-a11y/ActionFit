/**
 * goto-game.cjs —— 稳健推进：轮询等待每个界面就绪后再点下一步，最后等骨架稳定
 * 用法：node tools/qa/goto-game.cjs
 * 输出：LOCKED（锚点正常）/ BAD_ANCHOR（锚点坏，需重跑）
 */
'use strict';
const WebSocket = require('ws'), http = require('http');
const PORT = 19222;
function list() { return new Promise((r, j) => { http.get({ host: '127.0.0.1', port: PORT, path: '/json/list' }, x => { let d = ''; x.on('data', c => d += c); x.on('end', () => r(JSON.parse(d))); }).on('error', j); }); }
function ev(u, e) { return new Promise((r, j) => { const w = new WebSocket(u, { perMessageDeflate: false, maxPayload: 512 * 1024 }); const t = setTimeout(() => { try { w.close(); } catch (x) {} r(null); }, 10000); w.on('open', () => w.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: e, returnByValue: true, awaitPromise: true } }))); w.on('message', m => { let k; try { k = JSON.parse(m); } catch (x) { return; } if (k.id === 1) { clearTimeout(t); try { w.close(); } catch (x) {} r(k.result && k.result.result ? k.result.result.value : null); } }); w.on('error', () => r(null)); }); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function gameTarget() {
  const ts = await list();
  return ts.find(t => t.type === 'page' && /神州行|8443/.test((t.url || '') + (t.title || '')));
}
async function clickIfVisible(u, id, screenSel) {
  for (let i = 0; i < 20; i++) {
    const ok = await ev(u, `(function(){var b=document.getElementById(${JSON.stringify(id)});if(b&&getComputedStyle(b).display!=='none'){b.click();return true}return false})()`);
    if (ok) return true;
    await sleep(500);
  }
  return false;
}
const MID = `(function(){var p=window.MF&&MF.App&&MF.App.pose,L=p&&p.lastLandmarks;if(!L||L.length<33)return null;var a=L[27],b=L[28];return {n:L.length,y:+((a.y+b.y)/2).toFixed(3)}})()`;
const LAY = `(function(){var rp=window.MF&&MF.RewardPoints,l=rp&&rp._layout,g=window.MF&&MF.App&&MF.App.game;return l?{anchor:l.ankleMid,scale:+l.scale.toFixed(3),state:g&&g.state}:null})()`;

(async () => {
  let p = await gameTarget();
  if (!p) { console.log('NO_GAME_PAGE'); process.exit(1); }
  const u = p.webSocketDebuggerUrl;

  console.log('① 首页 → 地图');
  if (!await clickIfVisible(u, 'btn-start')) { console.log('FAIL btn-start'); process.exit(1); }
  await sleep(1500);

  console.log('② 地图 → 任务卡');
  if (!await clickIfVisible(u, 'ma-start')) { console.log('FAIL ma-start'); process.exit(1); }
  await sleep(1500);

  console.log('③ 任务卡 → 校准（启动摄像头）');
  if (!await clickIfVisible(u, 'mc-start-btn')) { console.log('FAIL mc-start'); process.exit(1); }
  await sleep(5000);

  console.log('④ 等骨架稳定（踝中点 y∈[0.65,0.95] 连续 5 帧）');
  let stable = 0;
  for (let i = 0; i < 90; i++) {
    const m = await ev(u, MID);
    if (m && m.y >= 0.65 && m.y <= 0.95) {
      if (++stable >= 5) { console.log('   稳定:', JSON.stringify(m)); break; }
    } else stable = 0;
    await sleep(1000);
  }
  if (stable < 5) { console.log('STABLE_TIMEOUT'); process.exit(2); }

  console.log('⑤ 跳过校准 → 进入游戏');
  await ev(u, `(function(){var b=[].slice.call(document.querySelectorAll('button')).find(function(x){return /跳过校准|直接开始|匹配成功/.test(x.textContent)});if(b){b.disabled=false;b.click();return true}return false})()`);
  await sleep(6);
  const lay = await ev(u, LAY);
  console.log('   锁定布局:', JSON.stringify(lay));
  if (lay && lay.anchor && lay.anchor.y > 1.2) { console.log('BAD_ANCHOR'); process.exit(3); }
  console.log('LOCKED');
  process.exit(0);
})();
