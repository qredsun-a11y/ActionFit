/**
 * actions.js —— 八个大动作的单一数据源（方便复用）
 * ============================================================
 * 全项目对动作的命名、图标、标签、难度分组统一来自此处，
 * 改一处即全局生效，避免 levels/pose/voice/main/scenes 各写一份导致不一致。
 *
 * 依赖前置：无（纯数据模块，必须在 levels / voice / pose / main 之前加载）
 *
 * 用法：
 *   MF.Actions.ACTION.WALK            → 'walk'  （常量，id 即值）
 *   MF.Actions.LIST                   → ['walk', ...]  八个 id
 *   MF.Actions.MAP['walk']            → { id, short, label, full, say, icon, kind }
 *   MF.Actions.short/label/full/say/icon/kind(id)  → 便捷访问器
 *   MF.Actions.DIFFICULTY.low/mid/high → 各难度可用动作池
 */
(function (global) {
  'use strict';
  const MF = global.MF = global.MF || {};

  // 动作常量（值即 id，全局唯一字符串；检测/关卡/UI 一律用此值）
  const ACTION = {
    NONE: 'none',
    WALK: 'walk', RUN: 'run', JUMP: 'jump', SQUAT: 'squat',
    ARMSTRETCH: 'armstretch',
    LEFTRASE: 'leftraise', RIGHTRASE: 'rightraise', BOTHRAISE: 'bothraise',
  };

  // 八个动作元信息（单一权威定义）
  //   short : HUD 气泡 / 任务 chip 用的 1~2 字短名
  //   label : 带 emoji 的中文名（动作指示器等通用显示）
  //   full  : 纯中文描述（任务卡步骤名、换段大字弹出）
  //   say   : 语音播报短语
  //   icon  : 单 emoji 图标
  //   kind  : 动作分类 step(踏步) / vertical(纵跳) / pose(姿态) / arm(上肢)
  const ACTIONS = [
    { id: 'walk',       short: '走',   label: '🚶 原地走',      full: '原地走',       say: '原地走',     icon: '🚶', kind: 'step' },
    { id: 'run',        short: '跑',   label: '🏃 原地跑',      full: '原地跑',       say: '原地跑',     icon: '🏃', kind: 'step' },
    { id: 'jump',       short: '跳',   label: '🦘 跳跃',        full: '跳跃',         say: '跳跃',       icon: '🦘', kind: 'vertical' },
    { id: 'squat',      short: '蹲',   label: '🪑 蹲下',        full: '蹲下',         say: '下蹲',       icon: '🪑', kind: 'pose' },
    { id: 'armstretch', short: '伸展', label: '✋ 手臂水平伸展', full: '手臂水平伸展', say: '手臂伸展',   icon: '✋', kind: 'arm' },
    { id: 'leftraise',  short: '左举', label: '☝️ 左臂上举',    full: '左臂上举',     say: '左臂上举',   icon: '☝️', kind: 'arm' },
    { id: 'rightraise', short: '右举', label: '☝️ 右臂上举',    full: '右臂上举',     say: '右臂上举',   icon: '☝️', kind: 'arm' },
    { id: 'bothraise',  short: '双举', label: '🙌 双臂上举',    full: '双臂上举',     say: '双臂上举',   icon: '🙌', kind: 'arm' },
  ];

  // 派生索引
  const MAP = {};
  const LIST = [];
  for (const a of ACTIONS) { MAP[a.id] = a; LIST.push(a.id); }

  // 难度分组（每日挑战 / 关卡设计复用）
  //   low  : 低强度，上肢 + 慢走
  //   mid  : 中强度，混入跑
  //   high : 高强度，跑+跳+蹲+双举高频切换
  const DIFFICULTY = {
    low:  ['walk', 'armstretch', 'leftraise', 'rightraise'],
    mid:  ['run', 'walk', 'armstretch', 'leftraise', 'rightraise'],
    high: ['run', 'jump', 'squat', 'bothraise', 'run', 'jump'],
  };

  // 便捷访问器：找不到时回退到 id 本身，避免 UI 出现 undefined
  function field(id, key) { const a = MAP[id]; return a ? a[key] : id; }

  MF.Actions = {
    ACTION,          // 常量对象（值 = id）
    LIST,            // 八个动作 id 列表（有序）
    MAP,             // id → 元信息
    DIFFICULTY,      // 难度分组
    // 便捷访问器
    short: (id) => field(id, 'short'),
    label: (id) => field(id, 'label'),
    full:  (id) => field(id, 'full'),
    say:   (id) => field(id, 'say'),
    icon:  (id) => field(id, 'icon'),
    kind:  (id) => field(id, 'kind'),
  };

})(typeof window !== 'undefined' ? window : globalThis);
