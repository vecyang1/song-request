'use strict';

(function () {
  var $ = function (id) { return document.getElementById(id); };
  var I18N = window.SR_I18N;
  var THEME = window.SR_THEME;

  function clientId() {
    var key = 'sr_cid';
    var id = null;
    try { id = localStorage.getItem(key); } catch (_) { id = null; }
    if (!id) {
      id = 'c' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      try { localStorage.setItem(key, id); } catch (_) {}
    }
    return id;
  }

  var CID = clientId();

  function savedNick() {
    try { return localStorage.getItem('sr_nick') || ''; } catch (_) { return ''; }
  }
  function rememberNick(v) {
    try { localStorage.setItem('sr_nick', v); } catch (_) {}
  }

  var state = {
    accepting: true,
    nowPlaying: null,
    waitingCount: 0,
    songs: [],
    mine: [],
    hasTip: false,
    tipUpdatedAt: null,
    settings: { stageName: '', tipPrompt: '', maxPending: 2, defaultTheme: 'dark' },
  };
  var keyword = '';
  var activeTag = '__ALL__';
  var pendingSong = null;
  var connected = true;
  var lastTipKey = '';

  var toastTimer = null;
  function toast(msg, isErr) {
    var el = $('toast');
    el.textContent = msg;
    el.className = 'toast show' + (isErr ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = 'toast'; }, 2600);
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

  function svgPlusIcon() {
    var svg = svgEl('svg', {
      class: 'icon icon-sm',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2.1',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    });
    svg.appendChild(svgEl('line', { x1: '12', y1: '5', x2: '12', y2: '19' }));
    svg.appendChild(svgEl('line', { x1: '5', y1: '12', x2: '19', y2: '12' }));
    return svg;
  }

  function renderThemeToggle() {
    if (!THEME) return;
    var isDark = THEME.get() === 'dark';
    $('themeIconSun').hidden = !isDark;
    $('themeIconMoon').hidden = isDark;
    $('themeBtn').setAttribute('aria-label', I18N.t(isDark ? 'themeToggleLight' : 'themeToggleDark'));
  }

  function myStatus(songId) {
    var mine = state.mine || [];
    for (var i = 0; i < mine.length; i++) {
      if (mine[i].songId === songId) return mine[i];
    }
    return null;
  }

  function renderStageOverrides() {
    var st = state.settings || {};
    if (THEME && st.defaultTheme) THEME.applyStageDefault(st.defaultTheme);

    var brandEl = document.querySelector('.brand-title');
    if (brandEl) {
      brandEl.textContent = st.stageName ? st.stageName : I18N.t('brandAudience');
    }
    document.title = st.stageName ? st.stageName : I18N.t('pageTitleAudience');

    var tipHeadSpan = document.querySelector('#tipCard .tip-head span');
    if (tipHeadSpan) {
      tipHeadSpan.textContent = st.tipPrompt ? st.tipPrompt : I18N.t('tipTitle');
    }

    var foot = document.querySelector('.foot-note');
    if (foot) {
      foot.textContent = I18N.t('footerAudience', { n: st.maxPending || 2 });
    }
  }

  function renderConn() {
    var c = $('conn');
    c.className = 'conn' + (connected ? '' : ' off');
    $('connText').textContent = I18N.t(connected ? 'connected' : 'reconnecting');
  }

  function renderLiveStrip() {
    var np = state.nowPlaying;
    var waitN = state.waitingCount || 0;
    $('now').classList.toggle('playing', !!np);

    var badge = $('openBadge');
    badge.hidden = !!np;
    if (!np) {
      badge.textContent = I18N.t(state.accepting ? 'openBadge' : 'closedBadge');
      badge.className = 'pill ' + (state.accepting ? 'pill-ok' : 'pill-closed');
    }

    $('nowEq').hidden = !np;
    $('nowIdle').hidden = !!np;
    $('nowTitle').hidden = !np;
    $('nowSub').hidden = !np;

    var waitPill = $('waitPill');
    if (waitN > 0) {
      waitPill.hidden = false;
      waitPill.textContent = I18N.t('waitAhead', { n: waitN });
    } else {
      waitPill.hidden = true;
    }

    if (np) {
      $('nowTitle').textContent = np.title;
      var parts = [];
      if (np.artist) parts.push(np.artist);
      if (np.nickname) parts.push(I18N.t('requestedBy', { name: np.nickname }));
      $('nowArtist').textContent = parts.join(' · ');
    } else {
      $('nowIdle').textContent = state.accepting
        ? (waitN > 0 ? I18N.t('waitAhead', { n: waitN }) : I18N.t('nowIdleOpen'))
        : I18N.t('nowIdlePaused');
      if (waitN > 0) waitPill.hidden = true;
    }
  }

  function renderMine() {
    var wrap = $('mineWrap');
    var box = $('mine');
    box.textContent = '';
    var items = state.mine || [];
    wrap.hidden = items.length === 0;
    items.forEach(function (m) {
      var isPlaying = m.status === 'playing';
      var row = el('div', 'mine-item' + (isPlaying ? ' playing' : ''));
      var rank = el('div', 'rank-badge tabular');
      if (isPlaying) rank.appendChild(svgNoteIcon());
      else rank.textContent = m.position ? String(m.position) : '-';

      var info = el('div', 'item-body');
      info.appendChild(el('div', 'item-title', m.title));
      var statusLabel = isPlaying
        ? I18N.t('statusPlaying')
        : I18N.t('statusWaiting', { n: m.position || 1 });
      var subParts = [];
      if (m.artist) subParts.push(m.artist);
      subParts.push(statusLabel);
      info.appendChild(el('div', 'item-sub', subParts.join(' · ')));

      row.appendChild(rank);
      row.appendChild(info);
      box.appendChild(row);
    });
  }

  function collectTags() {
    var list = ['__ALL__'];
    (state.songs || []).forEach(function (s) {
      if (s.tag && list.indexOf(s.tag) === -1) list.push(s.tag);
    });
    return list;
  }

  function renderChips() {
    var box = $('chips');
    box.textContent = '';
    var list = collectTags();
    if (list.length <= 1) {
      box.hidden = true;
      return;
    }
    if (list.indexOf(activeTag) === -1) activeTag = '__ALL__';
    box.hidden = false;
    list.forEach(function (rawTag) {
      var label = rawTag === '__ALL__' ? I18N.t('filterAll') : I18N.tagLabel(rawTag);
      var chip = el('button', 'chip' + (rawTag === activeTag ? ' active' : ''), label);
      chip.type = 'button';
      chip.setAttribute('role', 'tab');
      chip.setAttribute('aria-selected', rawTag === activeTag ? 'true' : 'false');
      chip.addEventListener('click', function () {
        activeTag = rawTag;
        renderChips();
        renderSongs();
      });
      box.appendChild(chip);
    });
  }

  function renderSongs() {
    var box = $('songs');
    box.textContent = '';
    var kw = keyword.trim().toLowerCase();
    var allSongs = state.songs || [];
    var shown = allSongs.filter(function (s) {
      if (activeTag !== '__ALL__' && s.tag !== activeTag) return false;
      if (!kw) return true;
      return (s.title || '').toLowerCase().indexOf(kw) !== -1 ||
             (s.artist || '').toLowerCase().indexOf(kw) !== -1 ||
             I18N.tagLabel(s.tag || '').toLowerCase().indexOf(kw) !== -1;
    });

    $('songCount').textContent = I18N.t('songCountUnit', { n: shown.length });
    box.hidden = shown.length === 0;
    $('noResult').hidden = shown.length !== 0;

    shown.forEach(function (s) {
      var picked = myStatus(s.id);
      var btn = el('button', 'song-row' + (picked ? ' picked' : ''));
      btn.type = 'button';

      var meta = el('div', 'item-body');
      meta.appendChild(el('div', 'item-title', s.title));
      var subParts = [];
      if (s.artist) subParts.push(s.artist);
      if (s.tag && activeTag === '__ALL__') subParts.push(I18N.tagLabel(s.tag));
      if (subParts.length) meta.appendChild(el('div', 'item-sub', subParts.join(' · ')));
      btn.appendChild(meta);

      if (picked) {
        var isPlaying = picked.status === 'playing';
        btn.appendChild(el('span', 'song-state-pill' + (isPlaying ? ' playing' : ''), I18N.t(isPlaying ? 'actionPlaying' : 'actionPicked')));
        btn.disabled = true;
      } else {
        var hit = el('span', 'song-add-hit');
        var circle = el('span', 'song-add-circle');
        circle.appendChild(svgPlusIcon());
        hit.appendChild(circle);
        btn.appendChild(hit);
        btn.setAttribute('aria-label', I18N.t('actionPick') + ' ' + s.title);
        btn.addEventListener('click', function () { openSheet(s); });
      }
      box.appendChild(btn);
    });
  }

  function renderTip() {
    var card = $('tipCard');
    var frame = $('tipImgFrame');
    if (!state.hasTip) {
      card.hidden = true;
      frame.textContent = '';
      lastTipKey = '';
      return;
    }
    var key = String(state.tipUpdatedAt || '1');
    if (key !== lastTipKey) {
      lastTipKey = key;
      frame.textContent = '';
      var img = document.createElement('img');
      img.className = 'tip-img';
      img.alt = (state.settings && state.settings.tipPrompt) || I18N.t('tipTitle');
      img.src = '/tip.png?v=' + encodeURIComponent(key);
      img.addEventListener('error', function () { card.hidden = true; });
      frame.appendChild(img);
    }
    card.hidden = false;
  }

  function renderAll() {
    I18N.applyDom('audience');
    renderThemeToggle();
    renderStageOverrides();
    renderConn();
    renderLiveStrip();
    renderMine();
    renderChips();
    renderSongs();
    renderTip();
    if (pendingSong) {
      $('pickName').textContent = pendingSong.title + (pendingSong.artist ? ' · ' + pendingSong.artist : '');
    }
  }

  function openSheet(song) {
    if (!state.accepting) {
      toast(I18N.t('toastPaused'), true);
      return;
    }
    pendingSong = song;
    $('sheetStepConfirm').hidden = false;
    $('sheetStepTip').hidden = true;
    $('pickName').textContent = song.title + (song.artist ? ' · ' + song.artist : '');
    $('nick').value = savedNick();
    $('msg').value = '';
    $('mask').classList.add('show');
    setTimeout(function () { $('nick').focus(); }, 60);
  }

  function showPostRequestTip(position) {
    pendingSong = null;
    $('sheetStepConfirm').hidden = true;
    $('sheetStepTip').hidden = false;
    $('postReqTitle').textContent = I18N.t('postReqTipTitle', { n: position });
    $('postReqTipPrompt').textContent = (state.settings && state.settings.tipPrompt) || I18N.t('tipTitle');
    var frame = $('postReqTipFrame');
    frame.textContent = '';
    var img = document.createElement('img');
    img.className = 'tip-img';
    img.alt = $('postReqTipPrompt').textContent;
    img.src = '/tip.png?v=' + encodeURIComponent(String(state.tipUpdatedAt || '1'));
    frame.appendChild(img);
  }

  function closeSheet() {
    pendingSong = null;
    $('mask').classList.remove('show');
    $('sheetStepConfirm').hidden = false;
    $('sheetStepTip').hidden = true;
  }

  function submit() {
    if (!pendingSong) return;
    var song = pendingSong;
    var nick = $('nick').value.trim();
    var msg = $('msg').value.trim();
    rememberNick(nick);
    var btn = $('sendBtn');
    btn.disabled = true;
    btn.textContent = I18N.t('submitting');

    fetch('/api/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ songId: song.id, nickname: nick, message: msg, clientId: CID })
    }).then(function (r) {
      return r.json().then(function (d) { return { ok: r.ok, data: d }; });
    }).then(function (res) {
      if (!res.ok) {
        toast(I18N.errMessage(res.data, 'toastRequestFailed'), true);
        return;
      }
      if (state.hasTip) {
        showPostRequestTip(res.data.position);
      } else {
        closeSheet();
        toast(I18N.t('toastQueued', { n: res.data.position }));
      }
    }).catch(function () {
      toast(I18N.t('toastNetworkErr'), true);
    }).then(function () {
      btn.disabled = false;
      btn.textContent = I18N.t('confirmRequest');
    });
  }

  function applyState(next) {
    state = next;
    renderStageOverrides();
    renderLiveStrip();
    renderMine();
    renderChips();
    renderSongs();
    renderTip();
  }

  I18N.bindSwitcher(function () { renderAll(); });
  if (THEME) {
    THEME.onChange(renderThemeToggle);
    $('themeBtn').addEventListener('click', function () { THEME.toggle(); });
  }
  I18N.applyDom('audience');
  renderThemeToggle();
  renderStageOverrides();

  var es = new EventSource('/api/events?clientId=' + encodeURIComponent(CID));
  es.onmessage = function (e) {
    connected = true;
    renderConn();
    try { applyState(JSON.parse(e.data)); } catch (_) {}
  };
  es.onerror = function () {
    connected = false;
    renderConn();
  };

  $('q').addEventListener('input', function (e) {
    keyword = e.target.value;
    renderSongs();
  });
  $('cancelBtn').addEventListener('click', closeSheet);
  $('postReqDoneBtn').addEventListener('click', closeSheet);
  $('sendBtn').addEventListener('click', submit);
  $('mask').addEventListener('click', function (e) { if (e.target === $('mask')) closeSheet(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheet(); });
})();
