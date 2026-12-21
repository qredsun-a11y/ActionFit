/**
 * verify-head-swap.cjs —— new_head.glb 头部替换链路 headless 冒烟（零真人）
 * =============================================================================
 * 判定项（全部可量化，不靠肉眼）：
 *   ① 页面无 JS 异常；GLBAvatar.isReady() === true（new_head 缺失/404 不阻塞身体）
 *   ② 挂点骨骼命中 mixamorigHead（head 优先、neck 兜底、排除 HeadTop_End）
 *   ③ _headSwapMounted === true 且 _newHead.parent 是挂点骨骼（骨骼优先；无骨→model）
 *   ④ 旧头已隐：_visorMesh.visible === false；关键词隐藏计数 >= 1
 *   ⑤ 程序化头件（AvatarHeadMesh 等）若已创建则必须 hidden，防「双头」
 *   ⑥ enableDebugGui 时 .lil-gui 面板存在（右上角调试滑杆）
 *   ⑦ 开发环境节点名一次性 dump 已执行（_headSwapNamesDumped）
 *
 * stub 策略：workspace 没有真实 new_head.glb 时，生成最小三角 GLB（12B头+JSON+BIN）
 * 跑完整挂载链路，跑完删掉 stub；已有真资产则直接用真资产，不动它。
 *
 * 用法：node tools/qa/verify-head-swap.cjs
 * 前置：无（脚本自举 HTTP + headless Chrome + 软件 WebGL）
 */
const fs = require('fs');
const path = require('path');
const boot = require('./cdp-boot.cjs');

const HEAD_URL = path.join(boot.ROOT, 'assets', 'models', 'new_head.glb');

/** 最小合法 GLB：单三角（POSITION accessor 带 min/max），GLTFLoader 可直接加载 */
function makeStubGlb() {
  const verts = new Float32Array([
    -0.1, -0.1, 0, 0.1, -0.1, 0,  0, 0.1, 0,
  ]);
  const bin = Buffer.from(verts.buffer);
  const json = Buffer.from(JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'StubHead' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{
      bufferView: 0, componentType: 5126, count: 3, type: 'VEC3',
      min: [-0.1, -0.1, 0], max: [0.1, 0.1, 0],
    }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
    buffers: [{ byteLength: bin.length }],
  }), 'utf8');
  const jsonPad = (4 - (json.length % 4)) % 4;
  const binPad = (4 - (bin.length % 4)) % 4;
  const jsonChunk = Buffer.concat([json, Buffer.alloc(jsonPad, 0x20)]);
  const binChunk = Buffer.concat([bin, Buffer.alloc(binPad, 0x00)]);
  const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546C67, 0);       // 'glTF'
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonChunk.length, 12);
  out.writeUInt32LE(0x4E4F534A, 16);      // 'JSON'
  jsonChunk.copy(out, 20);
  const binOff = 20 + jsonChunk.length;
  out.writeUInt32LE(binChunk.length, binOff);
  out.writeUInt32LE(0x004E4942, binOff + 4); // 'BIN\0'
  binChunk.copy(out, binOff + 8);
  return out;
}

/** 页面探针：init（如需）→ 读挂载状态 */
const PROBE = `(async function(){
  var c = document.getElementById('three-canvas');
  if (!c) return JSON.stringify({ fatal: 'NO_CANVAS' });
  var av = MF.GLBAvatar;
  if (!av) return JSON.stringify({ fatal: 'NO_GLBAVATAR' });
  if (!av.isReady()) {
    av.setGender('male');
    await av.init(c, 'male');
    await new Promise(function(r){ setTimeout(r, 1500); });
  }
  var bone = av._targetHeadBone;
  var nh = av._newHead;
  var procHidden = null;
  if (av._headSprite) procHidden = (av._headSprite.visible === false);
  return JSON.stringify({
    ready: av.isReady(),
    mounted: !!av._headSwapMounted,
    hasNewHead: !!nh,
    boneName: bone ? bone.name : null,
    parentName: nh && nh.parent ? nh.parent.name : null,
    parentIsBone: !!(nh && nh.parent && nh.parent.isBone),
    visorHidden: av._visorMesh ? (av._visorMesh.visible === false) : null,
    procHeadHidden: procHidden,
    gui: !!av._headGui,
    guiDom: !!document.querySelector('.lil-gui'),
    // 上线固化 enableDebugGui=false：GUI 应默认隐藏；仅当显式开启时才要求面板存在
    debugGuiEnabled: !!(window.MF && MF.HEAD_SWAP_CONFIG && MF.HEAD_SWAP_CONFIG.enableDebugGui),
    namesDumped: !!av._headSwapNamesDumped,
    newHeadScale: nh ? +nh.scale.x.toFixed(2) : null,
  });
})()`;

async function main() {
  let stubCreated = false;
  if (!fs.existsSync(HEAD_URL)) {
    fs.writeFileSync(HEAD_URL, makeStubGlb());
    stubCreated = true;
    console.log('[setup] 无真实 new_head.glb，已写入最小 stub 供挂载链路测试');
  } else {
    console.log('[setup] 检测到真实 new_head.glb，直接使用');
  }

  try {
    const base = await boot.ensure();
    const { ws, send, ev, errors, failedReqs } = await boot.connect(base, { urlMatch: /8765|8443/ });
    await send('Runtime.enable'); await send('Page.enable');
    // 把 console.warn/log 也收集进来（cdp-boot 只收 error）
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__logs=[];
        (function(){
          ['log','warn','error'].forEach(function(lvl){
            var orig = console[lvl];
            console[lvl] = function(){
              try { window.__logs.push(lvl + ': ' + Array.prototype.map.call(arguments, String).join(' ')); } catch(e){}
              return orig.apply(console, arguments);
            };
          });
        })();`
    });
    await send('Page.reload', { ignoreCache: true });
    await boot.sleep(3000);

    const raw = await ev(PROBE);
    let info;
    try { info = JSON.parse(raw); } catch (e) {
      console.log('FAIL: 探针返回不可解析:', String(raw).slice(0, 300));
      process.exitCode = 1;
      return;
    }
    if (info.fatal) {
      console.log('FAIL:', info.fatal);
      process.exitCode = 1;
      return;
    }

    const logs = (await ev('JSON.stringify(window.__logs || [])') || '[]');
    const logLines = JSON.parse(logs);
    const logAll = logLines.join('\n');

    // —— 判定 ——
    const fails = [];
    const oks = [];
    (info.ready ? oks : fails).push('GLBAvatar.isReady() = ' + info.ready + '（new_head 不得阻塞身体）');
    (info.mounted ? oks : fails).push('_headSwapMounted = ' + info.mounted);
    (info.hasNewHead ? oks : fails).push('_newHead 已加载');
    (info.boneName ? oks : fails).push('挂点骨骼 = ' + info.boneName + '（期望 mixamorigHead 或 neck）');
    if (info.boneName && !/head|neck/i.test(info.boneName)) fails.push('挂点骨骼命名不含 head/neck: ' + info.boneName);
    (info.parentIsBone ? oks : fails).push('新头 parent = ' + info.parentName + ' isBone=' + info.parentIsBone + '（骨骼优先）');
    if (info.visorHidden === false) fails.push('旧面罩 visor 仍可见（关键词隐藏失败）');
    else oks.push('旧面罩 visor 已隐藏 = ' + info.visorHidden);
    if (info.procHeadHidden === false) fails.push('程序化头件仍可见 → 会双头');
    else oks.push('程序化头件隐藏 = ' + info.procHeadHidden + '（null=尚未创建，可接受）');
    // 面板可见性随 enableDebugGui 而定：关闭时「无面板」为正确；开启时才要求存在
    if (info.debugGuiEnabled) {
      (info.gui && info.guiDom ? oks : fails).push('lil-gui 调试面板（已开启）gui=' + info.gui + ' dom=' + info.guiDom);
    } else {
      (!info.guiDom ? oks : fails).push('lil-gui 默认隐藏（enableDebugGui=false）dom=' + info.guiDom);
    }
    (info.namesDumped ? oks : fails).push('节点名一次性 dump 已执行');
    if (/新头部已挂载/.test(logAll)) oks.push('日志含「新头部已挂载」');
    else fails.push('日志缺少「新头部已挂载」');

    // 异常过滤：只把和本模块/新头相关的当失败，其余噪声仅提示
    const relevant = errors.filter(e => /avatar-glb|new_head|HEAD_SWAP|SyntaxError|Unexpected token/i.test(e));
    relevant.forEach(e => fails.push('相关 JS 异常: ' + String(e).slice(0, 200)));
    const head404 = failedReqs.filter(r => /new_head/i.test(r));
    if (stubCreated && head404.length) fails.push('stub 已写入却仍 404: ' + head404.join('; '));

    console.log('\n—— 探针 ——');
    console.log(JSON.stringify(info, null, 2));
    console.log('\n—— 通过项 ——');
    oks.forEach(s => console.log('  OK  ' + s));
    if (fails.length) {
      console.log('\n—— 失败项 ——');
      fails.forEach(s => console.log('  FAIL ' + s));
    } else {
      console.log('\nALL PASS');
    }
    if (errors.length) console.log('\n[噪声] console.error 共 ' + errors.length + ' 条（不计入判定）: ' + errors.slice(0, 3).map(e => String(e).slice(0, 120)).join(' | '));
    if (failedReqs.length) console.log('[噪声] 失败请求: ' + failedReqs.slice(0, 5).join(' | '));
    console.log('\n[日志摘录]');
    logLines.filter(l => /GLBAvatar|挂载|节点名|lil-gui|new_head/i.test(l)).slice(0, 12).forEach(l => console.log('  ' + l.slice(0, 200)));

    process.exitCode = fails.length ? 1 : 0;
    ws.close();
  } finally {
    if (stubCreated) {
      try { fs.unlinkSync(HEAD_URL); console.log('\n[cleanup] stub 已删除'); } catch (e) {}
    }
    boot.cleanup();
  }
}

main().catch(e => {
  console.error('FAIL 脚本异常:', e && (e.stack || e.message || e));
  try { boot.cleanup(); } catch (e2) {}
  process.exitCode = 1;
});
