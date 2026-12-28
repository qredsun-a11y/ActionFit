/**
 * verify-multiperson-lock-headless.cjs —— 阶段1 L3 headless 验收（零真人）
 * ============================================================
 * 在真实页面里以 ?multi=1 打开，核对：
 *   ① 版本戳与加载源码：player-lock.js?v=20261227a / main.js?v=20261228v
 *   ② MF.App.pose 进入 TasksPoseAdapter（numPoses=3）或就地降级原因可控
 *   ③ 页面内 PlayerLock 含 setFootAnchor/footDistance，脚锚口径 0.16/0.22
 *   ④ 页面内合成多人骨架重放：校准期拒锁(S2)、下蹲贴锚不误切(S5)、脚被裁不误切(S6)
 *   ⑤ 无 console error / 未捕获异常
 * 用法：node tools/qa/verify-multiperson-lock-headless.cjs
 */
'use strict';
const boot = require('./cdp-boot.cjs');
const { sleep } = boot;

(async () => {
  const base = await boot.ensure({ base: boot.DEFAULT_BASE, pageUrl: 'http://127.0.0.1:8765/index.html?multi=1' });
  const c = await boot.connect(base, { urlMatch: /8765|9333/ });
  await c.send('Runtime.enable');
  await c.send('Page.enable');
  await c.send('Page.navigate', { url: 'http://127.0.0.1:8765/index.html?multi=1' });
  for (let i = 0; i < 80; i++) {
    if (await c.ev('(function(){return !!(window.MF && MF.App && MF.PlayerLock && MF.TasksPoseAdapter && MF.RewardPoints);})()')) break;
    await sleep(200);
  }
  await sleep(600);

  const checks = [];
  const add = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); };

  const info = await c.ev(`(function(){
    var p = MF.App.pose;
    return {
      adapter: p ? p.constructor.name : 'null',
      numPoses: p && p.numPoses,
      fallbackReason: p && p._fallbackReason || null,
      hasSetFootAnchor: typeof MF.PlayerLock.prototype.setFootAnchor === 'function',
      hasFootDistance: typeof MF.PlayerLock.prototype.footDistance === 'function',
      rx: MF.PlayerLockCFG.footZoneRx,
      ry: MF.PlayerLockCFG.footZoneRy,
      links: Array.from(document.scripts).map(s => s.getAttribute('src')).filter(Boolean)
    };
  })()`);

  add('版本戳 player-lock.js?v=20261227a', info.links.some(u => u.includes('player-lock.js?v=20261227a')), info.links.find(u => u.includes('player-lock.js')));
  add('版本戳 main.js?v=20261228v', info.links.some(u => u.includes('main.js?v=20261228v')), info.links.find(u => u.includes('main.js')));
  add('B 通道启用（TasksPoseAdapter, numPoses=3）', info.adapter === 'TasksPoseAdapter' && info.numPoses === 3, `${info.adapter} numPoses=${info.numPoses} fallback=${info.fallbackReason}`);
  add('PlayerLock 含脚锚 API', info.hasSetFootAnchor && info.hasFootDistance);
  add('脚锚口径 0.16 / 0.22', info.rx === 0.16 && info.ry === 0.22, `${info.rx} / ${info.ry}`);

  const srcCheck = await c.ev(`(function(){
    return fetch('js/main.js?v=20261228v').then(r => r.text()).then(s => ({
      sync: s.indexOf('setFootAnchor(MF.RewardPoints._zoneLayout.ankleMid)') >= 0
    }));
  })()`);
  add('_startLevel 同步脚锚源码存在', srcCheck.sync);

  // 页面内合成多人骨架重放：复用与 L2 相同的 33 点几何构造
  const replay = await c.ev(`(function(){
    var P = MF.PlayerLock;
    function lm(fx, fy, feet, scale, cx){
      var a=[];
      for(var i=0;i<33;i++) a.push({x:0.5,y:0.5,z:0,visibility:1});
      var S = scale || 1;
      function set(i,x,y,v){ a[i]={x:cx+(x-cx)*S,y:fy+(y-fy)*S,z:0,visibility:v===undefined?1:v}; }
      var shY = fy - 0.44*S;
      set(11,cx-0.08*S,shY); set(12,cx+0.08*S,shY);
      set(23,cx-0.04*S,shY+0.13*S); set(24,cx+0.04*S,shY+0.13*S);
      set(27,cx-0.04*S,fy,feet?1:0); set(28,cx+0.04*S,fy,feet?1:0);
      if(!feet){ set(27,cx-0.04*S,1.6,0); set(28,cx+0.04*S,1.6,0); }
      return a;
    }
    function run(cal, test, anchor){
      var l = new P(); var lost = 0; l.onPlayerLost = function(){ lost++; };
      for(var i=0;i<10;i++){ l.pick(typeof cal === 'function' ? cal(i) : cal); }
      if(l.locked) l.setFootAnchor(anchor);
      var ok = 0, tot = 60, nulls = 0, by = {};
      for(var j=0;j<tot;j++){
        var r = l.pick(typeof test === 'function' ? test(j) : test);
        if(!r) nulls++;
        else if(r.__owner === 'player') ok++;
        else by[r.__owner] = (by[r.__owner] || 0) + 1;
      }
      return { locked: l.locked, ok: ok, nulls: nulls, by: by, tot: tot, lost: lost };
    }
    var anchor = {x:0.5, y:0.82};
    // S2：校准期 3 人，路人更居中 → 应拒锁、不误认
    var s2 = run(
      function(){ return [ Object.assign(lm(0,0.82,true,1,0.28),{__owner:'player'}), Object.assign(lm(0,0.82,true,1,0.50),{__owner:'byA'}), Object.assign(lm(0,0.82,true,1.02,0.62),{__owner:'byB'}) ]; },
      function(){ return [ Object.assign(lm(0,0.82,true,1,0.28),{__owner:'player'}), Object.assign(lm(0,0.82,true,1,0.50),{__owner:'byA'}), Object.assign(lm(0,0.82,true,1.02,0.62),{__owner:'byB'}) ]; },
      anchor
    );
    // S5：玩家下蹲（hip 下降 0.06、肩宽变宽）+ 路人脚贴锚 → 应持续认玩家
    var s5 = run(
      function(){ return [ Object.assign(lm(0,0.82,true,1,0.50),{__owner:'player'}) ]; },
      function(k){
        // 渐进下蹲（每帧微变，贴近真机下蹲轨迹），路人脚始终贴锚
        var depth = Math.sin((k % 30) / 30 * Math.PI);
        var sq = lm(0,0.82,true,1,0.50);
        sq[23].y += 0.075*depth; sq[24].y += 0.075*depth;
        sq[25].y += 0.038*depth; sq[26].y += 0.038*depth;
        sq[11].y += 0.035*depth; sq[12].y += 0.035*depth;
        sq[11].x -= 0.012*depth; sq[12].x += 0.012*depth;
        return [ Object.assign(sq,{__owner:'player'}), Object.assign(lm(0,0.82,true,1.03,0.50),{__owner:'byA'}) ];
      },
      anchor
    );
    // S6：玩家脚被裁 + 路人贴锚 → 应持续认玩家
    var s6 = run(
      function(){ return [ Object.assign(lm(0,0.82,true,1,0.50),{__owner:'player'}) ]; },
      function(){ return [ Object.assign(lm(0,0.82,false,1,0.50),{__owner:'player'}), Object.assign(lm(0,0.82,true,1.0,0.50),{__owner:'byA'}) ]; },
      anchor
    );
    return { s2: s2, s5: s5, s6: s6 };
  })()`);

  add('页面内 S2 校准多人拒锁不误认', !replay.s2.locked && replay.s2.ok === 0 && replay.s2.lost >= 1, JSON.stringify(replay.s2));
  add('页面内 S5 下蹲贴锚不误切', replay.s5.ok === replay.s5.tot, JSON.stringify(replay.s5));
  add('页面内 S6 脚被裁不误切', replay.s6.ok === replay.s6.tot, JSON.stringify(replay.s6));
  const errors = c.errors.concat(c.failedReqs);
  add('无 console error / 异常', errors.length === 0, errors.slice(0, 3).join(' | '));

  const pass = checks.filter(x => x.ok).length;
  console.log(`\nL3 HEADLESS：${pass}/${checks.length} PASS`);
  boot.cleanup();
  process.exitCode = pass === checks.length ? 0 : 1;
})().catch(e => { console.error('FATAL:', e); boot.cleanup(); process.exitCode = 2; });
