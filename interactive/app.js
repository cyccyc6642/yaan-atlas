/* 雅安市地质灾害图集 — atlas page viewer (zero dependencies). */
(function () {
  'use strict';
  var D = window.ATLAS_DATA;
  if (!D) return;

  var $ = function (id) { return document.getElementById(id); };
  var esc = function (v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var catLabel = {};
  D.categories.forEach(function (c) { catLabel[c.key] = c.label; });

  var category = 'all';
  var region = 'all';
  var currentId = null;
  var list = [];
  var currentImage = null;
  var loading = false;
  var loadError = false;
  var loadToken = 0;

  var canvas = $('page-canvas');
  var ctx = canvas.getContext('2d');
  var viewer = $('viewer');
  var cw = 0, ch = 0, dpr = 1;
  var scale = 1, fitScale = 1, tx = 0, ty = 0;

  function findPage(id) {
    for (var i = 0; i < D.pages.length; i++) if (D.pages[i].id === id) return D.pages[i];
    return null;
  }
  function getFiltered() {
    return D.pages.filter(function (p) {
      if (category !== 'all' && p.category !== category) return false;
      if (region !== 'all' && p.county !== region) return false;
      return true;
    });
  }
  function availableRegions() {
    var base = category === 'all' ? D.pages : D.pages.filter(function (p) { return p.category === category; });
    var present = {};
    base.forEach(function (p) { present[p.county] = true; });
    return D.county_order.filter(function (c) { return present[c]; });
  }

  // ---------------------------------------------------------------- filters
  function buildCategoryChips() {
    var wrap = $('category-filters');
    wrap.innerHTML = '';
    D.categories.forEach(function (c) {
      var count = c.key === 'all' ? D.pages.length : D.pages.filter(function (p) { return p.category === c.key; }).length;
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip' + (category === c.key ? ' active' : '');
      b.innerHTML = esc(c.label) + '<span class="cnt">' + count + '</span>';
      b.addEventListener('click', function () {
        if (category === c.key) return;
        category = c.key;
        var avail = availableRegions();
        if (region !== 'all' && avail.indexOf(region) < 0) region = 'all';
        buildCategoryChips();
        buildRegionChips();
        renderList();
      });
      wrap.appendChild(b);
    });
  }
  function buildRegionChips() {
    var wrap = $('region-filters');
    wrap.innerHTML = '';
    var base = category === 'all' ? D.pages : D.pages.filter(function (p) { return p.category === category; });
    var avail = availableRegions();
    if (region !== 'all' && avail.indexOf(region) < 0) region = 'all';
    var allChip = document.createElement('button');
    allChip.type = 'button';
    allChip.className = 'chip' + (region === 'all' ? ' active' : '');
    allChip.innerHTML = '全部' + '<span class="cnt">' + base.length + '</span>';
    allChip.addEventListener('click', function () { region = 'all'; buildRegionChips(); renderList(); });
    wrap.appendChild(allChip);
    avail.forEach(function (name) {
      var n = base.filter(function (p) { return p.county === name; }).length;
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip' + (region === name ? ' active' : '');
      b.innerHTML = esc(name) + '<span class="cnt">' + n + '</span>';
      b.addEventListener('click', function () { region = name; buildRegionChips(); renderList(); });
      wrap.appendChild(b);
    });
  }

  // ---------------------------------------------------------------- page list
  function updateActive() {
    var items = document.querySelectorAll('#page-list .page-item');
    for (var i = 0; i < items.length; i++) {
      items[i].classList.toggle('active', items[i].getAttribute('data-id') === currentId);
    }
    if (currentId) {
      var cur = document.querySelector('#page-list .page-item.active');
      if (cur && cur.scrollIntoView) {
        try { cur.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { cur.scrollIntoView(false); }
      }
    }
  }
  function showEmpty() {
    currentImage = null;
    loading = false;
    $('empty-state').hidden = false;
    $('caption-title').textContent = '没有符合条件的图版';
    $('caption-sub').textContent = '请切换“图版类别”或“区域”筛选。';
    $('page-counter').textContent = '— / ' + D.total;
    $('download-link').hidden = true;
    draw();
  }
  function renderList() {
    list = getFiltered();
    var wrap = $('page-list');
    wrap.innerHTML = '';
    list.forEach(function (p) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'page-item';
      b.setAttribute('data-id', p.id);
      b.innerHTML = '<img src="' + p.thumb + '" alt="" loading="lazy">' +
        '<span class="pi-text"><span class="pi-title">' + esc(p.title) + '</span>' +
        '<span class="pi-sub">' + esc(p.county) + ' · ' + esc(p.subtitle) + '</span></span>';
      b.addEventListener('click', function () { selectPage(p.id, true); });
      wrap.appendChild(b);
    });
    $('list-count').textContent = list.length + ' / ' + D.total;
    var ids = {};
    list.forEach(function (p) { ids[p.id] = true; });
    if (!currentId || !ids[currentId]) {
      if (list.length) {
        selectPage(list[0].id, true);
      } else {
        currentId = null;
        updateActive();
        showEmpty();
      }
    } else {
      $('empty-state').hidden = true;
      updateActive();
    }
  }

  // ---------------------------------------------------------------- page selection
  function selectPage(id, updateHash) {
    var p = findPage(id);
    if (!p) return;
    currentId = id;
    currentImage = null;
    loading = true;
    loadError = false;
    var token = ++loadToken;
    $('empty-state').hidden = true;
    $('caption-title').textContent = p.title;
    $('caption-sub').innerHTML = '<span class="badge">' + esc(catLabel[p.category] || p.category) + '</span>' +
      esc(p.note || p.subtitle) + ' · 来源：' + esc(p.source_aprX);
    $('page-counter').textContent = p.num + ' / ' + D.total;
    $('download-link').hidden = false;
    $('download-link').href = p.image;
    $('download-link').setAttribute('download', '雅安市地灾图集_' + p.id + '.webp');
    document.title = p.title + ' · 雅安市地质灾害图集';
    updateActive();
    if (updateHash) {
      try { history.replaceState(null, '', '#page=' + encodeURIComponent(p.id)); } catch (e) {}
    }
    var img = new Image();
    img.onload = function () {
      if (token !== loadToken) return;
      currentImage = img;
      loading = false;
      fitView();
      draw();
    };
    img.onerror = function () {
      if (token !== loadToken) return;
      loading = false;
      loadError = true;
      draw();
    };
    img.src = p.image;
    draw();
  }
  function go(delta) {
    if (!list.length) return;
    var idx = -1;
    for (var i = 0; i < list.length; i++) if (list[i].id === currentId) { idx = i; break; }
    if (idx < 0) idx = 0;
    var n = (idx + delta + list.length) % list.length;
    selectPage(list[n].id, true);
  }

  // ---------------------------------------------------------------- canvas viewer
  function resizeViewer() {
    cw = viewer.clientWidth;
    ch = viewer.clientHeight;
    if (cw <= 0 || ch <= 0) return;
    dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    if (currentImage) fitView();
    draw();
  }
  function fitView() {
    if (!currentImage) return;
    var pad = cw < 600 ? 10 : 28;
    fitScale = Math.min((cw - 2 * pad) / currentImage.width, (ch - 2 * pad) / currentImage.height);
    if (!isFinite(fitScale) || fitScale <= 0) fitScale = 0.1;
    scale = fitScale;
    tx = (cw - currentImage.width * scale) / 2;
    ty = (ch - currentImage.height * scale) / 2;
  }
  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = '#ddd5c4';
    ctx.fillRect(0, 0, cw, ch);
    if (currentImage) {
      var w = currentImage.width * scale, h = currentImage.height * scale;
      ctx.save();
      ctx.shadowColor = 'rgba(31, 41, 51, 0.28)';
      ctx.shadowBlur = 22;
      ctx.shadowOffsetY = 7;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(tx, ty, w, h);
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(currentImage, tx, ty, w, h);
      ctx.strokeStyle = 'rgba(31, 41, 51, 0.16)';
      ctx.lineWidth = 1;
      ctx.strokeRect(tx + 0.5, ty + 0.5, w - 1, h - 1);
      ctx.restore();
    } else if (loading) {
      ctx.fillStyle = '#6b7280';
      ctx.font = '13px "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('正在加载图版…', cw / 2, ch / 2);
    } else if (loadError) {
      ctx.fillStyle = '#6b7280';
      ctx.font = '13px "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('图版加载失败，请刷新重试。', cw / 2, ch / 2);
    }
  }
  function zoomAt(cx, cy, factor) {
    if (!currentImage) return;
    var wx = (cx - tx) / scale, wy = (cy - ty) / scale;
    var ns = Math.max(fitScale * 0.5, Math.min(fitScale * 10, scale * factor));
    tx = cx - wx * ns;
    ty = cy - wy * ns;
    scale = ns;
    draw();
  }

  var pointers = {};
  var drag = null;
  var pinch = null;
  function rel(e) {
    var r = viewer.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function pinchInfo() {
    var ids = Object.keys(pointers);
    var a = pointers[ids[0]], b = pointers[ids[1]];
    return { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  }
  function bindViewer() {
    viewer.addEventListener('pointerdown', function (e) {
      viewer.setPointerCapture(e.pointerId);
      pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      var n = Object.keys(pointers).length;
      if (n === 1) { drag = { id: e.pointerId, x: e.clientX, y: e.clientY }; pinch = null; }
      else if (n === 2) { drag = null; pinch = pinchInfo(); }
    });
    viewer.addEventListener('pointermove', function (e) {
      if (!pointers[e.pointerId]) return;
      pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      var n = Object.keys(pointers).length;
      if (n === 1 && drag && drag.id === e.pointerId) {
        var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 1) {
          tx += dx; ty += dy;
          drag.x = e.clientX; drag.y = e.clientY;
          viewer.classList.add('dragging');
          draw();
        }
      } else if (n === 2) {
        var info = pinchInfo();
        if (pinch) {
          var r = rel(e);
          if (info.dist > 1 && pinch.dist > 1) {
            var f = info.dist / pinch.dist;
            var wx = (r.x - tx) / scale, wy = (r.y - ty) / scale;
            var ns = Math.max(fitScale * 0.5, Math.min(fitScale * 10, scale * f));
            tx = r.x - wx * ns; ty = r.y - wy * ns; scale = ns;
          }
          tx += info.mid.x - pinch.mid.x;
          ty += info.mid.y - pinch.mid.y;
          pinch = info;
          draw();
        }
      }
    });
    function endPointer(e) {
      delete pointers[e.pointerId];
      var n = Object.keys(pointers).length;
      if (n < 2) pinch = null;
      if (n === 0) { drag = null; viewer.classList.remove('dragging'); }
      else if (n === 1) {
        var id = Object.keys(pointers)[0];
        var p = pointers[id];
        drag = { id: Number(id), x: p.x, y: p.y };
      }
    }
    viewer.addEventListener('pointerup', endPointer);
    viewer.addEventListener('pointercancel', function (e) {
      delete pointers[e.pointerId];
      drag = null; pinch = null; viewer.classList.remove('dragging');
    });
    viewer.addEventListener('wheel', function (e) {
      e.preventDefault();
      var r = rel(e);
      zoomAt(r.x, r.y, Math.exp(-e.deltaY * 0.0012));
    }, { passive: false });
    viewer.addEventListener('dblclick', function (e) {
      var r = rel(e);
      zoomAt(r.x, r.y, 1.7);
    });
  }

  // ---------------------------------------------------------------- tabs & hash
  var tabNames = ['atlas', 'interactive', 'about'];
  function switchTab(tab, updateHash) {
    if (tabNames.indexOf(tab) < 0) tab = 'atlas';
    var tabs = document.querySelectorAll('.tab');
    for (var i = 0; i < tabs.length; i++) {
      var active = tabs[i].getAttribute('data-tab') === tab;
      tabs[i].classList.toggle('active', active);
      tabs[i].setAttribute('aria-selected', active ? 'true' : 'false');
    }
    tabNames.forEach(function (name) {
      var el = $('tab-' + name);
      if (el) el.classList.toggle('active', name === tab);
    });
    if (tab === 'atlas') {
      requestAnimationFrame(function () { resizeViewer(); });
    }
    if (updateHash) {
      try {
        history.replaceState(null, '', tab === 'atlas' && currentId ? '#page=' + encodeURIComponent(currentId) : '#' + tab);
      } catch (e) {}
    }
  }
  function getHashPage() {
    var h = location.hash.replace(/^#/, '');
    if (h.indexOf('page=') !== 0) return null;
    var id = decodeURIComponent(h.slice(5));
    return findPage(id) ? id : null;
  }
  function applyHash() {
    var h = location.hash.replace(/^#/, '');
    if (h === 'interactive' || h === 'about') {
      switchTab(h, false);
      return;
    }
    var id = getHashPage();
    if (id) {
      // a deep link should ignore the current filters and show the page
      if (!findPage(id)) return;
      category = 'all'; region = 'all';
      buildCategoryChips(); buildRegionChips(); renderList();
      selectPage(id, false);
      switchTab('atlas', false);
    }
  }

  // ---------------------------------------------------------------- interactive tab
  function buildInteractive() {
    var sel = $('interactive-county');
    sel.innerHTML = D.county_order.map(function (c) {
      return '<option value="' + esc(c) + '">' + esc(c) + '</option>';
    }).join('');
    function update() {
      var v = sel.value;
      var q = '';
      if (v && v !== '全市') q = '&county=' + encodeURIComponent(v);
      $('interactive-frame').src = 'interactive/index.html?embed=1' + q;
      $('open-interactive').href = 'interactive/index.html' + (v && v !== '全市' ? '?county=' + encodeURIComponent(v) : '');
    }
    sel.addEventListener('change', update);
    update();
  }

  // ---------------------------------------------------------------- about helpers
  function buildAbout() {
    var aprx = {};
    D.pages.forEach(function (p) { if (/\.aprx$/i.test(p.source_aprX)) aprx[p.source_aprX] = true; });
    var names = Object.keys(aprx).sort();
    var wrap = $('aprx-list');
    wrap.innerHTML = names.map(function (n) { return '<span>' + esc(n) + '</span>'; }).join('');
    if ($('stat-pages')) $('stat-pages').textContent = D.total;
    if ($('stat-aprx')) $('stat-aprx').textContent = names.length;
    if ($('tab-summary')) $('tab-summary').textContent = D.total + ' 幅图版 · ' + names.length + ' 个 aprx 工程 · 8 个县区';
  }

  // ---------------------------------------------------------------- init
  function init() {
    buildCategoryChips();
    buildRegionChips();
    buildAbout();
    buildInteractive();
    bindViewer();
    var tabs = document.querySelectorAll('.tab');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].addEventListener('click', function () {
        switchTab(this.getAttribute('data-tab'), true);
      });
    }
    $('prev-btn').addEventListener('click', function () { go(-1); });
    $('next-btn').addEventListener('click', function () { go(1); });
    $('zoom-in').addEventListener('click', function () { zoomAt(cw / 2, ch / 2, 1.25); });
    $('zoom-out').addEventListener('click', function () { zoomAt(cw / 2, ch / 2, 1 / 1.25); });
    $('fit-btn').addEventListener('click', function () { fitView(); draw(); });
    $('full-btn').addEventListener('click', function () {
      var wrap = document.querySelector('.viewer-wrap');
      if (document.fullscreenElement) {
        document.exitFullscreen();
      } else if (wrap && wrap.requestFullscreen) {
        wrap.requestFullscreen().catch(function () {});
      }
    });
    document.addEventListener('fullscreenchange', function () {
      $('full-btn').textContent = document.fullscreenElement ? '退出全屏' : '全屏';
      requestAnimationFrame(function () { resizeViewer(); });
    });
    window.addEventListener('keydown', function (e) {
      if (!e || !e.key) return;
      var tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      var atlasActive = $('tab-atlas').classList.contains('active');
      if (!atlasActive) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
      else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomAt(cw / 2, ch / 2, 1.25); }
      else if (e.key === '-') { e.preventDefault(); zoomAt(cw / 2, ch / 2, 1 / 1.25); }
      else if (e.key === '0') { e.preventDefault(); fitView(); draw(); }
      else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); $('full-btn').click(); }
    });
    if (window.ResizeObserver) {
      var ro = new ResizeObserver(function () { if (cw > 0) resizeViewer(); });
      ro.observe(viewer);
    }
    window.addEventListener('resize', function () { resizeViewer(); });
    window.addEventListener('hashchange', function () { applyHash(); });

    var initialId = getHashPage() || 'atlas_yaan';
    if (!findPage(initialId)) initialId = D.pages.length ? D.pages[0].id : null;
    if (initialId) {
      currentId = initialId;
      renderList();        // current id is valid -> just marks active
      selectPage(initialId, false);
    } else {
      renderList();
    }
    var h = location.hash.replace(/^#/, '');
    if (h === 'interactive' || h === 'about') switchTab(h, false);
    requestAnimationFrame(function () { resizeViewer(); });
  }

  init();
})();
