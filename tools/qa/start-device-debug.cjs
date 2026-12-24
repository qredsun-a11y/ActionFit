/**
 * start-device-debug.cjs —— Android 真机「重新开始调试」前置脚本（L4）
 * ---------------------------------------------------------------------------
 * 等待真人 33 点骨架入镜 → 重新进入校准卡 → 冻结时间线 → 常驻底部调试条 +
 * 强制显示活动区椭圆与罗盘奖励点；随后可接 verify-device-8actions.cjs
 * （后者会在每个动作开始时用 MF.Voice 播报具体动作名称）。
 *
 * 用法：node tools/qa/start-device-debug.cjs [--wait=120]
 */
'use strict';
const fs = require('fs');
const http = require('http');
const WebSocket = require('ws');

const PORT = 19222;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const WAIT = (() => {
  const m = process.argv.find(a => /^--wait=/.test(a));
  return m ? Math.max(20, parseInt(m.split('=')[1], 10)) : 120;
})();
const GENDER = (() => {
  const m = process.argv.find(a => /^--gender=/.test(a));
  return m ? (m.split('=')[1] === 'female' ? 'female' : 'male') : null;
})();

/**
 * 站姿门槛：33 点骨架不等于「站直全身入镜」。
 * 坐姿/盘腿帧会让 lockLayout 锁到 scale=1、仿射撞 clamp 下限 0.5（无效校准），
 * 故点校准前要求双踝中点明显低于双髋中点并连续稳定 3 秒。
 */
async function waitStanding(ev, maxSec) {
  const expr = `(function(){
    var lm=MF.App&&MF.App.pose&&MF.App.pose.lastLandmarks;
    if(!lm||lm.length!==33)return JSON.stringify({ok:false,lm:0});
    var hip={x:(lm[23].x+lm[24].x)/2,y:(lm[23].y+lm[24].y)/2};
    var ank={x:(lm[27].x+lm[28].x)/2,y:(lm[27].y+lm[28].y)/2};
    var sh={x:(lm[11].x+lm[12].x)/2,y:(lm[11].y+lm[12].y)/2};
    var drop=ank.y-hip.y, torso=Math.hypot(sh.x-hip.x,sh.y-hip.y);
    return JSON.stringify({ok:drop>0.16&&torso>0.06,drop:+drop.toFixed(3),torso:+torso.toFixed(3),lm:33});
  })()`;
  let streak = 0, last = null;
  for (let i = 0; i < maxSec * 2; i++) {
    await sleep(500);
    try { last = JSON.parse(await ev(expr)); } catch (e) { continue; }
    streak = last.ok ? streak + 1 : 0;
    if (streak >= 6) { console.log('[ok] 真人站姿稳定', JSON.stringify(last)); return true; }
    if (i % 20 === 19) console.log('[..] 等待站姿全身入镜', JSON.stringify(last));
  }
  throw new Error('真人未站直/全身入镜，拒绝校准（避免锁进病态布局）: ' + JSON.stringify(last));
}

function listTargets() {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: '/json/list' }, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

(async () => {
  const ts = await listTargets();
  const page = ts.find(t => t.type === 'page' && /8443/.test(t.url || ''));
  if (!page) throw new Error('找不到 8443 游戏页面');
  const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 32 * 1024 * 1024 });
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  let id = 0; const pend = new Map();
  ws.on('message', raw => {
    const m = JSON.parse(raw.toString());
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  const send = (method, params = {}) => new Promise((res, rej) => {
    const n = ++id;
    const t = setTimeout(() => { pend.delete(n); rej(new Error('CDP timeout: ' + method)); }, 30000);
    pend.set(n, m => { clearTimeout(t); if (m.error) rej(new Error(JSON.stringify(m.error))); else res(m.result); });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.exceptionDetails) throw new Error('EXC ' + JSON.stringify(r.exceptionDetails).slice(0, 600));
    return r.result ? r.result.value : undefined;
  };

  await send('Runtime.enable');
  await send('Page.enable');
  try { await send('Browser.grantPermissions', { permissions: [{ name: 'camera' }], origin: 'https://192.168.101.10:8443' }); } catch (e) {}

  // 清理上一轮可能残留的调试注入
  await ev(`(function(){
    if(window.__V8)window.__V8.running=false;
    if(window.__v8Timer){clearInterval(window.__v8Timer);window.__v8Timer=null;}
    var rp=MF.RewardPoints;
    if(window.__V8_ORIG_DRAW)rp._drawCompassArray=window.__V8_ORIG_DRAW;
    if(window.__V8_ORIG_RPDRAW)rp.draw=window.__V8_ORIG_RPDRAW;
    if(window.__V8_ORIG_REWARD)rp.onReward=window.__V8_ORIG_REWARD;
    var g=MF.App&&MF.App.game;
    if(g&&window.__V8_ORIG_RENDER)g._render=window.__V8_ORIG_RENDER;
    if(MF.Voice&&MF.Voice.cancel)MF.Voice.cancel();
    return true;
  })()`);

  // ★ 若 3D 角色未初始化（页面重载后停在首页/结算卡），必须走产品正常入口
  //   触发 _startLevel → _initAvatar3D；严禁在 pose.start() 前手动调 _initAvatar3D。
  let freshCal = false;
  const glReady = await ev("(function(){var g=MF.GLBAvatar;return !!(g&&g.isReady&&g.isReady())&&/20261224m/.test(location.href);})()");
  if (!glReady) {
    console.log('[..] 3D 角色未初始化，重载页面并走正常开始流程…');
    await send('Network.enable');
    try { await send('Network.setCacheDisabled', { cacheDisabled: false }); } catch (e) {}
    if (GENDER) {
      await ev(`(function(){try{localStorage.setItem('motionfit_gender', ${JSON.stringify(GENDER)});}catch(e){}return true;})()`);
      console.log('[ok] 角色性别设为', GENDER);
    }
    await send('Page.navigate', { url: 'https://192.168.101.10:8443/?v=20261224m&redebug=' + Date.now() });
    let pageOk = false;
    for (let i = 0; i < 40; i++) {
      await sleep(400);
      try {
        pageOk = await ev("(function(){var c=false;for(var k=0;k<document.styleSheets.length;k++){try{if(document.styleSheets[k].cssRules.length>0)c=true;}catch(e){}}return !!(window.MF&&MF.App&&c);})()");
      } catch (e) {}
      if (pageOk) break;
    }
    if (!pageOk) throw new Error('重载后页面或样式表未就绪');
    console.log('[ok] 页面与样式表就绪');
    for (const bid of ['btn-start', 'ma-start', 'mc-start-btn']) {
      const hit = await ev(`(function(){var b=document.getElementById('${bid}');if(b&&getComputedStyle(b).display!=='none'){b.click();return true;}return false;})()`);
      if (hit) console.log('[click]', bid);
      await sleep(600);
      const dd = await ev("(function(){var m=document.getElementById('daily-difficulty-modal');return !!(m&&!m.classList.contains('hidden'));})()");
      if (dd) {
        console.log('[..] 每日挑战难度弹窗，选中等');
        await ev("(function(){var b=document.querySelector('#daily-difficulty-modal [data-diff=\"mid\"]')||document.getElementById('dd-confirm');if(b)b.click();return true;})()");
        await sleep(600);
      }
    }
    // ★ 必须先等真人 33 点骨架再点校准：_startLevel 用 pose.lastLandmarks 调
    //   RewardPoints.lockLayout()，空骨架会静默失败 → _layout=null → 八动作点位逐帧漂移
    console.log(`[..] 等待真人 33 点骨架入镜后再点校准（最多 ${WAIT}s，请站镜头前 1.5~2m 全身入镜）…`);
    let calLm = 0;
    for (let i = 0; i < WAIT; i++) {
      await sleep(1000);
      calLm = Number(await ev("(function(){var p=MF.App&&MF.App.pose;return p&&p.lastLandmarks?p.lastLandmarks.length:0;})()"));
      if (calLm === 33) { console.log('[ok] 校准前真人骨架 33 点已检出'); break; }
      if (i % 10 === 9) console.log('[..]', i + 1 + 's lm=' + calLm);
    }
    if (calLm !== 33) throw new Error('校准前未检出真人 33 点骨架，拒绝进入关卡（会导致 _layout 锁定失败）');
    await waitStanding(ev, WAIT);
    let calDisabled = true;
    for (let i = 0; i < 35; i++) {
      await sleep(400);
      calDisabled = await ev("(function(){var b=document.getElementById('cal-start-btn');return !b||b.disabled;})()");
      if (!calDisabled) break;
    }
    console.log('[cal enabled]', !calDisabled);
    if (calDisabled) throw new Error('重载后校准进度未达标');
    await ev("(function(){document.getElementById('cal-start-btn').click();return true;})()");
    freshCal = true;
  } else {
    console.log(`[..] 等待真人 33 点骨架入镜（最多 ${WAIT}s，请站在镜头前 1.5~2m 全身入镜）…`);
    let lm = 0;
    for (let i = 0; i < WAIT; i++) {
      await sleep(1000);
      lm = Number(await ev("(function(){var p=MF.App&&MF.App.pose;return p&&p.lastLandmarks?p.lastLandmarks.length:0;})()"));
      if (lm === 33) { console.log('[ok] 真人骨架 33 点已出现'); break; }
      if (i % 10 === 9) console.log('[..]', i + 1 + 's lm=' + lm);
    }
    if (lm !== 33) throw new Error('超时未检测到真人骨架，请站回镜头前再重试');
    await waitStanding(ev, WAIT);

    console.log('[..] 重新进入校准卡…');
    await ev("(function(){MF.App._closeDailyDifficulty();MF.App._enterCalibrate();return true;})()");
    let calDisabled = true;
    for (let i = 0; i < 35; i++) {
      await sleep(400);
      calDisabled = await ev("(function(){var b=document.getElementById('cal-start-btn');return !b||b.disabled;})()");
      if (!calDisabled) break;
    }
    console.log('[cal enabled]', !calDisabled);
    if (calDisabled) throw new Error('校准进度未达标');
    await ev("(function(){document.getElementById('cal-start-btn').click();return true;})()");
  }

  let st = null;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    st = JSON.parse(await ev(`(function(){
      var a=MF.App,p=a.pose,g=MF.GLBAvatar,rp=MF.RewardPoints,lm=p&&p.lastLandmarks;
      return JSON.stringify({running:!!(p&&p.running),lm:lm?lm.length:0,
        ready:!!(g&&g.isReady&&g.isReady()),vis:!!(g&&g._visible),state:a.game&&a.game.state,
        lay:rp&&rp._layout&&rp._layout.torsoBase,affine:rp&&rp._layout&&rp._layout.affine,
        hasAffine:typeof (rp&&rp._ensureAffine)==='function',zd:lm?rp.zoneDelta(lm):null});
    })()`));
    if (st.state === 'playing') {
      await ev("(function(){MF.App.game.state='idle';return true;})()");
      st.state = 'idle';
      console.log('[ok] 冻结时间线');
    }
    if (st.running && st.lm === 33 && st.ready && st.vis) break;
    if (i % 8 === 0) console.log('[..]', JSON.stringify(st));
  }
  console.log('[state]', JSON.stringify(st));
  if (!(st.running && st.lm === 33 && st.ready && st.vis && st.lay && st.hasAffine)) {
    throw new Error('校准未完成或 _layout 未锁定（lockLayout 失败会导致八动作点位漂移）: ' + JSON.stringify(st));
  }
  console.log('[ok] _layout 已锁定，scale=' + await ev('MF.RewardPoints._scale'));
  console.log('[ok] 当前角色性别 ' + await ev("(function(){return JSON.stringify({app:MF.App.gender,glb:MF.GLBAvatar&&MF.GLBAvatar._gender});})()"));

  await ev(`(function(){
    var a=MF.App,g=a.game,rp=MF.RewardPoints;
    ['result-card','mission-card','calibrate-card','daily-difficulty-modal'].forEach(function(id){
      var e=document.getElementById(id); if(e){e.classList.add('hidden'); e.style.display='none';}
    });
    a.switchScreen('game');
    g.level=MF.Levels.get('hainan');
    MF.Scenes.preloadLevel(g.level);
    g.state='idle'; a._zonePaused=false;
    var rc=document.getElementById('reward-canvas'), stEl=document.querySelector('.stage');
    rc.classList.add('active'); rc.style.display='block';
    if(window.__v8HudTimer)clearInterval(window.__v8HudTimer);
    var bar=document.getElementById('v8-debug-bar'); if(bar)bar.remove();
    bar=document.createElement('div'); bar.id='v8-debug-bar';
    bar.style.cssText='position:fixed;left:0;right:0;bottom:0;top:auto;width:auto;z-index:99999;background:rgba(3,7,18,.88);color:#fff;font-family:monospace;padding:5px 10px;pointer-events:none;border-radius:0;line-height:1.35;';
    bar.innerHTML='<div style="display:flex;flex-wrap:wrap;gap:2px 12px;align-items:baseline;">'+
      '<span id="v8-a" style="font-size:20px;font-weight:bold;color:#fbbf24;"></span>'+
      '<span id="v8-s" style="font-size:13px;color:#7CFC00;"></span>'+
      '<span id="v8-h" style="font-size:13px;color:#FEF08A;"></span>'+
      '<span id="v8-d" style="font-size:12px;color:#9FE8FF;"></span></div>'+
      '<div id="v8-tip" style="font-size:12px;color:#e2e8f0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"></div>';
    (document.body||document.documentElement).appendChild(bar);
    window.__v8HudTimer=setInterval(function(){
      var lm=a.pose&&a.pose.lastLandmarks,set=function(id,v){var e=document.getElementById(id);if(e)e.textContent=v;};
      stEl=document.querySelector('.stage');
      // 冻结时间线后 game._render 会移除 active，这里强制保持奖励层可见
      rc.classList.add('active'); rc.style.display='block';
      rp.draw(rc,stEl.clientWidth,stEl.clientHeight);
      set('v8-a','调试 · 待命');
      set('v8-s','骨架 '+(lm?lm.length:0)+' 点 · 活动区 '+(rp._zoneInside?'内 ✓':'外 !'));
      set('v8-h','当前组 '+(rp._activeGroup||'无')+' · 命中 '+rp.getTotalHits());
      set('v8-d','关卡 '+(g.level&&g.level.id)+' · '+g.state);
      set('v8-tip','站进红圈，等待八动作验证；提示：'+(rp._zoneDir&&rp._zoneDir.text||'保持站位'));
    },120);
    if(MF.Voice&&MF.Voice._warmUp)MF.Voice._warmUp();
    if(MF.Voice&&MF.Voice.speak)MF.Voice.speak('调试开始，请站进活动区域',{priority:'high',rate:1.0});
    return true;
  })()`);

  // 仿射由模型 ready 后首次绘制惰性冻结（_affine → _ensureAffine），故必须在 HUD 绘制启动后校验
  let aff = null;
  for (let i = 0; i < 20; i++) {
    await sleep(300);
    aff = await ev("(function(){var a=MF.RewardPoints._layout&&MF.RewardPoints._layout.affine;return a?JSON.stringify(a):null;})()");
    if (aff) break;
  }
  aff = aff ? JSON.parse(aff) : null;
  const affOk = aff && ['ax','ay','tx','ty'].every(k => Number.isFinite(aff[k]))
    && (Math.abs(aff.ax - 1) > 1e-4 || Math.abs(aff.ay - 1) > 1e-4
        || Math.abs(aff.tx) > 1e-4 || Math.abs(aff.ty) > 1e-4);
  if (!affOk) throw new Error('校准后仿射映射未冻结或退化: ' + JSON.stringify(aff));
  console.log('[ok] 仿射映射已冻结 affine=' + JSON.stringify(aff));

  await sleep(600);
  const shot = (await send('Page.captureScreenshot', { format: 'png' })).data;
  fs.writeFileSync('tools/qa/screen-captures/device-debug-ready.png', Buffer.from(shot, 'base64'));
  console.log('[png] tools/qa/screen-captures/device-debug-ready.png');
  console.log('[ok] 调试就绪：活动区 + 奖励区 + 底部调试条 + 语音已开启');
  ws.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(2); });
