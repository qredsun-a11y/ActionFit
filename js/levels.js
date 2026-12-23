/**
 * levels.js —— 关卡数据（纯数据驱动）
 * -----------------------------------------------------------
 * 难度 = 动作切换频率 × 运动强度系数，与动作种类数量无关。
 *   Easy   段 10~15s  切换 ≤ 5次  低强度          总时长 60-80s
 *   Normal 段 6~10s   切换 5~8次  中强度           总时长 70-90s
 *   Hard   段 3~5s    切换 ≥ 10次  高强度 run+jump  总时长 90-120s
 *
 * 地理位置从南到北，季节从夏→秋→春→冬轮转。
 */
(function (global) {
  'use strict';
  const MF = global.MF = global.MF || {};

  const ACTION = MF.Actions.ACTION;   // 单一数据源（见 js/actions.js）

  const ALL_LEVELS = [
    // ========== 首批 Demo（前 6 关） ==========
    {
      id: 'hainan', name: '海南椰林', fullName: '海南椰林·仲夏', emoji: '🌴',
      difficulty: 'easy', season: 'summer', seasonLabel: '仲夏',
      bgColor: '#0d9488', geoCoord: [110.3, 20.0], unlockPrev: null,
      // ★ 2026-12-23 关卡位图背景（方案 B）：地区地标插画，img 为素材路径，
      //   horizon=图内地平线位置（0.62），运行时锚定到舞台 64% 高度 → 跨机型一致；
      //   sky/ground 为图外补齐色（设备比例极端时铺缝用）。母版见 tools/qa/backdrop-art.js。
      scene: { img: 'assets/backgrounds/hainan.webp', sky: '#d8f0ea', ground: '#efdcae', horizon: 0.62 },
      geoBlurb: '海南是中国唯一的热带海岛省份，椰林沙滩、碧海蓝天。全年暖热，属热带季风气候，是避寒度假胜地。',
      sequence: [
        { action: ACTION.ARMSTRETCH, duration: 16 },
        { action: ACTION.WALK,       duration: 17 },
        { action: ACTION.LEFTRASE,   duration: 16 },
        { action: ACTION.WALK,       duration: 16 },
      ],
    },
    {
      id: 'donghai', name: '东海沿岸', fullName: '东海沿岸·春晓', emoji: '🌊',
      difficulty: 'easy', season: 'spring', seasonLabel: '春晓',
      bgColor: '#0ea5e9', geoCoord: [121.4, 31.2], unlockPrev: 'hainan',
      scene: { img: 'assets/backgrounds/donghai.webp', sky: '#fde3e9', ground: '#d9e0e8', horizon: 0.62 },
      geoBlurb: '东海沿岸有漫长的海岸线，渔船灯塔遍布。春季回暖、海风拂面，是观日出、赶海的绝佳时节。属亚热带海洋性气候。',
      sequence: [
        { action: ACTION.WALK,       duration: 14 },
        { action: ACTION.LEFTRASE,   duration: 15 },
        { action: ACTION.RIGHTRASE,  duration: 15 },
        { action: ACTION.WALK,       duration: 14 },
        { action: ACTION.ARMSTRETCH, duration: 13 },
      ],
    },
    {
      id: 'jiangnan', name: '江南水乡', fullName: '江南水乡·烟雨', emoji: '🏯',
      difficulty: 'normal', season: 'spring', seasonLabel: '烟雨',
      bgColor: '#14b8a6', geoCoord: [120.6, 31.3], unlockPrev: 'donghai',
      scene: { img: 'assets/backgrounds/jiangnan.webp', sky: '#eaeeec', ground: '#bcc8c0', horizon: 0.62 },
      geoBlurb: '江南古镇河道纵横，小桥流水人家。春季梅雨季烟雨朦胧，气候温润，是最具诗意的季节。属亚热带季风气候，四季分明。',
      sequence: [
        { action: ACTION.RUN,        duration: 8 },
        { action: ACTION.ARMSTRETCH, duration: 8 },
        { action: ACTION.RUN,        duration: 8 },
        { action: ACTION.LEFTRASE,   duration: 7 },
        { action: ACTION.RIGHTRASE,  duration: 7 },
        { action: ACTION.WALK,       duration: 8 },
        { action: ACTION.ARMSTRETCH, duration: 8 },
        { action: ACTION.RUN,        duration: 10 },
        { action: ACTION.WALK,       duration: 8 },
      ],
    },
    {
      id: 'guilin', name: '桂林山水', fullName: '桂林山水·清秋', emoji: '🏞️',
      difficulty: 'normal', season: 'autumn', seasonLabel: '清秋',
      bgColor: '#10b981', geoCoord: [110.3, 25.3], unlockPrev: 'jiangnan',
      scene: { img: 'assets/backgrounds/guilin.webp', sky: '#e6f1e9', ground: '#a9c5b3', horizon: 0.62 },
      geoBlurb: '桂林是中国喀斯特地貌的代表，漓江两岸峰林如画。秋季桂花飘香、水清如镜，属亚热带季风气候，温润多雾。',
      sequence: [
        { action: ACTION.WALK,       duration: 8 },
        { action: ACTION.ARMSTRETCH, duration: 8 },
        { action: ACTION.WALK,       duration: 8 },
        { action: ACTION.RIGHTRASE,  duration: 8 },
        { action: ACTION.LEFTRASE,   duration: 8 },
        { action: ACTION.RUN,        duration: 8 },
        { action: ACTION.BOTHRAISE,  duration: 8 },
        { action: ACTION.WALK,       duration: 8 },
        { action: ACTION.ARMSTRETCH, duration: 8 },
      ],
    },
    {
      id: 'huabei', name: '华北平原', fullName: '华北平原·秋收', emoji: '🌾',
      difficulty: 'hard', season: 'autumn', seasonLabel: '秋收',
      bgColor: '#ca8a04', geoCoord: [116.4, 39.9], unlockPrev: 'guilin',
      scene: { img: 'assets/backgrounds/huabei.webp', sky: '#fdf1d8', ground: '#e0c47e', horizon: 0.62 },
      geoBlurb: '华北平原是中国最大的平原，广阔农田四季分明。秋季秋高气爽、麦浪金黄，属温带季风气候，四季温差大。',
      sequence: [
        { action: ACTION.RUN, duration: 5 }, { action: ACTION.JUMP, duration: 5 },
        { action: ACTION.RUN, duration: 5 }, { action: ACTION.JUMP, duration: 5 },
        { action: ACTION.RUN, duration: 5 }, { action: ACTION.JUMP, duration: 5 },
        { action: ACTION.SQUAT, duration: 5 }, { action: ACTION.RUN, duration: 5 },
        { action: ACTION.JUMP, duration: 5 }, { action: ACTION.RUN, duration: 5 },
        { action: ACTION.JUMP, duration: 5 }, { action: ACTION.SQUAT, duration: 5 },
        { action: ACTION.BOTHRAISE, duration: 5 }, { action: ACTION.RUN, duration: 5 },
        { action: ACTION.JUMP, duration: 5 }, { action: ACTION.RUN, duration: 5 },
        { action: ACTION.WALK, duration: 5 }, { action: ACTION.ARMSTRETCH, duration: 5 },
      ],
    },
    {
      id: 'xibei', name: '西北沙漠', fullName: '西北沙漠·炎夏', emoji: '🏜️',
      difficulty: 'hard', season: 'summer', seasonLabel: '炎夏',
      bgColor: '#ea580c', geoCoord: [106.7, 36.0], unlockPrev: 'huabei',
      scene: { img: 'assets/backgrounds/xibei.webp', sky: '#fcead4', ground: '#e6c08c', horizon: 0.62 },
      geoBlurb: '西北地区戈壁沙丘连绵、绿洲点缀。夏季酷热干燥，属温带大陆性气候，是中国最干旱的区域。胡杨、骆驼刺在此顽强生长。',
      sequence: [
        { action: ACTION.SQUAT, duration: 5 }, { action: ACTION.RUN, duration: 5 },
        { action: ACTION.SQUAT, duration: 5 }, { action: ACTION.RIGHTRASE, duration: 5 },
        { action: ACTION.RUN, duration: 5 }, { action: ACTION.SQUAT, duration: 5 },
        { action: ACTION.LEFTRASE, duration: 5 }, { action: ACTION.RUN, duration: 5 },
        { action: ACTION.SQUAT, duration: 5 }, { action: ACTION.BOTHRAISE, duration: 5 },
        { action: ACTION.RUN, duration: 5 }, { action: ACTION.SQUAT, duration: 5 },
        { action: ACTION.JUMP, duration: 5 }, { action: ACTION.RUN, duration: 5 },
        { action: ACTION.SQUAT, duration: 5 }, { action: ACTION.JUMP, duration: 5 },
        { action: ACTION.RUN, duration: 5 }, { action: ACTION.ARMSTRETCH, duration: 5 },
      ],
    },

    // ========== 后续扩展 7~10 关 ==========
    {
      id: 'neimenggu', name: '内蒙古草原', fullName: '内蒙古草原·盛夏', emoji: '🐎',
      difficulty: 'hard', season: 'summer', seasonLabel: '盛夏',
      bgColor: '#65a30d', geoCoord: [111.7, 40.8], unlockPrev: 'xibei',
      geoBlurb: '内蒙古大草原一望无际、策马扬鞭。夏季星空璀璨、草绿如毯，属温带大陆性气候，干燥多风。',
      sequence: [
        { action: ACTION.RUN, duration: 5 }, { action: ACTION.JUMP, duration: 5 },
        { action: ACTION.RUN, duration: 5 }, { action: ACTION.LEFTRASE, duration: 5 },
        { action: ACTION.RUN, duration: 5 }, { action: ACTION.JUMP, duration: 5 },
        { action: ACTION.RUN, duration: 5 }, { action: ACTION.RIGHTRASE, duration: 5 },
        { action: ACTION.RUN, duration: 5 }, { action: ACTION.JUMP, duration: 5 },
        { action: ACTION.RUN, duration: 5 }, { action: ACTION.BOTHRAISE, duration: 5 },
        { action: ACTION.RUN, duration: 5 }, { action: ACTION.SQUAT, duration: 5 },
        { action: ACTION.WALK, duration: 5 }, { action: ACTION.RUN, duration: 5 },
        { action: ACTION.JUMP, duration: 5 }, { action: ACTION.ARMSTRETCH, duration: 5 },
      ],
    },
    {
      id: 'qingzang', name: '青藏高原', fullName: '青藏高原·寒霜', emoji: '🏔️',
      difficulty: 'hard', season: 'winter', seasonLabel: '寒霜',
      bgColor: '#0891b2', geoCoord: [91.1, 29.9], unlockPrev: 'neimenggu',
      geoBlurb: '青藏高原是世界屋脊，雪峰连绵、湖泊众多。高海拔带来低氧、严寒，属高原山地气候。转山祈福是这里特有的文化活动。',
      sequence: [
        { action: ACTION.BOTHRAISE, duration: 5 }, { action: ACTION.SQUAT, duration: 5 },
        { action: ACTION.WALK, duration: 5 }, { action: ACTION.JUMP, duration: 5 },
        { action: ACTION.BOTHRAISE, duration: 5 }, { action: ACTION.SQUAT, duration: 5 },
        { action: ACTION.WALK, duration: 5 }, { action: ACTION.RUN, duration: 5 },
        { action: ACTION.SQUAT, duration: 5 }, { action: ACTION.BOTHRAISE, duration: 5 },
        { action: ACTION.RUN, duration: 5 }, { action: ACTION.JUMP, duration: 5 },
        { action: ACTION.WALK, duration: 5 }, { action: ACTION.LEFTRASE, duration: 5 },
        { action: ACTION.RUN, duration: 5 }, { action: ACTION.SQUAT, duration: 5 },
        { action: ACTION.JUMP, duration: 5 }, { action: ACTION.ARMSTRETCH, duration: 5 },
      ],
    },
    {
      id: 'changbai', name: '长白山雪原', fullName: '长白山雪原·隆冬', emoji: '❄️',
      difficulty: 'hard', season: 'winter', seasonLabel: '隆冬',
      bgColor: '#6366f1', geoCoord: [128.0, 42.0], unlockPrev: 'qingzang',
      geoBlurb: '长白山林海雪原、天池壮丽，是中国东北地区最高峰。属温带季风气候，冬季严寒积雪深厚，夏季清凉宜人。',
      sequence: [
        { action: ACTION.RUN, duration: 5 }, { action: ACTION.SQUAT, duration: 5 },
        { action: ACTION.BOTHRAISE, duration: 5 }, { action: ACTION.RUN, duration: 5 },
        { action: ACTION.SQUAT, duration: 5 }, { action: ACTION.JUMP, duration: 5 },
        { action: ACTION.RUN, duration: 5 }, { action: ACTION.BOTHRAISE, duration: 5 },
        { action: ACTION.SQUAT, duration: 5 }, { action: ACTION.RUN, duration: 5 },
        { action: ACTION.JUMP, duration: 5 }, { action: ACTION.RUN, duration: 5 },
        { action: ACTION.SQUAT, duration: 5 }, { action: ACTION.JUMP, duration: 5 },
        { action: ACTION.WALK, duration: 5 }, { action: ACTION.RUN, duration: 5 },
        { action: ACTION.LEFTRASE, duration: 5 }, { action: ACTION.ARMSTRETCH, duration: 5 },
      ],
    },
    {
      id: 'sichuan', name: '四川盆地', fullName: '四川盆地·阴雨', emoji: '🌋',
      difficulty: 'normal', season: 'autumn', seasonLabel: '阴雨',
      bgColor: '#7c3aed', geoCoord: [104.1, 30.7], unlockPrev: 'changbai',
      geoBlurb: '四川盆地被群山环抱，天府之国物产丰饶。茶馆文化、火锅闻名天下，属亚热带季风气候，多阴雨少日照。',
      sequence: [
        { action: ACTION.SQUAT,      duration: 8 },
        { action: ACTION.ARMSTRETCH, duration: 8 },
        { action: ACTION.RUN,        duration: 8 },
        { action: ACTION.SQUAT,      duration: 8 },
        { action: ACTION.BOTHRAISE,  duration: 8 },
        { action: ACTION.ARMSTRETCH, duration: 8 },
        { action: ACTION.RUN,        duration: 8 },
        { action: ACTION.WALK,       duration: 8 },
        { action: ACTION.LEFTRASE,   duration: 8 },
        { action: ACTION.RIGHTRASE,  duration: 8 },
      ],
    },
  ];

  // ---- 计算 + 验证 ----
  for (const lv of ALL_LEVELS) {
    lv.totalDuration = lv.sequence.reduce((s, seg) => s + seg.duration, 0);
    lv.switchCount = lv.sequence.length - 1;
  }

  function _validate() {
    let ok = true;
    for (const lv of ALL_LEVELS) {
      const lens = lv.sequence.map(s => s.duration);
      const maxL = Math.max(...lens), minL = Math.min(...lens);
      const sc = lv.switchCount, d = lv.totalDuration;
      let pass = true;
      if (lv.difficulty === 'easy'   && (maxL > 17 || minL < 10 || sc > 5  || d < 60 || d > 85)) pass = false;
      if (lv.difficulty === 'normal' && (maxL > 10 || minL < 6  || sc < 5  || sc > 9 || d < 70 || d > 90)) pass = false;
      if (lv.difficulty === 'hard'   && (maxL > 5  || minL < 3  || sc < 10 || d < 90 || d > 120)) pass = false;
      const mark = pass ? '✅' : '⚠️';
      if (!pass) ok = false;
      console.log(`${mark} ${lv.fullName}: ${d}s, 切 ${sc}次, 段 ${minL}-${maxL}s, 难度 ${lv.difficulty}`);
    }
    if (ok) console.log('[Levels] 全部关卡符合难度规格');
  }
  // eslint-disable-next-line no-console
  if (typeof console !== 'undefined') _validate();

  const DEMO_LEVELS = ALL_LEVELS.slice(0, 6);

  MF.Levels = {
    ACTION, ALL_LEVELS, list: DEMO_LEVELS, all: ALL_LEVELS,
    get(id) { return ALL_LEVELS.find(l => l.id === id); },
    isUnlocked(levelId) {
      const lv = this.get(levelId);
      if (!lv) return false;
      if (!lv.unlockPrev) return true;
      const prev = this.get(lv.unlockPrev);
      if (!prev) return true;
      const best = MF.Storage && MF.Storage.levelBest(prev.id);
      return !!best;
    },
    allLevelsCleared() {
      return ALL_LEVELS.every(l => MF.Storage && MF.Storage.levelBest(l.id));
    },
    nextId(levelId) {
      const idx = ALL_LEVELS.findIndex(l => l.id === levelId);
      return idx >= 0 && idx < ALL_LEVELS.length - 1 ? ALL_LEVELS[idx + 1].id : null;
    },
  };

})(typeof window !== 'undefined' ? window : globalThis);
