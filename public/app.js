'use strict';

(function () {
  var $ = function (id) { return document.getElementById(id); };
  var I18N = window.SR_I18N;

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
    settings: { stageName: '', tipPrompt: '', maxPending: 2 },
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

  function svgNoteIcon() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'icon icon-sm');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    var p = document.createElementNS(ns, 'path');
    p.setAttribute('d', 'M9 18V5l12-2v13');
    var c1 = document.createElementNS(ns, 'circle');
    c1.setAttribute('cx', '6');
    c1.setAttribute('cy', '18');
    c1.setAttribute('r', '3');
    var c2 = document.createElementNS(ns, 'circle');
    c2.setAttribute('cx', '18');
    c2.setAttribute('cy', '16');
    c2.setAttribute('r', '3');
    svg.appendChild(p);
    svg.appendChild(c1);
    svg.appendChild(c2);
    return svg;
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

  function renderNow() {
    var np = state.nowPlaying;
    $('now').classList.toggle('playing', !!np);
    $('nowIdle').hidden = !!np;
    $('nowInfo').hidden = !np;
    if (np) {
      $('nowTitle').textContent = np.title;
      var parts = [];
      if (np.artist) parts.push(np.artist);
      if (np.nickname) parts.push(I18N.t('requestedBy', { name: np.nickname }));
      $('nowArtist').textContent = parts.join(' · ');
    } else {
      $('nowIdle').textContent = I18N.t(state.accepting ? 'nowIdleOpen' : 'nowIdlePaused');
    }
  }

  function renderStatus() {
    var badge = $('openBadge');
    badge.textContent = I18N.t(state.accepting ? 'openBadge' : 'closedBadge');
    badge.className = 'pill ' + (state.accepting ? 'pill-ok' : 'pill-closed');
    var n = state.waitingCount || 0;
    $('waitInfo').textContent = n > 0 ? I18N.t('waitAhead', { n: n }) : I18N.t('waitNone');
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
    $('noResult').hidden = shown.length !== 0;

    shown.forEach(function (s) {
      var picked = myStatus(s.id);
      var btn = el('button', 'song-row' + (picked ? ' picked' : ''));
      btn.type = 'button';

      var meta = el('div', 'item-body');
      var titleRow = el('div', 'item-title');
      titleRow.appendChild(el('span', '', s.title));
      if (s.tag && activeTag === '__ALL__') {
        titleRow.appendChild(el('span', 'song-tag', I18N.tagLabel(s.tag)));
      }
      meta.appendChild(titleRow);
      if (s.artist) meta.appendChild(el('div', 'item-sub', s.artist));
      btn.appendChild(meta);

      var ctaText = picked
        ? I18N.t(picked.status === 'playing' ? 'actionPlaying' : 'actionPicked')
        : I18N.t('actionPick');
      btn.appendChild(el('span', 'song-cta', ctaText));

      if (picked) {
        btn.disabled = true;
      } else {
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
    renderStageOverrides();
    renderConn();
    renderNow();
    renderStatus();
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
    $('pickName').textContent = song.title + (song.artist ? ' · ' + song.artist : '');
    $('nick').value = savedNick();
    $('msg').value = '';
    $('mask').classList.add('show');
    setTimeout(function () { $('nick').focus(); }, 60);
  }

  function closeSheet() {
    pendingSong = null;
    $('mask').classList.remove('show');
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
      closeSheet();
      toast(I18N.t('toastQueued', { n: res.data.position }));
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
    renderNow();
    renderStatus();
    renderMine();
    renderChips();
    renderSongs();
    renderTip();
  }

  I18N.bindSwitcher(function () {
    renderAll();
  });
  I18N.applyDom('audience');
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
  $('sendBtn').addEventListener('click', submit);
  $('mask').addEventListener('click', function (e) { if (e.target === $('mask')) closeSheet(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheet(); });
})();
