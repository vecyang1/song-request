'use strict';

(function (global) {
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var VALID_RANGES = ['today', '7d', '30d'];
  var SAMPLE_MIN = 30;

  var state = {
    container: null,
    roomCtx: null,
    options: {},
    range: '7d',
    loading: false,
    error: false,
    data: null,
    reqSeq: 0,
    popstateBound: false,
    langBound: false,
  };

  function t(key, vars) {
    if (global.SR_I18N && typeof global.SR_I18N.t === 'function') {
      return global.SR_I18N.t(key, vars);
    }
    return key;
  }

  function el(tag, cls, text) {
    var node = global.document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function makeSvg(tag, attrs) {
    var node = global.document.createElementNS(SVG_NS, tag);
    if (attrs) {
      var keys = Object.keys(attrs);
      for (var i = 0; i < keys.length; i++) {
        node.setAttribute(keys[i], String(attrs[keys[i]]));
      }
    }
    return node;
  }

  function apiPath(path) {
    if (state.roomCtx && typeof state.roomCtx.api === 'function') {
      return state.roomCtx.api(path);
    }
    return '/api' + (path.charAt(0) === '/' ? path : '/' + path);
  }

  function readRangeFromUrl() {
    try {
      var sp = new URLSearchParams(global.location.search || '');
      var r = (sp.get('range') || '').toLowerCase();
      if (VALID_RANGES.indexOf(r) !== -1) return r;
    } catch (_) {}
    return '7d';
  }

  function writeRangeToUrl(range, replace) {
    try {
      var u = new URL(global.location.href);
      u.searchParams.set('tab', 'insights');
      u.searchParams.set('range', range);
      var target = u.pathname + u.search + u.hash;
      if (replace) global.history.replaceState(null, '', target);
      else global.history.pushState(null, '', target);
    } catch (_) {}
  }

  function formatPct(num) {
    var val = Number(num);
    if (!isFinite(val) || val < 0) return '0.0%';
    var pct = val <= 1 ? val * 100 : val;
    return pct.toFixed(1) + '%';
  }

  function deviceLabel(key) {
    var map = {
      wechat: 'insightsDevWechat',
      wechat_webview: 'insightsDevWechat',
      ios_safari: 'insightsDevIosSafari',
      android_chrome: 'insightsDevAndroidChrome',
      mobile_other: 'insightsDevMobileOther',
      desktop: 'insightsDevDesktop',
      other: 'insightsDevOther',
    };
    return t(map[key] || 'insightsDevOther');
  }

  function localeLabel(key) {
    var map = {
      zh: 'insightsLangZh',
      en: 'insightsLangEn',
      ja: 'insightsLangJa',
    };
    return map[key] ? t(map[key]) : String(key || '—').toUpperCase();
  }

  function normalizeSummary(raw) {
    var src = raw && typeof raw === 'object' ? raw : {};
    var k = src.kpis && typeof src.kpis === 'object' ? src.kpis : src;
    var roomViews = Number(k.roomViews || k.room_views || 0);
    var qrScans = Number(k.qrScans || k.qr_scans || 0);
    var directViews = Number(k.directViews || k.direct_views || 0);
    var shareViews = Number(k.shareViews || k.share_views || 0);
    var uniqueListeners = Number(k.uniqueListeners || k.unique_listeners || 0);
    var uniqueRequesters = Number(k.uniqueRequesters || k.unique_requesters || 0);
    var songsRequested = Number(k.songsRequested || k.songs_requested || 0);
    var songsPlayed = Number(k.songsPlayed || k.songs_played || 0);
    var songsCancelled = Number(k.songsCancelled || k.songs_cancelled || 0);
    var wishlistSubmits = Number(k.wishlistSubmits || k.wishlist_submits || 0);
    var tipOpens = Number(k.tipOpens || k.tip_opens || 0);
    var tipPostRequest = Number(k.tipPostRequest || k.tip_post_request || 0);
    var tipCardViews = Number(k.tipCardViews || k.tip_card_views || 0);
    var threshold = Number(k.sampleThreshold || k.sample_threshold || SAMPLE_MIN);
    var conversionRate = k.conversionRate !== undefined
      ? Number(k.conversionRate)
      : (uniqueListeners > 0 ? uniqueRequesters / uniqueListeners : 0);

    var hourlyMap = {};
    var rawHourly = Array.isArray(src.hourly) ? src.hourly : [];
    for (var i = 0; i < rawHourly.length; i++) {
      var h = Number(rawHourly[i].hour);
      if (h >= 0 && h <= 23) {
        hourlyMap[h] = {
          hour: h,
          views: Number(rawHourly[i].views || 0),
          requests: Number(rawHourly[i].requests || 0),
        };
      }
    }
    var hourly = [];
    for (var hr = 0; hr < 24; hr++) {
      hourly.push(hourlyMap[hr] || { hour: hr, views: 0, requests: 0 });
    }

    return {
      range: src.range || state.range,
      timezone: src.timezone || 'UTC',
      kpis: {
        roomViews: roomViews,
        qrScans: qrScans,
        directViews: directViews,
        shareViews: shareViews,
        uniqueListeners: uniqueListeners,
        uniqueRequesters: uniqueRequesters,
        songsRequested: songsRequested,
        songsPlayed: songsPlayed,
        songsCancelled: songsCancelled,
        wishlistSubmits: wishlistSubmits,
        tipOpens: tipOpens,
        tipPostRequest: tipPostRequest,
        tipCardViews: tipCardViews,
        conversionRate: conversionRate,
        sampleSufficient: uniqueListeners >= threshold,
        sampleThreshold: threshold,
      },
      hourly: hourly,
      topSongs: Array.isArray(src.topSongs) ? src.topSongs.slice(0, 20) : [],
      wishlistGaps: Array.isArray(src.wishlistGaps) ? src.wishlistGaps.slice(0, 10) : [],
      devices: Array.isArray(src.devices) ? src.devices : [],
      locales: Array.isArray(src.locales) ? src.locales : [],
      countries: Array.isArray(src.countries) ? src.countries : [],
    };
  }

  function buildToolbar() {
    var bar = el('div', 'sr-insights-toolbar');

    var rangeGroup = el('div', 'sr-range-group');
    rangeGroup.setAttribute('role', 'tablist');
    var labels = {
      today: 'insightsRangeToday',
      '7d': 'insightsRange7d',
      '30d': 'insightsRange30d',
    };
    for (var i = 0; i < VALID_RANGES.length; i++) {
      (function (rKey) {
        var active = state.range === rKey;
        var btn = el('button', 'sr-range-btn' + (active ? ' active' : ''), t(labels[rKey]));
        btn.type = 'button';
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
        btn.addEventListener('click', function () {
          if (state.range === rKey) return;
          state.range = rKey;
          writeRangeToUrl(rKey, false);
          loadData();
        });
        rangeGroup.appendChild(btn);
      })(VALID_RANGES[i]);
    }
    bar.appendChild(rangeGroup);

    var actions = el('div', 'sr-insights-actions');

    var refreshBtn = el('button', 'sr-action-btn', t('insightsRefresh'));
    refreshBtn.type = 'button';
    refreshBtn.disabled = state.loading;
    refreshBtn.addEventListener('click', function () { loadData(); });
    actions.appendChild(refreshBtn);

    var csvLink = el('a', 'sr-action-link', t('insightsExportCsv'));
    csvLink.href = apiPath('/host/analytics/export?range=' + encodeURIComponent(state.range) + '&format=csv');
    csvLink.setAttribute('download', '');
    actions.appendChild(csvLink);

    var jsonLink = el('a', 'sr-action-link', t('insightsExportJson'));
    jsonLink.href = apiPath('/host/analytics/export?range=' + encodeURIComponent(state.range) + '&format=json');
    jsonLink.setAttribute('download', '');
    actions.appendChild(jsonLink);

    bar.appendChild(actions);
    return bar;
  }

  function buildKpiCard(label, value, sub, guardText) {
    var card = el('div', 'sr-kpi-card');
    var head = el('div', 'sr-kpi-head');
    head.appendChild(el('span', 'sr-kpi-label', label));
    card.appendChild(head);
    card.appendChild(el('div', 'sr-kpi-val tabular', value));
    if (sub) card.appendChild(el('div', 'sr-kpi-sub tabular', sub));
    if (guardText) {
      card.appendChild(el('span', 'sr-status-tag sr-status-tag-accent sr-kpi-guard tabular', guardText));
    }
    return card;
  }

  function buildKpiGrid(summary) {
    var k = summary.kpis;
    var grid = el('div', 'sr-kpi-grid');

    grid.appendChild(buildKpiCard(
      t('insightsKpiViews'),
      String(k.roomViews),
      t('insightsKpiViewsSub', { qr: k.qrScans, direct: k.directViews })
    ));

    grid.appendChild(buildKpiCard(
      t('insightsKpiListeners'),
      String(k.uniqueListeners),
      t('insightsKpiListenersSub', { requesters: k.uniqueRequesters })
    ));

    grid.appendChild(buildKpiCard(
      t('insightsKpiRequests'),
      String(k.songsRequested),
      t('insightsKpiRequestsSub', { played: k.songsPlayed, cancelled: k.songsCancelled })
    ));

    var guard = !k.sampleSufficient
      ? t('insightsSampleGuard', { n: k.uniqueListeners, min: k.sampleThreshold })
      : '';
    grid.appendChild(buildKpiCard(
      t('insightsKpiConversion'),
      formatPct(k.conversionRate),
      t('insightsKpiConversionSub', { requesters: k.uniqueRequesters, listeners: k.uniqueListeners }),
      guard
    ));

    grid.appendChild(buildKpiCard(
      t('insightsKpiTips'),
      String(k.tipOpens),
      t('insightsKpiTipsSub', { modal: k.tipPostRequest, card: k.tipCardViews })
    ));

    grid.appendChild(buildKpiCard(
      t('insightsKpiWishes'),
      String(k.wishlistSubmits),
      t('insightsKpiWishesSub')
    ));

    return grid;
  }

  function buildPeakHoursChart(summary) {
    var card = el('section', 'sr-chart-card');
    var hourly = summary.hourly;

    var peakHour = -1;
    var peakReq = 0;
    var maxVal = 1;
    for (var i = 0; i < hourly.length; i++) {
      if (hourly[i].views > maxVal) maxVal = hourly[i].views;
      if (hourly[i].requests > maxVal) maxVal = hourly[i].requests;
      if (hourly[i].requests > peakReq) {
        peakReq = hourly[i].requests;
        peakHour = hourly[i].hour;
      }
    }

    var head = el('div', 'sr-chart-head');
    var left = el('div', 'sr-chart-meta');
    left.appendChild(el('h3', 'section-title', t('insightsChartTitle')));
    var peakText = peakHour >= 0 && peakReq > 0
      ? t('insightsChartPeak', { hour: (peakHour < 10 ? '0' : '') + peakHour, n: peakReq })
      : t('insightsChartNoPeak');
    left.appendChild(el('span', 'sr-status-tag tabular', peakText));
    left.appendChild(el('span', 'section-meta', t('insightsChartTz', { tz: summary.timezone })));
    head.appendChild(left);

    var legend = el('div', 'sr-chart-legend');
    var items = [
      { cls: 'views', label: t('insightsLegendViews') },
      { cls: 'requests', label: t('insightsLegendRequests') },
      { cls: 'peak', label: t('insightsLegendPeak') },
    ];
    for (var l = 0; l < items.length; l++) {
      var li = el('span', 'sr-legend-item');
      li.appendChild(el('span', 'sr-legend-swatch ' + items[l].cls));
      li.appendChild(el('span', '', items[l].label));
      legend.appendChild(li);
    }
    head.appendChild(legend);
    card.appendChild(head);

    var W = 480;
    var H = 152;
    var padTop = 10;
    var padBottom = 24;
    var plotH = H - padTop - padBottom;
    var colW = W / 24;

    var svg = makeSvg('svg', {
      class: 'sr-chart-svg',
      viewBox: '0 0 ' + W + ' ' + H,
      role: 'img',
      'aria-label': t('insightsChartTitle'),
    });

    // Horizontal reference hairlines
    for (var g = 0; g <= 2; g++) {
      var yLine = padTop + (plotH * g) / 2;
      svg.appendChild(makeSvg('line', {
        class: 'sr-svg-grid',
        x1: 0,
        y1: yLine.toFixed(1),
        x2: W,
        y2: yLine.toFixed(1),
      }));
    }

    var ticks = { 0: true, 4: true, 8: true, 12: true, 16: true, 20: true, 23: true };
    for (var hIdx = 0; hIdx < hourly.length; hIdx++) {
      var entry = hourly[hIdx];
      var xBase = hIdx * colW;
      var barW = Math.max(6, colW - 5);
      var xBar = xBase + (colW - barW) / 2;

      var vHeight = entry.views > 0 ? Math.max(3, (entry.views / maxVal) * plotH) : 0;
      if (vHeight > 0) {
        svg.appendChild(makeSvg('rect', {
          class: 'sr-svg-bar-views',
          x: xBar.toFixed(1),
          y: (padTop + plotH - vHeight).toFixed(1),
          width: barW.toFixed(1),
          height: vHeight.toFixed(1),
          rx: 2,
        }));
      }

      var rHeight = entry.requests > 0 ? Math.max(4, (entry.requests / maxVal) * plotH) : 0;
      if (rHeight > 0) {
        var reqBarW = Math.max(4, barW * 0.62);
        var reqX = xBar + (barW - reqBarW) / 2;
        var isPeak = hIdx === peakHour && peakReq > 0;
        svg.appendChild(makeSvg('rect', {
          class: isPeak ? 'sr-svg-bar-peak' : 'sr-svg-bar-req',
          x: reqX.toFixed(1),
          y: (padTop + plotH - rHeight).toFixed(1),
          width: reqBarW.toFixed(1),
          height: rHeight.toFixed(1),
          rx: 2,
        }));
      }

      if (ticks[hIdx]) {
        var lbl = makeSvg('text', {
          class: 'sr-svg-label',
          x: (xBase + colW / 2).toFixed(1),
          y: String(H - 6),
          'text-anchor': 'middle',
        });
        lbl.textContent = (hIdx < 10 ? '0' : '') + hIdx;
        svg.appendChild(lbl);
      }
    }

    card.appendChild(svg);
    return card;
  }

  function buildTopSongsSection(summary) {
    var frag = global.document.createDocumentFragment();
    var head = el('div', 'section-head');
    head.appendChild(el('h3', 'section-title', t('insightsTopSongsTitle')));
    head.appendChild(el('span', 'section-meta tabular', t('insightsTopSongsMeta', { n: summary.topSongs.length })));
    frag.appendChild(head);

    if (summary.topSongs.length === 0) {
      frag.appendChild(el('div', 'empty', t('insightsTopSongsEmpty')));
      return frag;
    }

    var list = el('div', 'sr-rank-list');
    for (var i = 0; i < summary.topSongs.length; i++) {
      var s = summary.topSongs[i];
      var row = el('div', 'sr-rank-row');

      var left = el('div', 'sr-rank-left');
      left.appendChild(el('span', 'sr-rank-num tabular', String(i + 1)));

      var body = el('div', 'item-body');
      body.appendChild(el('div', 'item-title', s.title || s.titleSnapshot || '—'));
      if (s.artist) {
        body.appendChild(el('div', 'item-sub', s.artist));
      }
      left.appendChild(body);
      row.appendChild(left);

      var metrics = el('div', 'sr-rank-metrics');
      metrics.appendChild(el('span', 'sr-status-tag sr-status-tag-accent tabular', t('insightsSongReqUnit', { n: Number(s.requests || 0) })));
      if (Number(s.played || 0) > 0) {
        metrics.appendChild(el('span', 'sr-status-tag sr-status-tag-ok tabular', t('insightsSongPlayedUnit', { n: Number(s.played) })));
      }
      if (Number(s.cancelled || 0) > 0) {
        metrics.appendChild(el('span', 'sr-status-tag tabular', t('insightsSongCancelUnit', { n: Number(s.cancelled) })));
      }
      row.appendChild(metrics);
      list.appendChild(row);
    }

    frag.appendChild(list);
    return frag;
  }

  function buildWishlistGapsSection(summary) {
    var frag = global.document.createDocumentFragment();
    var head = el('div', 'section-head');
    head.appendChild(el('h3', 'section-title', t('insightsWishGapTitle')));
    head.appendChild(el('span', 'section-meta tabular', t('insightsWishGapMeta', { n: summary.wishlistGaps.length })));
    frag.appendChild(head);

    if (summary.wishlistGaps.length === 0) {
      frag.appendChild(el('div', 'empty', t('insightsWishGapEmpty')));
      return frag;
    }

    var list = el('div', 'sr-rank-list');
    for (var i = 0; i < summary.wishlistGaps.length; i++) {
      (function (w, idx) {
        var row = el('div', 'sr-rank-row');
        var left = el('div', 'sr-rank-left');
        left.appendChild(el('span', 'sr-rank-num tabular', String(idx + 1)));

        var body = el('div', 'item-body');
        body.appendChild(el('div', 'item-title', w.title || '—'));
        if (w.artist) body.appendChild(el('div', 'item-sub', w.artist));
        left.appendChild(body);
        row.appendChild(left);

        var metrics = el('div', 'sr-rank-metrics');
        metrics.appendChild(el('span', 'sr-status-tag tabular', t('insightsWishVotes', { n: Number(w.votes || 1) })));

        var promoted = w.status === 'learning' || w.status === 'learned';
        if (promoted) {
          metrics.appendChild(el('span', 'sr-status-tag sr-status-tag-ok', t('insightsWishPromoted')));
        } else if (state.options && typeof state.options.onPromoteWish === 'function') {
          var promoteBtn = el('button', 'sr-action-btn accent', t('insightsWishPromote'));
          promoteBtn.type = 'button';
          promoteBtn.addEventListener('click', function () {
            promoteBtn.disabled = true;
            Promise.resolve(state.options.onPromoteWish(w)).then(function (ok) {
              if (ok !== false) loadData();
              else promoteBtn.disabled = false;
            }).catch(function () {
              promoteBtn.disabled = false;
            });
          });
          metrics.appendChild(promoteBtn);
        }

        row.appendChild(metrics);
        list.appendChild(row);
      })(summary.wishlistGaps[i], i);
    }

    frag.appendChild(list);
    return frag;
  }

  function buildBarList(rows, labelFn, fillVariant) {
    if (!rows || rows.length === 0) {
      return el('div', 'item-sub', t('insightsBreakdownEmpty'));
    }
    var total = 0;
    for (var i = 0; i < rows.length; i++) {
      total += Number(rows[i].count || 0);
    }
    if (total <= 0) total = 1;

    var list = el('div', 'sr-bar-list');
    for (var j = 0; j < rows.length; j++) {
      var item = rows[j];
      var count = Number(item.count || 0);
      var pct = Math.min(100, Math.round((count / total) * 100));

      var row = el('div', 'sr-bar-row');
      var meta = el('div', 'sr-bar-meta');
      meta.appendChild(el('span', 'sr-bar-name', labelFn(item.key)));
      meta.appendChild(el('span', 'sr-bar-val tabular', count + ' (' + pct + '%)'));
      row.appendChild(meta);

      var track = el('div', 'sr-bar-track');
      var fill = el('div', 'sr-bar-fill' + (fillVariant ? ' ' + fillVariant : ''));
      fill.style.width = pct + '%';
      track.appendChild(fill);
      row.appendChild(track);
      list.appendChild(row);
    }
    return list;
  }

  function buildBreakdownGrid(summary) {
    var grid = el('div', 'sr-split-grid');

    var devCard = el('section', 'card');
    devCard.appendChild(el('h3', 'section-title', t('insightsDevicesTitle')));
    devCard.appendChild(buildBarList(summary.devices, deviceLabel, ''));
    grid.appendChild(devCard);

    var locCard = el('section', 'card');
    locCard.appendChild(el('h3', 'section-title', t('insightsLocalesTitle')));
    locCard.appendChild(buildBarList(summary.locales, localeLabel, 'ok'));

    if (summary.countries.length > 0) {
      var regHead = el('div', 'section-head');
      regHead.appendChild(el('h4', 'section-title', t('insightsRegionSection')));
      locCard.appendChild(regHead);
      locCard.appendChild(buildBarList(summary.countries.slice(0, 6), function (code) {
        return String(code || 'ZZ').toUpperCase();
      }, ''));
    }

    grid.appendChild(locCard);
    return grid;
  }

  function render() {
    var root = state.container;
    if (!root) return;
    root.textContent = '';

    var wrap = el('div', 'sr-insights');
    wrap.appendChild(buildToolbar());

    if (state.loading && !state.data) {
      wrap.appendChild(el('div', 'sr-state-box', t('insightsLoading')));
      root.appendChild(wrap);
      return;
    }

    if (state.error) {
      var errBox = el('div', 'sr-state-box');
      errBox.appendChild(el('span', '', t('insightsError')));
      var retryBtn = el('button', 'sr-action-btn accent', t('insightsRetry'));
      retryBtn.type = 'button';
      retryBtn.addEventListener('click', function () { loadData(); });
      errBox.appendChild(retryBtn);
      wrap.appendChild(errBox);
      root.appendChild(wrap);
      return;
    }

    if (!state.data) {
      wrap.appendChild(el('div', 'sr-state-box', t('insightsEmpty')));
      root.appendChild(wrap);
      return;
    }

    var summary = state.data;
    wrap.appendChild(buildKpiGrid(summary));
    wrap.appendChild(buildPeakHoursChart(summary));
    wrap.appendChild(buildTopSongsSection(summary));
    wrap.appendChild(buildWishlistGapsSection(summary));
    wrap.appendChild(buildBreakdownGrid(summary));

    root.appendChild(wrap);
  }

  function loadData() {
    if (!state.container) return Promise.resolve(null);
    state.loading = true;
    state.error = false;
    state.reqSeq += 1;
    var seq = state.reqSeq;
    render();

    var url = apiPath('/host/analytics/summary?range=' + encodeURIComponent(state.range));
    return global.fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (json) {
      if (seq !== state.reqSeq) return null;
      state.loading = false;
      state.error = false;
      state.data = normalizeSummary(json);
      render();
      return state.data;
    }).catch(function () {
      if (seq !== state.reqSeq) return null;
      state.loading = false;
      state.error = true;
      render();
      return null;
    });
  }

  function handlePopstate() {
    if (!state.container) return;
    var nextRange = readRangeFromUrl();
    if (nextRange !== state.range) {
      state.range = nextRange;
      loadData();
    }
  }

  function mount(containerEl, roomCtx, options) {
    state.container = containerEl || null;
    state.roomCtx = roomCtx || null;
    state.options = options && typeof options === 'object' ? options : {};
    state.range = readRangeFromUrl();

    if (!state.popstateBound) {
      state.popstateBound = true;
      global.addEventListener('popstate', handlePopstate);
    }
    if (!state.langBound && global.SR_I18N && typeof global.SR_I18N.bindSwitcher === 'function') {
      state.langBound = true;
      global.SR_I18N.bindSwitcher(function () { render(); });
    }

    return loadData();
  }

  function refresh() {
    return loadData();
  }

  global.SR_HOST_ANALYTICS = {
    mount: mount,
    refresh: refresh,
  };
})(window);
