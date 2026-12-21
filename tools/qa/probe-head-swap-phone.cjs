/**
 * probe-head-swap-phone.cjs —— 真机（手机 Chrome）头部替换状态探针
 * =============================================================================
 * 前置（一次性）：
 *   adb forward tcp:19222 localabstract:chrome_devtools_remote
 *   手机解锁、Chrome 里打开 https://<电脑IP>:8443/index.html
 * 常见故障：息屏/退后台 → /json 无响应（curl exit 28）→ 解锁并把 Chrome 切前台。
 *
 * 作用：重载页面 → 触发 GLBAvatar.init（对位无需跑关卡/摄像头）→ 汇报
 *   new_head 挂载状态 / 挂点骨骼 / GUI 是否出现 / 相关控制台日志。
 *
 * 用法：node tools/qa/probe-head-swap-phone.cjs [CDP端口，默认19222]
 */
const path = require('path');
const boot = require('./cdp-boot.cjs');

const PORT = process.argv[2] || '19222';
const BASE = `http://127.0.0.1:${PORT}`;

(async () => {
  let ws;
  try {
    const { send, ev, errors, pageUrl, ws: w } = await boot.connect(BASE, { urlMatch: /8443/ });
    ws = w;
    console.log('[cdp] 页面:', pageUrl);
    await send('Runtime.enable'); await send('Page.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__logs=[];
        (function(){
          ['log','warn','error'].forEach(function(lvl){
            var orig=console[lvl];
            console[lvl]=function(){
              try{window.__logs.push(lvl+': '+Array.prototype.map.call(arguments,String).join(' '));}catch(e){}
              return orig.apply(console,arguments);
            };
          });
        })();`
    });
    await send('Page.reload', { ignoreCache: true });
    await boot.sleep(3500);

    // 对位无需跑关卡：直接初始化 avatar（若游戏已开则幂等）
    const initRet = await ev(`(async function(){
      var c=document.getElementById('three-canvas');
      if(!c) return 'NO_CANVAS';
      var av=MF.GLBAvatar;
      if(!av) return 'NO_GLBAVATAR';
      if(!av.isReady()){ av.setGender('male'); await av.init(c,'male'); await new Promise(r=>setTimeout(r,1200)); }
      av.setVisible(true); c.style.display='block';
      var stage=c.parentNode;
      try{ av.resize(stage.clientWidth||540, stage.clientHeight||960); }catch(e){}
      return 'OK ready='+av.isReady();
    })()`);
    console.log('[init]', initRet);

    const raw = await ev(`(function(){
      var av=MF.GLBAvatar;
      var nh=av._newHead, bone=av._targetHeadBone;
      return JSON.stringify({
        ready:av.isReady(), mounted:!!av._headSwapMounted, hasNewHead:!!nh,
        loading:!!av._newHeadLoading,
        boneName:bone?bone.name:null,
        parentName:(nh&&nh.parent)?nh.parent.name:null,
        visorHidden:av._visorMesh?(av._visorMesh.visible===false):null,
        gui:!!av._headGui, guiDom:!!document.querySelector('.lil-gui'),
        namesDumped:!!av._headSwapNamesDumped,
      });
    })()`);
    const info = JSON.parse(raw);
    const logLines = JSON.parse((await ev('JSON.stringify(window.__logs||[])') || '[]'));
    console.log('\n—— 真机状态 ——');
    console.log(JSON.stringify(info, null, 2));
    console.log('\n—— 相关日志 ——');
    const rel = logLines.filter(l => /GLBAvatar|挂载|节点名|new_head|lil-gui/i.test(l));
    (rel.length ? rel : ['(无)']).slice(0, 15).forEach(l => console.log('  ' + String(l).slice(0, 220)));
    if (errors.length) console.log('\n[console.error]', errors.slice(0, 5).map(e => String(e).slice(0, 150)).join(' | '));

    const needFile = !info.hasNewHead && /new_head\.glb 加载失败/.test(logLines.join('\n'));
    console.log('\n结论:', info.mounted ? '已挂载，可对位'
      : needFile ? 'new_head.glb 缺失/404 —— 放入 assets/models/ 后重跑本脚本'
      : '未挂载，原因见上方日志');
  } catch (e) {
    console.error('FAIL:', e && (e.message || e));
    console.error('提示: adb forward tcp:19222 localabstract:chrome_devtools_remote；解锁手机并把 Chrome 切前台');
    process.exitCode = 1;
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
  }
})();
