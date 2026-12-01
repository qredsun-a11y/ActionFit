/**
 * 通过 Chrome DevTools Protocol 调试手机上的游戏页面
 * 用法: node tools/debug-device.js [eval <js表达式>]
 */
const DEVTOOLS_HOST = 'http://127.0.0.1:19222';
let WS_URL = null; // 自动发现

let msgId = 0;
const pending = new Map();
let ws;

async function discoverTarget() {
  const resp = await fetch(`${DEVTOOLS_HOST}/json`);
  const tabs = await resp.json();
  const forcedId = process.env.TARGET_ID;
  let game;
  if (forcedId) {
    game = tabs.find(t => t.type === 'page' && t.id === forcedId);
    if (!game) throw new Error('TARGET_ID ' + forcedId + ' not found');
  } else {
    const matches = tabs.filter(t => t.type === 'page' && (t.url.includes('8443') || t.title.includes('神州行')));
    if (!matches.length) throw new Error('game tab not found. tabs: ' + tabs.map(t => t.title).join(', '));
    game = matches[matches.length - 1];
  }
  WS_URL = game.webSocketDebuggerUrl;
  console.error('[target] ' + game.title + ' -> ' + WS_URL);
}

function connect() {
  return new Promise((resolve, reject) => {
    ws = new WebSocket(WS_URL);
    ws.onopen = () => resolve();
    ws.onerror = (e) => reject(new Error('WS error: ' + e.message));
    ws.onclose = () => console.error('[ws closed]');
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve: pres, reject: prej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) prej(new Error(JSON.stringify(msg.error)));
        else pres(msg.result);
      }
    };
  });
}

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); reject(new Error('timeout: ' + method)); }
    }, 45000);
  });
}

async function main() {
  await discoverTarget();
  await connect();
  await send('Runtime.enable');
  // 标签页调到前台（后台标签 rAF 被节流，渲染循环不会跑）
  try { await send('Page.enable'); await send('Page.bringToFront', {}); } catch (e) {}
  // 自签证书：启用覆盖 + 自动继续（处理证书警告页）
  try {
    await send('Security.enable');
    await send('Security.setOverrideCertificateErrors', { override: true });
    // 监听证书错误自动放行
    ws._autoCert = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method === 'Security.certificateError') {
        ws.send(JSON.stringify({ id: msgId + 9000, method: 'Security.handleCertificateError', params: { eventId: msg.params.eventId, action: 'continue' } }));
      }
    };
    ws.addEventListener('message', ws._autoCert);
  } catch (e) { console.error('[cert override]', e.message); }

  const mode = process.argv[2] || 'status';

  if (mode === 'open') {
    // 同一会话内导航（证书自动放行），等待页面加载完成并报告状态
    await send('Page.navigate', { url: 'https://192.168.101.10:8443/' });
    // 轮询等待游戏脚本就绪（最多 15s）
    let ready = false;
    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 500));
      try {
        const r = await send('Runtime.evaluate', {
          expression: `!!(window.MF && window.MF.App)`,
          returnByValue: true,
        });
        if (r.result?.value === true) { ready = true; break; }
      } catch (e) { /* 页面跳转中 evaluate 可能暂时失败 */ }
    }
    console.log('game ready:', ready);
    if (ready) {
      const r = await send('Runtime.evaluate', {
        expression: `JSON.stringify({ title: document.title, screen: window.MF.App.currentScreen })`,
        returnByValue: true,
      });
      console.log(r.result.value);
    }
    ws.close(); process.exit(ready ? 0 : 1);
  }

  if (mode === 'close') {
    console.log('closing target');
    ws.close(); process.exit(0);
  }

  if (mode === 'grant') {
    // 授权摄像头（免弹窗）
    const ORIGIN = 'https://192.168.101.10:8443';
    let granted = false;
    for (const params of [
      { permissions: ['videoCapture'], origin: ORIGIN },
      { permissions: ['videoCapture'] },
      { permissions: ['camera'] },
    ]) {
      try {
        await send('Browser.grantPermissions', params);
        console.log('granted via', JSON.stringify(params));
        granted = true; break;
      } catch (e) { console.warn('try fail:', e.message); }
    }
    if (!granted) {
      try {
        await send('Browser.setPermission', {
          permission: { name: 'videoCapture' }, setting: 'granted', origin: ORIGIN,
        });
        console.log('granted via setPermission');
        granted = true;
      } catch (e) { console.error('setPermission fail:', e.message); }
    }
    // 验证
    const r = await send('Runtime.evaluate', {
      expression: `navigator.permissions.query({name:'camera'}).then(p=>p.state)`,
      returnByValue: true, awaitPromise: true,
    });
    console.log('perm state:', r.result?.value);
    ws.close(); process.exit(0);
  }

  if (mode === 'eval') {
    // 求值模式：执行传入的 JS 表达式
    const expr = process.argv.slice(3).join(' ');
    const r = await send('Runtime.evaluate', {
      expression: expr,
      returnByValue: true,
      awaitPromise: true,
    });
    console.log(JSON.stringify(r.result?.value ?? r.result, null, 2));
  } else {
    // 状态模式：采集页面运行时状态
    const r = await send('Runtime.evaluate', {
      expression: `(() => {
        const out = {};
        try {
          out.url = location.href;
          out.currentScreen = window.MF?.App?.currentScreen;
          out.hasMF = !!window.MF;
          out.modules = {
            ChinaMap: !!window.MF?.ChinaMap,
            ChinaMapCached: !!(window.MF?.ChinaMap?.getCached && window.MF.ChinaMap.getCached()),
            Levels: !!window.MF?.Levels,
            Game: !!window.MF?.Game,
            Voice: !!window.MF?.Voice,
            Pose: !!window.MF?.Pose,
            App: !!window.MF?.App,
          };
          // Pose 状态
          const pose = window.MF?.App?.pose;
          out.pose = pose ? {
            running: pose.running,
            hasVideo: !!pose.video,
            videoReadyState: pose.video?.readyState,
            videoW: pose.video?.videoWidth,
            videoH: pose.video?.videoHeight,
            srcObject: !!(pose.video?.srcObject),
          } : 'no pose instance';
          // Game 状态
          const g = window.MF?.App?.game;
          out.game = g ? { state: g.state, levelId: g.level?.id, score: g.score } : 'no game';
          // 屏幕 DOM 状态
          out.screens = Array.from(document.querySelectorAll('.screen')).map(s => ({
            id: s.id, active: s.classList.contains('active'),
          }));
          // video 元素
          const vids = Array.from(document.querySelectorAll('video')).map(v => ({
            id: v.id, cls: v.className, inDOM: !!v.parentNode,
            readyState: v.readyState, w: v.videoWidth, h: v.videoHeight,
            srcObject: !!v.srcObject, paused: v.paused, display: getComputedStyle(v).display,
          }));
          out.videos = vids;
          // canvas 元素
          out.canvases = Array.from(document.querySelectorAll('canvas')).slice(0, 8).map(c => ({
            id: c.id, w: c.width, h: c.height, cssW: c.clientWidth, cssH: c.clientHeight,
          }));
          // 关卡解锁数据
          out.storage = {
            cleared: window.MF?.Storage ? Object.keys(localStorage).filter(k => k.includes('level')).length : 0,
          };
        } catch (e) { out.error = String(e); }
        return out;
      })()`,
      returnByValue: true,
    });
    console.log(JSON.stringify(r.result?.value, null, 2));
  }

  ws.close();
  process.exit(0);
}

main().catch(e => { console.error('ERR:', e.message); process.exit(1); });
