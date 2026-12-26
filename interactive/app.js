/* 雅安市地质灾害易发性 — zero-dependency interactive map viewer.
   Works from file:// and from any static HTTPS host (GitHub Pages / Netlify). */
(function () {
  'use strict';
  var D = window.YAAN_DATA;
  if (!D) return;
  var EMBED = false;
  try { EMBED = new URLSearchParams(window.location.search).has('embed'); } catch (e) {}
  if (EMBED) document.body.classList.add('embed');

  var app = document.getElementById('app');
  var canvas = document.getElementById('map');
  var ctx = canvas.getContext('2d');
  var popup = document.getElementById('popup');
  var loading = document.getElementById('loading');
  var W = D.width, H = D.height;
  var ext = D.extent, CELL = ext.cell || 100;
  var PAPER = '#f7f4ec';
  var state = { classLayer: true, points: true, borders: true, hill: true, basemap: true };
  var cw = 0, ch = 0, dpr = 1, scale = 1, tx = 0, ty = 0;
  var interacted = false, ready = false;
  var selectedHazard = null;
  var classCanvas = null, classCtx = null;
  var classReady = false, hillReady = false;
  var classLoaded = false, hillLoaded = false;
  var colorMap = {};
  var classImg = new Image(), hillImg = new Image();

  // Street basemap is shown only at high zoom. Tiles are Web Mercator;
  // the map itself is CGCS2000 Albers, so tile corners are converted with
  // the inverse/forward Albers formulas below.
  var TILE_MIN_SCALE = 1.7;
  var TILE_MAX_ZOOM = 18;
  // Gaode (AutoNavi) street tiles. Their grid is GCJ-02, so tile corners
  // are converted GCJ-02 -> WGS84 before projecting to the map's Albers grid.
  var TILE_URL = 'https://webrd01.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}';
  var TILE_URL_B = 'https://webrd02.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}';
  var tileCache = {}, tileCount = 0, tileDrawQueued = false;
  var A_MAJOR = 6378137.0, FLAT = 1 / 298.257222101;
  var P1 = 28.5 * Math.PI / 180, P2 = 31.5 * Math.PI / 180;
  var L0 = 103 * Math.PI / 180;
  var N_ALB = (Math.sin(P1) + Math.sin(P2)) / 2;
  var C_ALB = Math.cos(P1) * Math.cos(P1) + 2 * N_ALB * Math.sin(P1);
  var RHO0_ALB = A_MAJOR * Math.sqrt(C_ALB) / N_ALB;

  // Hazard symbols: shape/colour = type, size = 险情等级 (risk).
  var HAZARD_TYPES = {
    '滑坡': { color: '#b2182b', shape: 'triangle' },
    '崩塌': { color: '#ef6c00', shape: 'square' },
    '泥石流': { color: '#6a3d9a', shape: 'diamond' },
    '地面塌陷': { color: '#00695c', shape: 'circle' },
    '地裂缝': { color: '#1565c0', shape: 'plus' }
  };
  var HAZARD_RISK = { '小型': 0.85, '中型': 1.15, '大型': 1.55, '特大型': 2.0 };
  var hazardGroups = {};

  function X(x) { return (x - ext.xmin) / CELL; }
  function Y(y) { return (ext.ymax - y) / CELL; }

  // CGCS2000 Albers forward/inverse (central meridian 103°E,
  // standard parallels 28.5°N / 31.5°N, origin latitude 0, false E/N 0).
  function albersFwd(lon, lat) {
    var phi = lat * Math.PI / 180, lam = lon * Math.PI / 180;
    var rho = A_MAJOR * Math.sqrt(C_ALB - 2 * N_ALB * Math.sin(phi)) / N_ALB;
    var theta = N_ALB * (lam - L0);
    return [rho * Math.sin(theta), RHO0_ALB - rho * Math.cos(theta)];
  }
  function albersInv(x, y) {
    var rho = Math.sqrt(x * x + (RHO0_ALB - y) * (RHO0_ALB - y));
    var theta = Math.atan2(x, RHO0_ALB - y);
    var lam = L0 + theta / N_ALB;
    var s = (C_ALB - Math.pow(rho * N_ALB / A_MAJOR, 2)) / (2 * N_ALB);
    s = Math.max(-1, Math.min(1, s));
    return [lam * 180 / Math.PI, Math.asin(s) * 180 / Math.PI];
  }

  // WGS84 <-> GCJ-02 (Gaode tiles use GCJ-02; the hazard data is CGCS2000/WGS84).
  function outOfChina(lon, lat) {
    return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271;
  }
  function transformLat(x, y) {
    var r = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
    r += (20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin(y / 3.0 * Math.PI)) * 2.0 / 3.0;
    r += (160.0 * Math.sin(y / 12.0 * Math.PI) + 320.0 * Math.sin(y * Math.PI / 30.0)) * 2.0 / 3.0;
    return r;
  }
  function transformLon(x, y) {
    var r = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
    r += (20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin(x / 3.0 * Math.PI)) * 2.0 / 3.0;
    r += (150.0 * Math.sin(x / 12.0 * Math.PI) + 300.0 * Math.sin(x / 30.0 * Math.PI)) * 2.0 / 3.0;
    return r;
  }
  function wgs84ToGcj02(lon, lat) {
    if (outOfChina(lon, lat)) return [lon, lat];
    var a = 6378245.0, ee = 0.00669342162296594323;
    var dLat = transformLat(lon - 105.0, lat - 35.0);
    var dLon = transformLon(lon - 105.0, lat - 35.0);
    var radLat = lat / 180.0 * Math.PI;
    var magic = Math.sin(radLat);
    magic = 1 - ee * magic * magic;
    var sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180.0) / ((a * (1 - ee)) / (magic * sqrtMagic) * Math.PI);
    dLon = (dLon * 180.0) / (a / sqrtMagic * Math.cos(radLat) * Math.PI);
    return [lon + dLon, lat + dLat];
  }
  function gcj02ToWgs84(lon, lat) {
    if (outOfChina(lon, lat)) return [lon, lat];
    var wl = lon, wa = lat;
    for (var i = 0; i < 4; i++) {
      var g = wgs84ToGcj02(wl, wa);
      wl += lon - g[0]; wa += lat - g[1];
    }
    return [wl, wa];
  }
  function screenToAlbers(sx, sy) {
    var px = (sx - tx) / scale, py = (sy - ty) / scale;
    return [ext.xmin + px * CELL, ext.ymax - py * CELL];
  }
  function albersToScreen(ax, ay) {
    return [tx + ((ax - ext.xmin) / CELL) * scale, ty + ((ext.ymax - ay) / CELL) * scale];
  }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function hexToRgb(hex) {
    var h = hex.replace('#', '');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  function fmtInt(n) {
    if (n == null || isNaN(n)) return '—';
    return Number(n).toLocaleString('zh-CN', { maximumFractionDigits: 0 });
  }
  function fmtNum(n) {
    if (n == null || isNaN(n)) return '—';
    return Number(n).toLocaleString('zh-CN', { maximumFractionDigits: 1 });
  }

  // prepare world-pixel coordinates
  D.counties.forEach(function (c) {
    c._rings = c.rings.map(function (r) { return r.map(function (p) { return [X(p[0]), Y(p[1])]; }); });
    c._center = [X(c.centroid[0]), Y(c.centroid[1])];
  });
  D.city.forEach(function (c) {
    c._rings = c.rings.map(function (r) { return r.map(function (p) { return [X(p[0]), Y(p[1])]; }); });
  });
  D.hazards.forEach(function (h) {
    h._px = X(h.x); h._py = Y(h.y);
    var st = HAZARD_TYPES[h.type] || { color: '#b2182b', shape: 'circle' };
    var factor = HAZARD_RISK[h.risk] || 1.0;
    var key = st.shape + '|' + st.color + '|' + factor;
    if (!hazardGroups[key]) hazardGroups[key] = { color: st.color, shape: st.shape, factor: factor, items: [] };
    hazardGroups[key].items.push(h);
  });
  D.classes.forEach(function (c) {
    colorMap[hexToRgb(c.color).join(',')] = c.class;
  });

  // ---------------------------------------------------------------- UI
  function initUI() {
    var st = D.stats || {};
    var el;
    el = document.getElementById('stat-high-area');
    if (el) el.textContent = (st.high_area_pct != null ? st.high_area_pct.toFixed(1) : '—') + '%';
    el = document.getElementById('stat-high-cap');
    if (el) el.textContent = (st.high_capture_slope_pct != null ? st.high_capture_slope_pct.toFixed(1) : '—') + '%';
    el = document.getElementById('stat-auc');
    if (el) el.textContent = (st.auc_spatial != null ? st.auc_spatial.toFixed(3) : '—');

    var legend = document.getElementById('legend');
    legend.innerHTML = D.classes.map(function (c) {
      return '<div class="legend-row" title="面积 ' + c.area_pct.toFixed(1) + '%，留出验证灾点 ' +
        c.hazard_slope_pct.toFixed(1) + '%">' +
        '<span class="swatch" style="background:' + c.color + '"></span>' +
        '<span class="lname">' + esc(c.name) + '</span>' +
        '<span class="lrange">' + c.prob_min.toFixed(2) + '–' + c.prob_max.toFixed(2) + '</span>' +
        '<span class="lpct">' + c.area_pct.toFixed(1) + '%</span></div>';
    }).join('');

    var hzLegend = document.getElementById('hazard-legend');
    if (hzLegend) {
      var typeOrder = ['滑坡', '崩塌', '泥石流', '地面塌陷', '地裂缝'];
      var typeHtml = typeOrder.map(function (t) {
        var st = HAZARD_TYPES[t];
        return '<span class="hz-item">' + shapeSvg(st.shape, st.color, 16) + esc(t) + '</span>';
      }).join('');
      var riskOrder = ['小型', '中型', '大型', '特大型'];
      var riskHtml = riskOrder.map(function (r) {
        return '<span class="hz-item">' + riskSvg(HAZARD_RISK[r]) + esc(r) + '</span>';
      }).join('');
      hzLegend.innerHTML = '<div class="hz-sub">类型（形状/颜色）</div>' +
        '<div class="hz-grid">' + typeHtml + '</div>' +
        '<div class="hz-sub">险情等级（符号大小）</div>' +
        '<div class="hz-grid">' + riskHtml + '</div>' +
        '<div class="hz-note">点状符号：类型看形状与颜色，严重程度看大小。</div>';
    }

    var sel = document.getElementById('county-select');
    sel.innerHTML = '<option value="__all__">全市（8 县区）</option>' +
      D.counties.map(function (c) { return '<option value="' + esc(c.name) + '">' + esc(c.name) + '</option>'; }).join('');
    sel.addEventListener('change', function () {
      if (sel.value === '__all__') { fitView(); }
      else { fitCounty(sel.value); }
      hidePopup(); selectedHazard = null; draw();
    });

    [['t-class', 'classLayer'], ['t-points', 'points'], ['t-borders', 'borders'], ['t-hill', 'hill'], ['t-basemap', 'basemap']]
      .forEach(function (pair) {
        var cb = document.getElementById(pair[0]);
        if (cb) cb.addEventListener('change', function () {
          state[pair[1]] = cb.checked; draw();
        });
      });

    document.getElementById('zoom-in').addEventListener('click', function () { zoomAt(cw / 2, ch / 2, 1.35); });
    document.getElementById('zoom-out').addEventListener('click', function () { zoomAt(cw / 2, ch / 2, 1 / 1.35); });
    document.getElementById('reset').addEventListener('click', function () {
      selectedHazard = null; hidePopup(); fitView(); draw();
    });
    popup.addEventListener('click', function (e) {
      if (e.target && e.target.closest && e.target.closest('.popup-close')) hidePopup();
    });
    var pt = document.getElementById('panel-toggle');
    if (pt) {
      pt.addEventListener('click', function () {
        var panel = document.querySelector('.panel');
        var open = panel.classList.toggle('open');
        pt.textContent = open ? '收起' : '图例';
        pt.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
    }
  }

  // ---------------------------------------------------------------- images
  function maybeReady() {
    if (ready) return;
    if (!classReady || !hillReady) return;
    ready = true;
    if (loading) loading.style.display = 'none';
    resizeCanvas();
    fitView();
    draw();
    applyParams();
  }
  function applyParams() {
    try {
      var p = new URLSearchParams(window.location.search);
      var county = p.get('county');
      if (county) {
        var found = false;
        for (var ci = 0; ci < D.counties.length; ci++) if (D.counties[ci].name === county) { found = true; break; }
        var sel = document.getElementById('county-select');
        if (found) {
          fitCounty(county); hidePopup(); draw();
          if (sel) sel.value = county;
        } else if (sel) {
          sel.value = '__all__';
        }
      }
      var hz = p.get('hazard');
      if (hz) {
        var idx = -1;
        for (var i = 0; i < D.hazards.length; i++) {
          if (String(D.hazards[i].id) === String(hz)) { idx = i; break; }
        }
        if (idx >= 0) {
          var h = D.hazards[idx];
          showHazard(h, tx + h._px * scale, ty + h._py * scale);
        }
      }
    } catch (e) { /* URLSearchParams unavailable: ignore */ }
  }
  classImg.onload = function () {
    classCanvas = document.createElement('canvas');
    classCanvas.width = W; classCanvas.height = H;
    classCtx = classCanvas.getContext('2d');
    classCtx.drawImage(classImg, 0, 0);
    classLoaded = true;
    classReady = true;
    maybeReady();
  };
  classImg.onerror = function () { classReady = true; maybeReady(); };
  hillImg.onload = function () { hillLoaded = true; hillReady = true; maybeReady(); };
  hillImg.onerror = function () { hillReady = true; maybeReady(); };
  classImg.src = D.classPng;
  hillImg.src = 'img/hillshade.png';

  // ---------------------------------------------------------------- layout
  function resizeCanvas() {
    cw = app.clientWidth || 800;
    ch = app.clientHeight || 600;
    dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    canvas.style.width = cw + 'px';
    canvas.style.height = ch + 'px';
  }
  function paddings() {
    var panel = document.querySelector('.panel');
    var pr = 12;
    if (cw >= 760 && panel) pr = (panel.offsetWidth || 238) + 28;
    return { l: 14, r: pr, t: EMBED ? 16 : (cw >= 760 ? 90 : 72), b: 34 };
  }
  function fitView() {
    var p = paddings();
    var aw = Math.max(80, cw - p.l - p.r), ah = Math.max(80, ch - p.t - p.b);
    scale = Math.min(aw / W, ah / H);
    if (!isFinite(scale) || scale <= 0) scale = 0.25;
    tx = p.l + (aw - W * scale) / 2;
    ty = p.t + (ah - H * scale) / 2;
    interacted = false;
  }
  function fitCounty(name) {
    var c = null;
    D.counties.forEach(function (x) { if (x.name === name) c = x; });
    if (!c) { fitView(); return; }
    var xmin = Infinity, ymin = Infinity, xmax = -Infinity, ymax = -Infinity;
    c._rings.forEach(function (r) { r.forEach(function (p) {
      if (p[0] < xmin) xmin = p[0]; if (p[0] > xmax) xmax = p[0];
      if (p[1] < ymin) ymin = p[1]; if (p[1] > ymax) ymax = p[1];
    }); });
    var p = paddings();
    var aw = Math.max(80, cw - p.l - p.r), ah = Math.max(80, ch - p.t - p.b);
    var bw = Math.max(1, xmax - xmin), bh = Math.max(1, ymax - ymin);
    scale = Math.min(aw / bw, ah / bh) * 0.92;
    tx = p.l + (aw - bw * scale) / 2 - xmin * scale;
    ty = p.t + (ah - bh * scale) / 2 - ymin * scale;
    interacted = true;
  }
  function handleResize() {
    if (!ready) return;
    var oldW = cw, oldH = ch;
    resizeCanvas();
    if (!interacted) { fitView(); }
    else {
      var wx = (oldW / 2 - tx) / scale, wy = (oldH / 2 - ty) / scale;
      tx = cw / 2 - wx * scale; ty = ch / 2 - wy * scale;
    }
    draw();
  }

  // ---------------------------------------------------------------- drawing
  function shapeSvg(shape, color, size) {
    var path;
    if (shape === 'square') path = 'M5 5H19V19H5Z';
    else if (shape === 'diamond') path = 'M12 2.5L21.5 12L12 21.5L2.5 12Z';
    else if (shape === 'circle') path = 'M12 3A9 9 0 1 1 11.99 3Z';
    else if (shape === 'plus') path = 'M10 2.5H14V10H21.5V14H14V21.5H10V14H2.5V10H10Z';
    else path = 'M12 2.5L22 20.5H2Z';
    return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path d="' + path + '" fill="' + color + '" stroke="#ffffff" stroke-width="1.7" stroke-linejoin="round"/></svg>';
  }
  function riskSvg(factor) {
    var r = 3.0 + 2.7 * factor;
    return '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">' +
      '<circle cx="12" cy="12" r="' + r.toFixed(2) + '" fill="#374151" stroke="#ffffff" stroke-width="1.2"/></svg>';
  }
  function pointRadius() { return Math.max(1.5, Math.min(4.8, 1.3 + scale * 1.6)); }
  function hazardRadius(h) {
    return Math.min(10.5, pointRadius() * (HAZARD_RISK[h.risk] || 1.0));
  }
  function strokeRings(rings, color, width) {
    ctx.beginPath();
    for (var k = 0; k < rings.length; k++) {
      var r = rings[k];
      if (!r.length) continue;
      ctx.moveTo(tx + r[0][0] * scale, ty + r[0][1] * scale);
      for (var i = 1; i < r.length; i++) ctx.lineTo(tx + r[i][0] * scale, ty + r[i][1] * scale);
      ctx.closePath();
    }
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.stroke();
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function tileLat(y, z) {
    var n = Math.pow(2, z);
    return Math.atan(Math.sinh(Math.PI - 2 * Math.PI * y / n)) * 180 / Math.PI;
  }
  function tileScreen(x, y, z) {
    var n = Math.pow(2, z);
    var lon = x / n * 360 - 180, lat = tileLat(y, z);
    var w = gcj02ToWgs84(lon, lat);
    var a = albersFwd(w[0], w[1]);
    return albersToScreen(a[0], a[1]);
  }
  function tileZoomForScale() {
    var z = Math.floor(Math.log2(156543.03392 * Math.cos(30 * Math.PI / 180) * scale / CELL)) + 1;
    return clamp(z, 11, TILE_MAX_ZOOM);
  }
  function tileUrl(template, z, x, y) {
    return template.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  }
  function tileLoad(z, x, y) {
    var key = z + '/' + x + '/' + y;
    if (tileCache[key]) return tileCache[key];
    var t = { img: new Image(), z: z, x: x, y: y, loaded: false, failed: false, triedOsm: false };
    t.img.onload = function () { t.loaded = true; scheduleTileDraw(); };
    t.img.onerror = function () {
      if (!t.triedOsm) {
        t.triedOsm = true;
        t.img.src = tileUrl(TILE_URL_B, z, x, y);
      } else {
        t.failed = true;
      }
    };
    t.img.src = tileUrl(TILE_URL, z, x, y);
    tileCache[key] = t; tileCount++;
    // keep memory bounded when the user pans a long way at high zoom
    if (tileCount > 600) { tileCache = {}; tileCount = 0; }
    return t;
  }
  function scheduleTileDraw() {
    if (tileDrawQueued) return;
    tileDrawQueued = true;
    var raf = window.requestAnimationFrame || function (fn) { setTimeout(fn, 16); };
    raf(function () {
      tileDrawQueued = false;
      if (ready) draw();
    });
  }
  function drawBasemap() {
    if (!state.basemap || scale < TILE_MIN_SCALE) return;
    var blend = clamp((scale - TILE_MIN_SCALE) / 2.1, 0, 1);
    if (blend <= 0.01) return;
    var z = tileZoomForScale();
    var n = Math.pow(2, z);
    var xs = [], ys = [];
    [[0, 0], [cw, 0], [0, ch], [cw, ch]].forEach(function (p) {
      var a = screenToAlbers(p[0], p[1]);
      var ll = albersInv(a[0], a[1]);
      var g = wgs84ToGcj02(ll[0], ll[1]);
      xs.push((g[0] + 180) / 360 * n);
      var lat = clamp(g[1], -85.0511, 85.0511) * Math.PI / 180;
      ys.push((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2 * n);
    });
    var x0 = Math.max(0, Math.floor(Math.min.apply(null, xs)) - 1);
    var x1 = Math.min(n - 1, Math.floor(Math.max.apply(null, xs)) + 1);
    var y0 = Math.max(0, Math.floor(Math.min.apply(null, ys)) - 1);
    var y1 = Math.min(n - 1, Math.floor(Math.max.apply(null, ys)) + 1);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 420) return;
    ctx.save();
    ctx.globalAlpha = 0.90 * blend;
    ctx.imageSmoothingEnabled = true;
    for (var ty = y0; ty <= y1; ty++) {
      for (var txTile = x0; txTile <= x1; txTile++) {
        var t = tileLoad(z, txTile, ty);
        if (!t.loaded) continue;
        var p0 = tileScreen(txTile, ty, z);
        var p1 = tileScreen(txTile + 1, ty, z);
        var p2 = tileScreen(txTile, ty + 1, z);
        ctx.save();
        ctx.transform((p1[0] - p0[0]) / 256, (p1[1] - p0[1]) / 256,
          (p2[0] - p0[0]) / 256, (p2[1] - p0[1]) / 256, p0[0], p0[1]);
        ctx.drawImage(t.img, 0, 0, 256, 256);
        ctx.restore();
      }
    }
    ctx.restore();
  }

  function traceHazardShape(shape, sx, sy, r) {
    if (shape === 'square') {
      ctx.rect(sx - r * 0.82, sy - r * 0.82, r * 1.64, r * 1.64);
    } else if (shape === 'diamond') {
      ctx.moveTo(sx, sy - r * 1.08);
      ctx.lineTo(sx + r * 1.05, sy);
      ctx.lineTo(sx, sy + r * 1.08);
      ctx.lineTo(sx - r * 1.05, sy);
      ctx.closePath();
    } else if (shape === 'circle') {
      ctx.moveTo(sx + r, sy);
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
    } else if (shape === 'plus') {
      var a = r * 0.38, l = r * 1.05;
      ctx.moveTo(sx - a, sy - l); ctx.lineTo(sx + a, sy - l);
      ctx.lineTo(sx + a, sy - a); ctx.lineTo(sx + l, sy - a);
      ctx.lineTo(sx + l, sy + a); ctx.lineTo(sx + a, sy + a);
      ctx.lineTo(sx + a, sy + l); ctx.lineTo(sx - a, sy + l);
      ctx.lineTo(sx - a, sy + a); ctx.lineTo(sx - l, sy + a);
      ctx.lineTo(sx - l, sy - a); ctx.lineTo(sx - a, sy - a);
      ctx.closePath();
    } else {
      ctx.moveTo(sx, sy - r * 1.08);
      ctx.lineTo(sx + r * 0.96, sy + r * 0.72);
      ctx.lineTo(sx - r * 0.96, sy + r * 0.72);
      ctx.closePath();
    }
  }
  function hazardGroupList() {
    var keys = Object.keys(hazardGroups);
    return keys.map(function (k) { return hazardGroups[k]; })
      .sort(function (a, b) { return a.factor - b.factor; });
  }
  var hazardDrawGroups = hazardGroupList();
  function drawHazardSymbols() {
    if (!state.points) return;
    ctx.save();
    ctx.globalAlpha = 0.92;
    ctx.lineJoin = 'round';
    var strokeW = Math.max(0.7, Math.min(1.55, 0.55 + scale * 0.14));
    for (var gi = 0; gi < hazardDrawGroups.length; gi++) {
      var g = hazardDrawGroups[gi];
      var rBase = Math.min(11, pointRadius() * g.factor);
      ctx.beginPath();
      var any = false;
      for (var i = 0; i < g.items.length; i++) {
        var h = g.items[i];
        var sx = tx + h._px * scale, sy = ty + h._py * scale;
        if (sx < -14 || sy < -14 || sx > cw + 14 || sy > ch + 14) continue;
        traceHazardShape(g.shape, sx, sy, rBase);
        any = true;
      }
      if (!any) continue;
      ctx.fillStyle = g.color;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.95)';
      ctx.lineWidth = strokeW;
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawScaleBar() {
    var target = 115, mPerPx = CELL / scale;
    var steps = [100, 200, 500, 1000, 2000, 5000, 10000, 20000, 30000, 50000, 100000, 200000];
    var dist = steps[0];
    for (var i = 0; i < steps.length; i++) if (steps[i] / mPerPx <= target) dist = steps[i];
    var len = dist / mPerPx;
    var x = 16, y = ch - 25, h = 5;
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillRect(x - 5, y - 17, len + 10, 26);
    var half = len / 2;
    ctx.fillStyle = '#1f2933'; ctx.fillRect(x, y, half, h);
    ctx.fillStyle = '#ffffff'; ctx.fillRect(x + half, y, half, h);
    ctx.strokeStyle = '#1f2933'; ctx.lineWidth = 1; ctx.strokeRect(x, y, len, h);
    ctx.fillStyle = '#1f2933';
    ctx.font = '10px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    var label = dist >= 1000 ? (dist / 1000) + ' km' : dist + ' m';
    ctx.fillText(label, x + len / 2, y - 3);
    ctx.restore();
  }
  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = PAPER; ctx.fillRect(0, 0, cw, ch);
    if (!ready) return;
    ctx.imageSmoothingEnabled = true;

    if (state.hill && hillLoaded) {
      ctx.drawImage(hillImg, tx, ty, W * scale, H * scale);
    }
    if (state.classLayer && classLoaded) {
      ctx.save(); ctx.globalAlpha = 0.82;
      ctx.drawImage(classImg, tx, ty, W * scale, H * scale);
      ctx.restore();
    }
    drawBasemap();
    if (state.borders) {
      D.counties.forEach(function (c) { strokeRings(c._rings, 'rgba(255,255,255,0.92)', 1.15); });
      D.city.forEach(function (c) { strokeRings(c._rings, '#1f2933', 1.8); });
    }
    drawHazardSymbols();
    if (state.borders) {
      var fs = Math.max(10, Math.min(15, 9.5 + scale * 4.5));
      ctx.save();
      ctx.font = '600 ' + fs + 'px "Microsoft YaHei", "PingFang SC", sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round'; ctx.lineWidth = 3.2; ctx.strokeStyle = 'rgba(255,255,255,0.92)';
      for (var j = 0; j < D.counties.length; j++) {
        var c = D.counties[j];
        var lx = tx + c._center[0] * scale, ly = ty + c._center[1] * scale;
        if (lx < -40 || ly < -20 || lx > cw + 40 || ly > ch + 20) continue;
        ctx.strokeText(c.name, lx, ly);
        ctx.fillStyle = '#1f2933';
        ctx.fillText(c.name, lx, ly);
      }
      ctx.restore();
    }
    if (selectedHazard) {
      var h2 = selectedHazard;
      var sx2 = tx + h2._px * scale, sy2 = ty + h2._py * scale;
      ctx.save();
      ctx.beginPath();
      ctx.arc(sx2, sy2, hazardRadius(h2) + 5, 0, Math.PI * 2);
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 4; ctx.stroke();
      ctx.strokeStyle = '#b3261e'; ctx.lineWidth = 2.2; ctx.stroke();
      ctx.restore();
    }
    drawScaleBar();
  }

  // ---------------------------------------------------------------- interactions
  function zoomAt(cx, cy, factor) {
    var wx = (cx - tx) / scale, wy = (cy - ty) / scale;
    var ns = Math.max(0.2, Math.min(18, scale * factor));
    tx = cx - wx * ns; ty = cy - wy * ns; scale = ns;
    interacted = true;
    hidePopup();
    draw();
  }
  function sampleClass(wx, wy) {
    if (!classReady || !classCtx) return 0;
    var px = Math.floor(wx), py = Math.floor(wy);
    if (px < 0 || py < 0 || px >= W || py >= H) return 0;
    var d = classCtx.getImageData(px, py, 1, 1).data;
    if (d[3] < 200) return 0;
    return colorMap[d[0] + ',' + d[1] + ',' + d[2]] || 0;
  }
  function findHazard(mx, my) {
    var best = null, bestD = 1e12;
    var lim = Math.max(9, pointRadius() * 2.2 + 4);
    for (var i = 0; i < D.hazards.length; i++) {
      var h = D.hazards[i];
      var sx = tx + h._px * scale, sy = ty + h._py * scale;
      var dx = sx - mx, dy = sy - my, d2 = dx * dx + dy * dy;
      if (d2 <= lim * lim && d2 < bestD) { bestD = d2; best = h; }
    }
    return best;
  }
  function classHtml(k) {
    if (!k) return '';
    var c = D.classes[k - 1];
    return '<div class="class-block"><span class="chip" style="background:' + c.color + '">' +
      esc(c.name) + '</span><span class="range">预测概率 ' + c.prob_min.toFixed(2) + '–' +
      c.prob_max.toFixed(2) + '</span><div class="muted">该等级占全市面积 ' + c.area_pct.toFixed(1) +
      '%，空间块留出验证中捕获 ' + c.hazard_slope_pct.toFixed(1) + '% 的滑坡/崩塌隐患点。</div></div>';
  }
  function placePopup(html, mx, my) {
    popup.innerHTML = html + '<button class="popup-close" aria-label="关闭">×</button>';
    popup.classList.remove('hidden');
    var pw = popup.offsetWidth, ph = popup.offsetHeight;
    var x = mx + 14, y = my + 14;
    if (x + pw > cw - 6) x = mx - pw - 14;
    if (y + ph > ch - 6) y = my - ph - 14;
    x = Math.max(6, Math.min(cw - pw - 6, x));
    y = Math.max(6, Math.min(ch - ph - 6, y));
    popup.style.left = x + 'px';
    popup.style.top = y + 'px';
  }
  function hidePopup() { popup.classList.add('hidden'); }
  function showHazard(h, mx, my) {
    selectedHazard = h;
    var k = sampleClass(h._px, h._py);
    var title = esc(h.type) + (h.scale ? ' · ' + esc(h.scale) : '');
    var rows = '';
    if (h.name) rows += '<div class="row"><span>名称</span><b>' + esc(h.name) + '</b></div>';
    if (h.risk) rows += '<div class="row"><span>险情等级</span><b>' + esc(h.risk) + '</b></div>';
    if (h.county) rows += '<div class="row"><span>所在县区</span><b>' + esc(h.county) + '</b></div>';
    if (h.threat_people != null) rows += '<div class="row"><span>威胁人口</span><b>' + fmtInt(h.threat_people) + ' 人</b></div>';
    if (h.threat_property_10k != null) rows += '<div class="row"><span>威胁财产</span><b>' + fmtNum(h.threat_property_10k) + ' 万元</b></div>';
    rows += '<div class="row"><span>隐患点编号</span><b>' + esc(h.id == null ? '—' : h.id) + '</b></div>';
    placePopup('<div class="popup-kicker">地质灾害隐患点 · 2024</div><div class="popup-title">' + title +
      '</div><div class="rows">' + rows + '</div>' + classHtml(k), mx, my);
    draw();
  }
  function showCell(mx, my) {
    var wx = (mx - tx) / scale, wy = (my - ty) / scale;
    var k = sampleClass(wx, wy);
    selectedHazard = null;
    if (!k) {
      placePopup('<div class="popup-kicker">100 m 评估像元</div><div class="popup-title">超出评价范围</div>' +
        '<div class="muted">该位置不在雅安市评价边界内。</div>', mx, my);
    } else {
      placePopup('<div class="popup-kicker">100 m 评估像元</div><div class="popup-title">模型预测的易发性等级</div>' +
        classHtml(k) + '<div class="muted">这是模型结果，不是实测值。点击符号可查看隐患点属性。</div>', mx, my);
    }
    draw();
  }
  function handleClick(mx, my) {
    var h = state.points ? findHazard(mx, my) : null;
    if (h) showHazard(h, mx, my); else showCell(mx, my);
  }

  var pointers = {};
  var drag = null;
  var pinch = null;
  function rel(e) {
    var r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function pinchInfo() {
    var ids = Object.keys(pointers);
    var a = pointers[ids[0]], b = pointers[ids[1]];
    return {
      dist: Math.hypot(a.x - b.x, a.y - b.y),
      mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    };
  }
  canvas.addEventListener('pointerdown', function (e) {
    canvas.setPointerCapture(e.pointerId);
    pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    var n = Object.keys(pointers).length;
    if (n === 1) {
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
      pinch = null;
    } else if (n === 2) {
      drag = null;
      pinch = pinchInfo();
    }
  });
  canvas.addEventListener('pointermove', function (e) {
    if (!pointers[e.pointerId]) return;
    pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    var n = Object.keys(pointers).length;
    if (n === 1 && drag && drag.id === e.pointerId) {
      var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) {
        drag.moved = true;
        tx += dx; ty += dy;
        drag.x = e.clientX; drag.y = e.clientY;
        canvas.classList.add('dragging');
        hidePopup();
        interacted = true;
        draw();
      }
    } else if (n === 2) {
      var info = pinchInfo();
      if (pinch) {
        var r = rel(e);
        var midCanvas = { x: info.mid.x - canvas.getBoundingClientRect().left, y: info.mid.y - canvas.getBoundingClientRect().top };
        if (info.dist > 1 && pinch.dist > 1) {
          var f = info.dist / pinch.dist;
          var wx = (midCanvas.x - tx) / scale, wy = (midCanvas.y - ty) / scale;
          var ns = Math.max(0.2, Math.min(18, scale * f));
          tx = midCanvas.x - wx * ns;
          ty = midCanvas.y - wy * ns;
          scale = ns;
        }
        tx += info.mid.x - pinch.mid.x;
        ty += info.mid.y - pinch.mid.y;
        pinch = info;
        interacted = true;
        hidePopup();
        draw();
      }
    }
  });
  function endPointer(e) {
    var wasDrag = drag && drag.id === e.pointerId && !drag.moved;
    delete pointers[e.pointerId];
    var n = Object.keys(pointers).length;
    if (n < 2) pinch = null;
    if (n === 0) {
      drag = null;
      canvas.classList.remove('dragging');
    } else if (n === 1) {
      var id = Object.keys(pointers)[0];
      var p = pointers[id];
      drag = { id: Number(id), x: p.x, y: p.y, moved: true };
    }
    if (wasDrag) {
      var r = rel(e);
      handleClick(r.x, r.y);
    }
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', function (e) {
    delete pointers[e.pointerId];
    drag = null; pinch = null; canvas.classList.remove('dragging');
  });
  canvas.addEventListener('wheel', function (e) {
    e.preventDefault();
    var r = rel(e);
    zoomAt(r.x, r.y, Math.exp(-e.deltaY * 0.0012));
  }, { passive: false });
  canvas.addEventListener('dblclick', function (e) {
    var r = rel(e);
    zoomAt(r.x, r.y, 1.8);
  });
  window.addEventListener('resize', handleResize);
  if (window.ResizeObserver) {
    var ro = new ResizeObserver(function () { if (ready) handleResize(); });
    ro.observe(app);
  }

  initUI();
  // small public API (useful for StoryMaps authors / tests)
  window.YAAN_MAP = {
    focusCounty: function (name) { fitCounty(name); hidePopup(); selectedHazard = null; draw(); },
    reset: function () { selectedHazard = null; hidePopup(); fitView(); draw(); },
    view: function () { return { scale: scale, tx: tx, ty: ty, cw: cw, ch: ch, ready: ready }; },
    showHazard: function (i) {
      var h = D.hazards[i];
      if (!h) return;
      showHazard(h, tx + h._px * scale, ty + h._py * scale);
    },
    zoomTo: function (s) {
      var ns = Math.max(0.2, Math.min(18, Number(s) || scale));
      var wx = (cw / 2 - tx) / scale, wy = (ch / 2 - ty) / scale;
      tx = cw / 2 - wx * ns; ty = ch / 2 - wy * ns; scale = ns;
      interacted = true; hidePopup(); draw();
    },
    centerAt: function (lon, lat, s) {
      var ns = Math.max(0.2, Math.min(18, Number(s) || scale));
      var p = albersFwd(Number(lon), Number(lat));
      tx = cw / 2 - ((p[0] - ext.xmin) / CELL) * ns;
      ty = ch / 2 - ((ext.ymax - p[1]) / CELL) * ns;
      scale = ns; interacted = true; hidePopup(); draw();
    },
    showCell: function (mx, my) { showCell(mx, my); },
    hidePopup: hidePopup
  };
  // first layout pass (images will set ready)
  resizeCanvas();
})();

