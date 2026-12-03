'use strict';

(function () {
  var $ = function (id) { return document.getElementById(id); };
  var I18N = window.SR_I18N;
  var THEME = window.SR_THEME;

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

  var state = { accepting: true, nowPlaying: null, songs: [], queue: [], stats: null, settings: null };
  var es = null;
  var gotMessage = false;
  var connState = 'off';
  var connKey = 'invalidKeyStatus';
  var qrData = { audience: null, host: null };
  var healthInfo = { ok: null, latencyMs: null, uptimeSec: null };
  var songSearch = '';
  var visFilter = 'all';
  var editingSongId = null;
  var editingSongTitle = '';
  var editingEnabled = true;
  var selectedDefaultTheme = 'dark';
  var lastHostTipKey = '';
  var settingsHydrated = false;
  var obsOpen = false;

  function renderThemeToggle() {
    if (!THEME) return;
    var isDark = THEME.get() === 'dark';
    $('themeIconSun').hidden = !isDark;
    $('themeIconMoon').hidden = isDark;
    $('themeBtn').setAttribute('aria-label', I18N.t(isDark ? 'themeToggleLight' : 'themeToggleDark'));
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
    // Live connection indicator moves cleanly into the Observability Strip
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
    es = new EventSource('/api/events?host=1');
    es.onmessage = function (e) {
      gotMessage = true;
      setConn(true, 'connected');
      showApp();
      try { applyState(JSON.parse(e.data)); } catch (_) {}
    };
    es.onerror = function () {
      if (!gotMessage) {
        showGate(false);
      } else {
        setConn(false, 'reconnecting');
      }
    };
  }

  function apiFetch(url, opts) {
    var init = Object.assign({ credentials: 'same-origin' }, opts || {});
    return fetch(url, init).then(function (r) {
      if (r.status === 401 || r.status === 403) {
        showGate(false);
      }
      return r.json().catch(function () { return {}; }).then(function (d) {
        return { ok: r.ok, status: r.status, data: d };
      });
    });
  }

  function act(action, payload) {
    var body = Object.assign({ action: action }, payload || {});
    return apiFetch('/api/host', {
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

  function actionBtn(labelKey, cls, onClick) {
    var b = el('button', 'btn-sm' + (cls ? ' ' + cls : ''), I18N.t(labelKey));
    b.type = 'button';
    b.addEventListener('click', function () {
      b.disabled = true;
      Promise.resolve(onClick()).then(function () { b.disabled = false; });
    });
    return b;
  }

  function qrow(item, playing) {
    var isDone = item.status === 'done' || item.status === 'skipped';
    var row = el('div', 'qrow' + (playing ? ' playing' : '') + (isDone ? ' done' : ''));

    var main = el('div', 'qrow-main');
    var rank = el('div', 'rank-badge tabular');
    if (playing) rank.appendChild(svgNoteIcon());
    else rank.textContent = item.position ? String(item.position) : '-';
    main.appendChild(rank);

    var info = el('div', 'item-body');
    var titleLine = el('div', 'item-title');
    titleLine.appendChild(el('span', '', item.title));
    if (item.keyNote) {
      titleLine.appendChild(el('span', 'key-badge teleprompter tabular', item.keyNote));
    }
    info.appendChild(titleLine);

    var parts = [];
    if (item.artist) parts.push(item.artist);
    if (item.nickname) parts.push(item.nickname);
    if (item.status === 'skipped') parts.push(I18N.t('skippedTag'));
    if (item.createdAt) parts.push(I18N.timeAgo(item.createdAt));
    var subText = parts.join(' · ');
    if (item.message) subText += (subText ? ' · ' : '') + item.message;
    info.appendChild(el('div', 'item-sub', subText));
    main.appendChild(info);
    row.appendChild(main);

    var acts = el('div', 'qrow-acts');
    if (playing) {
      acts.appendChild(actionBtn('actDone', 'ok', function () { return act('done', { id: item.id }); }));
      acts.appendChild(actionBtn('actRequeue', '', function () { return act('requeue', { id: item.id }); }));
    } else if (item.status === 'waiting') {
      acts.appendChild(actionBtn('actPlay', 'live', function () { return act('play', { id: item.id }); }));
      acts.appendChild(actionBtn('actTop', 'accent', function () { return act('top', { id: item.id }); }));
      acts.appendChild(actionBtn('actSkip', '', function () { return act('skip', { id: item.id }); }));
    } else {
      acts.appendChild(actionBtn('actRequeue', '', function () { return act('requeue', { id: item.id }); }));
    }
    acts.appendChild(actionBtn('actDelete', '', function () { return act('remove', { id: item.id }); }));
    row.appendChild(acts);
    return row;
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
    try {
      $('healthUrl').textContent = new URL(pubUrl).host;
    } catch (_) {
      $('healthUrl').textContent = pubUrl;
    }

    var pill = $('healthPill');
    var sumHealth = $('obsSumHealth');
    if (healthInfo.ok === true) {
      pill.className = 'pill pill-ok tabular';
      pill.textContent = I18N.t('healthOk') + ' · ' + healthInfo.latencyMs + 'ms';
      sumHealth.textContent = I18N.t('healthOk');
    } else if (healthInfo.ok === false) {
      pill.className = 'pill pill-closed';
      pill.textContent = I18N.t('healthErr');
      sumHealth.textContent = I18N.t('healthErr');
    } else {
      pill.className = 'pill';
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

  function renderQueue() {
    var wait = (state.queue || []).filter(function (r) { return r.status === 'waiting'; });
    var done = (state.queue || []).filter(function (r) { return r.status === 'done' || r.status === 'skipped'; });

    var pb = $('playingBox');
    pb.textContent = '';
    if (state.nowPlaying) {
      var cur = (state.queue || []).filter(function (r) { return r.id === state.nowPlaying.id; })[0];
      pb.appendChild(qrow(cur || state.nowPlaying, true));
    } else {
      pb.appendChild(el('div', 'empty', I18N.t('emptyPlaying')));
    }

    var wb = $('waitBox');
    wb.textContent = '';
    if (wait.length === 0) wb.appendChild(el('div', 'empty', I18N.t('emptyWaiting')));
    else wait.forEach(function (r) { wb.appendChild(qrow(r, false)); });

    var db = $('doneBox');
    db.textContent = '';
    if (done.length === 0) db.appendChild(el('div', 'empty', I18N.t('emptyDone')));
    else done.forEach(function (r) { db.appendChild(qrow(r, false)); });

    $('waitHint').textContent = wait.length ? I18N.t('songCountUnit', { n: wait.length }) : '';
  }

  function setDefaultThemeUi(mode) {
    selectedDefaultTheme = mode === 'light' || mode === 'system' ? mode : 'dark';
    var btns = document.querySelectorAll('#defaultThemeSeg .seg-btn');
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute('data-default-theme') === selectedDefaultTheme;
      btns[i].classList.toggle('active', on);
      btns[i].setAttribute('aria-checked', on ? 'true' : 'false');
    }
  }

  function renderSettings() {
    var t = $('acceptToggle');
    t.className = 'toggle' + (state.accepting ? ' on' : '');
    t.setAttribute('aria-checked', state.accepting ? 'true' : 'false');
    $('acceptHint').textContent = I18N.t(state.accepting ? 'acceptHintOn' : 'acceptHintOff');

    var st = state.settings;
    if (st) {
      if (THEME && st.defaultTheme) THEME.applyStageDefault(st.defaultTheme);
      if (!settingsHydrated) {
        $('setStageName').value = st.stageName || '';
        $('setTipPrompt').value = st.tipPrompt || '';
        $('setMaxPending').value = String(st.maxPending || 2);
        setDefaultThemeUi(st.defaultTheme || 'dark');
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

    $('songCount').textContent = I18N.t('songCountUnit', { n: list.length });
    box.hidden = list.length === 0;
    $('songEmpty').hidden = list.length !== 0;

    list.forEach(function (s) {
      var isEnabled = s.enabled !== false;
      var row = el('div', 'host-song-row' + (isEnabled ? '' : ' is-hidden'));

      var mainBtn = el('button', 'host-song-main');
      mainBtn.type = 'button';
      var titleRow = el('div', 'item-title');
      titleRow.appendChild(el('span', '', s.title));
      if (s.keyNote) titleRow.appendChild(el('span', 'key-badge tabular', s.keyNote));
      mainBtn.appendChild(titleRow);

      var subParts = [];
      if (s.artist) subParts.push(s.artist);
      if (s.tag) subParts.push(I18N.tagLabel(s.tag));
      if (!isEnabled) subParts.push(I18N.t('badgeHidden'));
      mainBtn.appendChild(el('div', 'item-sub', subParts.join(' · ') || '—'));
      mainBtn.addEventListener('click', function () { openSongModal(s); });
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
        apiFetch('/api/songs/' + encodeURIComponent(s.id), {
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
      img.src = '/tip.png?v=' + encodeURIComponent(keyStr);
      frame.appendChild(img);
    }
  }

  function renderAll() {
    I18N.applyDom('host');
    renderThemeToggle();
    setConn(connState === 'on', connKey);
    renderObservability();
    renderSettings();
    renderQueue();
    renderSongs();
    renderTipManager();
  }

  function applyState(next) {
    state = next;
    renderObservability();
    renderSettings();
    renderQueue();
    renderSongs();
    renderTipManager();
  }

  // ── Song Add / Edit Bottom Sheet ──
  function setEditEnabled(val) {
    editingEnabled = !!val;
    var t = $('edEnabledToggle');
    t.className = 'toggle' + (editingEnabled ? ' on' : '');
    t.setAttribute('aria-checked', editingEnabled ? 'true' : 'false');
  }

  function openSongModal(song) {
    editingSongId = song ? song.id : null;
    editingSongTitle = song ? (song.title || '') : '';
    $('songModalTitle').textContent = I18N.t(song ? 'editSongTitle' : 'addSongTitle');
    $('songSaveBtn').textContent = I18N.t(song ? 'saveSongBtn' : 'addSongBtn');
    $('songDangerZone').hidden = !song;
    $('edTitle').value = song ? (song.title || '') : '';
    $('edArtist').value = song ? (song.artist || '') : '';
    $('edTag').value = song ? (song.tag || '') : '';
    $('edKeyNote').value = song ? (song.keyNote || '') : '';
    setEditEnabled(song ? song.enabled !== false : true);
    $('songMask').classList.add('show');
    setTimeout(function () { $('edTitle').focus(); }, 60);
  }

  function closeSongModal() {
    editingSongId = null;
    editingSongTitle = '';
    $('songMask').classList.remove('show');
  }

  function saveSongModal() {
    var title = $('edTitle').value.trim();
    if (!title) { toast(I18N.t('toastTitleRequired'), true); return; }
    var payload = {
      title: title,
      artist: $('edArtist').value.trim(),
      tag: $('edTag').value.trim(),
      keyNote: $('edKeyNote').value.trim(),
      enabled: editingEnabled,
    };
    var url = editingSongId ? '/api/songs/' + encodeURIComponent(editingSongId) : '/api/songs';
    var method = editingSongId ? 'PATCH' : 'POST';
    var isEdit = !!editingSongId;
    var btn = $('songSaveBtn');
    btn.disabled = true;
    apiFetch(url, {
      method: method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).then(function (res) {
      if (!res.ok) {
        toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
        return;
      }
      closeSongModal();
      toast(I18N.t(isEdit ? 'toastSongUpdated' : 'toastSongAdded'));
    }).catch(function () {
      toast(I18N.t('toastNetworkErr'), true);
    }).then(function () {
      btn.disabled = false;
    });
  }

  function deleteEditingSong() {
    if (!editingSongId) return;
    if (!window.confirm(I18N.t('confirmDeleteSong', { title: editingSongTitle }))) return;
    var targetId = editingSongId;
    var btn = $('songDeleteBtn');
    btn.disabled = true;
    apiFetch('/api/songs/' + encodeURIComponent(targetId), { method: 'DELETE' })
      .then(function (res) {
        if (!res.ok) {
          toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
          return;
        }
        closeSongModal();
        toast(I18N.t('toastSongDeleted'));
      })
      .catch(function () {
        toast(I18N.t('toastNetworkErr'), true);
      })
      .then(function () {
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
    apiFetch('/api/songs/import', {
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

  function exportSongsJson() {
    var data = (state.songs || []).map(function (s) {
      return {
        title: s.title,
        artist: s.artist || '',
        tag: s.tag || '',
        keyNote: s.keyNote || '',
        enabled: s.enabled !== false,
      };
    });
    var blob = new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'song-request-setlist.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    toast(I18N.t('toastExported'));
  }

  // ── QR & Tip ──
  function loadQr() {
    ['audience', 'host'].forEach(function (kind) {
      fetch('/api/qr?to=' + kind, { credentials: 'same-origin' })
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
    if (file.size > 2 * 1024 * 1024) {
      toast(I18N.t('toastTipTooLarge'), true);
      return;
    }
    var okTypes = ['image/png', 'image/jpeg', 'image/webp'];
    if (file.type && okTypes.indexOf(file.type) === -1) {
      toast(I18N.t('toastTipBadType'), true);
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      apiFetch('/api/tip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataUrl: String(reader.result || '') }),
      }).then(function (res) {
        if (!res.ok) {
          toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
          return;
        }
        toast(I18N.t('toastTipUploaded'));
      }).catch(function () {
        toast(I18N.t('toastNetworkErr'), true);
      });
    };
    reader.readAsDataURL(file);
  }

  function removeTip() {
    apiFetch('/api/tip', { method: 'DELETE' })
      .then(function (res) {
        if (!res.ok) {
          toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
          return;
        }
        toast(I18N.t('toastTipRemoved'));
      })
      .catch(function () {
        toast(I18N.t('toastNetworkErr'), true);
      });
  }

  // ── Auth Boot Flow ──
  function bootAuth() {
    var magicKey = '';
    try { magicKey = new URLSearchParams(window.location.search).get('host') || ''; } catch (_) {}

    if (magicKey) {
      fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: magicKey }),
      }).then(function (r) {
        stripHostParamFromUrl();
        if (r.ok) {
          showApp();
          connectSse();
          loadQr();
          probeHealth();
        } else {
          showGate(true);
        }
      }).catch(function () {
        stripHostParamFromUrl();
        showGate(false);
      });
      return;
    }

    fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d && d.authenticated) {
          showApp();
          connectSse();
          loadQr();
          probeHealth();
        } else {
          showGate(false);
        }
      })
      .catch(function () {
        showGate(false);
      });
  }

  // ── Event Bindings ──
  I18N.bindSwitcher(function () { renderAll(); });
  if (THEME) {
    THEME.onChange(renderThemeToggle);
    $('themeBtn').addEventListener('click', function () { THEME.toggle(); });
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
      body: JSON.stringify({ username: $('gateUser').value || 'host', password: pw }),
    }).then(function (r) {
      if (!r.ok) {
        showGate(true);
        return;
      }
      $('gateKey').value = '';
      settingsHydrated = false;
      showApp();
      connectSse();
      loadQr();
      probeHealth();
    }).catch(function () {
      toast(I18N.t('toastNetworkErr'), true);
    }).then(function () {
      btn.disabled = false;
    });
  });

  $('logoutBtn').addEventListener('click', function () {
    fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' })
      .then(function () {
        settingsHydrated = false;
        showGate(false);
        toast(I18N.t('toastLoggedOut'));
      })
      .catch(function () {
        showGate(false);
      });
  });

  $('probeHealthBtn').addEventListener('click', probeHealth);

  $('simReqBtn').addEventListener('click', function () {
    var btn = $('simReqBtn');
    btn.disabled = true;
    apiFetch('/api/test-request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }).then(function (res) {
      if (res.ok) toast(I18N.t('toastSimSent', { title: res.data.title || '' }));
      else toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
    }).catch(function () {
      toast(I18N.t('toastNetworkErr'), true);
    }).then(function () {
      btn.disabled = false;
    });
  });

  $('acceptToggle').addEventListener('click', function () {
    act(state.accepting ? 'pause' : 'accept');
  });

  Array.prototype.forEach.call(document.querySelectorAll('#defaultThemeSeg .seg-btn'), function (btn) {
    btn.addEventListener('click', function () {
      setDefaultThemeUi(btn.getAttribute('data-default-theme'));
    });
  });

  $('saveSettingsBtn').addEventListener('click', function () {
    var btn = $('saveSettingsBtn');
    btn.disabled = true;
    apiFetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stageName: $('setStageName').value.trim(),
        tipPrompt: $('setTipPrompt').value.trim(),
        maxPending: Number($('setMaxPending').value) || 2,
        defaultTheme: selectedDefaultTheme,
      }),
    }).then(function (res) {
      if (res.ok) toast(I18N.t('toastSettingsSaved'));
      else toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
    }).catch(function () {
      toast(I18N.t('toastNetworkErr'), true);
    }).then(function () {
      btn.disabled = false;
    });
  });

  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (tab) {
    tab.addEventListener('click', function () {
      Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
        t.classList.remove('active');
        t.setAttribute('aria-selected', 'false');
      });
      tab.classList.add('active');
      tab.setAttribute('aria-selected', 'true');
      ['queue', 'songs', 'settings', 'qr'].forEach(function (name) {
        $('tab-' + name).hidden = name !== tab.dataset.tab;
      });
      if (tab.dataset.tab === 'qr') loadQr();
    });
  });

  $('clearDoneBtn').addEventListener('click', function () { act('clearDone'); });
  $('clearAllBtn').addEventListener('click', function () {
    if (window.confirm(I18N.t('confirmClearAll'))) act('clearAll');
  });

  $('songSearch').addEventListener('input', function (e) {
    songSearch = e.target.value;
    renderSongs();
  });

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

  $('openAddSongBtn').addEventListener('click', function () { openSongModal(null); });
  $('edEnabledToggle').addEventListener('click', function () { setEditEnabled(!editingEnabled); });
  $('songCancelBtn').addEventListener('click', closeSongModal);
  $('songSaveBtn').addEventListener('click', saveSongModal);
  $('songDeleteBtn').addEventListener('click', deleteEditingSong);
  $('songMask').addEventListener('click', function (e) { if (e.target === $('songMask')) closeSongModal(); });

  $('openImportBtn').addEventListener('click', openImportModal);
  $('importCancelBtn').addEventListener('click', closeImportModal);
  $('importSubmitBtn').addEventListener('click', submitImport);
  $('importMask').addEventListener('click', function (e) { if (e.target === $('importMask')) closeImportModal(); });

  $('exportSongsBtn').addEventListener('click', exportSongsJson);

  $('copyUrlBtn').addEventListener('click', function () {
    if (qrData.audience && qrData.audience.url) copyText(qrData.audience.url);
  });
  $('dlQrBtn').addEventListener('click', function () { downloadQr('audience'); });
  $('copyUrlHostBtn').addEventListener('click', function () {
    if (qrData.host && qrData.host.url) copyText(qrData.host.url);
  });
  $('dlQrHostBtn').addEventListener('click', function () { downloadQr('host'); });

  $('tipUploadBtn').addEventListener('click', function () {
    $('tipFileInput').value = '';
    $('tipFileInput').click();
  });
  $('tipFileInput').addEventListener('change', function (e) {
    var f = e.target.files && e.target.files[0];
    if (f) uploadTipFile(f);
  });
  $('tipRemoveBtn').addEventListener('click', removeTip);

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      closeSongModal();
      closeImportModal();
    }
  });

  bootAuth();
})();
