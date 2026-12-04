'use strict';

(function () {
  var $ = function (id) { return document.getElementById(id); };
  var I18N = window.SR_I18N;
  var THEME = window.SR_THEME;

  var VALID_TABS = ['rooms', 'billing', 'account'];
  var FALLBACK_COVERS = [
    '/assets/cover-folk.webp',
    '/assets/cover-pop.webp',
    '/assets/cover-rock.webp',
    '/assets/cover-indie.webp',
    '/assets/cover-jp.webp',
    '/assets/cover-en.webp',
  ];
  var CHECKOUT_POLL_INTERVAL_MS = 1500;
  var CHECKOUT_POLL_MAX_MS = 20000;
  var STRIPE_SCRIPT_TIMEOUT_MS = 15000;
  var SESSION_ID_RE = /^cs_(live|test)_[A-Za-z0-9_]+$/;

  var activeTab = 'rooms';
  var activeCurrency = 'cny';
  var user = null;
  var isOwner = false;
  var rooms = [];
  var maxRooms = 1;
  var plans = [];
  var stripeEnabled = false;
  var stripePublishableKey = '';
  var orders = [];
  var templates = [
    { id: 'cn-folk-pop', count: 10 },
    { id: 'en-acoustic', count: 10 },
    { id: 'jp-acoustic', count: 8 },
    { id: 'empty', count: 0 },
  ];

  var selectedRoomId = '';
  var highlightedPlanId = '';
  var pendingReturnSessionId = '';
  var createLocale = 'zh';
  var createTheme = 'light';
  var createTemplate = 'cn-folk-pop';
  var slugTimer = null;
  var slugState = 'idle'; // 'idle' | 'checking' | 'ok' | 'taken' | 'bad'
  var pendingDeleteRoom = null;
  var embeddedCheckoutInstance = null;
  var stripeScriptPromise = null;
  var checkoutPollTimer = null;
  var checkoutPollRunId = 0;
  var toastTimer = null;

  function lookupExtra(key) {
    var lang = I18N ? I18N.getLang() : 'zh';
    var q = window.__SR_I18N_QUEUE;
    if (Array.isArray(q)) {
      for (var i = q.length - 1; i >= 0; i--) {
        if (q[i][lang] && q[i][lang][key] !== undefined) return q[i][lang][key];
        if (q[i].zh && q[i].zh[key] !== undefined) return q[i].zh[key];
      }
    }
    return null;
  }

  function tr(key, vars) {
    var raw = I18N ? I18N.t(key, vars) : key;
    if (raw === key) {
      var alt = lookupExtra(key);
      if (alt !== null) {
        raw = String(alt).replace(/\{(\w+)\}/g, function (_, k) {
          return vars && vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : '';
        });
      }
    }
    return raw;
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function resolveRoomCover(room) {
    if (room && room.isFeaturedRoot) return '/assets/stage-cover.webp';
    var seed = String((room && (room.slug || room.id)) || '0');
    var h = 0;
    for (var i = 0; i < seed.length; i++) {
      h = ((h << 5) - h + seed.charCodeAt(i)) | 0;
    }
    return FALLBACK_COVERS[Math.abs(h) % FALLBACK_COVERS.length];
  }

  function toast(msg, isErr) {
    var t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast show' + (isErr ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast'; }, 2800);
  }

  function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).then(function () {
        toast(tr('toastCopied'));
      }).catch(function () {
        fallbackCopy(text);
      });
    }
    fallbackCopy(text);
    return Promise.resolve();
  }

  function fallbackCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'true');
      ta.className = 'hp-field';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      toast(tr('toastCopied'));
    } catch (_) {
      toast(tr('toastCopyFailed'), true);
    }
  }

  function renderThemeToggle() {
    if (!THEME) return;
    var isDark = THEME.get() === 'dark';
    var sun = $('themeIconSun');
    var moon = $('themeIconMoon');
    if (sun) sun.toggleAttribute('hidden', !isDark);
    if (moon) moon.toggleAttribute('hidden', isDark);
    var btn = $('themeBtn');
    if (btn) btn.setAttribute('aria-label', tr(isDark ? 'themeToggleLight' : 'themeToggleDark'));
  }

  function formatDate(ts) {
    if (!ts) return '—';
    var d = new Date(typeof ts === 'number' && ts < 1e12 ? ts * 1000 : ts);
    if (isNaN(d.getTime())) return '—';
    var y = d.getFullYear();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function formatDateTime(ts) {
    if (!ts) return '—';
    var d = new Date(typeof ts === 'number' && ts < 1e12 ? ts * 1000 : ts);
    if (isNaN(d.getTime())) return '—';
    return formatDate(d.getTime()) + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function normalizeRoom(raw) {
    var r = raw || {};
    var sheetsBytes = Number(r.sheetsBytes !== undefined ? r.sheetsBytes : (r.sheets_bytes || 0));
    var sheetsMb = r.sheetsMb !== undefined ? Number(r.sheetsMb) : Math.round((sheetsBytes / (1024 * 1024)) * 10) / 10;
    return {
      id: String(r.id || r.tenantId || r.slug || ''),
      slug: String(r.slug || ''),
      stageName: String(r.stageName || r.stage_name || r.displayName || r.display_name || r.slug || ''),
      planId: String(r.planId || r.plan_id || 'trial'),
      planName: String(r.planName || r.plan_name || ''),
      status: String(r.effectiveStatus || r.rentalStatus || r.rental_status || r.status || 'trial').toLowerCase(),
      expiresAt: r.expiresAt !== undefined ? r.expiresAt : (r.expires_at !== undefined ? r.expires_at : null),
      songCount: Number(r.songCount !== undefined ? r.songCount : (r.song_count || 0)),
      maxSongs: Number(r.maxSongs !== undefined ? r.maxSongs : (r.max_songs || 50)),
      sheetsMb: sheetsMb,
      maxSheetsMb: Number(r.maxSheetsMb !== undefined ? r.maxSheetsMb : (r.max_sheets_mb || 30)),
      isFeaturedRoot: Boolean(r.isFeaturedRoot || r.is_featured_root),
    };
  }

  function normalizePlan(raw) {
    var p = raw || {};
    return {
      id: String(p.id || ''),
      nameZh: p.name_zh || p.nameZh || p.name || p.id || '',
      nameEn: p.name_en || p.nameEn || p.name || p.id || '',
      nameJa: p.name_ja || p.nameJa || p.nameEn || p.name || p.id || '',
      priceCnyCents: Number(p.price_cny_cents !== undefined ? p.price_cny_cents : (p.priceCnyCents || 0)),
      priceUsdCents: Number(p.price_usd_cents !== undefined ? p.price_usd_cents : (p.priceUsdCents || 0)),
      durationDays: Number(p.duration_days !== undefined ? p.duration_days : (p.durationDays || 0)),
      maxRooms: Number(p.max_rooms !== undefined ? p.max_rooms : (p.maxRooms || 1)),
      maxSongs: Number(p.max_songs !== undefined ? p.max_songs : (p.maxSongs || 50)),
      maxSheetsMb: Number(p.max_sheets_mb !== undefined ? p.max_sheets_mb : (p.maxSheetsMb || 30)),
      allowExport: Boolean(p.allow_analytics_export !== undefined ? p.allow_analytics_export : p.allowAnalyticsExport),
      active: p.active === undefined ? true : Boolean(p.active),
    };
  }

  function planDisplayName(planId, fallbackName) {
    var lang = I18N ? I18N.getLang() : 'zh';
    for (var i = 0; i < plans.length; i++) {
      if (plans[i].id === planId) {
        if (lang === 'en') return plans[i].nameEn || plans[i].nameZh;
        if (lang === 'ja') return plans[i].nameJa || plans[i].nameEn || plans[i].nameZh;
        return plans[i].nameZh || plans[i].nameEn;
      }
    }
    return fallbackName || planId;
  }

  function statusMarkInfo(st) {
    if (st === 'active') return { tone: 'ok', label: tr('statusActive') };
    if (st === 'trial') return { tone: 'accent', label: tr('statusTrial') };
    if (st === 'grace') return { tone: 'accent', label: tr('statusGrace') };
    if (st === 'suspended') return { tone: 'closed', label: tr('statusSuspended') };
    return { tone: 'closed', label: tr('statusExpired') };
  }

  function makeStatusMark(tone, label) {
    var wrap = el('span', 'status-mark is-' + tone);
    var dot = el('span', 'status-dot is-' + tone);
    dot.setAttribute('aria-hidden', 'true');
    wrap.appendChild(dot);
    wrap.appendChild(el('span', '', label));
    return wrap;
  }

  function formatExpirySummary(room) {
    if (!room.expiresAt) return tr('portalExpiryLifetime');
    var expMs = room.expiresAt < 1e12 ? room.expiresAt * 1000 : room.expiresAt;
    var diffDays = Math.ceil((expMs - Date.now()) / 86400000);
    var base = tr('portalExpiryDate', { date: formatDate(expMs) });
    if (diffDays > 0 && diffDays <= 3650) {
      return base + ' · ' + tr('portalDaysLeft', { n: diffDays });
    }
    return base;
  }

  function formatCompactExpiry(room) {
    if (!room.expiresAt) return tr('portalExpiryLifetime');
    var expMs = room.expiresAt < 1e12 ? room.expiresAt * 1000 : room.expiresAt;
    var diffDays = Math.ceil((expMs - Date.now()) / 86400000);
    if (diffDays > 0 && diffDays <= 3650) {
      return tr('portalDaysLeft', { n: diffDays });
    }
    return tr('portalExpiryDate', { date: formatDate(expMs) });
  }

  function defaultCurrencyForLocale() {
    var lang = I18N ? I18N.getLang() : 'zh';
    return lang === 'zh' ? 'cny' : 'usd';
  }

  function readUrlState() {
    var params = new URLSearchParams(window.location.search);
    var t = (params.get('tab') || '').toLowerCase();
    activeTab = VALID_TABS.indexOf(t) !== -1 ? t : 'rooms';
    var rm = params.get('room') || '';
    if (rm) selectedRoomId = rm;
    highlightedPlanId = params.get('plan') || '';

    var cur = (params.get('currency') || '').toLowerCase();
    if (cur === 'cny' || cur === 'usd') {
      activeCurrency = cur;
    } else {
      activeCurrency = defaultCurrencyForLocale();
    }

    var sid = (params.get('session_id') || '').trim();
    if (SESSION_ID_RE.test(sid)) {
      pendingReturnSessionId = sid;
      activeTab = 'billing';
    } else if (params.get('checkout') === 'success') {
      activeTab = 'billing';
      showCheckoutBanner(tr('checkoutReturnBanner'), 'warn');
    }
  }

  function syncUrl(push) {
    try {
      var u = new URL(window.location.href);
      u.searchParams.set('tab', activeTab);
      if (activeTab === 'billing') {
        if (selectedRoomId) u.searchParams.set('room', selectedRoomId);
        else u.searchParams.delete('room');
        u.searchParams.set('currency', activeCurrency);
      } else {
        u.searchParams.delete('room');
        u.searchParams.delete('currency');
      }
      var nextUrl = u.pathname + u.search + u.hash;
      if (push) window.history.pushState({ tab: activeTab, room: selectedRoomId, currency: activeCurrency }, '', nextUrl);
      else window.history.replaceState({ tab: activeTab, room: selectedRoomId, currency: activeCurrency }, '', nextUrl);
    } catch (_) {}
  }

  function clearReturnQueryParams() {
    try {
      var u = new URL(window.location.href);
      u.searchParams.delete('checkout');
      u.searchParams.delete('session_id');
      window.history.replaceState({ tab: activeTab, room: selectedRoomId, currency: activeCurrency }, '', u.pathname + u.search + u.hash);
    } catch (_) {}
  }

  function syncCurrencyButtons() {
    var btns = document.querySelectorAll('#billingCurrencySwitch .seg-btn');
    for (var i = 0; i < btns.length; i++) {
      var isAct = btns[i].getAttribute('data-currency') === activeCurrency;
      btns[i].classList.toggle('active', isAct);
      btns[i].setAttribute('aria-selected', isAct ? 'true' : 'false');
    }
  }

  function setCurrency(next, push) {
    activeCurrency = next === 'usd' ? 'usd' : 'cny';
    syncCurrencyButtons();
    if (push !== null) syncUrl(!!push);
    renderPassCards();
  }

  function setTab(next, push) {
    if (VALID_TABS.indexOf(next) === -1) next = 'rooms';
    activeTab = next;
    var btns = document.querySelectorAll('#portalTabs .tab');
    for (var i = 0; i < btns.length; i++) {
      var act = btns[i].getAttribute('data-tab') === activeTab;
      btns[i].classList.toggle('active', act);
      btns[i].setAttribute('aria-selected', act ? 'true' : 'false');
    }
    for (var j = 0; j < VALID_TABS.length; j++) {
      var pane = $('tab-' + VALID_TABS[j]);
      if (pane) pane.hidden = VALID_TABS[j] !== activeTab;
    }
    if (push !== null) syncUrl(!!push);
    if (activeTab === 'billing') {
      renderBillingTab();
      loadOrders();
    } else if (activeTab === 'account') {
      renderAccountTab();
    }
  }

  function showCheckoutBanner(msg, kind) {
    var banner = $('checkoutReturnBanner');
    if (!banner) return;
    if (!msg) {
      banner.hidden = true;
      banner.textContent = '';
      banner.className = 'auth-status-banner';
      return;
    }
    banner.hidden = false;
    banner.textContent = msg;
    banner.className = 'auth-status-banner ' + (kind === 'ok' ? 'is-ok' : kind === 'err' ? 'is-error' : 'is-warn');
  }

  function showCheckoutError(msg) {
    var box = $('checkoutErrorBox');
    if (!box) return;
    if (!msg) {
      box.hidden = true;
      box.textContent = '';
      return;
    }
    box.hidden = false;
    box.textContent = msg;
  }

  function renderRoomsTab() {
    var grid = $('roomGrid');
    var empty = $('roomsEmpty');
    var countEl = $('roomsTabCount');
    var quotaSub = $('roomsQuotaSub');
    if (!grid) return;

    while (grid.firstChild) grid.removeChild(grid.firstChild);

    if (countEl) {
      countEl.hidden = rooms.length === 0;
      countEl.textContent = String(rooms.length);
    }
    if (quotaSub) {
      quotaSub.textContent = tr('portalRoomsSub', { used: rooms.length, max: Math.max(maxRooms, rooms.length) });
    }

    if (rooms.length === 0) {
      empty.hidden = false;
      return;
    }
    empty.hidden = true;

    for (var i = 0; i < rooms.length; i++) {
      (function (room) {
        var card = el('article', 'room-card');

        // Visual NetEase Room Cover Header
        var coverRow = el('div', 'room-cover-row');

        var sleeve = el('div', 'room-cover-sleeve');
        sleeve.setAttribute('aria-hidden', 'true');
        sleeve.appendChild(el('div', 'room-cover-disc'));
        var coverImg = document.createElement('img');
        coverImg.className = 'room-cover-img';
        coverImg.src = resolveRoomCover(room);
        coverImg.alt = '';
        coverImg.width = 76;
        coverImg.height = 76;
        coverImg.loading = 'lazy';
        coverImg.decoding = 'async';
        sleeve.appendChild(coverImg);
        coverRow.appendChild(sleeve);

        var titleCol = el('div', 'room-title-col');
        titleCol.appendChild(el('h3', 'room-name', room.stageName || room.slug));
        titleCol.appendChild(el('p', 'room-slug-line mono', '/r/' + room.slug));

        var st = statusMarkInfo(room.status);
        var statusLine = el('div', 'room-status-line tabular');
        statusLine.appendChild(makeStatusMark(st.tone, st.label));
        statusLine.appendChild(el('span', 'meta-sep', '·'));
        statusLine.appendChild(el('span', '', formatCompactExpiry(room)));
        titleCol.appendChild(statusLine);

        coverRow.appendChild(titleCol);
        card.appendChild(coverRow);

        // Compact 2-Column Quota Strip
        var quotaRow = el('div', 'quota-row');

        var songPct = room.maxSongs > 0 ? Math.min(100, Math.round((room.songCount / room.maxSongs) * 100)) : 0;
        var songWrap = el('div', 'quota-mini');
        var songHead = el('div', 'quota-meter-head tabular');
        songHead.appendChild(el('span', '', tr('portalSongsQuota')));
        songHead.appendChild(el('span', '', room.songCount + '/' + room.maxSongs));
        songWrap.appendChild(songHead);
        var songTrack = el('div', 'quota-track');
        var songFill = el('div', 'quota-fill' + (songPct >= 95 ? ' is-danger' : songPct <= 70 ? ' is-ok' : ''));
        songFill.style.width = songPct + '%';
        songTrack.appendChild(songFill);
        songWrap.appendChild(songTrack);
        quotaRow.appendChild(songWrap);

        var sheetPct = room.maxSheetsMb > 0 ? Math.min(100, Math.round((room.sheetsMb / room.maxSheetsMb) * 100)) : 0;
        var sheetWrap = el('div', 'quota-mini');
        var sheetHead = el('div', 'quota-meter-head tabular');
        sheetHead.appendChild(el('span', '', tr('portalSheetsQuota')));
        sheetHead.appendChild(el('span', '', room.sheetsMb + '/' + room.maxSheetsMb + ' MB'));
        sheetWrap.appendChild(sheetHead);
        var sheetTrack = el('div', 'quota-track');
        var sheetFill = el('div', 'quota-fill' + (sheetPct >= 95 ? ' is-danger' : sheetPct <= 70 ? ' is-ok' : ''));
        sheetFill.style.width = sheetPct + '%';
        sheetTrack.appendChild(sheetFill);
        sheetWrap.appendChild(sheetTrack);
        quotaRow.appendChild(sheetWrap);

        card.appendChild(quotaRow);

        // Lifecycle notice
        if (room.status === 'grace' || room.status === 'expired' || room.status === 'suspended') {
          var notice = el('div', 'room-notice ' + (room.status === 'grace' ? 'is-grace' : 'is-expired'));
          var nKey = room.status === 'grace'
            ? 'portalGraceNotice'
            : room.status === 'suspended'
              ? 'portalSuspendedNotice'
              : 'portalExpiredNotice';
          notice.appendChild(el('span', '', tr(nKey)));
          card.appendChild(notice);
        }

        // Clean Actions: primary button pair + quiet hairline utility links
        var acts = el('div', 'room-actions');

        var primaryRow = el('div', 'room-actions-primary');
        var hostLink = el('a', 'btn btn-primary room-act-btn', tr('portalOpenHost'));
        hostLink.href = '/r/' + encodeURIComponent(room.slug) + '/host';
        primaryRow.appendChild(hostLink);

        var audLink = el('a', 'btn btn-ghost room-act-btn', tr('portalOpenAudience'));
        audLink.href = '/r/' + encodeURIComponent(room.slug);
        audLink.target = '_blank';
        audLink.rel = 'noopener';
        primaryRow.appendChild(audLink);
        acts.appendChild(primaryRow);

        var utilRow = el('div', 'room-actions-util');
        var copyBtn = el('button', 'text-link-btn room-util-link', tr('portalCopyLink'));
        copyBtn.type = 'button';
        copyBtn.addEventListener('click', function () {
          copyText(window.location.origin + '/r/' + room.slug);
        });
        utilRow.appendChild(copyBtn);

        var renewBtn = el('button', 'text-link-btn room-util-link is-accent', tr('portalRenewRoom'));
        renewBtn.type = 'button';
        renewBtn.addEventListener('click', function () {
          selectedRoomId = room.id;
          setTab('billing', true);
        });
        utilRow.appendChild(renewBtn);

        if (!room.isFeaturedRoot) {
          var delBtn = el('button', 'text-link-btn room-util-link is-danger', tr('portalDeleteRoom'));
          delBtn.type = 'button';
          delBtn.addEventListener('click', function () { openDeleteModal(room); });
          utilRow.appendChild(delBtn);
        }

        acts.appendChild(utilRow);
        card.appendChild(acts);
        grid.appendChild(card);
      })(rooms[i]);
    }
  }

  function findSelectedRoom() {
    for (var i = 0; i < rooms.length; i++) {
      if (rooms[i].id === selectedRoomId || rooms[i].slug === selectedRoomId) return rooms[i];
    }
    if (rooms.length > 0) {
      selectedRoomId = rooms[0].id;
      return rooms[0];
    }
    return null;
  }

  function formatMoney(cents, currency) {
    var val = Number(cents || 0) / 100;
    var num = Number.isInteger(val) ? String(val) : val.toFixed(2);
    var cur = String(currency || 'CNY').toUpperCase();
    if (cur === 'USD') return '$' + num;
    if (cur === 'CNY') return '\u00a5' + num;
    return cur + ' ' + num;
  }

  function svgCheckIcon() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'icon icon-sm pass-spec-icon');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    var poly = document.createElementNS(ns, 'polyline');
    poly.setAttribute('points', '20 6 9 17 4 12');
    svg.appendChild(poly);
    return svg;
  }

  function renderBillingTab() {
    var sel = $('billingRoomSelect');
    var metaBox = $('billingRoomMeta');
    var noRooms = $('billingNoRoomsMsg');
    if (!sel) return;

    var isWeChat = /MicroMessenger/i.test(navigator.userAgent || '');
    $('wechatNoticeBanner').hidden = !isWeChat;

    syncCurrencyButtons();
    while (sel.firstChild) sel.removeChild(sel.firstChild);
    while (metaBox.firstChild) metaBox.removeChild(metaBox.firstChild);

    if (rooms.length === 0) {
      sel.disabled = true;
      noRooms.hidden = false;
      $('redeemSubmitBtn').disabled = true;
    } else {
      sel.disabled = false;
      noRooms.hidden = true;
      $('redeemSubmitBtn').disabled = false;

      var current = findSelectedRoom();
      for (var i = 0; i < rooms.length; i++) {
        var opt = document.createElement('option');
        opt.value = rooms[i].id;
        opt.textContent = (rooms[i].stageName || rooms[i].slug) + ' (/r/' + rooms[i].slug + ')';
        if (current && rooms[i].id === current.id) opt.selected = true;
        sel.appendChild(opt);
      }

      if (current) {
        var st = statusMarkInfo(current.status);
        metaBox.appendChild(makeStatusMark(st.tone, st.label));
        metaBox.appendChild(el('span', 'meta-sep', '·'));
        metaBox.appendChild(el('span', 'tabular', planDisplayName(current.planId, current.planName)));
        metaBox.appendChild(el('span', 'meta-sep', '·'));
        metaBox.appendChild(el('span', 'tabular', formatExpirySummary(current)));
      }
    }

    renderPassCards();
  }

  function renderPassCards() {
    var grid = $('passGrid');
    var disabledNote = $('passesOnlineDisabledNote');
    if (!grid) return;
    while (grid.firstChild) grid.removeChild(grid.firstChild);

    disabledNote.hidden = stripeEnabled;

    var paidPasses = plans.filter(function (p) {
      if (!p.active) return false;
      return p.id === 'pass_30d' || p.id === 'pass_90d' || p.id === 'pass_365d' ||
        (p.id !== 'trial' && p.id !== 'lifetime' && (p.priceCnyCents > 0 || p.priceUsdCents > 0));
    });

    var order = ['pass_30d', 'pass_90d', 'pass_365d'];
    paidPasses.sort(function (a, b) {
      var ia = order.indexOf(a.id);
      var ib = order.indexOf(b.id);
      if (ia === -1 && ib === -1) return a.durationDays - b.durationDays;
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });

    for (var i = 0; i < paidPasses.length; i++) {
      (function (plan) {
        var isHi = highlightedPlanId ? plan.id === highlightedPlanId : plan.id === 'pass_90d';
        var card = el('article', 'pass-card' + (isHi ? ' is-highlighted' : ''));

        var head = el('div', 'pass-head');
        head.appendChild(el('h4', 'pass-name', planDisplayName(plan.id, plan.nameEn)));
        head.appendChild(el('p', 'pass-duration tabular', tr('planDaysLabel', { days: plan.durationDays })));
        card.appendChild(head);

        var primaryPrice = activeCurrency === 'usd'
          ? formatMoney(plan.priceUsdCents, 'USD')
          : formatMoney(plan.priceCnyCents, 'CNY');
        var altPrice = activeCurrency === 'usd'
          ? formatMoney(plan.priceCnyCents, 'CNY')
          : formatMoney(plan.priceUsdCents, 'USD');

        var priceRow = el('div', 'pass-price-row tabular');
        priceRow.appendChild(el('span', 'pass-price-main', primaryPrice));
        priceRow.appendChild(el('span', 'pass-price-sub', altPrice));
        card.appendChild(priceRow);

        var specs = el('ul', 'pass-specs');
        var items = [
          tr('planSpecRooms', { n: plan.maxRooms }),
          tr('planSpecSongs', { n: plan.maxSongs }),
          tr('planSpecSheets', { n: plan.maxSheetsMb }),
          tr(plan.allowExport ? 'planSpecExportYes' : 'planSpecExportNo'),
        ];
        for (var s = 0; s < items.length; s++) {
          var li = el('li', 'pass-spec-item');
          li.appendChild(svgCheckIcon());
          li.appendChild(el('span', '', items[s]));
          specs.appendChild(li);
        }
        card.appendChild(specs);

        if (stripeEnabled) {
          var btn = el('button', 'btn ' + (isHi ? 'btn-primary' : 'btn-ghost') + ' full-width pass-cta', tr('passPayBtn'));
          btn.type = 'button';
          btn.disabled = rooms.length === 0;
          btn.addEventListener('click', function () { startCheckout(plan, btn); });
          card.appendChild(btn);
        }

        grid.appendChild(card);
      })(paidPasses[i]);
    }
  }

  function destroyEmbeddedCheckout() {
    if (embeddedCheckoutInstance && typeof embeddedCheckoutInstance.destroy === 'function') {
      try { embeddedCheckoutInstance.destroy(); } catch (_) {}
    }
    embeddedCheckoutInstance = null;
    var mount = $('embeddedCheckoutMount');
    if (mount) {
      while (mount.firstChild) mount.removeChild(mount.firstChild);
    }
    var box = $('embeddedCheckoutBox');
    if (box) box.hidden = true;
  }

  function loadPaymentScript(scriptUrl) {
    if (typeof window.Stripe === 'function') {
      return Promise.resolve(window.Stripe);
    }
    if (stripeScriptPromise) {
      return stripeScriptPromise;
    }
    stripeScriptPromise = new Promise(function (resolve, reject) {
      if (!scriptUrl || scriptUrl.indexOf('https://') !== 0) {
        stripeScriptPromise = null;
        reject(new Error('invalid_script_url'));
        return;
      }
      var s = document.createElement('script');
      s.src = scriptUrl;
      s.async = true;
      var done = false;
      var timer = setTimeout(function () {
        if (!done) {
          done = true;
          stripeScriptPromise = null;
          reject(new Error('script_timeout'));
        }
      }, STRIPE_SCRIPT_TIMEOUT_MS);
      s.onload = function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (typeof window.Stripe === 'function') {
          resolve(window.Stripe);
        } else {
          stripeScriptPromise = null;
          reject(new Error('stripe_missing'));
        }
      };
      s.onerror = function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        stripeScriptPromise = null;
        reject(new Error('script_error'));
      };
      document.head.appendChild(s);
    });
    return stripeScriptPromise;
  }

  function stopCheckoutPoll() {
    checkoutPollRunId += 1;
    clearTimeout(checkoutPollTimer);
    checkoutPollTimer = null;
  }

  function pollCheckoutStatus(sessionId) {
    var cleanSid = String(sessionId || '').trim();
    if (!SESSION_ID_RE.test(cleanSid)) return;

    stopCheckoutPoll();
    var runId = checkoutPollRunId;
    var deadline = Date.now() + CHECKOUT_POLL_MAX_MS;

    showCheckoutError('');
    showCheckoutBanner(tr('checkoutReturnBanner'), 'warn');

    function tick() {
      if (runId !== checkoutPollRunId) return;
      fetch('/api/account/checkout/status?session_id=' + encodeURIComponent(cleanSid), { credentials: 'same-origin' })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (data) {
            return { ok: res.ok, status: res.status, data: data };
          });
        })
        .then(function (r) {
          if (runId !== checkoutPollRunId) return;

          if (r.ok && r.data && r.data.fulfilled === true) {
            stopCheckoutPoll();
            clearReturnQueryParams();
            var confirmedExpiry = r.data.room
              ? formatExpirySummary(normalizeRoom(r.data.room))
              : tr('portalExpiryLifetime');
            var doneMsg = tr('checkoutConfirmedBanner', { expiry: confirmedExpiry });
            showCheckoutBanner(doneMsg, 'ok');
            toast(doneMsg);
            Promise.all([loadRooms(), loadOrders()]);
            return;
          }

          if (r.ok && r.data && r.data.stripeStatus === 'expired') {
            stopCheckoutPoll();
            clearReturnQueryParams();
            showCheckoutBanner('', '');
            showCheckoutError(tr('checkoutErrUnavailable'));
            return;
          }

          if (r.status === 400 || r.status === 403 || r.status === 404) {
            stopCheckoutPoll();
            clearReturnQueryParams();
            showCheckoutBanner('', '');
            return;
          }

          if (Date.now() < deadline) {
            checkoutPollTimer = setTimeout(tick, CHECKOUT_POLL_INTERVAL_MS);
          } else {
            stopCheckoutPoll();
            showCheckoutBanner(tr('checkoutPendingTimeout'), 'warn');
            Promise.all([loadRooms(), loadOrders()]);
          }
        })
        .catch(function () {
          if (runId !== checkoutPollRunId) return;
          if (Date.now() < deadline) {
            checkoutPollTimer = setTimeout(tick, CHECKOUT_POLL_INTERVAL_MS);
          } else {
            stopCheckoutPoll();
            showCheckoutBanner(tr('checkoutPendingTimeout'), 'warn');
          }
        });
    }

    tick();
  }

  function startCheckout(plan, btn) {
    var target = findSelectedRoom();
    if (!target) {
      toast(tr('billingNoRooms'), true);
      return;
    }
    var origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = tr('passCheckoutLoading');
    showCheckoutError('');
    destroyEmbeddedCheckout();

    fetch('/api/account/checkout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: target.id,
        planId: plan.id,
        currency: activeCurrency,
      }),
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          return { ok: res.ok, data: data };
        });
      })
      .then(function (r) {
        if (!r.ok) {
          var errMsg = (r.data && r.data.message) || tr('checkoutErrUnavailable');
          showCheckoutError(errMsg);
          toast(errMsg, true);
          return;
        }
        var d = r.data || {};
        var pk = d.publishableKey || stripePublishableKey;
        var sessionId = String(d.sessionId || '');
        if (!d.clientSecret || !pk) {
          showCheckoutError(tr('checkoutRetryHint'));
          toast(tr('checkoutErrUnavailable'), true);
          return;
        }

        // Strict Embedded Checkout mount (lazy-load js.stripe.com/v3/ with 15s China-4G timeout; zero redirect fallback)
        var scriptUrl = d.stripeJsUrl || 'https://js.stripe.com/v3/';
        return loadPaymentScript(scriptUrl)
          .then(function (StripeCtor) {
            var stripeObj = StripeCtor(pk);
            return stripeObj.initEmbeddedCheckout({
              clientSecret: d.clientSecret,
              onComplete: function () {
                destroyEmbeddedCheckout();
                if (SESSION_ID_RE.test(sessionId)) {
                  pollCheckoutStatus(sessionId);
                } else {
                  showCheckoutBanner(tr('checkoutReturnBanner'), 'warn');
                  Promise.all([loadRooms(), loadOrders()]);
                }
              },
            });
          })
          .then(function (checkout) {
            embeddedCheckoutInstance = checkout;
            showCheckoutError('');
            $('embeddedCheckoutBox').hidden = false;
            checkout.mount('#embeddedCheckoutMount');
            var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            $('embeddedCheckoutBox').scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
          })
          .catch(function () {
            destroyEmbeddedCheckout();
            showCheckoutError(tr('checkoutRetryHint'));
            toast(tr('checkoutErrUnavailable'), true);
          });
      })
      .catch(function () {
        showCheckoutError(tr('checkoutRetryHint'));
        toast(tr('authErrNetwork'), true);
      })
      .finally(function () {
        btn.disabled = false;
        btn.textContent = origText;
      });
  }

  function renderOrders() {
    var wrap = $('ordersTableWrap');
    var tbody = $('ordersTbody');
    var empty = $('ordersEmpty');
    if (!tbody) return;
    while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

    if (!orders || orders.length === 0) {
      wrap.hidden = true;
      empty.hidden = false;
      return;
    }
    wrap.hidden = false;
    empty.hidden = true;

    for (var i = 0; i < orders.length; i++) {
      var o = orders[i] || {};
      var row = document.createElement('tr');
      row.appendChild(el('td', 'tabular cell-muted', formatDateTime(o.createdAt || o.created_at)));
      row.appendChild(el('td', 'mono', o.tenantSlug || o.tenant_slug || o.tenantId || o.tenant_id || '—'));
      row.appendChild(el('td', '', planDisplayName(o.planId || o.plan_id || '')));

      var prov = String(o.provider || 'redeem').toLowerCase();
      var provKey = prov === 'stripe' ? 'channelStripe' : prov === 'manual' ? 'channelManual' : 'channelRedeem';
      row.appendChild(el('td', '', tr(provKey)));

      var amtCents = Number(o.amountCents !== undefined ? o.amountCents : (o.amount_cents || 0));
      row.appendChild(el('td', 'tabular', amtCents > 0 ? formatMoney(amtCents, o.currency) : '—'));

      var stCell = document.createElement('td');
      var st = String(o.status || 'paid').toLowerCase();
      var tone = st === 'paid' ? 'ok' : st === 'pending' ? 'accent' : 'closed';
      var stKey = st === 'paid'
        ? 'orderStatusPaid'
        : st === 'pending'
          ? 'orderStatusPending'
          : st === 'refunded'
            ? 'orderStatusRefunded'
            : 'orderStatusFailed';
      stCell.appendChild(makeStatusMark(tone, tr(stKey)));
      row.appendChild(stCell);
      tbody.appendChild(row);
    }
  }

  function renderAccountTab() {
    if (!user) return;
    $('accName').textContent = user.name || user.displayName || '—';
    $('accEmail').textContent = user.email || '—';
    $('accRole').textContent = tr(isOwner ? 'accountRoleOwner' : 'accountRoleSinger');
    $('accCreated').textContent = formatDate(user.createdAt || user.created_at);
  }

  // Create Room Modal helpers
  function templateMeta(tpl) {
    var id = tpl.id || '';
    if (id === 'cn-folk-pop') return { title: tr('tplCnTitle'), desc: tr('tplCnDesc') };
    if (id === 'en-acoustic') return { title: tr('tplEnTitle'), desc: tr('tplEnDesc') };
    if (id === 'jp-acoustic') return { title: tr('tplJpTitle'), desc: tr('tplJpDesc') };
    if (id === 'empty') return { title: tr('tplEmptyTitle'), desc: tr('tplEmptyDesc') };
    return { title: tpl.name || id, desc: tpl.description || '' };
  }

  function renderTemplates() {
    var grid = $('templateGrid');
    if (!grid) return;
    while (grid.firstChild) grid.removeChild(grid.firstChild);
    for (var i = 0; i < templates.length; i++) {
      (function (tpl) {
        var meta = templateMeta(tpl);
        var btn = el('button', 'template-option' + (tpl.id === createTemplate ? ' active' : ''));
        btn.type = 'button';
        btn.setAttribute('aria-pressed', tpl.id === createTemplate ? 'true' : 'false');
        btn.appendChild(el('span', 'template-option-title', meta.title));
        var cnt = Number(tpl.songCount !== undefined ? tpl.songCount : (tpl.count || 0));
        var sub = cnt > 0 ? tr('tplSongsCount', { n: cnt }) : meta.desc;
        btn.appendChild(el('span', 'template-option-meta', sub));
        btn.addEventListener('click', function () {
          createTemplate = tpl.id;
          renderTemplates();
        });
        grid.appendChild(btn);
      })(templates[i]);
    }
  }

  function updateSlugStatus(state, slug) {
    slugState = state;
    var line = $('slugStatusLine');
    if (!line) return;
    line.className = 'slug-status-line';
    if (state === 'checking') {
      line.textContent = tr('createRoomSlugChecking');
    } else if (state === 'ok') {
      line.classList.add('is-ok');
      line.textContent = tr('createRoomSlugAvail', { url: window.location.origin + '/r/' + slug });
    } else if (state === 'taken') {
      line.classList.add('is-err');
      line.textContent = tr('createRoomSlugTaken');
    } else if (state === 'bad') {
      line.classList.add('is-err');
      line.textContent = tr('createRoomSlugBad');
    } else {
      line.textContent = tr('createRoomSlugHint');
    }
  }

  function scheduleSlugCheck() {
    clearTimeout(slugTimer);
    var raw = $('newRoomSlug').value.trim().toLowerCase();
    if (!raw) {
      updateSlugStatus('idle', '');
      return;
    }
    if (!/^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/.test(raw) || raw.indexOf('--') !== -1) {
      updateSlugStatus('bad', raw);
      return;
    }
    updateSlugStatus('checking', raw);
    slugTimer = setTimeout(function () {
      fetch('/api/account/slug-check?slug=' + encodeURIComponent(raw), { credentials: 'same-origin' })
        .then(function (res) { return res.json().catch(function () { return {}; }); })
        .then(function (data) {
          if ($('newRoomSlug').value.trim().toLowerCase() !== raw) return;
          if (data && data.available) updateSlugStatus('ok', raw);
          else updateSlugStatus('taken', raw);
        })
        .catch(function () {
          updateSlugStatus('idle', raw);
        });
    }, 300);
  }

  function openCreateModal() {
    $('newRoomSlug').value = '';
    $('newRoomStageName').value = '';
    createLocale = I18N ? I18N.getLang() : 'zh';
    createTheme = THEME ? THEME.get() : 'light';
    createTemplate = createLocale === 'en' ? 'en-acoustic' : createLocale === 'ja' ? 'jp-acoustic' : 'cn-folk-pop';
    syncCreateSegmentControls();
    renderTemplates();
    updateSlugStatus('idle', '');
    $('createRoomMask').classList.add('show');
    setTimeout(function () { $('newRoomSlug').focus(); }, 60);
  }

  function closeCreateModal() {
    $('createRoomMask').classList.remove('show');
  }

  function syncCreateSegmentControls() {
    var lBtns = document.querySelectorAll('#newRoomLocaleSeg .seg-btn');
    for (var i = 0; i < lBtns.length; i++) {
      var act = lBtns[i].getAttribute('data-locale') === createLocale;
      lBtns[i].classList.toggle('active', act);
      lBtns[i].setAttribute('aria-checked', act ? 'true' : 'false');
    }
    var tBtns = document.querySelectorAll('#newRoomThemeSeg .seg-btn');
    for (var j = 0; j < tBtns.length; j++) {
      var tAct = tBtns[j].getAttribute('data-theme-choice') === createTheme;
      tBtns[j].classList.toggle('active', tAct);
      tBtns[j].setAttribute('aria-checked', tAct ? 'true' : 'false');
    }
  }

  function openDeleteModal(room) {
    pendingDeleteRoom = room;
    $('deleteRoomWarnText').textContent = tr('deleteRoomWarn', { slug: room.slug });
    $('deleteConfirmSlugLabel').textContent = tr('deleteRoomConfirmLabel', { slug: room.slug });
    $('deleteConfirmSlugInput').value = '';
    $('deleteConfirmSlugInput').setAttribute('placeholder', room.slug);
    $('deleteRoomMask').classList.add('show');
  }

  function closeDeleteModal() {
    pendingDeleteRoom = null;
    $('deleteRoomMask').classList.remove('show');
  }

  function signOut() {
    stopCheckoutPoll();
    fetch('/api/auth/sign-out', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
      .catch(function () {})
      .finally(function () {
        window.location.assign('/login');
      });
  }

  // Data loaders
  function loadRooms() {
    return fetch('/api/account/rooms', { credentials: 'same-origin' })
      .then(function (res) {
        if (res.status === 401) {
          window.location.assign('/login?next=' + encodeURIComponent(window.location.pathname + window.location.search));
          return null;
        }
        return res.json();
      })
      .then(function (data) {
        if (!data) return;
        var list = Array.isArray(data) ? data : (Array.isArray(data.rooms) ? data.rooms : []);
        rooms = list.map(normalizeRoom);
        if (data.maxRooms !== undefined) maxRooms = Number(data.maxRooms) || 1;
        else if (data.max_rooms !== undefined) maxRooms = Number(data.max_rooms) || 1;
        renderRoomsTab();
        if (activeTab === 'billing') renderBillingTab();
      })
      .catch(function () {});
  }

  function loadPlans() {
    return fetch('/api/plans', { credentials: 'same-origin' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) {
        if (!data) return;
        var list = Array.isArray(data) ? data : (Array.isArray(data.plans) ? data.plans : []);
        plans = list.map(normalizePlan);
        stripeEnabled = Boolean(data && data.stripeEnabled);
        stripePublishableKey = String((data && data.stripePublishableKey) || '');
        renderRoomsTab();
        if (activeTab === 'billing') renderBillingTab();
      })
      .catch(function () {});
  }

  function loadTemplates() {
    return fetch('/api/templates', { credentials: 'same-origin' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) {
        var list = Array.isArray(data) ? data : (Array.isArray(data && data.templates) ? data.templates : []);
        if (list.length > 0) {
          var hasEmpty = list.some(function (t) { return t.id === 'empty'; });
          templates = hasEmpty ? list : list.concat([{ id: 'empty', count: 0 }]);
        }
      })
      .catch(function () {});
  }

  function loadOrders() {
    return fetch('/api/account/orders', { credentials: 'same-origin' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) {
        orders = Array.isArray(data) ? data : (Array.isArray(data && data.orders) ? data.orders : []);
        renderOrders();
      })
      .catch(function () {});
  }

  function applyI18n() {
    if (I18N && typeof I18N.applyDom === 'function') {
      I18N.applyDom('portal');
    }
    var nodes = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].textContent = tr(nodes[i].getAttribute('data-i18n'));
    }
    var phs = document.querySelectorAll('[data-i18n-placeholder]');
    for (var j = 0; j < phs.length; j++) {
      phs[j].setAttribute('placeholder', tr(phs[j].getAttribute('data-i18n-placeholder')));
    }
    document.title = tr('portalPageTitle');
    renderThemeToggle();
    renderRoomsTab();
    renderBillingTab();
    renderOrders();
    renderAccountTab();
    renderTemplates();
  }

  // Event bindings
  var tabBtns = document.querySelectorAll('#portalTabs .tab');
  for (var i = 0; i < tabBtns.length; i++) {
    (function (btn) {
      btn.addEventListener('click', function () {
        setTab(btn.getAttribute('data-tab'), true);
      });
    })(tabBtns[i]);
  }

  var currBtns = document.querySelectorAll('#billingCurrencySwitch .seg-btn');
  for (var c = 0; c < currBtns.length; c++) {
    (function (btn) {
      btn.addEventListener('click', function () {
        setCurrency(btn.getAttribute('data-currency'), true);
      });
    })(currBtns[c]);
  }

  $('openCreateRoomBtn').addEventListener('click', openCreateModal);
  $('emptyCreateRoomBtn').addEventListener('click', openCreateModal);
  $('cancelCreateRoomBtn').addEventListener('click', closeCreateModal);
  $('createRoomMask').addEventListener('click', function (e) {
    if (e.target === $('createRoomMask')) closeCreateModal();
  });

  $('newRoomSlug').addEventListener('input', scheduleSlugCheck);

  var locBtns = document.querySelectorAll('#newRoomLocaleSeg .seg-btn');
  for (var l = 0; l < locBtns.length; l++) {
    (function (btn) {
      btn.addEventListener('click', function () {
        createLocale = btn.getAttribute('data-locale');
        syncCreateSegmentControls();
      });
    })(locBtns[l]);
  }

  var thBtns = document.querySelectorAll('#newRoomThemeSeg .seg-btn');
  for (var th = 0; th < thBtns.length; th++) {
    (function (btn) {
      btn.addEventListener('click', function () {
        createTheme = btn.getAttribute('data-theme-choice');
        syncCreateSegmentControls();
      });
    })(thBtns[th]);
  }

  $('createRoomForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var slug = $('newRoomSlug').value.trim().toLowerCase();
    var stageName = $('newRoomStageName').value.trim();
    if (!/^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/.test(slug) || slug.indexOf('--') !== -1) {
      updateSlugStatus('bad', slug);
      return;
    }
    if (slugState === 'taken') {
      toast(tr('createRoomSlugTaken'), true);
      return;
    }
    if (!stageName) {
      toast(tr('authErrRequired'), true);
      return;
    }
    var btn = $('submitCreateRoomBtn');
    btn.disabled = true;
    btn.textContent = tr('createRoomCreating');
    fetch('/api/account/rooms', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: slug,
        stageName: stageName,
        locale: createLocale,
        defaultTheme: createTheme,
        template: createTemplate,
        templateId: createTemplate,
      }),
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          return { ok: res.ok, data: data };
        });
      })
      .then(function (r) {
        if (!r.ok) {
          toast((r.data && (r.data.message || r.data.error)) || tr('authErrGeneric'), true);
          return;
        }
        closeCreateModal();
        toast(tr('toastRoomCreated'));
        loadRooms();
      })
      .catch(function () {
        toast(tr('authErrNetwork'), true);
      })
      .finally(function () {
        btn.disabled = false;
        btn.textContent = tr('createRoomSubmit');
      });
  });

  $('cancelDeleteRoomBtn').addEventListener('click', closeDeleteModal);
  $('deleteRoomMask').addEventListener('click', function (e) {
    if (e.target === $('deleteRoomMask')) closeDeleteModal();
  });

  $('deleteRoomForm').addEventListener('submit', function (e) {
    e.preventDefault();
    if (!pendingDeleteRoom) return;
    var typed = $('deleteConfirmSlugInput').value.trim().toLowerCase();
    if (typed !== pendingDeleteRoom.slug.toLowerCase()) {
      toast(tr('createRoomSlugBad'), true);
      return;
    }
    var btn = $('confirmDeleteRoomBtn');
    btn.disabled = true;
    fetch('/api/account/rooms/' + encodeURIComponent(pendingDeleteRoom.slug), {
      method: 'DELETE',
      credentials: 'same-origin',
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          return { ok: res.ok, data: data };
        });
      })
      .then(function (r) {
        if (!r.ok) {
          toast((r.data && (r.data.message || r.data.error)) || tr('authErrGeneric'), true);
          return;
        }
        closeDeleteModal();
        toast(tr('toastRoomDeleted'));
        loadRooms();
      })
      .catch(function () {
        toast(tr('authErrNetwork'), true);
      })
      .finally(function () {
        btn.disabled = false;
      });
  });

  $('billingRoomSelect').addEventListener('change', function () {
    selectedRoomId = $('billingRoomSelect').value;
    syncUrl(false);
    renderBillingTab();
  });

  $('wechatCopyUrlBtn').addEventListener('click', function () {
    copyText(window.location.href);
  });

  $('closeEmbeddedCheckoutBtn').addEventListener('click', destroyEmbeddedCheckout);

  $('redeemForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var target = findSelectedRoom();
    if (!target) {
      toast(tr('billingNoRooms'), true);
      return;
    }
    var code = $('redeemCodeInput').value.trim().toUpperCase();
    if (!code) {
      toast(tr('authErrRequired'), true);
      return;
    }
    var btn = $('redeemSubmitBtn');
    btn.disabled = true;
    btn.textContent = tr('redeemWorking');
    fetch('/api/account/redeem', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId: target.id, code: code }),
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          return { ok: res.ok, data: data };
        });
      })
      .then(function (r) {
        if (!r.ok) {
          toast((r.data && (r.data.message || r.data.error)) || tr('authErrGeneric'), true);
          return;
        }
        $('redeemCodeInput').value = '';
        toast(tr('toastRedeemed'));
        loadRooms();
        loadOrders();
      })
      .catch(function () {
        toast(tr('authErrNetwork'), true);
      })
      .finally(function () {
        btn.disabled = false;
        btn.textContent = tr('redeemSubmit');
      });
  });

  $('topSignOutBtn').addEventListener('click', signOut);
  $('accSignOutBtn').addEventListener('click', signOut);

  var themeBtn = $('themeBtn');
  if (themeBtn && THEME) {
    themeBtn.addEventListener('click', function () { THEME.toggle(); });
    THEME.onChange(renderThemeToggle);
  }

  if (I18N && typeof I18N.bindSwitcher === 'function') {
    I18N.bindSwitcher(applyI18n);
  }

  function hydrateStateFromUrl() {
    var params = new URLSearchParams(window.location.search);
    readUrlState();
    var t = (params.get('tab') || '').toLowerCase();
    syncCurrencyButtons();
    setTab(VALID_TABS.indexOf(t) !== -1 ? t : activeTab, null);
  }

  window.addEventListener('popstate', function () {
    hydrateStateFromUrl();
  });

  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      closeCreateModal();
      closeDeleteModal();
    }
  });

  // Boot: verify auth first
  readUrlState();
  applyI18n();

  fetch('/api/account/me', { credentials: 'same-origin' })
    .then(function (res) {
      if (res.status === 401 || res.status === 403) {
        window.location.assign('/login?next=' + encodeURIComponent(window.location.pathname + window.location.search));
        return null;
      }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    })
    .then(function (data) {
      if (!data) return;
      user = data.user || data;
      isOwner = Boolean(
        data.isOwner ||
        data.isPlatformOwner ||
        (user && (user.role === 'superadmin' || user.role === 'owner' || user.isPlatformOwner))
      );
      $('platformNavLink').hidden = !isOwner;
      $('portalMain').hidden = false;
      renderAccountTab();
      setTab(activeTab, null);
      Promise.all([loadPlans(), loadRooms(), loadTemplates(), loadOrders()]);
      if (pendingReturnSessionId) {
        var sidToPoll = pendingReturnSessionId;
        pendingReturnSessionId = '';
        pollCheckoutStatus(sidToPoll);
      }
    })
    .catch(function () {
      toast(tr('authErrNetwork'), true);
    });
})();
