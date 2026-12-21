/**
 * probe-model-facing.cjs —— 独立渲染确认 GLB 模型朝向（零真人、不依赖手机）
 * 输出：G:/tmp/facing-<标签>.png 四张图（头/身体 × 屏幕侧/背屏侧）
 * 用法：node tools/qa/probe-model-facing.cjs
 */
const fs = require('fs');
const boot = require('./cdp-boot.cjs');

const CASES = [
  { tag: 'head-front', m: '/assets/models/new_head.glb', side: 'front' },
  { tag: 'head-back', m: '/assets/models/new_head.glb', side: 'back' },
  { tag: 'body-front', m: '/assets/models/Soldier.glb', side: 'front' },
  { tag: 'body-back', m: '/assets/models/Soldier.glb', side: 'back' },
];

(async () => {
  const base = await boot.ensure();
  const { ws, send, ev } = await boot.connect(base, { urlMatch: /8765/ });
  await send('Runtime.enable'); await send('Page.enable');
  for (const c of CASES) {
    const url = `http://127.0.0.1:8765/tools/qa/facing-test.html?side=${c.side}&m=${c.m}`;
    await send('Page.navigate', { url });
    let ok = false;
    for (let i = 0; i < 20; i++) {
      await boot.sleep(700);
      try {
        const st = await ev(`JSON.stringify({r:!!window.__ready, e:window.__err||null})`);
        const j = JSON.parse(st);
        if (j.e) { console.log(`${c.tag}: ERROR ${j.e}`); break; }
        if (j.r) { ok = true; break; }
      } catch (e) {}
    }
    if (!ok) { console.log(`${c.tag}: TIMEOUT`); continue; }
    await boot.sleep(300);
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    const out = `G:/tmp/facing-${c.tag}.png`;
    fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
    console.log(`${c.tag}: ${out}`);
  }
  ws.close();
  boot.cleanup();
})().catch(e => { console.error('FAIL', e); boot.cleanup(); process.exitCode = 1; });
