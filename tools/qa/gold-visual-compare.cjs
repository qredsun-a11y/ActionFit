/**
 * gold-visual-compare.cjs —— 奖励点风格实拍对照（L3 headless，零真人）
 * ---------------------------------------------------------------------------
 * 消费 eval-gold-target.cjs 产出的第一关实拍图（gold-shotA-<style>.png），
 * 拼两张对照大图：
 *   ① 全舞台对照 —— 4 种风格在同一关卡同一站距下的整体观感
 *   ② 脚点放大 —— 双脚奖励点区域裁剪放大，看左右两环是否被外描边/外发光桥接
 *
 * 输出：tools/qa/screen-captures/gold-visual-compare.png
 */
'use strict';
const fs = require('fs');
const path = require('path');
const boot = require('./cdp-boot.cjs');

const DIR = path.join(__dirname, 'screen-captures');
const OUT = path.join(DIR, 'gold-visual-compare.png');
const STYLES = ['cyan', 'dual', 'goldSpec', 'goldTuned'];
const LABELS = {
  cyan: '现行单层亮青',
  dual: '双描边（近黑外圈+亮青）',
  goldSpec: '需求原样（琥珀0.75锚边）',
  goldTuned: '调优版（近黑锚边+金芯+弱渐变）'
};
const SUB = {
  cyan: '空中类 p90 1.25 · 99.8% 墨迹<3:1',
  dual: '空中类 p90 12.02 · 对比度最优',
  goldSpec: '空中类 p90 2.05 · 锚边偏浅',
  goldTuned: '空中类 p90 6.2 · 保留暖金质感'
};

(async () => {
  const base = await boot.ensure({ base: boot.DEFAULT_BASE, pageUrl: boot.DEFAULT_PAGE });
  const conn = await boot.connect(base, { urlMatch: /8765|8443/ });

  const urls = STYLES.map(s => {
    const f = path.join(DIR, `gold-shotA-${s}.png`);
    if (!fs.existsSync(f)) throw new Error('缺少实拍图: ' + f);
    return 'data:image/png;base64,' + fs.readFileSync(f).toString('base64');
  });

  const outUrl = await conn.ev(`(async function(){
    var URLS = ${JSON.stringify(urls)};
    var LAB = ${JSON.stringify(STYLES.map(s=>LABELS[s]))};
    var SUB = ${JSON.stringify(STYLES.map(s=>SUB[s]))};
    var IMGS = [];
    for (var i=0;i<URLS.length;i++) IMGS.push(await createImageBitmap(await (await fetch(URLS[i])).blob()));

    var PAD=14, HDR=58, LBL=46, COLS=IMGS.length;
    var FTW=250, FTH=Math.round(250*1008/540);          // 全舞台缩略
    var ZTW=250, ZTH=Math.round(250*250/190);            // 脚点放大
    var CX=175, CY=585, CW=190, CH=250;

    var sheet = document.createElement('canvas');
    sheet.width = PAD + COLS*(FTW+PAD);
    sheet.height = HDR + PAD + (FTH+LBL) + 40 + (ZTH+LBL) + PAD;
    var sc = sheet.getContext('2d');
    sc.fillStyle='#0b1020'; sc.fillRect(0,0,sheet.width,sheet.height);

    sc.fillStyle='#e2e8f0'; sc.font='bold 17px system-ui'; sc.textAlign='left';
    sc.fillText('奖励点风格实拍对照（海南椰林·仲夏 · 真机 fixture 站距）', PAD, 25);
    sc.fillStyle='#94a3b8'; sc.font='12px system-ui';
    sc.fillText('上排=全舞台 540×1008　下排=双脚奖励点区域放大（环缘净距仅 5.3px）', PAD, 43);

    for (var i=0;i<COLS;i++){
      var cx = PAD + i*(FTW+PAD);
      sc.drawImage(IMGS[i], 0,0,540,1008, cx, HDR+PAD, FTW, FTH);
      sc.strokeStyle='rgba(255,255,255,0.22)'; sc.strokeRect(cx,HDR+PAD,FTW,FTH);
      sc.fillStyle='#e2e8f0'; sc.font='bold 13px system-ui';
      sc.fillText(LAB[i], cx, HDR+PAD+FTH+18);
      sc.fillStyle='#94a3b8'; sc.font='11px system-ui';
      sc.fillText(SUB[i], cx, HDR+PAD+FTH+34);

      var zy = HDR+PAD+(FTH+LBL)+40;
      sc.drawImage(IMGS[i], CX,CY,CW,CH, cx, zy, ZTW, ZTH);
      sc.strokeStyle='rgba(255,255,255,0.22)'; sc.strokeRect(cx,zy,ZTW,ZTH);
      sc.fillStyle='#e2e8f0'; sc.font='bold 13px system-ui';
      sc.fillText(LAB[i], cx, zy+ZTH+18);
      sc.fillStyle='#94a3b8'; sc.font='11px system-ui';
      sc.fillText(SUB[i], cx, zy+ZTH+34);
    }
    return sheet.toDataURL('image/png');
  })()`);

  fs.writeFileSync(OUT, Buffer.from(outUrl.split(',')[1], 'base64'));
  console.log('[compare]', OUT);
  boot.cleanup();
  process.exit(0);
})().catch(e => { console.error('FATAL', e); boot.cleanup(); process.exit(2); });
