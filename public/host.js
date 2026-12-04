'use strict';

(function () {
  var $ = function (id) { return document.getElementById(id); };
  var I18N = window.SR_I18N;
  var THEME = window.SR_THEME;
  var CP = window.ChordPro;
  var ROOM = window.SR_ROOM || {
    slug: '',
    isDefault: true,
    api: function (p) { return '/api' + (p.charAt(0) === '/' ? p : '/' + p); },
    tipUrl: '/tip.png',
    storageKey: function (k) { return k; },
  };

  var COVER_BY_GENRE = [
    { re: /民谣|folk|フォーク|校园|吉他/i, src: '/assets/cover-folk.webp' },
    { re: /流行|pop|ポップ|情歌|华语/i, src: '/assets/cover-pop.webp' },
    { re: /摇滚|rock|ロック|乐队|金属/i, src: '/assets/cover-rock.webp' },
    { re: /日|jp|city\s*pop|anime|动漫|邦楽|j-?pop/i, src: '/assets/cover-jp.webp' },
    { re: /英|en|欧美|洋楽|acoustic|country|jazz|blues/i, src: '/assets/cover-en.webp' },
    { re: /独立|indie|r&b|灵魂|粤|怀旧|爵士|古风|电子/i, src: '/assets/cover-indie.webp' },
  ];
  var FALLBACK_COVERS = [
    '/assets/cover-folk.webp',
    '/assets/cover-pop.webp',
    '/assets/cover-rock.webp',
    '/assets/cover-indie.webp',
    '/assets/cover-jp.webp',
    '/assets/cover-en.webp',
  ];

  function resolveSongCover(song) {
    var tag = String((song && song.tag) || '').trim();
    for (var i = 0; i < COVER_BY_GENRE.length; i++) {
      if (COVER_BY_GENRE[i].re.test(tag)) return COVER_BY_GENRE[i].src;
    }
    var seed = String((song && (song.id || song.title)) || '0');
    var h = 0;
    for (var j = 0; j < seed.length; j++) h = ((h << 5) - h + seed.charCodeAt(j)) | 0;
    return FALLBACK_COVERS[Math.abs(h) % FALLBACK_COVERS.length];
  }

  function makeCoverImg(src, cls, size) {
    var img = document.createElement('img');
    img.className = cls;
    img.src = src;
    img.alt = '';
    img.width = size;
    img.height = size;
    img.loading = 'lazy';
    img.decoding = 'async';
    return img;
  }

  function makeEqNode() {
    var eq = el('span', 'eq');
    eq.setAttribute('aria-hidden', 'true');
    eq.appendChild(document.createElement('i'));
    eq.appendChild(document.createElement('i'));
    eq.appendChild(document.createElement('i'));
    return eq;
  }

  function formatRank(n) {
    var num = Number(n) || 0;
    if (!num) return '-';
    return num < 10 ? ('0' + num) : String(num);
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function svgEl(tag, attrs) {
    var node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (var k in attrs) {
      if (Object.prototype.hasOwnProperty.call(attrs, k)) node.setAttribute(k, attrs[k]);
    }
    return node;
  }

  function svgNoteIcon() {
    var svg = svgEl('svg', {
      class: 'icon icon-sm',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    });
    svg.appendChild(svgEl('path', { d: 'M9 18V5l12-2v13' }));
    svg.appendChild(svgEl('circle', { cx: '6', cy: '18', r: '3' }));
    svg.appendChild(svgEl('circle', { cx: '18', cy: '16', r: '3' }));
    return svg;
  }

  function svgChevronRight() {
    var svg = svgEl('svg', {
      class: 'icon icon-sm row-chevron',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    });
    svg.appendChild(svgEl('polyline', { points: '9 18 15 12 9 6' }));
    return svg;
  }

  var toastTimer = null;
  function toast(msg, isErr) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'toast show' + (isErr ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast'; }, 2400);
  }

  var state = { accepting: true, nowPlaying: null, songs: [], queue: [], wishlist: [], stats: null, settings: null, rental: null, quota: null };
  var es = null;
  var gotMessage = false;
  var connState = 'off';
  var connKey = 'invalidKeyStatus';
  var qrData = { audience: null, host: null };
  var healthInfo = { ok: null, latencyMs: null, uptimeSec: null };
  var songSearch = '';
  var visFilter = 'all';
  var addModalEnabled = true;
  var selectedDefaultTheme = 'light';
  var fairQueueEnabled = true;
  var lastHostTipKey = '';
  var settingsHydrated = false;
  var obsOpen = false;
  var activeHostTab = 'queue';
  var insightsMounted = false;
  var tipLinksDraft = [];

  // Stage Companion state
  var stageOpen = false;
  var stageSongId = null;
  var stageQueueId = null;
  var stageSongDetail = null;
  var stageActiveTab = 'lyrics';
  var stageTranspose = 0;
  var stageEditEnabled = true;
  var STAGE_SCALES = [1.0, 1.15, 1.35, 1.6];
  var stageScaleIdx = 1;
  try {
    var savedScale = Number(localStorage.getItem('sr_stage_scale'));
    var foundIdx = STAGE_SCALES.indexOf(savedScale);
    if (foundIdx !== -1) stageScaleIdx = foundIdx;
  } catch (_) {}

  var SCROLL_SPEEDS = [0.5, 1, 1.5, 2];
  var scrollSpeedIdx = 1;
  var scrollRunning = false;
  var scrollRaf = null;
  var scrollLastTs = 0;
  var scrollAcc = 0;

  var wakeLockObj = null;
  var sheetZoomMode = 'fit'; // 'fit' | '125' | '150'
  var sheetDimmed = false;
  var pdfLibPromise = null;
  var activePdfCleanup = null;

  function renderThemeToggle() {
    if (!THEME) return;
    var isDark = THEME.get() === 'dark';
    $('themeIconSun').toggleAttribute('hidden', !isDark);
    $('themeIconMoon').toggleAttribute('hidden', isDark);
    $('stageSunIcon').toggleAttribute('hidden', !isDark);
    $('stageMoonIcon').toggleAttribute('hidden', isDark);
    var lbl = I18N.t(isDark ? 'themeToggleLight' : 'themeToggleDark');
    $('themeBtn').setAttribute('aria-label', lbl);
    $('stageThemeBtn').setAttribute('aria-label', lbl);
  }

  function setConn(on, i18nKey) {
    connState = on ? 'on' : 'off';
    connKey = i18nKey || (on ? 'connected' : 'disconnected');
    var cls = 'conn' + (on ? '' : ' off');
    var txt = I18N.t(connKey);
    $('conn').className = cls;
    $('connText').textContent = txt;
    $('obsConn').className = cls;
    $('obsConnText').textContent = txt;
  }

  function showGate(bad) {
    if (stageOpen) closeStage();
    $('app').hidden = true;
    $('gate').hidden = false;
    $('logoutBtn').hidden = true;
    $('conn').hidden = false;
    setConn(false, 'invalidKeyStatus');
    if (es) { es.close(); es = null; }
    if (bad) {
      $('gateKey').value = '';
      toast(I18N.t('gateBadKey'), true);
    }
    setTimeout(function () { $('gateKey').focus(); }, 50);
  }

  function showApp() {
    $('gate').hidden = true;
    $('app').hidden = false;
    $('logoutBtn').hidden = false;
    $('conn').hidden = true;
  }

  function stripHostParamFromUrl() {
    try {
      var u = new URL(window.location.href);
      if (u.searchParams.has('host')) {
        u.searchParams.delete('host');
        window.history.replaceState(null, '', u.pathname + u.search + u.hash);
      }
    } catch (_) {}
  }

  function connectSse() {
    if (es) es.close();
    gotMessage = false;
    es = new EventSource(ROOM.api('/events') + '?host=1');
    es.onmessage = function (e) {
      gotMessage = true;
      setConn(true, 'connected');
      showApp();
      try { applyState(JSON.parse(e.data)); } catch (_) {}
    };
    es.onerror = function () {
      if (!gotMessage) showGate(false);
      else setConn(false, 'reconnecting');
    };
  }

  function apiFetch(url, opts) {
    var init = Object.assign({ credentials: 'same-origin' }, opts || {});
    return fetch(url, init).then(function (r) {
      if (r.status === 401 || r.status === 403) showGate(false);
      return r.json().catch(function () { return {}; }).then(function (d) {
        return { ok: r.ok, status: r.status, data: d };
      });
    });
  }

  function act(action, payload) {
    var body = Object.assign({ action: action }, payload || {});
    return apiFetch(ROOM.api('/host'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function (res) {
      if (!res.ok) {
        toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
        return false;
      }
      return true;
    }).catch(function () {
      toast(I18N.t('toastNetworkErr'), true);
      return false;
    });
  }

  function queueAction(reqId, action, toastMsg) {
    return apiFetch(ROOM.api('/queue/' + encodeURIComponent(reqId) + '/action'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: action }),
    }).then(function (res) {
      if (!res.ok) {
        toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
        return null;
      }
      if (toastMsg) toast(toastMsg);
      return res.data;
    }).catch(function () {
      toast(I18N.t('toastNetworkErr'), true);
      return null;
    });
  }

  function finishAndNext() {
    var hadWaiting = (state.queue || []).some(function (r) { return r.status === 'waiting'; });
    return apiFetch(ROOM.api('/queue/finish-next'), { method: 'POST' })
      .then(function (res) {
        if (!res.ok) {
          toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
          return null;
        }
        toast(I18N.t(hadWaiting ? 'toastDoneNext' : 'toastDone'));
        return res.data;
      })
      .catch(function () {
        toast(I18N.t('toastNetworkErr'), true);
        return null;
      });
  }

  function mkBtn(text, cls, onClick) {
    var b = el('button', cls, text);
    b.type = 'button';
    b.addEventListener('click', function () {
      b.disabled = true;
      Promise.resolve(onClick()).then(function () { b.disabled = false; });
    });
    return b;
  }

  function findSongByQueueItem(item) {
    if (!item) return null;
    if (item.songId) {
      var byId = (state.songs || []).find(function (s) { return s.id === item.songId; });
      if (byId) return byId;
    }
    return (state.songs || []).find(function (s) { return s.title === item.title; }) || null;
  }

  function renderQueue() {
    var allQ = state.queue || [];
    var wait = allQ.filter(function (r) { return r.status === 'waiting'; });
    var done = allQ.filter(function (r) {
      return r.status === 'done' || r.status === 'skipped' || r.status === 'cancelled';
    });

    var qBadge = $('tabQueueBadge');
    qBadge.hidden = wait.length === 0;
    qBadge.textContent = String(wait.length);

    var pb = $('playingBox');
    pb.textContent = '';
    if (state.nowPlaying) {
      var np = allQ.find(function (r) { return r.id === state.nowPlaying.id; }) || state.nowPlaying;
      var linkedSong = findSongByQueueItem(np);
      var deck = el('div', 'host-vinyl-deck is-live');

      var head = el('div', 'host-deck-head');
      var disc = el('div', 'vinyl-disc vinyl-disc-host is-spinning');
      disc.setAttribute('aria-hidden', 'true');
      disc.appendChild(makeCoverImg(resolveSongCover(linkedSong || np), 'vinyl-disc-art', 40));
      head.appendChild(disc);

      var info = el('div', 'host-deck-info');
      var liveLine = el('div', 'host-deck-live-line');
      liveLine.appendChild(makeEqNode());
      liveLine.appendChild(el('span', '', I18N.t('sectionPlaying')));
      info.appendChild(liveLine);

      var titleLine = el('div', 'host-deck-title-row');
      titleLine.appendChild(el('span', 'host-deck-title', np.title));
      if (np.keyNote) titleLine.appendChild(el('span', 'key-tag teleprompter tabular', np.keyNote));
      info.appendChild(titleLine);

      var parts = [];
      if (np.artist) parts.push(np.artist);
      if (np.requester || np.nickname) parts.push(np.requester || np.nickname);
      if (np.note || np.message) parts.push(np.note || np.message);
      if (parts.length) info.appendChild(el('div', 'item-sub', parts.join(' · ')));
      head.appendChild(info);
      deck.appendChild(head);

      var actionsWrap = el('div', 'host-deck-actions');
      var primaryRow = el('div', 'host-deck-primary');
      var stageBtn = mkBtn(I18N.t('actStageOpen'), 'btn btn-primary', function () {
        if (linkedSong) openStage(linkedSong.id, np.id);
      });
      if (!linkedSong) stageBtn.disabled = true;
      primaryRow.appendChild(stageBtn);
      primaryRow.appendChild(mkBtn(I18N.t(wait.length > 0 ? 'actDoneNext' : 'actDoneOnly'), 'btn btn-ok-solid', function () {
        return finishAndNext();
      }));
      actionsWrap.appendChild(primaryRow);

      var secondaryRow = el('div', 'host-deck-secondary');
      secondaryRow.appendChild(mkBtn(I18N.t('actRequeue'), 'btn btn-ghost', function () {
        return queueAction(np.id, 'requeue');
      }));
      secondaryRow.appendChild(mkBtn(I18N.t('actCancelLive'), 'btn btn-danger-ghost', function () {
        return queueAction(np.id, 'cancel', I18N.t('toastCancelledLive', { title: np.title }));
      }));
      actionsWrap.appendChild(secondaryRow);

      deck.appendChild(actionsWrap);
      pb.appendChild(deck);
    } else {
      var idleDeck = el('div', 'host-vinyl-deck is-idle');
      var idleDisc = el('div', 'vinyl-disc vinyl-disc-sm');
      idleDisc.setAttribute('aria-hidden', 'true');
      idleDisc.appendChild(makeCoverImg('/assets/stage-cover.webp', 'vinyl-disc-art', 26));
      idleDeck.appendChild(idleDisc);
      var idleCopy = el('div', 'host-deck-idle-copy');
      idleCopy.appendChild(el('div', 'host-deck-idle-title', I18N.t('emptyPlaying')));
      idleCopy.appendChild(el('div', 'item-sub', I18N.t('emptyPlayingHint')));
      idleDeck.appendChild(idleCopy);
      pb.appendChild(idleDeck);
    }

    var wb = $('waitBox');
    wb.textContent = '';
    if (wait.length === 0) {
      wb.appendChild(el('div', 'empty', I18N.t('emptyWaiting')));
    } else {
      wait.forEach(function (r) {
        var linked = findSongByQueueItem(r);
        var row = el('div', 'qrow');
        var main = el('div', 'qrow-main');
        main.appendChild(el('span', 'track-rank tabular', formatRank(r.position)));
        main.appendChild(makeCoverImg(resolveSongCover(linked || r), 'track-art-sm', 42));

        var info = el('div', 'item-body');
        var titleLine = el('div', 'item-title');
        titleLine.appendChild(el('span', '', r.title));
        if (r.keyNote) titleLine.appendChild(el('span', 'key-tag teleprompter tabular', r.keyNote));
        if (r.hasLyrics || r.sheetCount > 0) titleLine.appendChild(el('span', 'sheet-flag', I18N.t('sheetHasBadge')));
        info.appendChild(titleLine);

        var meta = [];
        if (r.artist) meta.push(r.artist);
        if (r.requester || r.nickname) meta.push(r.requester || r.nickname);
        if (r.createdAt) meta.push(I18N.timeAgo(r.createdAt));
        if (r.note || r.message) meta.push(r.note || r.message);
        info.appendChild(el('div', 'item-sub', meta.join(' · ')));
        main.appendChild(info);
        row.appendChild(main);

        var acts = el('div', 'qrow-acts');
        acts.appendChild(mkBtn(I18N.t('actPlay'), 'btn-sm live-solid', function () {
          return queueAction(r.id, 'play');
        }));
        if (linked) {
          acts.appendChild(mkBtn(I18N.t('actSheet'), 'btn-sm accent', function () {
            openStage(linked.id, r.id);
          }));
        }
        acts.appendChild(mkBtn(I18N.t('actTop'), 'btn-sm', function () {
          return queueAction(r.id, 'top');
        }));
        acts.appendChild(mkBtn(I18N.t('actCancelQueue'), 'btn-sm danger', function () {
          return queueAction(r.id, 'cancel', I18N.t('toastCancelledQueue', { title: r.title }));
        }));
        row.appendChild(acts);
        wb.appendChild(row);
      });
    }

    var db = $('doneBox');
    db.textContent = '';
    if (done.length === 0) {
      db.appendChild(el('div', 'empty', I18N.t('emptyDone')));
    } else {
      done.forEach(function (r) {
        var linkedDone = findSongByQueueItem(r);
        var row = el('div', 'qrow done');
        var main = el('div', 'qrow-main');
        main.appendChild(makeCoverImg(resolveSongCover(linkedDone || r), 'track-art-sm', 40));
        var info = el('div', 'item-body');
        var tLine = el('div', 'item-title');
        tLine.appendChild(el('span', '', r.title));
        var tagKey = r.status === 'cancelled'
          ? 'statusCancelledTag'
          : (r.status === 'skipped' ? 'statusSkippedTag' : 'statusDoneTag');
        tLine.appendChild(el('span', 'status-flag', I18N.t(tagKey)));
        info.appendChild(tLine);
        var sub = [];
        if (r.artist) sub.push(r.artist);
        if (r.requester || r.nickname) sub.push(r.requester || r.nickname);
        if (r.createdAt) sub.push(I18N.timeAgo(r.createdAt));
        info.appendChild(el('div', 'item-sub', sub.join(' · ')));
        main.appendChild(info);
        row.appendChild(main);

        var acts = el('div', 'qrow-acts');
        acts.appendChild(mkBtn(I18N.t('actRestoreQueue'), 'btn-sm', function () {
          return queueAction(r.id, 'requeue');
        }));
        row.appendChild(acts);
        db.appendChild(row);
      });
    }

    $('waitHint').textContent = wait.length ? I18N.t('songCountUnit', { n: wait.length }) : '';
  }

  function renderObservability() {
    var st = state.stats || {};
    var waitCount = (state.queue || []).filter(function (r) { return r.status === 'waiting'; }).length;
    var totalSongs = (state.songs || []).length;
    var enabledSongs = st.enabledSongCount !== undefined
      ? st.enabledSongCount
      : (state.songs || []).filter(function (s) { return s.enabled !== false; }).length;
    var clientsCount = st.clients !== undefined ? st.clients : 1;

    $('obsSumClients').textContent = I18N.t('obsClientsShort', { n: clientsCount });
    $('obsSumQueue').textContent = I18N.t('obsQueueShort', { n: waitCount });
    $('obsSumSongs').textContent = enabledSongs + '/' + totalSongs;
    $('obsToggle').setAttribute('aria-label', I18N.t(obsOpen ? 'obsCollapse' : 'obsExpand'));

    $('stClients').textContent = String(clientsCount);
    $('stQueue').textContent = String(waitCount);
    $('stSongs').textContent = enabledSongs + '/' + totalSongs;

    var tipEl = $('stTip');
    var hasTip = !!st.hasTip;
    tipEl.textContent = I18N.t(hasTip ? 'tipStatusOn' : 'tipStatusOff');
    tipEl.className = 'obs-val' + (hasTip ? ' ok' : '');

    var upSec = healthInfo.uptimeSec !== null ? healthInfo.uptimeSec : st.uptimeSec;
    $('healthUptime').textContent = upSec !== undefined && upSec !== null
      ? I18N.t('healthUptime', { t: I18N.formatUptime(upSec) })
      : '—';

    var pubUrl = st.publicUrl || location.origin;
    try { $('healthUrl').textContent = new URL(pubUrl).host; }
    catch (_) { $('healthUrl').textContent = pubUrl; }

    var pill = $('healthPill');
    var sumHealth = $('obsSumHealth');
    if (healthInfo.ok === true) {
      pill.className = 'status-tag tag-ok tabular';
      pill.textContent = I18N.t('healthOk') + ' · ' + healthInfo.latencyMs + 'ms';
      sumHealth.textContent = I18N.t('healthOk');
    } else if (healthInfo.ok === false) {
      pill.className = 'status-tag tag-closed';
      pill.textContent = I18N.t('healthErr');
      sumHealth.textContent = I18N.t('healthErr');
    } else {
      pill.className = 'status-tag';
      pill.textContent = I18N.t('healthChecking');
      sumHealth.textContent = I18N.t('healthChecking');
    }
  }

  function probeHealth() {
    var t0 = Date.now();
    fetch('/health', { cache: 'no-store' })
      .then(function (r) {
        return r.json().then(function (d) { return { ok: r.ok && d && d.ok === true, data: d }; });
      })
      .then(function (res) {
        healthInfo = {
          ok: res.ok,
          latencyMs: Math.max(1, Date.now() - t0),
          uptimeSec: res.data && typeof res.data.uptimeSec === 'number' ? res.data.uptimeSec : null,
        };
        renderObservability();
      })
      .catch(function () {
        healthInfo = { ok: false, latencyMs: null, uptimeSec: null };
        renderObservability();
      });
  }

  function setDefaultThemeUi(mode) {
    selectedDefaultTheme = mode === 'dark' || mode === 'system' ? mode : 'light';
    var btns = document.querySelectorAll('#defaultThemeSeg .seg-btn');
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute('data-default-theme') === selectedDefaultTheme;
      btns[i].classList.toggle('active', on);
      btns[i].setAttribute('aria-checked', on ? 'true' : 'false');
    }
  }

  function renderRentalBar() {
    var bar = $('rentalBar');
    var banner = $('hostRentalBanner');
    var r = state.rental;
    if (!bar || !r) {
      if (bar) bar.hidden = true;
      if (banner) banner.hidden = true;
      return;
    }
    bar.hidden = false;
    var status = r.effectiveStatus || 'active';
    var tagEl = $('rentalStatusTag');
    var statusMap = {
      trial: { key: 'rentalPlanTrial', cls: 'rental-status-tag is-accent' },
      active: { key: 'rentalPlanActive', cls: 'rental-status-tag is-ok' },
      grace: { key: 'rentalPlanGrace', cls: 'rental-status-tag is-accent' },
      expired: { key: 'rentalPlanExpired', cls: 'rental-status-tag is-closed' },
      suspended: { key: 'rentalPlanSuspended', cls: 'rental-status-tag is-closed' },
    };
    var cfg = statusMap[status] || statusMap.active;
    if (tagEl) {
      tagEl.className = cfg.cls;
      tagEl.textContent = I18N.t(cfg.key);
    }

    var expEl = $('rentalExpiryText');
    if (r.isLifetime || r.isPlatformOwner) {
      expEl.textContent = I18N.t('rentalLifetime');
    } else if (typeof r.daysLeft === 'number' && r.daysLeft > 0) {
      expEl.textContent = I18N.t('rentalDaysLeft', { n: r.daysLeft });
    } else {
      expEl.textContent = '';
    }

    var qEl = $('rentalQuotaText');
    if (r.usage) {
      qEl.textContent = r.usage.songsUsed + '/' + r.usage.maxSongs + ' · ' + r.usage.sheetsMbUsed + '/' + r.usage.maxSheetsMb + ' MB';
    } else {
      qEl.textContent = '';
    }

    if (banner) {
      if (status === 'grace') {
        banner.hidden = false;
        banner.className = 'status-banner';
        banner.textContent = I18N.t('bannerGraceHost');
      } else if (status === 'expired') {
        banner.hidden = false;
        banner.className = 'status-banner danger';
        banner.textContent = I18N.t('bannerExpiredHost');
      } else if (status === 'suspended') {
        banner.hidden = false;
        banner.className = 'status-banner danger';
        banner.textContent = I18N.t('bannerSuspendedAudience');
      } else {
        banner.hidden = true;
      }
    }
  }

  function renderTipLinksEditor() {
    var box = $('tipLinksEditor');
    if (!box) return;
    box.textContent = '';
    tipLinksDraft.forEach(function (item, idx) {
      var row = el('div', 'tip-link-edit-row');

      var sel = document.createElement('select');
      sel.className = 'input';
      [
        ['buymeacoffee', 'Buy Me a Coffee'],
        ['kofi', 'Ko-fi'],
        ['paypal', 'PayPal'],
        ['stripe', 'Stripe'],
        ['venmo', 'Venmo'],
        ['custom', 'Custom'],
      ].forEach(function (pair) {
        var opt = document.createElement('option');
        opt.value = pair[0];
        opt.textContent = pair[1];
        if (item.provider === pair[0]) opt.selected = true;
        sel.appendChild(opt);
      });
      sel.addEventListener('change', function () { item.provider = sel.value; });
      row.appendChild(sel);

      var lbl = document.createElement('input');
      lbl.type = 'text';
      lbl.className = 'input';
      lbl.maxLength = 24;
      lbl.placeholder = I18N.t('tipLinkLabelPh');
      lbl.value = item.label || '';
      lbl.addEventListener('input', function () { item.label = lbl.value; });
      row.appendChild(lbl);

      var urlIn = document.createElement('input');
      urlIn.type = 'url';
      urlIn.className = 'input';
      urlIn.maxLength = 300;
      urlIn.placeholder = I18N.t('tipLinkUrlPh');
      urlIn.value = item.url || '';
      urlIn.addEventListener('input', function () { item.url = urlIn.value; });
      row.appendChild(urlIn);

      var delBtn = el('button', 'btn-sm danger', I18N.t('tipLinkRemove'));
      delBtn.type = 'button';
      delBtn.addEventListener('click', function () {
        tipLinksDraft.splice(idx, 1);
        renderTipLinksEditor();
      });
      row.appendChild(delBtn);
      box.appendChild(row);
    });
    var addBtn = $('addTipLinkBtn');
    if (addBtn) addBtn.disabled = tipLinksDraft.length >= 4;
  }

  function renderSettings() {
    var t = $('acceptToggle');
    t.className = 'toggle' + (state.accepting ? ' on' : '');
    t.setAttribute('aria-checked', state.accepting ? 'true' : 'false');
    $('acceptHint').textContent = I18N.t(state.accepting ? 'acceptHintOn' : 'acceptHintOff');

    var st = state.settings;
    if (st) {
      if (THEME && st.defaultTheme) THEME.applyStageDefault(st.defaultTheme);
      fairQueueEnabled = st.fairQueue !== false;
      var fq = $('fairQueueToggle');
      fq.className = 'toggle' + (fairQueueEnabled ? ' on' : '');
      fq.setAttribute('aria-checked', fairQueueEnabled ? 'true' : 'false');

      if (!settingsHydrated) {
        $('setStageName').value = st.stageName || '';
        $('setTipPrompt').value = st.tipPrompt || '';
        $('setMaxPending').value = String(st.maxPerUser || st.maxPending || 3);
        if ($('setTimezone') && st.timezone) $('setTimezone').value = st.timezone;
        setDefaultThemeUi(st.defaultTheme || 'light');
        tipLinksDraft = Array.isArray(st.tipLinks)
          ? st.tipLinks.map(function (x) { return { provider: x.provider || 'custom', label: x.label || '', url: x.url || '' }; })
          : [];
        renderTipLinksEditor();
        settingsHydrated = true;
      }
    }
  }

  function renderSongs() {
    var box = $('songBox');
    box.textContent = '';
    var kw = songSearch.trim().toLowerCase();
    var list = (state.songs || []).filter(function (s) {
      var isEnabled = s.enabled !== false;
      if (visFilter === 'enabled' && !isEnabled) return false;
      if (visFilter === 'hidden' && isEnabled) return false;
      if (!kw) return true;
      return (s.title || '').toLowerCase().indexOf(kw) !== -1 ||
             (s.artist || '').toLowerCase().indexOf(kw) !== -1 ||
             (s.keyNote || '').toLowerCase().indexOf(kw) !== -1 ||
             I18N.tagLabel(s.tag || '').toLowerCase().indexOf(kw) !== -1;
    });

    var totalAll = (state.songs || []).length;
    var enabledAll = (state.songs || []).filter(function (s) { return s.enabled !== false; }).length;
    var isFiltered = !!kw || visFilter !== 'all';
    $('songCount').textContent = isFiltered
      ? I18N.t('hostSongFiltered', { shown: list.length, total: totalAll })
      : I18N.t('hostSongTotal', { total: totalAll, enabled: enabledAll });
    box.hidden = list.length === 0;
    $('songEmpty').hidden = list.length !== 0;

    list.forEach(function (s) {
      var isEnabled = s.enabled !== false;
      var row = el('div', 'host-song-row' + (isEnabled ? '' : ' is-hidden'));

      var mainBtn = el('button', 'host-song-main');
      mainBtn.type = 'button';
      mainBtn.appendChild(makeCoverImg(resolveSongCover(s), 'track-art-sm', 42));

      var body = el('span', 'item-body');
      var titleRow = el('span', 'item-title');
      titleRow.appendChild(el('span', '', s.title));
      if (s.keyNote) titleRow.appendChild(el('span', 'key-tag tabular', s.keyNote));
      if (s.hasLyrics || s.sheetCount > 0) titleRow.appendChild(el('span', 'sheet-flag', I18N.t('sheetHasBadge')));
      body.appendChild(titleRow);

      var subParts = [];
      if (s.artist) subParts.push(s.artist);
      if (s.tag) subParts.push(I18N.tagLabel(s.tag));
      if (!isEnabled) subParts.push(I18N.t('badgeHidden'));
      body.appendChild(el('span', 'item-sub', subParts.join(' · ') || '—'));
      mainBtn.appendChild(body);
      mainBtn.addEventListener('click', function () { openStage(s.id, null); });
      row.appendChild(mainBtn);

      var ctrl = el('div', 'host-song-ctrl');
      var swBtn = el('button', 'switch-hit');
      swBtn.type = 'button';
      swBtn.setAttribute('role', 'switch');
      swBtn.setAttribute('aria-checked', isEnabled ? 'true' : 'false');
      swBtn.setAttribute('aria-label', s.title + ' ' + I18N.t('fieldEnabledLabel'));
      swBtn.appendChild(el('span', 'toggle-track'));
      swBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        swBtn.disabled = true;
        apiFetch(ROOM.api('/songs/' + encodeURIComponent(s.id)), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: !isEnabled }),
        }).then(function (res) {
          if (res.ok) toast(I18N.t(isEnabled ? 'toastSongHidden' : 'toastSongShown'));
          else toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
        }).then(function () {
          swBtn.disabled = false;
        });
      });
      ctrl.appendChild(swBtn);
      ctrl.appendChild(svgChevronRight());
      row.appendChild(ctrl);

      box.appendChild(row);
    });
  }

  function renderWishlist() {
    var list = state.wishlist || [];
    var pendingCount = list.filter(function (w) { return w.status === 'pending'; }).length;
    var badge = $('tabWishBadge');
    badge.hidden = pendingCount === 0;
    badge.textContent = String(pendingCount);
    $('wishCount').textContent = I18N.t('songCountUnit', { n: list.length });

    var box = $('wishBox');
    box.textContent = '';
    box.hidden = list.length === 0;
    $('wishEmpty').hidden = list.length !== 0;

    list.forEach(function (w) {
      var row = el('div', 'qrow' + (w.status !== 'pending' ? ' done' : ''));
      var main = el('div', 'qrow-main');
      var info = el('div', 'item-body');
      var tLine = el('div', 'item-title');
      tLine.appendChild(el('span', '', w.title));
      tLine.appendChild(el('span', 'status-flag is-accent tabular', I18N.t('wishVotes', { n: w.votes || 1 })));
      var stKey = w.status === 'learning' ? 'wishStatusLearning'
        : (w.status === 'learned' ? 'wishStatusLearned'
          : (w.status === 'dismissed' ? 'wishStatusDismissed' : 'wishStatusPending'));
      tLine.appendChild(el('span', 'status-flag', I18N.t(stKey)));
      info.appendChild(tLine);

      var sub = [];
      if (w.artist) sub.push(w.artist);
      if (w.notes && w.notes[0]) {
        var n0 = w.notes[0];
        if (n0.requester) sub.push(n0.requester);
        if (n0.note) sub.push(n0.note);
      }
      if (w.updatedAt) sub.push(I18N.timeAgo(w.updatedAt));
      info.appendChild(el('div', 'item-sub', sub.join(' · ')));
      main.appendChild(info);
      row.appendChild(main);

      var acts = el('div', 'qrow-acts');
      if (w.status === 'pending') {
        acts.appendChild(mkBtn(I18N.t('wishPromote'), 'btn-sm accent', function () {
          return apiFetch(ROOM.api('/wishlist/' + encodeURIComponent(w.id) + '/promote'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          }).then(function (res) {
            if (res.ok) toast(I18N.t('toastWishPromoted', { title: w.title }));
            else toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
          });
        }));
      }
      acts.appendChild(mkBtn(I18N.t('wishRemove'), 'btn-sm danger', function () {
        return apiFetch(ROOM.api('/wishlist/' + encodeURIComponent(w.id)), { method: 'DELETE' })
          .then(function (res) {
            if (res.ok) toast(I18N.t('toastWishRemoved'));
            else toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
          });
      }));
      row.appendChild(acts);
      box.appendChild(row);
    });
  }

  function renderTipManager() {
    var st = state.stats || {};
    var hasTip = !!st.hasTip;
    var frame = $('hostTipFrame');
    $('tipPreviewWrap').hidden = !hasTip;
    $('tipEmptyBox').hidden = hasTip;
    $('tipRemoveBtn').hidden = !hasTip;
    $('tipUploadBtn').textContent = I18N.t(hasTip ? 'tipReplaceBtn' : 'tipUploadBtn');
    if (!hasTip) {
      frame.textContent = '';
      lastHostTipKey = '';
      return;
    }
    var keyStr = String(st.tipUpdatedAt || '1');
    if (keyStr !== lastHostTipKey) {
      lastHostTipKey = keyStr;
      frame.textContent = '';
      var img = document.createElement('img');
      img.className = 'tip-img';
      img.alt = I18N.t('tipMgrTitle');
      img.src = ROOM.tipUrl + '?v=' + encodeURIComponent(keyStr);
      frame.appendChild(img);
    }
  }

  // ── Performer Stage Companion ──
  function applyStageScale() {
    var scale = STAGE_SCALES[stageScaleIdx] || 1.15;
    document.documentElement.style.setProperty('--stage-scale', String(scale));
    try { localStorage.setItem('sr_stage_scale', String(scale)); } catch (_) {}
  }

  function loadSongScrollSpeed(songId) {
    try {
      var map = JSON.parse(localStorage.getItem('sr_scroll_speeds') || '{}');
      var idx = SCROLL_SPEEDS.indexOf(map[songId]);
      scrollSpeedIdx = idx !== -1 ? idx : 1;
    } catch (_) {
      scrollSpeedIdx = 1;
    }
    $('scrollSpeedBtn').textContent = SCROLL_SPEEDS[scrollSpeedIdx] + '×';
  }

  function saveSongScrollSpeed(songId) {
    try {
      var map = JSON.parse(localStorage.getItem('sr_scroll_speeds') || '{}');
      map[songId] = SCROLL_SPEEDS[scrollSpeedIdx];
      localStorage.setItem('sr_scroll_speeds', JSON.stringify(map));
    } catch (_) {}
  }

  function stopAutoScroll() {
    scrollRunning = false;
    if (scrollRaf) {
      cancelAnimationFrame(scrollRaf);
      scrollRaf = null;
    }
    $('scrollToggleBtn').textContent = I18N.t('stageAutoScroll');
  }

  function startAutoScroll() {
    if (scrollRunning) return;
    scrollRunning = true;
    scrollLastTs = 0;
    scrollAcc = 0;
    $('scrollToggleBtn').textContent = I18N.t('stagePauseScroll');
    var body = $('stageBody');
    function tick(ts) {
      if (!scrollRunning) return;
      if (scrollLastTs) {
        var dt = Math.min(100, ts - scrollLastTs);
        var pxPerSec = 26 * SCROLL_SPEEDS[scrollSpeedIdx];
        scrollAcc += (pxPerSec * dt) / 1000;
        if (scrollAcc >= 1) {
          var step = Math.floor(scrollAcc);
          scrollAcc -= step;
          body.scrollTop += step;
          if (body.scrollTop + body.clientHeight >= body.scrollHeight - 2) {
            stopAutoScroll();
            return;
          }
        }
      }
      scrollLastTs = ts;
      scrollRaf = requestAnimationFrame(tick);
    }
    scrollRaf = requestAnimationFrame(tick);
  }

  function acquireWakeLock() {
    var pill = $('wakePill');
    if (!navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') {
      pill.className = 'status-tag';
      pill.textContent = I18N.t('stageWakeManual');
      return;
    }
    navigator.wakeLock.request('screen').then(function (lock) {
      wakeLockObj = lock;
      pill.className = 'status-tag tag-ok';
      pill.textContent = I18N.t('stageWakeOn');
      lock.addEventListener('release', function () {
        if (!stageOpen) return;
        pill.className = 'status-tag';
        pill.textContent = I18N.t('stageWakeManual');
      });
    }).catch(function () {
      pill.className = 'status-tag';
      pill.textContent = I18N.t('stageWakeManual');
    });
  }

  function releaseWakeLock() {
    if (wakeLockObj) {
      try { wakeLockObj.release(); } catch (_) {}
      wakeLockObj = null;
    }
  }

  function renderBackTop() {
    var btn = $('backTopBtn');
    var lbl = $('backTopLabel');
    if (btn && lbl) {
      var totalSongs = (state.songs || []).length;
      if (activeHostTab === 'songs' && totalSongs > 0) {
        lbl.textContent = I18N.t('backToTopCount', { n: totalSongs });
      } else {
        lbl.textContent = I18N.t('backToTopShort');
      }
      var visible = !stageOpen && !$('app').hidden && (window.scrollY || window.pageYOffset || 0) > 240;
      btn.classList.toggle('show', visible);
      btn.setAttribute('aria-hidden', visible ? 'false' : 'true');
      btn.tabIndex = visible ? 0 : -1;
    }
    var sBtn = $('stageBackTopBtn');
    var sLbl = $('stageBackTopLabel');
    if (sBtn && sLbl) {
      sLbl.textContent = I18N.t('backToTopShort');
      var noBar = stageActiveTab !== 'lyrics';
      sBtn.classList.toggle('no-bar', noBar);
      var barEl = $('stageThumbBar');
      var barH = (!noBar && stageOpen && barEl && !barEl.hidden) ? barEl.offsetHeight : 0;
      sBtn.style.bottom = barH > 0 ? (barH + 16) + 'px' : '';
      var stageVisible = stageOpen && ($('stageBody').scrollTop || 0) > 240;
      sBtn.classList.toggle('show', stageVisible);
      sBtn.setAttribute('aria-hidden', stageVisible ? 'false' : 'true');
      sBtn.tabIndex = stageVisible ? 0 : -1;
    }
  }

  function switchStageTab(tabName) {
    stageActiveTab = tabName;
    if (tabName !== 'lyrics') stopAutoScroll();
    var btns = document.querySelectorAll('#stageTabs .tab');
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute('data-stage-tab') === tabName;
      btns[i].classList.toggle('active', on);
      btns[i].setAttribute('aria-selected', on ? 'true' : 'false');
    }
    $('stagePaneLyrics').hidden = tabName !== 'lyrics';
    $('stagePaneSheets').hidden = tabName !== 'sheets';
    $('stagePaneEdit').hidden = tabName !== 'edit';
    $('stageThumbBar').hidden = tabName !== 'lyrics';
    if (tabName === 'sheets') renderStageSheets();
    renderBackTop();
  }

  function renderStageLiveHeader() {
    if (!stageOpen) return;
    var row = $('stageLiveRow');
    row.textContent = '';

    var allQ = state.queue || [];
    var wait = allQ.filter(function (r) { return r.status === 'waiting'; });
    var np = state.nowPlaying;

    var currentQueueItem = null;
    if (stageQueueId) {
      currentQueueItem = allQ.find(function (r) { return r.id === stageQueueId; }) || null;
    }
    if (!currentQueueItem && np && np.songId && np.songId === stageSongId) {
      currentQueueItem = allQ.find(function (r) { return r.id === np.id; }) || np;
      stageQueueId = np.id;
    }

    var isLivePlaying = !!(np && currentQueueItem && np.id === currentQueueItem.id);
    var isWaiting = !!(currentQueueItem && currentQueueItem.status === 'waiting');

    var left = el('div', 'btn-row');
    if (isLivePlaying) {
      left.appendChild(mkBtn(I18N.t(wait.length > 0 ? 'actDoneNext' : 'actDoneOnly'), 'btn-sm ok-solid', function () {
        return finishAndNext().then(function (data) {
          if (data && data.nowPlaying && data.nowPlaying.songId) {
            openStage(data.nowPlaying.songId, data.nowPlaying.id);
          } else {
            renderStageLiveHeader();
          }
        });
      }));
      left.appendChild(mkBtn(I18N.t('actCancelLive'), 'btn-sm danger', function () {
        return queueAction(np.id, 'cancel', I18N.t('toastCancelledLive', { title: np.title })).then(function () {
          stageQueueId = null;
          renderStageLiveHeader();
        });
      }));
    } else if (isWaiting) {
      left.appendChild(mkBtn(I18N.t('stageStartNow'), 'btn-sm live-solid', function () {
        return queueAction(currentQueueItem.id, 'play').then(function () {
          renderStageLiveHeader();
        });
      }));
      left.appendChild(mkBtn(I18N.t('stageCancelWait'), 'btn-sm danger', function () {
        return queueAction(currentQueueItem.id, 'cancel', I18N.t('toastCancelledQueue', { title: currentQueueItem.title })).then(function () {
          stageQueueId = null;
          renderStageLiveHeader();
        });
      }));
    } else {
      left.appendChild(el('span', 'status-flag', I18N.t('stageReviewMode')));
    }
    row.appendChild(left);

    if (isLivePlaying && wait.length > 0) {
      var nxt = wait[0];
      var nextBtn = el('button', 'stage-upnext-btn', I18N.t('stageUpNext', { title: nxt.title }) + ' ›');
      nextBtn.type = 'button';
      nextBtn.addEventListener('click', function () {
        var s = findSongByQueueItem(nxt);
        if (s) openStage(s.id, nxt.id);
      });
      row.appendChild(nextBtn);
    } else if (!isLivePlaying && np) {
      var jumpBtn = el('button', 'stage-upnext-btn', I18N.t('stageJumpLive') + ' ›');
      jumpBtn.type = 'button';
      jumpBtn.addEventListener('click', function () {
        var s = findSongByQueueItem(np);
        if (s) openStage(s.id, np.id);
      });
      row.appendChild(jumpBtn);
    }
  }

  function renderStageLyrics() {
    var song = stageSongDetail;
    if (!song) return;

    var trLabel = stageTranspose === 0
      ? I18N.t('stageOriginalKey')
      : (stageTranspose > 0 ? '+' + stageTranspose : String(stageTranspose));
    $('trResetBtn').textContent = trLabel;

    var progEl = $('stageProgStrip');
    if (song.chordProgression) {
      progEl.hidden = false;
      progEl.textContent = CP
        ? CP.transposeProgression(song.chordProgression, stageTranspose)
        : song.chordProgression;
    } else {
      progEl.hidden = true;
    }

    var box = $('stageCpBox');
    var empty = $('stageLyricsEmpty');
    if (song.lyrics && song.lyrics.trim()) {
      box.hidden = false;
      empty.hidden = true;
      if (CP) {
        CP.renderToElement(box, song.lyrics, {
          semitones: stageTranspose,
          baseKey: song.keyNote || '',
        });
      } else {
        box.textContent = song.lyrics;
      }
    } else {
      box.textContent = '';
      box.hidden = true;
      empty.hidden = false;
    }
  }

  function cleanupPdfViewers() {
    if (typeof activePdfCleanup === 'function') {
      try { activePdfCleanup(); } catch (_) {}
      activePdfCleanup = null;
    }
  }

  function loadPdfJs() {
    if (!pdfLibPromise) {
      pdfLibPromise = import('/vendor/pdfjs/pdf.min.mjs').then(function (mod) {
        var pdfjs = mod && mod.getDocument ? mod : (mod && mod.default ? mod.default : mod);
        if (pdfjs && pdfjs.GlobalWorkerOptions) {
          pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
        }
        return pdfjs;
      });
    }
    return pdfLibPromise;
  }

  function mountPdfCanvasViewer(container, pdfUrl) {
    var statusEl = el('div', 'empty', I18N.t('stagePdfLoading'));
    container.appendChild(statusEl);
    var destroyed = false;
    var pdfDoc = null;
    var observer = null;
    var activeCanvases = []; // LRU cap <= 5 live canvases

    function evictIfNeeded() {
      while (activeCanvases.length > 5) {
        var oldest = activeCanvases.shift();
        if (oldest && oldest.canvas) {
          oldest.canvas.width = 0;
          oldest.canvas.height = 0;
          oldest.slot.textContent = '';
          oldest.rendered = false;
        }
        if (oldest && oldest.page && typeof oldest.page.cleanup === 'function') {
          try { oldest.page.cleanup(); } catch (_) {}
        }
      }
    }

    loadPdfJs().then(function (pdfjs) {
      if (destroyed) return;
      var loadingTask = pdfjs.getDocument({
        url: pdfUrl,
        cMapUrl: '/vendor/pdfjs/cmaps/',
        cMapPacked: true,
        withCredentials: true,
      });
      return loadingTask.promise;
    }).then(function (doc) {
      if (destroyed || !doc) return;
      pdfDoc = doc;
      container.textContent = '';

      var slots = [];
      for (var p = 1; p <= doc.numPages; p++) {
        var slot = el('div', 'pdf-page-slot');
        slot.setAttribute('data-page', String(p));
        slot.textContent = I18N.t('stagePageLabel', { cur: p, total: doc.numPages });
        container.appendChild(slot);
        slots.push({ num: p, slot: slot, rendered: false, rendering: false, canvas: null, page: null });
      }

      function renderSlot(entry) {
        if (destroyed || entry.rendered || entry.rendering) return;
        entry.rendering = true;
        doc.getPage(entry.num).then(function (page) {
          if (destroyed) return;
          entry.page = page;
          var baseVp = page.getViewport({ scale: 1 });
          var targetWidth = Math.max(300, container.clientWidth || 720);
          var cssScale = targetWidth / baseVp.width;
          var dpr = Math.min(window.devicePixelRatio || 1, 2);
          var vp = page.getViewport({ scale: cssScale * dpr });

          var canvas = document.createElement('canvas');
          canvas.width = Math.floor(vp.width);
          canvas.height = Math.floor(vp.height);
          canvas.style.width = '100%';
          canvas.style.height = 'auto';

          var ctx = canvas.getContext('2d');
          return page.render({ canvasContext: ctx, viewport: vp }).promise.then(function () {
            if (destroyed) {
              canvas.width = 0;
              canvas.height = 0;
              return;
            }
            entry.slot.textContent = '';
            entry.slot.appendChild(canvas);
            entry.canvas = canvas;
            entry.rendered = true;
            entry.rendering = false;
            activeCanvases.push(entry);
            evictIfNeeded();
          });
        }).catch(function () {
          entry.rendering = false;
        });
      }

      if ('IntersectionObserver' in window) {
        observer = new IntersectionObserver(function (entries) {
          entries.forEach(function (io) {
            if (!io.isIntersecting) return;
            var idx = Number(io.target.getAttribute('data-page')) - 1;
            if (slots[idx]) renderSlot(slots[idx]);
          });
        }, { root: $('stageBody'), rootMargin: '250px 0px' });
        slots.forEach(function (s) { observer.observe(s.slot); });
      } else {
        slots.slice(0, 5).forEach(renderSlot);
      }
      if (slots[0]) renderSlot(slots[0]);
    }).catch(function () {
      if (destroyed) return;
      container.textContent = '';
      container.appendChild(el('div', 'empty', I18N.t('stagePdfErr')));
    });

    return function cleanup() {
      destroyed = true;
      if (observer) { observer.disconnect(); observer = null; }
      activeCanvases.forEach(function (entry) {
        if (entry.canvas) { entry.canvas.width = 0; entry.canvas.height = 0; }
        if (entry.page && typeof entry.page.cleanup === 'function') {
          try { entry.page.cleanup(); } catch (_) {}
        }
      });
      activeCanvases = [];
      if (pdfDoc && typeof pdfDoc.destroy === 'function') {
        try { pdfDoc.destroy(); } catch (_) {}
      }
    };
  }

  function renderStageSheets() {
    cleanupPdfViewers();
    var song = stageSongDetail;
    if (!song) return;
    var sheets = Array.isArray(song.sheets) ? song.sheets : [];

    var badge = $('stageSheetBadge');
    badge.hidden = sheets.length === 0;
    badge.textContent = String(sheets.length);

    var extLink = $('stageExtLink');
    if (song.externalTabUrl) {
      extLink.hidden = false;
      extLink.href = song.externalTabUrl;
    } else {
      extLink.hidden = true;
      extLink.removeAttribute('href');
    }

    var stack = $('stageSheetStack');
    stack.textContent = '';
    stack.className = 'sheet-stack' +
      (sheetDimmed ? ' dimmed' : '') +
      (sheetZoomMode === '125' ? ' zoom-125' : (sheetZoomMode === '150' ? ' zoom-150' : ''));
    $('sheetZoomBtn').textContent = sheetZoomMode === 'fit' ? I18N.t('stageZoomFit') : sheetZoomMode + '%';
    $('sheetDimBtn').className = 'btn-sm' + (sheetDimmed ? ' accent' : '');

    stack.hidden = sheets.length === 0;
    $('stageSheetsEmpty').hidden = sheets.length !== 0;

    var cleanups = [];
    sheets.forEach(function (sh) {
      var sheetUrl = ROOM.api('/sheets/' + encodeURIComponent(song.id) + '/' + encodeURIComponent(sh.id));
      var card = el('div', 'sheet-page-card');
      var head = el('div', 'sheet-page-head');
      head.appendChild(el('span', '', sh.name || sh.id));

      if (sh.mime === 'application/pdf') {
        var rawLink = el('a', 'btn-sm', I18N.t('stageOpenRawPdf'));
        rawLink.href = sheetUrl;
        rawLink.target = '_blank';
        rawLink.rel = 'noopener';
        head.appendChild(rawLink);
        card.appendChild(head);

        var wrap = el('div', 'sheet-media-wrap');
        card.appendChild(wrap);
        stack.appendChild(card);
        cleanups.push(mountPdfCanvasViewer(wrap, sheetUrl));
      } else {
        card.appendChild(head);
        var imgWrap = el('div', 'sheet-media-wrap');
        var img = document.createElement('img');
        img.src = sheetUrl;
        img.alt = sh.name || song.title;
        img.loading = 'lazy';
        imgWrap.appendChild(img);
        card.appendChild(imgWrap);
        stack.appendChild(card);
      }
    });

    activePdfCleanup = function () {
      cleanups.forEach(function (fn) { try { fn(); } catch (_) {} });
    };
  }

  function renderStageEditForm() {
    var song = stageSongDetail;
    if (!song) return;
    $('stEdTitle').value = song.title || '';
    $('stEdArtist').value = song.artist || '';
    $('stEdTag').value = song.tag || '';
    $('stEdKeyNote').value = song.keyNote || '';
    $('stEdBpm').value = song.bpm || '';
    $('stEdChords').value = song.chordProgression || '';
    $('stEdLyrics').value = song.lyrics || '';
    $('stEdTabUrl').value = song.externalTabUrl || '';
    setStageEditEnabled(song.enabled !== false);

    var listBox = $('stEdSheetList');
    listBox.textContent = '';
    var sheets = Array.isArray(song.sheets) ? song.sheets : [];
    sheets.forEach(function (sh) {
      var item = el('div', 'sheet-file-item');
      var info = el('div', 'item-body');
      info.appendChild(el('div', 'item-title', sh.name || sh.id));
      var kb = Math.max(1, Math.round((sh.size || 0) / 1024));
      info.appendChild(el('div', 'item-sub tabular', (sh.ext || '').replace('.', '').toUpperCase() + ' · ' + kb + ' KB'));
      item.appendChild(info);
      item.appendChild(mkBtn(I18N.t('wishRemove'), 'btn-sm danger', function () {
        return apiFetch(ROOM.api('/songs/' + encodeURIComponent(song.id) + '/sheets/' + encodeURIComponent(sh.id)), {
          method: 'DELETE',
        }).then(function (res) {
          if (!res.ok) {
            toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
            return;
          }
          stageSongDetail.sheets = res.data.sheets || [];
          renderStageEditForm();
          renderStageSheets();
          toast(I18N.t('toastSheetDeleted'));
        });
      }));
      listBox.appendChild(item);
    });
  }

  function setStageEditEnabled(val) {
    stageEditEnabled = !!val;
    var t = $('stEdEnabledToggle');
    t.className = 'toggle' + (stageEditEnabled ? ' on' : '');
    t.setAttribute('aria-checked', stageEditEnabled ? 'true' : 'false');
  }

  function renderStageMetaHeader() {
    var song = stageSongDetail;
    if (!song) return;
    $('stageSongTitle').textContent = song.title || '—';
    var badge = $('stageKeyBadge');
    var metaParts = [];
    if (song.keyNote) metaParts.push(song.keyNote);
    if (song.bpm) metaParts.push(/bpm/i.test(song.bpm) ? song.bpm : song.bpm + ' BPM');
    if (metaParts.length) {
      badge.hidden = false;
      badge.textContent = metaParts.join(' · ');
    } else {
      badge.hidden = true;
    }
    var sheets = Array.isArray(song.sheets) ? song.sheets : [];
    var sb = $('stageSheetBadge');
    sb.hidden = sheets.length === 0;
    sb.textContent = String(sheets.length);
  }

  function openStage(songId, queueId) {
    stopAutoScroll();
    cleanupPdfViewers();
    stageSongId = songId;
    stageQueueId = queueId || null;
    stageTranspose = 0;
    stageOpen = true;
    applyStageScale();
    loadSongScrollSpeed(songId);
    $('stageOverlay').hidden = false;
    $('stageBody').scrollTop = 0;
    renderBackTop();
    acquireWakeLock();

    apiFetch(ROOM.api('/songs/' + encodeURIComponent(songId)))
      .then(function (res) {
        if (!res.ok || !res.data.song) {
          toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
          closeStage();
          return;
        }
        stageSongDetail = res.data.song;
        renderStageMetaHeader();
        renderStageLiveHeader();
        renderStageLyrics();
        renderStageEditForm();

        var hasLyrics = !!(stageSongDetail.lyrics && stageSongDetail.lyrics.trim());
        var hasSheets = Array.isArray(stageSongDetail.sheets) && stageSongDetail.sheets.length > 0;
        switchStageTab(!hasLyrics && hasSheets ? 'sheets' : 'lyrics');
      })
      .catch(function () {
        toast(I18N.t('toastNetworkErr'), true);
        closeStage();
      });
  }

  function closeStage() {
    stopAutoScroll();
    cleanupPdfViewers();
    releaseWakeLock();
    stageOpen = false;
    stageSongId = null;
    stageQueueId = null;
    stageSongDetail = null;
    $('stageOverlay').hidden = true;
    renderBackTop();
  }

  function uploadStageSheets(files) {
    if (!stageSongDetail || !files || !files.length) return;
    var songId = stageSongDetail.id;
    var list = Array.prototype.slice.call(files);
    var chain = Promise.resolve();
    list.forEach(function (file) {
      chain = chain.then(function () {
        if (file.size > 15 * 1024 * 1024) {
          toast(I18N.t('errCodes').sheet_too_large || 'File > 15MB', true);
          return;
        }
        return fetch(ROOM.api('/songs/' + encodeURIComponent(songId) + '/sheets'), {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'X-File-Name': encodeURIComponent(file.name || 'sheet'),
          },
          body: file,
        }).then(function (r) {
          return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, data: d }; });
        }).then(function (res) {
          if (!res.ok) {
            toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
            return;
          }
          stageSongDetail.sheets = res.data.sheets || [];
          renderStageMetaHeader();
          renderStageEditForm();
          if (stageActiveTab === 'sheets') renderStageSheets();
          toast(I18N.t('toastSheetUploaded'));
        }).catch(function () {
          toast(I18N.t('toastNetworkErr'), true);
        });
      });
    });
  }

  function renderAll() {
    I18N.applyDom('host');
    renderThemeToggle();
    setConn(connState === 'on', connKey);
    renderRentalBar();
    renderObservability();
    renderSettings();
    renderTipLinksEditor();
    renderQueue();
    renderSongs();
    renderWishlist();
    renderTipManager();
    renderBackTop();
    if (stageOpen && stageSongDetail) {
      renderStageMetaHeader();
      renderStageLiveHeader();
      renderStageLyrics();
      if (stageActiveTab === 'sheets') renderStageSheets();
    }
  }

  function applyState(next) {
    state = next;
    renderRentalBar();
    renderObservability();
    renderSettings();
    renderQueue();
    renderSongs();
    renderWishlist();
    renderTipManager();
    renderBackTop();
    if (stageOpen) renderStageLiveHeader();
  }

  // ── Quick Add Song Bottom Sheet ──
  function setAddEnabled(val) {
    addModalEnabled = !!val;
    var t = $('edEnabledToggle');
    t.className = 'toggle' + (addModalEnabled ? ' on' : '');
    t.setAttribute('aria-checked', addModalEnabled ? 'true' : 'false');
  }

  function openAddSongModal() {
    $('edTitle').value = '';
    $('edArtist').value = '';
    $('edTag').value = '';
    $('edKeyNote').value = '';
    setAddEnabled(true);
    $('songMask').classList.add('show');
    setTimeout(function () { $('edTitle').focus(); }, 60);
  }

  function closeAddSongModal() {
    $('songMask').classList.remove('show');
  }

  function saveAddSongModal() {
    var title = $('edTitle').value.trim();
    if (!title) { toast(I18N.t('toastTitleRequired'), true); return; }
    var btn = $('songSaveBtn');
    btn.disabled = true;
    apiFetch(ROOM.api('/songs'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: title,
        artist: $('edArtist').value.trim(),
        tag: $('edTag').value.trim(),
        keyNote: $('edKeyNote').value.trim(),
        enabled: addModalEnabled,
      }),
    }).then(function (res) {
      if (!res.ok) {
        toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
        return;
      }
      closeAddSongModal();
      toast(I18N.t('toastSongAdded'));
    }).catch(function () {
      toast(I18N.t('toastNetworkErr'), true);
    }).then(function () {
      btn.disabled = false;
    });
  }

  // ── Batch Import Modal & JSON Export ──
  function openImportModal() {
    $('importText').value = '';
    $('importMask').classList.add('show');
    setTimeout(function () { $('importText').focus(); }, 60);
  }

  function closeImportModal() {
    $('importMask').classList.remove('show');
  }

  function submitImport() {
    var text = $('importText').value.trim();
    if (!text) { toast(I18N.t('toastImportEmpty'), true); return; }
    var btn = $('importSubmitBtn');
    btn.disabled = true;
    apiFetch(ROOM.api('/songs/import'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text, mode: 'merge' }),
    }).then(function (res) {
      if (!res.ok) {
        toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
        return;
      }
      closeImportModal();
      toast(I18N.t('toastImportDone', { added: res.data.added || 0, updated: res.data.updated || 0 }));
    }).catch(function () {
      toast(I18N.t('toastNetworkErr'), true);
    }).then(function () {
      btn.disabled = false;
    });
  }

  function applyStarterTemplate() {
    var sel = $('templateSelect');
    if (!sel) return;
    var btn = $('applyTemplateBtn');
    if (btn) btn.disabled = true;
    apiFetch(ROOM.api('/songs/apply-template'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateId: sel.value, mode: 'merge' }),
    }).then(function (res) {
      if (!res.ok) {
        toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
        return;
      }
      closeImportModal();
      toast(I18N.t('toastTemplateApplied', { added: res.data.added || 0 }));
    }).catch(function () {
      toast(I18N.t('toastNetworkErr'), true);
    }).then(function () {
      if (btn) btn.disabled = false;
    });
  }

  function exportSongsServer(format) {
    var fmt = format === 'csv' ? 'csv' : 'json';
    var url = ROOM.api('/songs/export') + '?format=' + fmt;
    var a = document.createElement('a');
    a.href = url;
    a.download = (ROOM.slug || 'setlist') + '-songs.' + fmt;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    toast(I18N.t('toastExported'));
  }

  // ── QR & Tip ──
  function loadQr() {
    ['audience', 'host'].forEach(function (kind) {
      fetch(ROOM.api('/qr') + '?to=' + kind, { credentials: 'same-origin' })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          qrData[kind] = d;
          var box = $(kind === 'audience' ? 'qrImg' : 'qrImgHost');
          var urlBox = $(kind === 'audience' ? 'qrUrl' : 'qrUrlHost');
          box.textContent = '';
          if (d.dataUrl) {
            var img = document.createElement('img');
            img.src = d.dataUrl;
            img.alt = I18N.t(kind === 'audience' ? 'qrAudienceTitle' : 'qrHostTitle');
            box.appendChild(img);
          } else {
            box.appendChild(el('div', 'empty', d.error || I18N.t('qrUnavailable')));
          }
          urlBox.textContent = d.url || '';
        })
        .catch(function () {});
    });
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        function () { toast(I18N.t('toastCopied')); },
        function () { toast(I18N.t('toastCopyFailed'), true); }
      );
      return;
    }
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast(I18N.t('toastCopied')); }
    catch (_) { toast(I18N.t('toastCopyFailed'), true); }
    document.body.removeChild(ta);
  }

  function downloadQr(kind) {
    var d = qrData[kind];
    if (!d || !d.dataUrl) { toast(I18N.t('toastQrPending'), true); return; }
    var a = document.createElement('a');
    a.href = d.dataUrl;
    a.download = kind === 'audience' ? 'song-request-audience-qr.png' : 'song-request-host-qr.png';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  function uploadTipFile(file) {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { toast(I18N.t('toastTipTooLarge'), true); return; }
    var okTypes = ['image/png', 'image/jpeg', 'image/webp'];
    if (file.type && okTypes.indexOf(file.type) === -1) { toast(I18N.t('toastTipBadType'), true); return; }
    var reader = new FileReader();
    reader.onload = function () {
      apiFetch(ROOM.api('/tip'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataUrl: String(reader.result || '') }),
      }).then(function (res) {
        if (!res.ok) { toast(I18N.errMessage(res.data, 'toastActionFailed'), true); return; }
        toast(I18N.t('toastTipUploaded'));
      }).catch(function () { toast(I18N.t('toastNetworkErr'), true); });
    };
    reader.readAsDataURL(file);
  }

  function removeTip() {
    apiFetch(ROOM.api('/tip'), { method: 'DELETE' })
      .then(function (res) {
        if (!res.ok) { toast(I18N.errMessage(res.data, 'toastActionFailed'), true); return; }
        toast(I18N.t('toastTipRemoved'));
      })
      .catch(function () { toast(I18N.t('toastNetworkErr'), true); });
  }

  // ── Auth Boot Flow ──
  function bootAuth() {
    var accLink = $('gateAccountLink');
    if (accLink) {
      accLink.href = '/login?next=' + encodeURIComponent(window.location.pathname + window.location.search);
    }

    var magicKey = '';
    try { magicKey = new URLSearchParams(window.location.search).get('host') || ''; } catch (_) {}

    if (magicKey) {
      fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: magicKey, slug: ROOM.slug || '' }),
      }).then(function (r) {
        stripHostParamFromUrl();
        if (r.ok) { showApp(); connectSse(); loadQr(); probeHealth(); syncHostTabFromUrl(); }
        else { showGate(true); }
      }).catch(function () {
        stripHostParamFromUrl();
        showGate(false);
      });
      return;
    }

    var meUrl = '/api/auth/me' + (ROOM.slug ? ('?slug=' + encodeURIComponent(ROOM.slug)) : '');
    fetch(meUrl, { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d && d.authenticated) { showApp(); connectSse(); loadQr(); probeHealth(); syncHostTabFromUrl(); }
        else { showGate(false); }
      })
      .catch(function () { showGate(false); });
  }

  // ── Bindings ──
  I18N.bindSwitcher(function () { renderAll(); });
  if (THEME) {
    THEME.onChange(renderThemeToggle);
    $('themeBtn').addEventListener('click', function () { THEME.toggle(); });
    $('stageThemeBtn').addEventListener('click', function () { THEME.toggle(); });
  }
  I18N.applyDom('host');
  renderThemeToggle();

  $('obsToggle').addEventListener('click', function () {
    obsOpen = !obsOpen;
    $('obsDrawer').hidden = !obsOpen;
    $('obsToggle').setAttribute('aria-expanded', obsOpen ? 'true' : 'false');
    $('obsToggle').setAttribute('aria-label', I18N.t(obsOpen ? 'obsCollapse' : 'obsExpand'));
  });

  $('loginForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var pw = $('gateKey').value.trim();
    if (!pw) { toast(I18N.t('gateMissingKey'), true); return; }
    var btn = $('gateBtn');
    btn.disabled = true;
    fetch('/api/auth/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: $('gateUser').value || 'host', password: pw, slug: ROOM.slug || '' }),
    }).then(function (r) {
      if (!r.ok) { showGate(true); return; }
      $('gateKey').value = '';
      settingsHydrated = false;
      showApp(); connectSse(); loadQr(); probeHealth(); syncHostTabFromUrl();
    }).catch(function () {
      toast(I18N.t('toastNetworkErr'), true);
    }).then(function () {
      btn.disabled = false;
    });
  });

  $('logoutBtn').addEventListener('click', function () {
    fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' })
      .then(function () { settingsHydrated = false; showGate(false); toast(I18N.t('toastLoggedOut')); })
      .catch(function () { showGate(false); });
  });

  $('probeHealthBtn').addEventListener('click', probeHealth);

  $('simReqBtn').addEventListener('click', function () {
    var btn = $('simReqBtn');
    btn.disabled = true;
    apiFetch(ROOM.api('/test-request'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }).then(function (res) {
      if (res.ok) toast(I18N.t('toastSimSent', { title: res.data.title || '' }));
      else toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
    }).catch(function () {
      toast(I18N.t('toastNetworkErr'), true);
    }).then(function () { btn.disabled = false; });
  });

  $('acceptToggle').addEventListener('click', function () {
    act(state.accepting ? 'pause' : 'accept');
  });

  $('fairQueueToggle').addEventListener('click', function () {
    fairQueueEnabled = !fairQueueEnabled;
    apiFetch(ROOM.api('/settings'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fairQueue: fairQueueEnabled }),
    }).then(function (res) {
      if (res.ok) toast(I18N.t('toastSettingsSaved'));
    });
  });

  Array.prototype.forEach.call(document.querySelectorAll('#defaultThemeSeg .seg-btn'), function (btn) {
    btn.addEventListener('click', function () { setDefaultThemeUi(btn.getAttribute('data-default-theme')); });
  });

  if ($('addTipLinkBtn')) {
    $('addTipLinkBtn').addEventListener('click', function () {
      if (tipLinksDraft.length >= 4) return;
      tipLinksDraft.push({ provider: 'buymeacoffee', label: '', url: '' });
      renderTipLinksEditor();
    });
  }

  $('saveSettingsBtn').addEventListener('click', function () {
    var btn = $('saveSettingsBtn');
    btn.disabled = true;
    var cleanLinks = tipLinksDraft
      .filter(function (x) { return x && x.url && x.url.trim(); })
      .map(function (x) { return { provider: x.provider || 'custom', label: (x.label || '').trim(), url: x.url.trim() }; });
    apiFetch(ROOM.api('/settings'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stageName: $('setStageName').value.trim(),
        tipPrompt: $('setTipPrompt').value.trim(),
        maxPerUser: Number($('setMaxPending').value) || 3,
        fairQueue: fairQueueEnabled,
        defaultTheme: selectedDefaultTheme,
        timezone: $('setTimezone') ? $('setTimezone').value : 'Asia/Shanghai',
        tipLinks: cleanLinks,
      }),
    }).then(function (res) {
      if (res.ok) {
        if (res.data && res.data.settings && Array.isArray(res.data.settings.tipLinks)) {
          tipLinksDraft = res.data.settings.tipLinks.map(function (x) { return { provider: x.provider, label: x.label, url: x.url }; });
          renderTipLinksEditor();
        }
        toast(I18N.t('toastSettingsSaved'));
      } else {
        toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
      }
    }).catch(function () {
      toast(I18N.t('toastNetworkErr'), true);
    }).then(function () { btn.disabled = false; });
  });

  var HOST_TAB_NAMES = ['queue', 'songs', 'wishes', 'insights', 'qr', 'settings'];

  function mountInsightsIfNeeded() {
    var hostAnalytics = window.SR_HOST_ANALYTICS;
    var mountEl = $('insightsMount');
    if (!hostAnalytics || !mountEl) return;
    if (!insightsMounted) {
      insightsMounted = true;
      hostAnalytics.mount(mountEl, ROOM, {
        onPromoteWish: function (wish) {
          if (!wish || !wish.id) return Promise.resolve();
          return apiFetch(ROOM.api('/wishlist/' + encodeURIComponent(wish.id) + '/promote'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          }).then(function (res) {
            if (res.ok) toast(I18N.t('toastWishPromoted', { title: wish.title || '' }));
            else toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
          });
        },
      });
    } else if (typeof hostAnalytics.refresh === 'function') {
      hostAnalytics.refresh();
    }
  }

  function switchHostTab(tabName, syncUrl) {
    if (HOST_TAB_NAMES.indexOf(tabName) === -1) tabName = 'queue';
    activeHostTab = tabName;
    Array.prototype.forEach.call(document.querySelectorAll('#hostTabs .tab'), function (t) {
      var on = t.dataset.tab === tabName;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    HOST_TAB_NAMES.forEach(function (name) {
      var pane = $('tab-' + name);
      if (pane) pane.hidden = name !== tabName;
    });
    if (syncUrl !== false) {
      try {
        var u = new URL(window.location.href);
        if (tabName === 'queue') {
          u.searchParams.delete('tab');
          u.searchParams.delete('range');
        } else {
          u.searchParams.set('tab', tabName);
        }
        var nextUrl = u.pathname + u.search + u.hash;
        var curUrl = window.location.pathname + window.location.search + window.location.hash;
        if (nextUrl !== curUrl) {
          window.history.pushState(window.history.state, '', nextUrl);
        }
      } catch (_) {}
    }
    if (tabName === 'qr') loadQr();
    if (tabName === 'insights') mountInsightsIfNeeded();
    renderBackTop();
  }

  function syncHostTabFromUrl() {
    try {
      var tab = new URLSearchParams(window.location.search).get('tab') || 'queue';
      switchHostTab(tab, false);
    } catch (_) {
      switchHostTab('queue', false);
    }
  }

  window.addEventListener('popstate', syncHostTabFromUrl);

  Array.prototype.forEach.call(document.querySelectorAll('#hostTabs .tab'), function (tab) {
    tab.addEventListener('click', function () {
      switchHostTab(tab.dataset.tab || 'queue', true);
    });
  });

  $('clearDoneBtn').addEventListener('click', function () { act('clearDone'); });
  $('clearAllBtn').addEventListener('click', function () {
    if (window.confirm(I18N.t('confirmClearAll'))) act('clearAll');
  });

  $('songSearch').addEventListener('input', function (e) { songSearch = e.target.value; renderSongs(); });
  Array.prototype.forEach.call(document.querySelectorAll('#tab-songs .seg-btn'), function (btn) {
    btn.addEventListener('click', function () {
      visFilter = btn.dataset.vis || 'all';
      Array.prototype.forEach.call(document.querySelectorAll('#tab-songs .seg-btn'), function (b) {
        var on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      renderSongs();
    });
  });

  // Quick Add & Batch Import
  $('openAddSongBtn').addEventListener('click', openAddSongModal);
  $('edEnabledToggle').addEventListener('click', function () { setAddEnabled(!addModalEnabled); });
  $('songCancelBtn').addEventListener('click', closeAddSongModal);
  $('songSaveBtn').addEventListener('click', saveAddSongModal);
  $('songMask').addEventListener('click', function (e) { if (e.target === $('songMask')) closeAddSongModal(); });

  $('openImportBtn').addEventListener('click', openImportModal);
  $('importCancelBtn').addEventListener('click', closeImportModal);
  $('importSubmitBtn').addEventListener('click', submitImport);
  $('importMask').addEventListener('click', function (e) { if (e.target === $('importMask')) closeImportModal(); });
  if ($('applyTemplateBtn')) $('applyTemplateBtn').addEventListener('click', applyStarterTemplate);
  if ($('importFileBtn') && $('importFileInput')) {
    $('importFileBtn').addEventListener('click', function () {
      $('importFileInput').value = '';
      $('importFileInput').click();
    });
    $('importFileInput').addEventListener('change', function (e) {
      var file = e.target.files && e.target.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        $('importText').value = String(reader.result || '');
      };
      reader.readAsText(file);
    });
  }
  $('exportSongsBtn').addEventListener('click', function () { exportSongsServer('json'); });
  if ($('exportCsvBtn')) $('exportCsvBtn').addEventListener('click', function () { exportSongsServer('csv'); });

  // Stage Companion Bindings
  $('stageCloseBtn').addEventListener('click', closeStage);
  Array.prototype.forEach.call(document.querySelectorAll('#stageTabs .tab'), function (tab) {
    tab.addEventListener('click', function () { switchStageTab(tab.getAttribute('data-stage-tab')); });
  });
  $('stageGoEditBtn').addEventListener('click', function () { switchStageTab('edit'); });

  $('zoomDecBtn').addEventListener('click', function () {
    if (stageScaleIdx > 0) { stageScaleIdx -= 1; applyStageScale(); }
  });
  $('zoomIncBtn').addEventListener('click', function () {
    if (stageScaleIdx < STAGE_SCALES.length - 1) { stageScaleIdx += 1; applyStageScale(); }
  });
  $('trDownBtn').addEventListener('click', function () { stageTranspose -= 1; renderStageLyrics(); });
  $('trUpBtn').addEventListener('click', function () { stageTranspose += 1; renderStageLyrics(); });
  $('trResetBtn').addEventListener('click', function () { stageTranspose = 0; renderStageLyrics(); });

  $('scrollToggleBtn').addEventListener('click', function () {
    if (scrollRunning) stopAutoScroll();
    else startAutoScroll();
  });
  $('scrollSpeedBtn').addEventListener('click', function () {
    scrollSpeedIdx = (scrollSpeedIdx + 1) % SCROLL_SPEEDS.length;
    $('scrollSpeedBtn').textContent = SCROLL_SPEEDS[scrollSpeedIdx] + '×';
    if (stageSongId) saveSongScrollSpeed(stageSongId);
  });
  $('stageBody').addEventListener('touchstart', stopAutoScroll, { passive: true });
  $('stageBody').addEventListener('wheel', stopAutoScroll, { passive: true });
  $('stageBody').addEventListener('scroll', renderBackTop, { passive: true });
  window.addEventListener('scroll', renderBackTop, { passive: true });
  window.addEventListener('resize', renderBackTop, { passive: true });

  $('backTopBtn').addEventListener('click', function () {
    var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
  });
  $('stageBackTopBtn').addEventListener('click', function () {
    var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    $('stageBody').scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
  });
  renderBackTop();

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && stageOpen) acquireWakeLock();
  });

  $('sheetZoomBtn').addEventListener('click', function () {
    sheetZoomMode = sheetZoomMode === 'fit' ? '125' : (sheetZoomMode === '125' ? '150' : 'fit');
    renderStageSheets();
  });
  $('sheetDimBtn').addEventListener('click', function () {
    sheetDimmed = !sheetDimmed;
    renderStageSheets();
  });

  function triggerSheetPicker() {
    $('sheetFileInput').value = '';
    $('sheetFileInput').click();
  }
  $('stageQuickUploadBtn').addEventListener('click', triggerSheetPicker);
  $('stageEmptyUploadBtn').addEventListener('click', triggerSheetPicker);
  $('stEdUploadBtn').addEventListener('click', triggerSheetPicker);
  $('sheetFileInput').addEventListener('change', function (e) {
    if (e.target.files && e.target.files.length) uploadStageSheets(e.target.files);
  });

  $('stEdEnabledToggle').addEventListener('click', function () { setStageEditEnabled(!stageEditEnabled); });
  $('stEdSaveBtn').addEventListener('click', function () {
    if (!stageSongDetail) return;
    var title = $('stEdTitle').value.trim();
    if (!title) { toast(I18N.t('toastTitleRequired'), true); return; }
    var btn = $('stEdSaveBtn');
    btn.disabled = true;
    apiFetch(ROOM.api('/songs/' + encodeURIComponent(stageSongDetail.id)), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: title,
        artist: $('stEdArtist').value.trim(),
        tag: $('stEdTag').value.trim(),
        keyNote: $('stEdKeyNote').value.trim(),
        bpm: $('stEdBpm').value.trim(),
        chordProgression: $('stEdChords').value.trim(),
        lyrics: $('stEdLyrics').value,
        externalTabUrl: $('stEdTabUrl').value.trim(),
        enabled: stageEditEnabled,
      }),
    }).then(function (res) {
      if (!res.ok) { toast(I18N.errMessage(res.data, 'toastActionFailed'), true); return; }
      stageSongDetail = res.data.song;
      renderStageMetaHeader();
      renderStageLyrics();
      renderStageEditForm();
      toast(I18N.t('toastSongUpdated'));
    }).catch(function () {
      toast(I18N.t('toastNetworkErr'), true);
    }).then(function () { btn.disabled = false; });
  });

  $('stageDeleteSongBtn').addEventListener('click', function () {
    if (!stageSongDetail) return;
    if (!window.confirm(I18N.t('confirmDeleteSong', { title: stageSongDetail.title }))) return;
    var targetId = stageSongDetail.id;
    apiFetch(ROOM.api('/songs/' + encodeURIComponent(targetId)), { method: 'DELETE' })
      .then(function (res) {
        if (!res.ok) { toast(I18N.errMessage(res.data, 'toastActionFailed'), true); return; }
        closeStage();
        toast(I18N.t('toastSongDeleted'));
      })
      .catch(function () { toast(I18N.t('toastNetworkErr'), true); });
  });

  // QR & Tip
  $('copyUrlBtn').addEventListener('click', function () {
    if (qrData.audience && qrData.audience.url) {
      copyText(qrData.audience.url);
      fetch(ROOM.api('/qr') + '?to=audience&track=1&export_format=copy_url', { credentials: 'same-origin' }).catch(function () {});
    }
  });
  $('dlQrBtn').addEventListener('click', function () {
    downloadQr('audience');
    fetch(ROOM.api('/qr') + '?to=audience&track=1&export_format=png', { credentials: 'same-origin' }).catch(function () {});
  });
  $('copyUrlHostBtn').addEventListener('click', function () { if (qrData.host && qrData.host.url) copyText(qrData.host.url); });
  $('dlQrHostBtn').addEventListener('click', function () { downloadQr('host'); });
  if ($('rotateStageKeyBtn')) {
    $('rotateStageKeyBtn').addEventListener('click', function () {
      if (!window.confirm(I18N.t('confirmRotateStageKey'))) return;
      apiFetch(ROOM.api('/stage-key/rotate'), { method: 'POST' })
        .then(function (res) {
          if (!res.ok) { toast(I18N.errMessage(res.data, 'toastActionFailed'), true); return; }
          toast(I18N.t('toastStageKeyRotated'));
          loadQr();
        })
        .catch(function () { toast(I18N.t('toastNetworkErr'), true); });
    });
  }

  $('tipUploadBtn').addEventListener('click', function () { $('tipFileInput').value = ''; $('tipFileInput').click(); });
  $('tipFileInput').addEventListener('change', function (e) {
    var f = e.target.files && e.target.files[0];
    if (f) uploadTipFile(f);
  });
  $('tipRemoveBtn').addEventListener('click', removeTip);

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if ($('songMask').classList.contains('show')) closeAddSongModal();
      else if ($('importMask').classList.contains('show')) closeImportModal();
      else if (stageOpen) closeStage();
    }
  });

  bootAuth();
})();
