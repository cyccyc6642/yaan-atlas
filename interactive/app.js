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
  var state = { classLayer: true, points: true, borders: true, hill: true };
  var cw = 0, ch = 0, dpr = 1, scale = 1, tx = 0, ty = 0;
  var interacted = false, ready = false;
  var selectedHazard = null;
  var classCanvas = null, classCtx = null;
  var classReady = false, hillReady = false;
  var classLoaded = false, hillLoaded = false;
  var colorMap = {};
  var classImg = new Image(), hillImg = new Image();

  function X(x) { return (x - ext.xmin) / CELL; }
  function Y(y) { return (ext.ymax - y) / CELL; }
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

    var sel = document.getElementById('county-select');
    sel.innerHTML = '<option value="__all__">全市（8 县区）</option>' +
      D.counties.map(function (c) { return '<option value="' + esc(c.name) + '">' + esc(c.name) + '</option>'; }).join('');
    sel.addEventListener('change', function () {
      if (sel.value === '__all__') { fitView(); }
      else { fitCounty(sel.value); }
      hidePopup(); selectedHazard = null; draw();
    });

    [['t-class', 'classLayer'], ['t-points', 'points'], ['t-borders', 'borders'], ['t-hill', 'hill']]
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
  function pointRadius() { return Math.max(1.5, Math.min(4.8, 1.3 + scale * 1.6)); }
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
    if (state.borders) {
      D.counties.forEach(function (c) { strokeRings(c._rings, 'rgba(255,255,255,0.92)', 1.15); });
      D.city.forEach(function (c) { strokeRings(c._rings, '#1f2933', 1.8); });
    }
    if (state.points) {
      var r = pointRadius();
      ctx.save();
      ctx.globalAlpha = 0.8;
      ctx.fillStyle = '#3b0a0a';
      ctx.beginPath();
      for (var i = 0; i < D.hazards.length; i++) {
        var h = D.hazards[i];
        var sx = tx + h._px * scale, sy = ty + h._py * scale;
        if (sx < -6 || sy < -6 || sx > cw + 6 || sy > ch + 6) continue;
        ctx.moveTo(sx + r, sy);
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.restore();
    }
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
      ctx.arc(sx2, sy2, pointRadius() + 5, 0, Math.PI * 2);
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
    var lim = Math.max(8, pointRadius() + 4);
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
        classHtml(k) + '<div class="muted">这是模型结果，不是实测值。点击红点可查看隐患点属性。</div>', mx, my);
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
    showCell: function (mx, my) { showCell(mx, my); },
    hidePopup: hidePopup
  };
  // first layout pass (images will set ready)
  resizeCanvas();
})();
