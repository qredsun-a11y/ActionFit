/**
 * 离线重放：从已落盘的 verify-level-scoring.json 重新计算验收判定
 * 用法：node tools/qa/replay-level-scoring.cjs [结果文件路径]
 *
 * 用途：判定逻辑调整后**不需要再跑真人**——直接用历史真机数据重放，
 *      确认新判据在真实数据上成立（json 里有 syncLog / feedLog / scoreLog 全量记录）。
 */
const fs = require('fs');
const path = require('path');

const file = process.argv[2] || path.join(__dirname, 'verify-level-scoring.json');
const j = JSON.parse(fs.readFileSync(file, 'utf8'));
const dump = j.dump;

const out = [];
const add = (name, ok, detail) => { out.push({ name, ok: !!ok, detail: String(detail) }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  → ${detail}`); };

const okHits = dump.feedLog.filter(f => f.dScore > 0);
const badHits = dump.feedLog.filter(f => f.segAction && f.a !== f.segAction);
const actionScore = okHits.reduce((s, f) => s + f.dScore, 0);
const gemEvents = dump.scoreLog.filter(e => e.d === 5);
const unexplained = dump.finalScore - (actionScore + gemEvents.length * 5);

add('C2 分数完全对账', unexplained === 0, `动作分 ${actionScore} + 宝石分 ${gemEvents.length * 5} vs 实际 ${dump.finalScore}，差额 ${unexplained}`);
add('C3 错动作不加分', badHits.every(f => f.dScore === 0), `错动作 ${badHits.length} 次，增量合计 ${badHits.reduce((s, f) => s + f.dScore, 0)}`);

const perSeg = {};
okHits.forEach(f => { perSeg[f.seg] = (perSeg[f.seg] || 0) + 1; });
const overSeg = Object.keys(perSeg).filter(k => perSeg[k] > 1);
add('C4 同段最多计 1 次分', overSeg.length === 0, `各段加分次数 ${JSON.stringify(perSeg)}`);

const hitCombos = okHits.map(f => f.comboAfter);
const comboBreaks = [];
for (let i = 1; i < hitCombos.length; i++) {
  const c = hitCombos[i], prev = hitCombos[i - 1];
  if (c !== prev + 1 && c !== 1) comboBreaks.push(`第${i + 1}次 combo=${c}(上次 ${prev})`);
}
const resets = hitCombos.filter((c, i) => i > 0 && c === 1).length;
const obstacleCount = (dump.obstacleLog || []).length;
add('C6 combo 累加规则正确', comboBreaks.length === 0, `combo 序列 [${hitCombos.join(',')}]，归零 ${resets} 次，撞障碍 ${obstacleCount} 次`);

// C9 / C9b —— 用 syncLog 精确判定
const syncLog = dump.syncLog || [];
const segEvents = syncLog.filter(e => e.what === 'seg');
const tgtEvents = syncLog.filter(e => e.what === 'target');
const totalSegCount = dump.levelSeq ? dump.levelSeq.length : 0;
const validSegEvents = segEvents.filter(e => e.seg < totalSegCount);
const syncLags = validSegEvents.map(se => {
  const nxt = tgtEvents.find(te => te.t >= se.t);
  return { seg: se.seg, lag: nxt ? (nxt.t - se.t) : 0 };
});
const maxLag = syncLags.length ? Math.max(...syncLags.map(x => x.lag)) : 0;
add('C9 换段后目标动作同步延迟 ≤600ms', syncLags.filter(x => x.lag > 600).length === 0,
  `换段 ${validSegEvents.length} 次，最大延迟 ${maxLag}ms；${syncLags.map(x => x.seg + ':' + x.lag + 'ms').join(' ')}`);
const lastValidSeg = validSegEvents.length ? validSegEvents[validSegEvents.length - 1].seg : -1;
const lastTarget = tgtEvents.length ? tgtEvents[tgtEvents.length - 1].target : null;
const expectTarget = dump.levelSeq && dump.levelSeq[lastValidSeg] ? dump.levelSeq[lastValidSeg].action : null;
add('C9b 同步后的目标动作 == 该段动作', lastTarget === expectTarget,
  `最后有效段 seg${lastValidSeg} 目标=${lastTarget}，期望=${expectTarget}` +
  (segEvents.length > validSegEvents.length ? `（另有 ${segEvents.length - validSegEvents.length} 次越界段号 = 关卡结束信号）` : ''));

const hitSegSet = new Set(okHits.map(f => f.seg));
const rate = totalSegCount ? Math.min(1, hitSegSet.size / totalSegCount) : 0;
const expStars = rate >= 0.9 ? 3 : rate >= 0.7 ? 2 : rate >= 0.5 ? 1 : 0;
const domStarCount = (dump.domStars || '').split('★').length - 1;
add('C11 星级与命中率一致', domStarCount === expStars, `DOM=${dump.domStars} vs 期望 ${expStars}星（命中段 ${hitSegSet.size}/${totalSegCount}）`);
const statRate = (dump.domStats || '').match(/完成率\s*(\d+)%/);
add('C11b 结算页完成率 ≤100%', !statRate || Number(statRate[1]) <= 100, `结算页「${(dump.domStats || '').replace(/\s+/g, ' ').trim()}」`);
add('C12 最高分只升不降', dump.best && Number(dump.best.score) >= Number(dump.finalScore),
  `levelBest=${JSON.stringify(dump.best)} vs 本次 ${dump.finalScore}`);
add('C14 结算页已展示', dump.resultVisible === true, `state=${dump.state} currentScreen=${dump.currentScreen}`);
add('C15 结算后 game.state 保持 result', dump.state === 'result', `state=${dump.state}`);

const fail = out.filter(r => !r.ok);
console.log(`\nREPLAY ${path.basename(file)}  pass=${out.length - fail.length} fail=${fail.length}`);
process.exit(fail.length ? 1 : 0);
