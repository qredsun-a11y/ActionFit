/**
 * 真实中国地图 —— 动态缩放 + 自适应居中
 * =====================================================
 * 核心改进：
 *   1. 从 GeoJSON 动态计算真实 bounds（不再硬编码）
 *   2. aspect-ratio 适配（地图总是完整显示 + 居中 + padding）
 *   3. 关卡 marker 用同一个动态 bounds 定位（不会跑偏）
 *   4. 优先 fetch 本地 data/china.json（582KB，零 CORS）
 */
(function (global) {
  'use strict';

  const MF = global.MF = global.MF || {};

  const LEVEL_GEO = {
    hainan:    [110.3, 20.0],
    donghai:   [121.4, 31.2],
    jiangnan:  [120.6, 31.3],
    guilin:    [110.3, 25.3],
    huabei:    [116.4, 39.9],
    xibei:     [106.7, 36.0],
    neimenggu: [111.7, 40.8],
    qingzang:  [91.1, 29.9],
    changbai:  [128.0, 42.0],
    sichuan:   [104.1, 30.7],
  };

  // ============================================================
  // 从 GeoJSON 动态计算真实 bounds
  // ============================================================
  function computeBounds(geojson) {
    let minLon = Infinity, maxLon = -Infinity;
    let minLat = Infinity, maxLat = -Infinity;

    const visit = (obj) => {
      if (!obj || !obj.type) return;
      if (obj.type === 'FeatureCollection') obj.features.forEach(f => visit(f));
      else if (obj.type === 'Feature') visit(obj.geometry);
      else if (obj.type === 'MultiPolygon') {
        obj.coordinates.forEach(poly => {
          const ring = poly[0];
          ring.forEach(pt => {
            if (pt[0] < minLon) minLon = pt[0];
            if (pt[0] > maxLon) maxLon = pt[0];
            if (pt[1] < minLat) minLat = pt[1];
            if (pt[1] > maxLat) maxLat = pt[1];
          });
        });
      } else if (obj.type === 'Polygon') {
        const ring = obj.coordinates[0];
        ring.forEach(pt => {
          if (pt[0] < minLon) minLon = pt[0];
          if (pt[0] > maxLon) maxLon = pt[0];
          if (pt[1] < minLat) minLat = pt[1];
          if (pt[1] > maxLat) maxLat = pt[1];
        });
      } else if (obj.type === 'GeometryCollection') obj.geometries.forEach(g => visit(g));
    };
    visit(geojson);
    if (!isFinite(minLon)) return null;
    return { minLon, maxLon, minLat, maxLat };
  }

  // 关卡点和 GeoJSON 一起算 bounds，确保关卡点不会超出
  function computeBoundsWithMarkers(geojson, markerGeos) {
    const b = computeBounds(geojson) || { minLon: 72, maxLon: 138, minLat: 16, maxLat: 52 };
    if (markerGeos) {
      markerGeos.forEach(g => {
        if (g[0] < b.minLon) b.minLon = g[0];
        if (g[0] > b.maxLon) b.maxLon = g[0];
        if (g[1] < b.minLat) b.minLat = g[1];
        if (g[1] > b.maxLat) b.maxLat = g[1];
      });
    }
    // 加 5% padding，防止贴边
    const padLon = (b.maxLon - b.minLon) * 0.05;
    const padLat = (b.maxLat - b.minLat) * 0.05;
    return {
      minLon: b.minLon - padLon,
      maxLon: b.maxLon + padLon,
      minLat: b.minLat - padLat,
      maxLat: b.maxLat + padLat,
    };
  }

  // ============================================================
  // 坐标映射（带 aspect-ratio 适配的居中缩放）
  // ============================================================
  function makeProjector(bounds, canvasW, canvasH) {
    const lonSpan = bounds.maxLon - bounds.minLon;
    const latSpan = bounds.maxLat - bounds.minLat;
    const mapAR = lonSpan / latSpan;         // 地图宽高比
    const canvasAR = canvasW / canvasH;      // canvas 宽高比

    // 计算 fit（保持宽高比） — 地图完整显示 + 居中
    let scale, offsetX, offsetY;
    if (mapAR > canvasAR) {
      // 地图更宽 → 按宽度缩放，上下留空
      scale = canvasW / lonSpan;
      offsetX = 0;
      const mapH = latSpan * scale;
      offsetY = (canvasH - mapH) / 2;
    } else {
      // 地图更高 → 按高度缩放，左右留空
      scale = canvasH / latSpan;
      const mapW = lonSpan * scale;
      offsetX = (canvasW - mapW) / 2;
      offsetY = 0;
    }

    return function (lon, lat) {
      const localX = (lon - bounds.minLon) * scale;       // 相对于 bounds 左下角
      const localY = (bounds.maxLat - lat) * scale;       // lat 大→北→上
      return { x: localX + offsetX, y: localY + offsetY };
    };
  }

  // ============================================================
  // GeoJSON → canvas
  // ============================================================
  function drawGeoJSON(ctx, geojson, w, h, opts, markerGeos) {
    opts = opts || {};

    // 动态算 bounds
    const bounds = computeBoundsWithMarkers(geojson, markerGeos);
    const project = makeProjector(bounds, w, h);

    ctx.save();
    ctx.strokeStyle = opts.stroke || '#4ade80';
    ctx.lineWidth = opts.lineWidth || 1;
    ctx.fillStyle = opts.fill || 'rgba(74,222,128,0.15)';

    const rings = [];
    const collect = (obj) => {
      if (!obj || !obj.type) return;
      if (obj.type === 'FeatureCollection') obj.features.forEach(f => collect(f));
      else if (obj.type === 'Feature') collect(obj.geometry);
      else if (obj.type === 'MultiPolygon') obj.coordinates.forEach(poly => { rings.push(poly[0]); });
      else if (obj.type === 'Polygon') rings.push(obj.coordinates[0]);
      else if (obj.type === 'GeometryCollection') obj.geometries.forEach(g => collect(g));
    };
    collect(geojson);

    rings.forEach(ring => {
      if (!ring || ring.length < 3) return;
      ctx.beginPath();
      ring.forEach((pt, i) => {
        const p = project(pt[0], pt[1]);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    });
    ctx.restore();

    return { rings, bounds, project };
  }

  // ============================================================
  // 加载 GeoJSON
  // ============================================================
  let _cache = null, _loading = null;
  async function loadGeoJSON() {
    if (_cache) return _cache;
    if (_loading) return _loading;

    _loading = (async () => {
      // 1) 本地 data/china.json
      try {
        const resp = await fetch('data/china.json', { cache: 'force-cache' });
        if (resp.ok) {
          const data = await resp.json();
          console.log('[Map] 本地 china.json OK');
          _cache = data; _loading = null; return data;
        }
      } catch (e) {}

      // 2) 在线 DataV
      try {
        const resp = await fetch('https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json', { mode: 'cors' });
        if (resp.ok) {
          const data = await resp.json();
          console.log('[Map] 在线 GeoJSON OK');
          _cache = data; _loading = null; return data;
        }
      } catch (e) {}

      _loading = null;
      return null;
    })();
    return _loading;
  }
  function getCached() { return _cache; }

  MF.ChinaMap = {
    LEVEL_GEO,
    computeBounds, computeBoundsWithMarkers, makeProjector,
    drawGeoJSON, loadGeoJSON, getCached,
  };

})(typeof window !== 'undefined' ? window : globalThis);
