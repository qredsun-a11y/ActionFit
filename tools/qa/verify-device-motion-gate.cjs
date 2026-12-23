/**
 * verify-device-motion-gate.cjs —— L4 真机「站立不乱动 + 动作跟手」验收（需真人配合）
 *
 * 前置：先运行 start-device-debug.cjs 进入「真人 33 点 + 3D 就绪 + 时间线已冻结」状态。
 * 流程：静止 5s → 双手上举 5s → 下蹲 5s → 原地走步 5s（语音 + 底部调试条提示），
 *       页面内 rAF 逐帧采样产品真实 _motionGate / _boneDir / 根 y / 真人关键点，
 *       评估静止误触发、静止抖动、动作幅度与滞后，输出 JSON 与动作峰值截图。
 *
 * 用法：node tools/qa/verify-device-motion-gate.cjs
 */
'use strict';
const fs = require('fs');
const http = require('http');
const WebSocket = require('ws');
const PORT = 19222;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const OUT = 'tools/qa/screen-captures/device-motion-gate.json';

const listTargets = () => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port: PORT, path: '/json/list' }, res => {
    let d = ''; res.on('data', c => d += c);
    res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
  }).on('error', reject);
});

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
  const pre = JSON.parse(await ev(`(function(){
    var a=MF.App,p=a.pose,g=MF.GLBAvatar,lm=p&&p.lastLandmarks;
    return JSON.stringify({src:performance.getEntriesByType('resource').filter(x=>x.name.includes('avatar-glb.js')).map(x=>x.name).join(','),
      lm:lm?lm.length:0,ready:!!(g&&g.isReady()),vis:!!(g&&g._visible),state:a.game&&a.game.state});
  })()`));
  console.log('[pre]', JSON.stringify(pre));
  if (pre.lm !== 33 || !pre.ready || !pre.vis) throw new Error('未就绪，请先运行 start-device-debug.cjs');

  // 注入页面内 rAF 采样器（逐帧读产品真实状态，不经 CDP 往返）
  await ev(`(function(){
    if(window.__MG_RAF)cancelAnimationFrame(window.__MG_RAF);
    window.__MG={phase:'still',t0:performance.now(),rec:[],running:true,shot:false};
    var g=MF.GLBAvatar,a=MF.App;
    function tick(){
      var M=window.__MG; if(!M.running)return;
      M.raf=requestAnimationFrame(tick);
      var lm=a.pose&&a.pose.lastLandmarks;
      if(!g.isReady()||!lm||lm.length<33)return;
      var dL=g._boneDir&&g._boneDir.mixamorigLeftArm, dR=g._boneDir&&g._boneDir.mixamorigRightArm;
      var qL=g._boneSmoothQ&&g._boneSmoothQ.mixamorigLeftArm, qR=g._boneSmoothQ&&g._boneSmoothQ.mixamorigRightArm;
      // 输出骨骼实际朝向：用骨骼世界四元数作用 +Y 轴（bind 方向）近似（只用于幅值/滞后趋势）
      var dirWorld=function(boneName){
        var b=g._bones&&g._bones[boneName]; if(!b||!b.quaternion)return null;
        var q=b.quaternion.clone(); b.getWorldQuaternion(q);
        var v=b.position.clone().set(0,1,0).applyQuaternion(q);
        return [v.x,v.y,v.z];
      };
      var mr=g._lastMotionRaw,motion=0;
      if(mr){var ks=[11,12,13,14,15,16,23,24,25,26,27,28],sum=0;
        for(var ki=0;ki<ks.length;ki++){var kk=ks[ki];if(lm[kk]&&mr[kk])sum+=Math.hypot(lm[kk].x-mr[kk].x,lm[kk].y-mr[kk].y);}
        motion=sum/ks.length;}
      M.rec.push({t:+(performance.now()-M.t0).toFixed(1),phase:M.phase,
        motion:+motion.toFixed(5),
        gate:+g._motionGate.toFixed(3),hot:g._motionHot,
        rootY:+(g._model?g._model.position.y:0).toFixed(4),
        armL:dL?[+dL.x.toFixed(4),+dL.y.toFixed(4),+dL.z.toFixed(4)]:null,
        armR:dR?[+dR.x.toFixed(4),+dR.y.toFixed(4),+dR.z.toFixed(4)]:null,
        mArmL:dirWorld('mixamorigLeftArm'), mArmR:dirWorld('mixamorigRightArm'),
        hipY:+((lm[23].y+lm[24].y)/2).toFixed(4), hipX:+((lm[23].x+lm[24].x)/2).toFixed(4),
        wrY:+((lm[15].y+lm[16].y)/2).toFixed(4), wrX:+((lm[15].x+lm[16].x)/2).toFixed(4),
        ankY:+((lm[27].y+lm[28].y)/2).toFixed(4)});
    }
    window.__MG.raf=requestAnimationFrame(tick);
    return true;
  })()`);

  const STILL_ONLY = process.argv.includes('--still-only');
  const PHASES = STILL_ONLY
    ? [{ id: 'still', ms: 9000, tip: '静止噪声基线采集：自然站立，完全不要动（9 秒）', voice: '请自然站立，完全不要动，九秒' }]
    : [
    { id: 'still', ms: 5000, tip: '第 1/4 段：自然站立，不要动（5 秒）', voice: '先自然站立，保持不动，五秒' },
    { id: 'bothraise', ms: 5000, tip: '第 2/4 段：双手举过头顶，保持 3 秒后放下', voice: '双手举过头顶' },
    { id: 'squat', ms: 5000, tip: '第 3/4 段：下蹲，保持 2 秒后站起', voice: '下蹲' },
    { id: 'walk', ms: 5000, tip: '第 4/4 段：原地踏步或走步', voice: '原地走步' },
  ];
  for (const ph of PHASES) {
    await ev(`(function(){
      window.__MG.phase='${ph.id}';
      var tip=document.getElementById('v8-tip');
      if(tip)tip.textContent='${ph.tip}';
      if(MF.Voice&&MF.Voice.speak)MF.Voice.speak('${ph.voice}',{priority:'high',rate:1.05});
      return true;
    })()`);
    console.log('[phase]', ph.id, ph.tip);
    if (ph.id === 'bothraise') {
      await sleep(2500);
      const shot = (await send('Page.captureScreenshot', { format: 'png' })).data;
      fs.writeFileSync('tools/qa/screen-captures/device-motion-gate-peak.png', Buffer.from(shot, 'base64'));
      await sleep(ph.ms - 2500);
    } else {
      await sleep(ph.ms);
    }
  }

  const rec = await ev(`(function(){window.__MG.running=false;cancelAnimationFrame(window.__MG.raf);return JSON.stringify(window.__MG.rec);})()`);
  const rows = JSON.parse(rec);
  const still = rows.filter(r => r.phase === 'still');
  const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
  const pp = a => a.length ? Math.max(...a) - Math.min(...a) : 0;
  const med = a => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
  const ang = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180 / Math.PI;
  const dev = (arr, ref) => arr.filter(r => r.mArmL && ref).map(r => ang(r.mArmL, ref));

  const q = (a, p) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length * p)] : 0; };
  const stRows = rows.filter(r => r.phase === 'still');
  const stillMotion = stRows.map(r => r.motion);
  const noise = {
    n: stillMotion.length,
    p50: +q(stillMotion, 0.5).toFixed(5), p90: +q(stillMotion, 0.9).toFixed(5),
    p99: +q(stillMotion, 0.99).toFixed(5), max: +Math.max(...stillMotion).toFixed(5),
    overLo: stillMotion.filter(m => m >= 0.003).length,
    overHi: stillMotion.filter(m => m >= 0.013).length,
  };
  const stat = { stillMotionNoise: noise };
  for (const ph of PHASES) {
    const s = rows.filter(r => r.phase === ph.id);
    if (!s.length) { stat[ph.id] = { n: 0 }; continue; }
    const ref = s[0].mArmL;
    stat[ph.id] = {
      n: s.length,
      gateMax: Math.max(...s.map(r => r.gate)),
      gateHotPct: +(100 * s.filter(r => r.gate > 0.2).length / s.length).toFixed(1),
      armLDevMax: +Math.max(...dev(s, ref)).toFixed(1),
      armLDevPP: +pp(dev(s, ref)).toFixed(1),
      rootYPP: +pp(s.map(r => r.rootY)).toFixed(4),
      hipYPP: +pp(s.map(r => r.hipY)).toFixed(4),
      wrYPP: +pp(s.map(r => r.wrY)).toFixed(4),
      ankYPP: +pp(s.map(r => r.ankY)).toFixed(4),
      fps: +(s.length / ((s[s.length - 1].t - s[0].t) / 1000)).toFixed(1),
    };
  }
  const result = { version: '20261224j', pre, summary: stat, samples: rows.length, rows };
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  console.log('\n=== 真机运动门控结果 ===');
  console.log('静止噪声 motion 分布:', JSON.stringify(noise));
  for (const [k, v] of Object.entries(stat)) {
    console.log(k.padEnd(10) + JSON.stringify(v));
  }
  console.log('[json]', OUT);
  console.log('[png] tools/qa/screen-captures/device-motion-gate-peak.png');
  ws.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(2); });
