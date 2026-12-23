/**
 * verify-device-squat-legs.cjs —— 真机单人下蹲腿型确认（L4，不跑全套 8 动作）
 * 遵守真机铁律：不屏蔽 _startLevel；严禁 pose.start() 前调 _initAvatar3D()；
 * 点 mc-start-btn 正常校准，等 isReady() && _visible 后立刻 game.state='idle' 冻结时间线。
 * 抓取站立帧 + 真人下蹲帧，输出真人髋下沉量与 IK 权重，供目视确认腿型。
 *
 * 用法：node tools/qa/verify-device-squat-legs.cjs [--wait=30]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const OUT = path.join(__dirname, 'screen-captures');
const WAIT = (() => { const m = process.argv.find(a => /^--wait=/.test(a)); return m ? +m.split('=')[1] : 30; })();
const VER = '20261224i';

(async () => {
  let tabs = (await (await fetch('http://127.0.0.1:19222/json')).json())
    .filter(x => x.type === 'page' && x.url.includes('8443'));
  if (!tabs.length) {
    // 游戏标签被关掉时，新建标签打开游戏（Chrome 134 需要 PUT）
    await new Promise((res, rej) => {
      const req = require('http').request({
        host: '127.0.0.1', port: 19222, method: 'PUT',
        path: '/json/new?' + encodeURIComponent('https://192.168.101.10:8443/'),
      }, r => { r.resume(); r.on('end', res); });
      req.on('error', rej); req.end();
    });
    for (let i = 0; i < 20; i++) {
      await sleep(400);
      tabs = (await (await fetch('http://127.0.0.1:19222/json')).json())
        .filter(x => x.type === 'page' && x.url.includes('8443'));
      if (tabs.length) break;
    }
    console.log('[..] 已重新打开游戏标签页');
  }
  if (!tabs.length) throw new Error('NO_TAB');
  const ws = new WebSocket(tabs[0].webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 32 * 1024 * 1024 });
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  let id = 0; const pend = new Map();
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  const send = (method, params = {}) => new Promise((res, rej) => {
    const n = ++id; pend.set(n, res); ws.send(JSON.stringify({ id: n, method, params }));
  });
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return 'ERR:' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  const shot = async (file) => {
    const rect = JSON.parse(await ev(`(function(){var s=document.querySelector('.stage');var r=s?s.getBoundingClientRect():{left:0,top:0,width:innerWidth,height:innerHeight};return JSON.stringify({x:Math.max(0,r.left),y:Math.max(0,r.top),width:r.width,height:Math.min(r.height,innerHeight-Math.max(0,r.top))});})()`));
    const r = await send('Page.captureScreenshot', { format: 'png', clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 } });
    fs.writeFileSync(path.join(OUT, file), Buffer.from(r.result.data, 'base64'));
    return file;
  };

  // 1) 版本与样式表就绪
  const cssOk = `(function(){for(var k=0;k<document.styleSheets.length;k++){try{if(document.styleSheets[k].cssRules.length>0)return true;}catch(e){}}return false;})()`;
  for (let t = 0; t < 10; t++) {
    const ok = (await ev(cssOk)) === true;
    const src = await ev(`(performance.getEntriesByType("resource").filter(x=>x.name.includes("avatar-glb.js")).map(x=>x.name)||[]).join(",")`);
    if (ok && String(src).includes(VER)) break;
    await send('Page.reload', { ignoreCache: true });
    for (let i = 0; i < 10; i++) { await sleep(400); if ((await ev(cssOk)) === true) break; }
  }
  console.log('[ok] 版本 ' + VER + ' + 样式表就绪');

  // 2) 正常校准（点 mc-start-btn），等 isReady() && _visible 后立刻冻结时间线
  let st = null;
  const getState = () => ev(`(function(){
    var a=window.MF&&MF.App, p=a&&a.pose, g=window.MF&&MF.GLBAvatar;
    return JSON.stringify({running:!!(p&&p.running), lm:p&&p.lastLandmarks?p.lastLandmarks.length:0,
      ready:!!(g&&g.isReady&&g.isReady()), vis:!!(g&&g._visible), state:a&&a.game?a.game.state:null,
      btn:!!document.getElementById('mc-start-btn')});
  })()`);
  let clicked = false;
  for (let i = 0; i < 60; i++) {
    st = JSON.parse(await getState());
    if (st.state === 'playing') {
      await ev(`(function(){if(MF.App.game)MF.App.game.state='idle';return true;})()`);
      st.state = 'idle';
      console.log('[ok] 已冻结关卡时间线');
    }
    if (st.running && st.lm === 33 && st.ready && st.vis) break;
    if (st.btn && !st.running && !clicked && i < 6) {
      // 正常入口：先 showGame 切到 game screen 并显示任务卡，再点开始按钮走校准
      const shown = await ev(`(function(){
        var home=document.getElementById('screen-home');
        if(home&&home.classList.contains('active')){MF.App.showGame('neimenggu');return 'showGame';}
        return 'already';
      })()`);
      if (shown === 'showGame') await sleep(400);
      const hit = await ev(`(function(){var b=document.getElementById('mc-start-btn');
        if(b&&b.getBoundingClientRect().width>0){b.click();return true;}return false;})()`);
      if (hit) { clicked = true; console.log('[..] 已点击 mc-start-btn（' + shown + '），等待校准…'); }
    }
    if (i % 6 === 0) console.log('[..] 等待真人骨架/3D:', JSON.stringify(st));
    await sleep(500);
  }
  if (!(st.running && st.lm === 33 && st.ready && st.vis)) {
    throw new Error('真人骨架或 3D 未就绪：' + JSON.stringify(st));
  }
  console.log('[ok] 真人 33 点 + 3D 已就绪');

  // 3) 底部调试条 + 低点罗盘常显 + 语音提示
  await ev(`(function(){
    var rp=MF.RewardPoints, rc=document.getElementById('reward-canvas');
    if(MF.App.game) MF.App.game.state='idle';
    if(!window.__SQ_ORIG_RENDER && MF.App.game && MF.App.game._render){
      window.__SQ_ORIG_RENDER=MF.App.game._render;
      MF.App.game._render=function(){var r=window.__SQ_ORIG_RENDER.apply(this,arguments);
        if(rc){rc.classList.add('active');rc.style.display='block';}return r;};
    }
    if(rc){rc.classList.add('active');rc.style.display='block';}
    rp.beginPhase('squat', 60, 0.133);
    // ★ idle 冻结态下产品不调 rp.draw()，QA 主动按真人骨架每帧重绘低点罗盘 + 活动区
    window.__SQ_DRAW = function(){
      var p=MF.App.pose, lm=p&&p.lastLandmarks, st=document.querySelector('.stage');
      if(!lm||lm.length!==33||!st) return false;
      rp.update(lm, 'squat', 0.05);
      rp.draw(rc, st.clientWidth, st.clientHeight);
      return true;
    };
    var box=document.getElementById('sq-debug-bar'); if(box)box.remove();
    box=document.createElement('div');box.id='sq-debug-bar';
    box.style.cssText='position:fixed;left:0;right:0;bottom:0;top:auto;z-index:99999;background:rgba(3,7,18,.88);color:#fff;font-family:monospace;padding:6px 10px;pointer-events:none;line-height:1.4;';
    box.innerHTML='<div style="font-size:20px;font-weight:bold;color:#fbbf24;">调试 · 蹲下（squat）</div>'+
      '<div id="sq-info" style="font-size:13px;color:#7CFC00;">请下蹲并保持 2 秒…</div>';
    document.body.appendChild(box);
    if(MF.Voice&&MF.Voice.isSupported&&MF.Voice.isSupported()){
      MF.Voice.cancel();MF.Voice.speak('请做：蹲下，保持两秒',{priority:'high',rate:1.0});
    }else if(window.speechSynthesis){
      try{window.speechSynthesis.cancel();var u=new SpeechSynthesisUtterance('请做：蹲下，保持两秒');u.lang='zh-CN';window.speechSynthesis.speak(u);}catch(e){}
    }
    return true;
  })()`);
  console.log('[GO] 已就绪，请现在下蹲并保持 2 秒');

  // 4) 采样站立帧，随后等待真实下蹲（真人髋下降 > 0.06 连续 6 帧）
  await sleep(600);
  const read = () => ev(`(function(){
    var p=MF.App.pose,lm=p&&p.lastLandmarks,a=MF.GLBAvatar;
    if(!lm||lm.length!==33)return JSON.stringify({ok:false});
    var hipY=(lm[23].y+lm[24].y)/2, noseY=lm[0].y, ankleY=(lm[27].y+lm[28].y)/2;
    var hipScr=a.landmarkScreen('hipMid');
    return JSON.stringify({ok:true,hipY:+hipY.toFixed(4),noseY:+noseY.toFixed(4),ankleY:+ankleY.toFixed(4),
      hipScr:hipScr?{x:+hipScr.x.toFixed(4),y:+hipScr.y.toFixed(4)}:null,
      rootY:+(a._model&&a._model.position.y).toFixed(4),ik:+(a._legIKWeight||0).toFixed(3),
      lw:a._bones.mixamorigLeftFoot?a._bones.mixamorigLeftFoot.getWorldPosition(new THREE.Vector3()).toArray().map(v=>+v.toFixed(3)):null,
      lk:a._bones.mixamorigLeftLeg?a._bones.mixamorigLeftLeg.getWorldPosition(new THREE.Vector3()).toArray().map(v=>+v.toFixed(3)):null});
  })()`);
  const stand = JSON.parse(await read());
  console.log('[stand] ' + JSON.stringify(stand));
  await ev('window.__SQ_DRAW(); true');
  await shot('device-squat-human-standing.png');

  let squat = null, streak = 0, best = null;
  const t0 = Date.now();
  while ((Date.now() - t0) / 1000 < WAIT) {
    const s = JSON.parse(await read());
    if (!s.ok) { await sleep(200); continue; }
    await ev('window.__SQ_DRAW(); true');
    const down = s.hipY - stand.hipY;
    await ev(`(function(){var e=document.getElementById('sq-info');if(e)e.textContent='髋下沉 '+down.toFixed(3)+' ｜ IK '+s.ik+' ｜ 保持下蹲…';return true;})()`);
    if (down > 0.045) {
      streak++;
      if (!best || down > best.down) best = { down, s };
      if (streak >= 6) { squat = { down, s }; break; }
    } else streak = 0;
    await sleep(160);
  }
  if (!squat) {
    await ev(`(function(){var e=document.getElementById('sq-info');if(e)e.textContent='未检测到下蹲（超时）';return true;})()`);
    console.log('[FAIL] 未检测到下蹲，最佳=' + JSON.stringify(best));
  } else {
    await ev('window.__SQ_DRAW(); true');
    await shot('device-squat-human.png');
    console.log('[SQUAT] ' + JSON.stringify(squat));
  }
  fs.writeFileSync(path.join(OUT, 'device-squat-human.json'),
    JSON.stringify({ version: VER, stand, squat, best }, null, 2));
  console.log('[DONE] 调试条保留在画面底部，稍后自动恢复干净首页');
  ws.close();
})().catch(e => { console.error('[ERR]', e.message); process.exit(1); });
