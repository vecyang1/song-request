'use strict';

(function () {
  var $ = function (id) { return document.getElementById(id); };
  var I18N = window.SR_I18N;
  var THEME = window.SR_THEME;

  var VALID_TABS = ['rooms', 'billing', 'account'];
  var activeTab = 'rooms';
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
  var createLocale = 'zh';
  var createTheme = 'light';
  var createTemplate = 'cn-folk-pop';
  var slugTimer = null;
  var slugState = 'idle'; // 'idle' | 'checking' | 'ok' | 'taken' | 'bad'
  var pendingDeleteRoom = null;
  var embeddedCheckoutInstance = null;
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
    if (sun) sun.hidden = !isDark;
    if (moon) moon.hidden = isDark;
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

  function statusPillInfo(st) {
    if (st === 'active') return { cls: 'pill pill-ok', label: tr('statusActive') };
    if (st === 'trial') return { cls: 'pill pill-accent', label: tr('statusTrial') };
    if (st === 'grace') return { cls: 'pill pill-accent', label: tr('statusGrace') };
    if (st === 'suspended') return { cls: 'pill pill-closed', label: tr('statusSuspended') };
    return { cls: 'pill pill-closed', label: tr('statusExpired') };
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

  function readUrlState() {
    var params = new URLSearchParams(window.location.search);
    var t = (params.get('tab') || '').toLowerCase();
    activeTab = VALID_TABS.indexOf(t) !== -1 ? t : 'rooms';
    var rm = params.get('room') || '';
    if (rm) selectedRoomId = rm;
    highlightedPlanId = params.get('plan') || '';
    if (params.get('checkout') === 'success' || params.get('session_id')) {
      $('checkoutReturnBanner').hidden = false;
    }
  }

  function syncUrl(push) {
    try {
      var u = new URL(window.location.href);
      u.searchParams.set('tab', activeTab);
      if (activeTab === 'billing' && selectedRoomId) {
        u.searchParams.set('room', selectedRoomId);
      } else {
        u.searchParams.delete('room');
      }
      var nextUrl = u.pathname + u.search + u.hash;
      if (push) window.history.pushState({ tab: activeTab, room: selectedRoomId }, '', nextUrl);
      else window.history.replaceState({ tab: activeTab, room: selectedRoomId }, '', nextUrl);
    } catch (_) {}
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

  function renderRoomsTab() {
    var grid = $('roomGrid');
    var empty = $('roomsEmpty');
    var badge = $('roomsTabCount');
    var quotaSub = $('roomsQuotaSub');
    if (!grid) return;

    while (grid.firstChild) grid.removeChild(grid.firstChild);

    if (badge) {
      badge.hidden = rooms.length === 0;
      badge.textContent = String(rooms.length);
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

        var head = el('div', 'room-card-head');
        var titleCol = el('div', 'room-title-col');
        titleCol.appendChild(el('h3', 'room-name', room.stageName || room.slug));
        titleCol.appendChild(el('p', 'room-slug-line mono', '/r/' + room.slug));
        head.appendChild(titleCol);
        var st = statusPillInfo(room.status);
        head.appendChild(el('span', st.cls, st.label));
        card.appendChild(head);

        var meta = el('div', 'room-meta-row tabular');
        meta.appendChild(el('span', '', tr('portalPlanLabel') + ': ' + planDisplayName(room.planId, room.planName)));
        meta.appendChild(el('span', '', formatExpirySummary(room)));
        card.appendChild(meta);

        // Quota bars
        var quotas = el('div', 'quota-stack');
        var songPct = room.maxSongs > 0 ? Math.min(100, Math.round((room.songCount / room.maxSongs) * 100)) : 0;
        var songWrap = el('div');
        var songHead = el('div', 'quota-meter-head tabular');
        songHead.appendChild(el('span', '', tr('portalSongsQuota')));
        songHead.appendChild(el('span', '', room.songCount + ' / ' + room.maxSongs));
        songWrap.appendChild(songHead);
        var songTrack = el('div', 'quota-track');
        var songFill = el('div', 'quota-fill' + (songPct >= 95 ? ' is-danger' : songPct <= 70 ? ' is-ok' : ''));
        songFill.style.width = songPct + '%';
        songTrack.appendChild(songFill);
        songWrap.appendChild(songTrack);
        quotas.appendChild(songWrap);

        var sheetPct = room.maxSheetsMb > 0 ? Math.min(100, Math.round((room.sheetsMb / room.maxSheetsMb) * 100)) : 0;
        var sheetWrap = el('div');
        var sheetHead = el('div', 'quota-meter-head tabular');
        sheetHead.appendChild(el('span', '', tr('portalSheetsQuota')));
        sheetHead.appendChild(el('span', '', room.sheetsMb + ' / ' + room.maxSheetsMb + ' MB'));
        sheetWrap.appendChild(sheetHead);
        var sheetTrack = el('div', 'quota-track');
        var sheetFill = el('div', 'quota-fill' + (sheetPct >= 95 ? ' is-danger' : sheetPct <= 70 ? ' is-ok' : ''));
        sheetFill.style.width = sheetPct + '%';
        sheetTrack.appendChild(sheetFill);
        sheetWrap.appendChild(sheetTrack);
        quotas.appendChild(sheetWrap);
        card.appendChild(quotas);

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

        // Actions
        var acts = el('div', 'room-actions');
        var hostLink = el('a', 'btn btn-primary', tr('portalOpenHost'));
        hostLink.href = '/r/' + encodeURIComponent(room.slug) + '/host';
        acts.appendChild(hostLink);

        var audLink = el('a', 'btn-sm', tr('portalOpenAudience'));
        audLink.href = '/r/' + encodeURIComponent(room.slug);
        audLink.target = '_blank';
        audLink.rel = 'noopener';
        acts.appendChild(audLink);

        var copyBtn = el('button', 'btn-sm', tr('portalCopyLink'));
        copyBtn.type = 'button';
        copyBtn.addEventListener('click', function () {
          copyText(window.location.origin + '/r/' + room.slug);
        });
        acts.appendChild(copyBtn);

        var renewBtn = el('button', 'btn-sm accent', tr('portalRenewRoom'));
        renewBtn.type = 'button';
        renewBtn.addEventListener('click', function () {
          selectedRoomId = room.id;
          setTab('billing', true);
        });
        acts.appendChild(renewBtn);

        if (!room.isFeaturedRoot) {
          var delBtn = el('button', 'btn-sm danger', tr('portalDeleteRoom'));
          delBtn.type = 'button';
          delBtn.addEventListener('click', function () { openDeleteModal(room); });
          acts.appendChild(delBtn);
        }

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

  function renderBillingTab() {
    var sel = $('billingRoomSelect');
    var metaBox = $('billingRoomMeta');
    var noRooms = $('billingNoRoomsMsg');
    if (!sel) return;

    var isWeChat = /MicroMessenger/i.test(navigator.userAgent || '');
    $('wechatNoticeBanner').hidden = !isWeChat;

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
        var st = statusPillInfo(current.status);
        metaBox.appendChild(el('span', st.cls, st.label));
        metaBox.appendChild(el('span', 'tabular', planDisplayName(current.planId, current.planName)));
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
        card.appendChild(el('h4', 'plan-name', planDisplayName(plan.id, plan.nameEn)));
        card.appendChild(el('p', 'plan-duration tabular', tr('planDaysLabel', { days: plan.durationDays })));

        var lang = I18N ? I18N.getLang() : 'zh';
        var primaryPrice = lang === 'zh'
          ? formatMoney(plan.priceCnyCents, 'CNY')
          : formatMoney(plan.priceUsdCents, 'USD');
        var altPrice = lang === 'zh'
          ? formatMoney(plan.priceUsdCents, 'USD')
          : formatMoney(plan.priceCnyCents, 'CNY');

        card.appendChild(el('div', 'pass-price-main tabular', primaryPrice));
        card.appendChild(el('div', 'pass-price-sub tabular', altPrice));

        var specs = el('ul', 'pass-specs');
        specs.appendChild(el('li', '', tr('planSpecSongs', { n: plan.maxSongs })));
        specs.appendChild(el('li', '', tr('planSpecSheets', { n: plan.maxSheetsMb })));
        specs.appendChild(el('li', '', tr(plan.allowExport ? 'planSpecExportYes' : 'planSpecExportNo')));
        card.appendChild(specs);

        if (stripeEnabled) {
          var btn = el('button', 'btn ' + (isHi ? 'btn-primary' : 'btn-ghost') + ' full-width', tr('passPayBtn'));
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
    $('embeddedCheckoutBox').hidden = true;
  }

  function loadPaymentScript(scriptUrl) {
    return new Promise(function (resolve, reject) {
      if (typeof window.Stripe === 'function') {
        resolve(window.Stripe);
        return;
      }
      if (!scriptUrl || scriptUrl.indexOf('https://') !== 0) {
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
          reject(new Error('script_timeout'));
        }
      }, 6000);
      s.onload = function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (typeof window.Stripe === 'function') resolve(window.Stripe);
        else reject(new Error('stripe_missing'));
      };
      s.onerror = function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(new Error('script_error'));
      };
      document.head.appendChild(s);
    });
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
    destroyEmbeddedCheckout();

    fetch('/api/account/checkout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId: target.id, planId: plan.id }),
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          return { ok: res.ok, data: data };
        });
      })
      .then(function (r) {
        if (!r.ok) {
          toast((r.data && r.data.message) || tr('checkoutErrUnavailable'), true);
          return;
        }
        var d = r.data || {};
        var pk = d.publishableKey || stripePublishableKey;
        if (d.clientSecret && pk) {
          var scriptUrl = d.stripeJsUrl || 'https://js.stripe.com/v3/';
          return loadPaymentScript(scriptUrl)
            .then(function (StripeCtor) {
              var stripeObj = StripeCtor(pk);
              return stripeObj.initEmbeddedCheckout({ clientSecret: d.clientSecret });
            })
            .then(function (checkout) {
              embeddedCheckoutInstance = checkout;
              $('embeddedCheckoutBox').hidden = false;
              checkout.mount('#embeddedCheckoutMount');
              $('embeddedCheckoutBox').scrollIntoView({ behavior: 'smooth', block: 'start' });
            })
            .catch(function () {
              if (d.checkoutUrl && d.checkoutUrl.indexOf('https://') === 0) {
                window.location.assign(d.checkoutUrl);
                return;
              }
              toast(tr('checkoutErrUnavailable'), true);
            });
        }
        var redir = d.checkoutUrl || d.url || '';
        if (redir && (redir.indexOf('https://') === 0 || redir.charAt(0) === '/')) {
          window.location.assign(redir);
          return;
        }
        toast(tr('checkoutErrUnavailable'), true);
      })
      .catch(function () {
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
      var stCls = st === 'paid' ? 'pill pill-ok' : st === 'pending' ? 'pill pill-accent' : 'pill pill-closed';
      var stKey = st === 'paid'
        ? 'orderStatusPaid'
        : st === 'pending'
          ? 'orderStatusPending'
          : st === 'refunded'
            ? 'orderStatusRefunded'
            : 'orderStatusFailed';
      stCell.appendChild(el('span', stCls, tr(stKey)));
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
    })
    .catch(function () {
      toast(tr('authErrNetwork'), true);
    });
})();
