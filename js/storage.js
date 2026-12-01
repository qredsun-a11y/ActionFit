/**
 * storage.js —— 本地持久化（走 PlatformAdapter）
 * 前缀：mf.
 * 数据结构：
 *   mf.daily.YYYY-MM-DD     -> JSON: [{ levelId, score, stars, ts }]
 *   mf.levelBest.{levelId}  -> JSON: { score, stars }
 *   mf.seen.{levelId}       -> "1" 仅标记已访问
 */
(function (global) {
  'use strict';

  const MF = global.MF = global.MF || {};
  const PREFIX = 'mf.';

  function key(name) { return PREFIX + name; }
  function dateKey(d) {
    const dt = d || new Date();
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function readJSON(k) {
    const raw = MF.Platform.storage.get(k);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }
  function writeJSON(k, obj) {
    MF.Platform.storage.set(k, JSON.stringify(obj));
  }

  MF.Storage = {
    PREFIX,
    dateKey,

    // ---- 每日打卡 ----
    todayKey() { return key('daily.' + dateKey()); },
    getDaily(date) {
      const k = key('daily.' + (typeof date === 'string' ? date : dateKey(date)));
      return readJSON(k) || [];
    },
    addDailyLevel(date, levelId, score, stars) {
      const k = key('daily.' + (typeof date === 'string' ? date : dateKey(date)));
      const list = readJSON(k) || [];
      list.push({ levelId, score, stars, ts: Date.now() });
      writeJSON(k, list);
    },
    getAllDaily() {
      const result = {};
      const keys = MF.Platform.storage.keys(PREFIX + 'daily.');
      for (const k of keys) {
        const dateStr = k.substring((PREFIX + 'daily.').length);
        result[dateStr] = readJSON(k) || [];
      }
      return result;
    },
    /** 今日已完成关卡数 */
    todayCount() {
      return this.getDaily().length;
    },

    // ---- 连续打卡天数 ----
    streak() {
      const today = new Date();
      let count = 0;
      for (let i = 0; i < 365; i++) {
        const d = new Date(today);
        d.setDate(today.getDate() - i);
        const list = this.getDaily(d);
        if (list && list.length > 0) count++;
        else break;
      }
      return count;
    },

    // ---- 关卡最高分 ----
    levelBest(levelId) {
      const k = key('levelBest.' + levelId);
      return readJSON(k);
    },
    setLevelBest(levelId, score, stars) {
      const prev = this.levelBest(levelId);
      if (!prev || score > prev.score) {
        writeJSON(key('levelBest.' + levelId), { score, stars });
      }
    },
    totalCleared(levelsList) {
      // levelsList = MF.Levels.list
      let count = 0;
      for (const lv of levelsList) {
        if (this.levelBest(lv.id)) count++;
      }
      return count;
    },
  };

})(typeof window !== 'undefined' ? window : globalThis);
