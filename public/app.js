'use strict';

(function () {
  var $ = function (id) { return document.getElementById(id); };
  var I18N = window.SR_I18N;
  var THEME = window.SR_THEME;
  var ROOM = window.SR_ROOM || {
    slug: '',
    isDefault: true,
    api: function (p) { return '/api' + (p.charAt(0) === '/' ? p : '/' + p); },
    tipUrl: '/tip.png',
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

  function analytics() {
    return window.SR_ANALYTICS || null;
  }

  function clientId() {
    var key = 'sr_client_id';
    var id = null;
    try {
      id = localStorage.getItem(key) || localStorage.getItem('sr_cid');
    } catch (_) {
      id = null;
    }
    if (!id) {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        id = window.crypto.randomUUID();
      } else {
        id = 'c' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      }
    }
    try { localStorage.setItem(key, id); } catch (_) {}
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
    rentalStatus: 'active',
    nowPlaying: null,
    queue: [],
    waitingCount: 0,
    maxPerUser: 3,
    fairQueue: true,
    ownerTag: '',
    songs: [],
    mine: [],
    hasTip: false,
    tipUpdatedAt: null,
    tipLinks: [],
    settings: { stageName: '', tipPrompt: '', tipLinks: [], maxPerUser: 3, fairQueue: true, defaultTheme: 'light' },
  };
  var activeAudTab = 'catalog';
  var keyword = '';
  var activeTag = '__ALL__';
  var pendingSong = null;
  var connected = true;
  var lastTipKey = '';
  var roomViewTracked = false;
  var tipCardObserved = false;
  var tipCardTracked = false;

  var toastTimer = null;
  function toast(msg, isErr) {
    var elNode = $('toast');
    elNode.textContent = msg;
    elNode.className = 'toast show' + (isErr ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { elNode.className = 'toast'; }, 2600);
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

  function svgCheckIcon() {
    var svg = svgEl('svg', {
      class: 'icon icon-sm',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2.2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    });
    svg.appendChild(svgEl('polyline', { points: '20 6 9 17 4 12' }));
    return svg;
  }

  function svgExternalIcon() {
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
    svg.appendChild(svgEl('path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }));
    svg.appendChild(svgEl('polyline', { points: '15 3 21 3 21 9' }));
    svg.appendChild(svgEl('line', { x1: '10', y1: '14', x2: '21', y2: '3' }));
    return svg;
  }

  function makeEqNode(extraCls) {
    var eq = el('span', extraCls ? ('eq ' + extraCls) : 'eq');
    eq.setAttribute('aria-hidden', 'true');
    eq.appendChild(document.createElement('i'));
    eq.appendChild(document.createElement('i'));
    eq.appendChild(document.createElement('i'));
    return eq;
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

  function formatRank(n) {
    var num = Number(n) || 0;
    if (!num) return '-';
    return num < 10 ? ('0' + num) : String(num);
  }

  function maxCap() {
    return (state.settings && state.settings.maxPerUser) || state.maxPerUser || 3;
  }

  function getTipLinks() {
    if (Array.isArray(state.tipLinks) && state.tipLinks.length) return state.tipLinks;
    if (state.settings && Array.isArray(state.settings.tipLinks) && state.settings.tipLinks.length) {
      return state.settings.tipLinks;
    }
    return [];
  }

  function hasAnyTip() {
    return Boolean(state.hasTip) || getTipLinks().length > 0;
  }

  function renderThemeToggle() {
    if (!THEME) return;
    var isDark = THEME.get() === 'dark';
    $('themeIconSun').toggleAttribute('hidden', !isDark);
    $('themeIconMoon').toggleAttribute('hidden', isDark);
    $('themeBtn').setAttribute('aria-label', I18N.t(isDark ? 'themeToggleLight' : 'themeToggleDark'));
  }

  function normTitle(t) {
    return String(t || '').trim().toLowerCase();
  }

  function findSongForItem(item) {
    if (!item) return null;
    var songs = state.songs || [];
    if (item.songId) {
      for (var i = 0; i < songs.length; i++) {
        if (songs[i].id === item.songId) return songs[i];
      }
    }
    var key = normTitle(item.title);
    if (key) {
      for (var j = 0; j < songs.length; j++) {
        if (normTitle(songs[j].title) === key) return songs[j];
      }
    }
    return null;
  }

  function myStatus(song) {
    var mine = state.mine || [];
    var sId = typeof song === 'string' ? song : (song && song.id);
    var sTitle = typeof song === 'object' && song ? normTitle(song.title) : '';
    for (var i = 0; i < mine.length; i++) {
      if (sId && mine[i].songId === sId) return mine[i];
      if (sTitle && normTitle(mine[i].title) === sTitle) return mine[i];
    }
    return null;
  }

  function switchAudTab(name, syncUrl) {
    if (name !== 'catalog' && name !== 'queue' && name !== 'mine') name = 'catalog';
    activeAudTab = name;
    var tabs = document.querySelectorAll('#audTabs .tab');
    for (var i = 0; i < tabs.length; i++) {
      var on = tabs[i].getAttribute('data-aud-tab') === name;
      tabs[i].classList.toggle('active', on);
      tabs[i].setAttribute('aria-selected', on ? 'true' : 'false');
    }
    $('audTabCatalog').hidden = name !== 'catalog';
    $('audTabQueue').hidden = name !== 'queue';
    $('audTabMine').hidden = name !== 'mine';
    if (syncUrl !== false) {
      try {
        var u = new URL(window.location.href);
        if (name === 'catalog') u.searchParams.delete('tab');
        else u.searchParams.set('tab', name);
        var nextUrl = u.pathname + u.search + u.hash;
        var curUrl = window.location.pathname + window.location.search + window.location.hash;
        if (nextUrl !== curUrl) {
          window.history.pushState(window.history.state, '', nextUrl);
        }
      } catch (_) {}
    }
    renderBackTop();
  }

  function renderStatusBanner() {
    var banner = $('roomStatusBanner');
    if (!banner) return;
    if (state.rentalStatus === 'suspended') {
      banner.hidden = false;
      banner.className = 'status-banner danger';
      banner.textContent = I18N.t('bannerSuspendedAudience');
    } else if (state.rentalStatus === 'expired') {
      banner.hidden = false;
      banner.className = 'status-banner warn';
      banner.textContent = I18N.t('bannerExpiredAudience');
    } else {
      banner.hidden = true;
      banner.textContent = '';
    }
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

    var cap = maxCap();
    $('footNote').textContent = I18N.t('footerAudience', { n: cap });
    $('fairNote').textContent = I18N.t('fairQueueNote', { n: cap });
  }

  function renderConn() {
    var c = $('conn');
    c.className = 'conn' + (connected ? '' : ' off');
    $('connText').textContent = I18N.t(connected ? 'connected' : 'reconnecting');
  }

  function renderHeroMeta() {
    var openBadge = $('openBadge');
    if (openBadge) {
      openBadge.hidden = false;
      openBadge.textContent = I18N.t(state.accepting ? 'openBadge' : 'closedBadge');
      openBadge.className = 'status-dot-label ' + (state.accepting ? 'is-open' : 'is-closed');
    }

    var totalSongs = (state.songs || []).length;
    var totalEl = $('stageSongTotal');
    var totalSep = $('stageTotalSep');
    if (totalEl && totalSep) {
      if (totalSongs > 0) {
        totalSep.hidden = false;
        totalEl.hidden = false;
        totalEl.textContent = I18N.t('songCountUnit', { n: totalSongs });
      } else {
        totalSep.hidden = true;
        totalEl.hidden = true;
        totalEl.textContent = '';
      }
    }

    var waitN = (state.queue || []).length || state.waitingCount || 0;
    var qStat = $('stageQueueStat');
    var qSep = $('stageQueueSep');
    if (qStat && qSep) {
      if (waitN > 0) {
        qSep.hidden = false;
        qStat.hidden = false;
        qStat.textContent = I18N.t('stageQueueStat', { n: waitN });
      } else {
        qSep.hidden = true;
        qStat.hidden = true;
        qStat.textContent = '';
      }
    }

    var qTipBtn = $('quickTipBtn');
    if (qTipBtn) qTipBtn.hidden = !hasAnyTip();
  }

  function renderTabBadges() {
    var totalSongs = (state.songs || []).length;
    var catBadge = $('audCatalogBadge');
    if (catBadge) {
      catBadge.hidden = totalSongs === 0;
      catBadge.textContent = String(totalSongs);
    }

    var qn = state.waitingCount || (state.queue || []).length;
    var qBadge = $('audQueueBadge');
    qBadge.hidden = qn === 0;
    qBadge.textContent = String(qn);

    var used = (state.mine || []).length;
    $('audMineBadge').textContent = used + '/' + maxCap();
  }

  function renderBackTop() {
    var btn = $('backTopBtn');
    var lbl = $('backTopLabel');
    if (!btn || !lbl) return;
    var totalSongs = (state.songs || []).length;
    if (activeAudTab === 'catalog' && totalSongs > 0) {
      lbl.textContent = I18N.t('backToTopCount', { n: totalSongs });
    } else {
      lbl.textContent = I18N.t('backToTopShort');
    }
    var visible = (window.scrollY || window.pageYOffset || 0) > 240;
    btn.classList.toggle('show', visible);
    btn.setAttribute('aria-hidden', visible ? 'false' : 'true');
    btn.tabIndex = visible ? 0 : -1;
  }

  function renderLiveStrip() {
    var np = state.nowPlaying;
    var qList = state.queue || [];
    var waitN = qList.length || state.waitingCount || 0;
    var mine = state.mine || [];
    var hasQ = !np && waitN > 0 && qList[0];

    var nowBtn = $('now');
    nowBtn.classList.toggle('playing', !!np);
    nowBtn.classList.toggle('has-queue', !!hasQ);

    var vinyl = $('minibarVinyl');
    if (vinyl) vinyl.classList.toggle('is-spinning', !!(np || hasQ));

    var art = $('minibarArt');
    if (art) {
      var artSrc = '/assets/stage-cover.webp';
      if (np) artSrc = resolveSongCover(findSongForItem(np) || np);
      else if (hasQ) artSrc = resolveSongCover(findSongForItem(qList[0]) || qList[0]);
      if (art.getAttribute('src') !== artSrc) art.src = artSrc;
    }

    $('nowEq').hidden = !np;

    var qNum = $('minibarQueueCount');
    if (qNum) {
      qNum.hidden = waitN === 0;
      qNum.textContent = waitN > 0 ? String(waitN) : '';
    }

    var myRankEl = $('myRankPill');
    var firstMine = mine[0] || null;
    if (firstMine) {
      myRankEl.hidden = false;
      myRankEl.textContent = firstMine.status === 'playing'
        ? I18N.t('myPlayingChip')
        : I18N.t('myRankChip', { n: firstMine.position || 1 });
    } else {
      myRankEl.hidden = true;
      myRankEl.textContent = '';
    }

    var subRight = $('nowSubRight');
    if (np) {
      $('nowIdle').hidden = true;
      $('nowTitle').hidden = false;
      $('nowTitle').textContent = I18N.t('nowPlayingBar', { title: np.title });

      var parts = [];
      if (np.artist) parts.push(np.artist);
      if (np.requester || np.nickname) parts.push(I18N.t('requestedBy', { name: np.requester || np.nickname }));
      else if (qList[0]) parts.push(I18N.t('upNextSummary', { title: qList[0].title, n: waitN }));
      var subLeft = parts.join(' · ');

      $('nowArtist').textContent = subLeft;
      subRight.hidden = true;
      subRight.textContent = '';
      $('nowSub').hidden = !subLeft && myRankEl.hidden;
    } else if (hasQ) {
      $('nowIdle').hidden = true;
      $('nowTitle').hidden = false;
      $('nowTitle').textContent = I18N.t('upNextBar', { title: qList[0].title });

      var qParts = [];
      if (qList[0].artist) qParts.push(qList[0].artist);
      if (!firstMine) qParts.push(I18N.t('queueTotalSummary', { n: waitN }));
      var qSub = qParts.join(' · ');

      $('nowArtist').textContent = qSub;
      subRight.hidden = true;
      subRight.textContent = '';
      $('nowSub').hidden = !qSub && myRankEl.hidden;
    } else {
      $('nowIdle').hidden = false;
      $('nowTitle').hidden = true;
      $('nowArtist').textContent = '';
      subRight.hidden = true;
      subRight.textContent = '';
      $('nowSub').hidden = myRankEl.hidden;
      $('nowIdle').textContent = I18N.t(state.accepting ? 'nowIdleOpen' : 'nowIdlePaused');
    }
  }

  function withdrawRequest(item, btn) {
    if (btn) btn.disabled = true;
    fetch(ROOM.api('/request/' + encodeURIComponent(item.id)), {
      method: 'DELETE',
      headers: { 'X-Client-Id': CID },
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, data: d }; });
    }).then(function (res) {
      if (!res.ok) {
        toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
        return;
      }
      toast(I18N.t('toastWithdrawn', { title: item.title }));
    }).catch(function () {
      toast(I18N.t('toastNetworkErr'), true);
    }).then(function () {
      if (btn) btn.disabled = false;
    });
  }

  function renderPublicQueue() {
    var nowBox = $('pubNowBox');
    nowBox.textContent = '';
    var np = state.nowPlaying;
    var qList = state.queue || [];
    var myTag = state.ownerTag || '';

    if (np) {
      var card = el('div', 'vinyl-now-card');
      var disc = el('div', 'vinyl-disc vinyl-disc-md is-spinning');
      disc.setAttribute('aria-hidden', 'true');
      disc.appendChild(makeCoverImg(resolveSongCover(findSongForItem(np) || np), 'vinyl-disc-art', 38));
      card.appendChild(disc);

      var info = el('div', 'vinyl-now-body');
      var head = el('div', 'now-card-head');
      var liveMark = el('span', 'track-live-mark');
      liveMark.appendChild(makeEqNode());
      liveMark.appendChild(el('span', '', I18N.t('nowPlayingLabel')));
      head.appendChild(liveMark);
      if (myTag && np.ownerTag === myTag) {
        head.appendChild(el('span', 'queue-flag is-mine', I18N.t('mineBadge')));
      }
      info.appendChild(head);

      info.appendChild(el('div', 'now-card-title', np.title));
      var parts = [];
      if (np.artist) parts.push(np.artist);
      if (np.requester || np.nickname) parts.push(I18N.t('requestedBy', { name: np.requester || np.nickname }));
      if (np.note || np.message) parts.push(np.note || np.message);
      if (parts.length) {
        var subNode = el('div', 'item-sub', parts.join(' · '));
        subNode.setAttribute('data-clarity-mask', 'true');
        info.appendChild(subNode);
      }
      card.appendChild(info);
      nowBox.appendChild(card);
    } else if (qList.length > 0) {
      var ready = el('div', 'stage-ready-card tabular');
      var rDisc = el('div', 'vinyl-disc vinyl-disc-sm');
      rDisc.setAttribute('aria-hidden', 'true');
      rDisc.appendChild(makeCoverImg(resolveSongCover(findSongForItem(qList[0]) || qList[0]), 'vinyl-disc-art', 26));
      ready.appendChild(rDisc);
      ready.appendChild(el('span', 'stage-ready-text', I18N.t('stageReadyLine', { title: qList[0].title })));
      nowBox.appendChild(ready);
    } else {
      var emptyNow = el('div', 'empty');
      emptyNow.appendChild(el('span', '', I18N.t('queueIdleEmpty')));
      var goBtn = el('button', 'btn-sm accent', I18N.t('goPickSong'));
      goBtn.type = 'button';
      goBtn.addEventListener('click', function () { switchAudTab('catalog'); });
      emptyNow.appendChild(goBtn);
      nowBox.appendChild(emptyNow);
    }

    $('pubQueueCount').textContent = I18N.t('songCountUnit', { n: qList.length });
    var box = $('pubQueueList');
    box.textContent = '';
    box.hidden = qList.length === 0;
    $('pubQueueEmpty').hidden = qList.length !== 0;

    var mySeenCount = 0;
    qList.forEach(function (q) {
      var isMine = !!(myTag && q.ownerTag === myTag);
      if (isMine) mySeenCount += 1;

      var row = el('div', 'queue-pub-row' + (isMine ? ' is-mine' : ''));
      row.appendChild(el('span', 'track-rank tabular' + (isMine ? ' is-mine' : ''), formatRank(q.position)));
      row.appendChild(makeCoverImg(resolveSongCover(findSongForItem(q) || q), 'track-art-sm', 42));

      var body = el('div', 'item-body');
      var titleRow = el('div', 'item-title');
      titleRow.appendChild(el('span', '', q.title));
      if (isMine) {
        titleRow.appendChild(el('span', 'queue-flag is-mine', I18N.t('mineBadge')));
        if (mySeenCount > 1) {
          titleRow.appendChild(el('span', 'queue-flag', I18N.t('backupCue')));
        }
      }
      body.appendChild(titleRow);

      var sub = [];
      if (q.artist) sub.push(q.artist);
      if (q.requester || q.nickname) sub.push(q.requester || q.nickname);
      if (q.note || q.message) sub.push(q.note || q.message);
      var subEl = el('div', 'item-sub', sub.join(' · '));
      subEl.setAttribute('data-clarity-mask', 'true');
      body.appendChild(subEl);
      row.appendChild(body);

      if (isMine) {
        var wd = el('button', 'btn-sm danger', I18N.t('actWithdraw'));
        wd.type = 'button';
        wd.addEventListener('click', function () { withdrawRequest(q, wd); });
        row.appendChild(wd);
      }

      box.appendChild(row);
    });
  }

  function renderMineTab() {
    var items = state.mine || [];
    var cap = maxCap();
    var avail = Math.max(0, cap - items.length);

    $('mineQuotaText').textContent = I18N.t('mineQuotaText', { used: items.length, max: cap });
    $('mineQuotaHint').textContent = avail > 0
      ? I18N.t('mineQuotaAvail', { n: avail })
      : I18N.t('mineQuotaFull');

    var box = $('mineList');
    box.textContent = '';
    box.hidden = items.length === 0;
    $('mineEmptyBox').hidden = items.length !== 0;

    items.forEach(function (m) {
      var isPlaying = m.status === 'playing';
      var row = el('div', 'queue-pub-row' + (isPlaying ? ' playing' : ''));
      var rank = el('span', 'track-rank tabular' + (isPlaying ? ' is-live' : ''));
      if (isPlaying) rank.appendChild(makeEqNode());
      else rank.textContent = formatRank(m.position);
      row.appendChild(rank);

      row.appendChild(makeCoverImg(resolveSongCover(findSongForItem(m) || m), 'track-art-sm', 42));

      var info = el('div', 'item-body');
      info.appendChild(el('div', 'item-title', m.title));
      var subParts = [];
      if (m.artist) subParts.push(m.artist);
      subParts.push(isPlaying ? I18N.t('statusPlaying') : I18N.t('statusWaiting', { n: m.position || 1 }));
      info.appendChild(el('div', 'item-sub', subParts.join(' · ')));
      row.appendChild(info);

      if (isPlaying) {
        var liveMark = el('span', 'track-live-mark');
        liveMark.appendChild(el('span', '', I18N.t('statusPlaying')));
        row.appendChild(liveMark);
      } else {
        var wd = el('button', 'btn-sm danger', I18N.t('actWithdraw'));
        wd.type = 'button';
        wd.addEventListener('click', function () { withdrawRequest(m, wd); });
        row.appendChild(wd);
      }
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
      var btn = el('button', 'genre-tab' + (rawTag === activeTag ? ' active' : ''), label);
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', rawTag === activeTag ? 'true' : 'false');
      btn.addEventListener('click', function () {
        activeTag = rawTag;
        renderChips();
        renderSongs(true);
      });
      box.appendChild(btn);
    });
  }

  function renderSongs(fromUserFilter) {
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

    if (fromUserFilter && analytics() && typeof analytics().trackSearch === 'function') {
      var fMode = kw && activeTag !== '__ALL__' ? 'both' : (kw ? 'text' : 'tag_chip');
      analytics().trackSearch(kw.length, shown.length, fMode);
    }

    var isFiltered = !!kw || activeTag !== '__ALL__';
    $('songCount').textContent = isFiltered
      ? I18N.t('songCountFiltered', { shown: shown.length, total: allSongs.length })
      : '';
    box.hidden = shown.length === 0;
    $('noResult').hidden = shown.length !== 0;

    var nrBtn = $('noResultWishBtn');
    if (shown.length === 0) {
      var trimmed = keyword.trim();
      nrBtn.textContent = trimmed ? I18N.t('noResultWishBtn', { q: trimmed }) : I18N.t('wishTrigger');
    }

    var nowSongId = state.nowPlaying ? state.nowPlaying.songId : '';
    var nowSongTitle = state.nowPlaying ? normTitle(state.nowPlaying.title) : '';
    var myTag = state.ownerTag || '';
    var queuedById = {};
    var queuedByTitle = {};
    function recordQueue(map, key, entry) {
      if (!key) return;
      if (!map[key]) map[key] = entry;
      else if (entry.isMine && !map[key].isMine) map[key] = entry;
    }
    (state.queue || []).forEach(function (q) {
      var qIsMine = !!(myTag && q.ownerTag === myTag);
      var entry = { position: q.position, isMine: qIsMine };
      recordQueue(queuedById, q.songId, entry);
      recordQueue(queuedByTitle, normTitle(q.title), entry);
    });

    shown.forEach(function (s) {
      var picked = myStatus(s);
      var sTitleKey = normTitle(s.title);
      var isNow = !!((nowSongId && s.id === nowSongId) || (nowSongTitle && sTitleKey === nowSongTitle));
      var qInfo = queuedById[s.id] || queuedByTitle[sTitleKey] || null;

      var rowCls = 'track-row';
      if (isNow) rowCls += ' is-live';
      else if (picked) rowCls += ' is-picked';
      var btn = el('button', rowCls);
      btn.type = 'button';

      var artWrap = el('span', 'track-art-wrap');
      artWrap.setAttribute('aria-hidden', 'true');
      artWrap.appendChild(makeCoverImg(resolveSongCover(s), 'track-art', 46));
      if (isNow) {
        var liveOverlay = el('span', 'track-art-live');
        liveOverlay.appendChild(makeEqNode('eq-on-photo'));
        artWrap.appendChild(liveOverlay);
      }
      btn.appendChild(artWrap);

      var info = el('span', 'track-info');
      info.appendChild(el('span', 'track-title', s.title));
      var subParts = [];
      if (s.artist) subParts.push(s.artist);
      if (s.tag && activeTag === '__ALL__') subParts.push(I18N.tagLabel(s.tag));
      if (subParts.length) info.appendChild(el('span', 'track-sub', subParts.join(' · ')));
      btn.appendChild(info);

      var trail = el('span', 'track-trail');
      if (isNow) {
        var liveLabel = el('span', 'track-live-mark');
        liveLabel.appendChild(makeEqNode());
        liveLabel.appendChild(el('span', '', I18N.t('actionPlaying')));
        trail.appendChild(liveLabel);
        if (picked) {
          btn.disabled = true;
        } else {
          btn.setAttribute('aria-label', I18N.t('actionPlaying') + ' ' + s.title);
          btn.addEventListener('click', function () { openSheet(s); });
        }
      } else if (picked) {
        var pickedMark = el('span', 'track-picked-mark tabular');
        var rankNum = picked.position || (qInfo && qInfo.position);
        pickedMark.appendChild(el('span', '', rankNum ? ('#' + rankNum) : I18N.t('actionPickedSimple')));
        pickedMark.appendChild(svgCheckIcon());
        trail.appendChild(pickedMark);
        btn.disabled = true;
      } else {
        if (qInfo && qInfo.position) {
          trail.appendChild(el('span', 'track-rank-hint tabular', '#' + qInfo.position));
        }
        var hit = el('span', 'track-add-hit');
        var dot = el('span', 'track-add-dot');
        dot.appendChild(svgPlusIcon());
        hit.appendChild(dot);
        trail.appendChild(hit);
        btn.setAttribute('aria-label', I18N.t('actionPick') + ' ' + s.title);
        btn.addEventListener('click', function () { openSheet(s); });
      }
      btn.appendChild(trail);
      box.appendChild(btn);
    });
  }

  function renderTipLinksInto(container, links, surfaceName) {
    container.textContent = '';
    if (!links.length) {
      container.hidden = true;
      return;
    }
    container.hidden = false;
    links.forEach(function (lk) {
      var a = document.createElement('a');
      a.className = 'tip-link-btn';
      a.href = lk.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.appendChild(el('span', '', lk.label || I18N.t('tipOpenLink')));
      a.appendChild(svgExternalIcon());
      a.addEventListener('click', function () {
        if (analytics() && typeof analytics().track === 'function') {
          analytics().track('tip_open', { cta_surface: surfaceName || 'tip_qr_press' });
        }
      });
      container.appendChild(a);
    });
  }

  function observeTipCardOnce() {
    if (tipCardObserved || !('IntersectionObserver' in window)) return;
    var card = $('tipCard');
    if (!card) return;
    tipCardObserved = true;
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting && !tipCardTracked && !card.hidden) {
          tipCardTracked = true;
          if (analytics() && typeof analytics().track === 'function') {
            analytics().track('tip_open', { cta_surface: 'catalog_tip_card' });
          }
          io.disconnect();
        }
      });
    }, { threshold: 0.5 });
    io.observe(card);
  }

  function renderTip() {
    var card = $('tipCard');
    var qrBlock = $('tipQrBlock');
    var frame = $('tipImgFrame');
    var linksRow = $('tipLinksRow');
    var links = getTipLinks();

    if (!state.hasTip && !links.length) {
      card.hidden = true;
      qrBlock.hidden = true;
      frame.textContent = '';
      linksRow.textContent = '';
      linksRow.hidden = true;
      lastTipKey = '';
      return;
    }

    if (state.hasTip) {
      var key = String(state.tipUpdatedAt || '1');
      if (key !== lastTipKey) {
        lastTipKey = key;
        frame.textContent = '';
        var img = document.createElement('img');
        img.className = 'tip-img';
        img.alt = (state.settings && state.settings.tipPrompt) || I18N.t('tipTitle');
        img.src = ROOM.tipUrl + '?v=' + encodeURIComponent(key);
        img.addEventListener('error', function () { qrBlock.hidden = true; });
        img.addEventListener('click', function () {
          if (analytics() && typeof analytics().track === 'function') {
            analytics().track('tip_open', { cta_surface: 'tip_qr_press' });
          }
        });
        frame.appendChild(img);
      }
      qrBlock.hidden = false;
    } else {
      qrBlock.hidden = true;
      frame.textContent = '';
      lastTipKey = '';
    }

    renderTipLinksInto(linksRow, links, 'catalog_tip_card');
    card.hidden = false;
    observeTipCardOnce();
  }

  function renderAll() {
    I18N.applyDom('audience');
    renderThemeToggle();
    renderStatusBanner();
    renderStageOverrides();
    renderConn();
    renderHeroMeta();
    renderTabBadges();
    renderLiveStrip();
    renderPublicQueue();
    renderMineTab();
    renderChips();
    renderSongs(false);
    renderTip();
    renderBackTop();
    if (pendingSong) {
      $('pickName').textContent = pendingSong.title + (pendingSong.artist ? ' · ' + pendingSong.artist : '');
    }
  }

  function openSheet(song) {
    if (state.rentalStatus === 'expired') {
      toast(I18N.t('bannerExpiredAudience'), true);
      return;
    }
    if (state.rentalStatus === 'suspended') {
      toast(I18N.t('bannerSuspendedAudience'), true);
      return;
    }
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

    var qrWrap = $('postReqTipQrWrap');
    var frame = $('postReqTipFrame');
    frame.textContent = '';
    if (state.hasTip) {
      qrWrap.hidden = false;
      var img = document.createElement('img');
      img.className = 'tip-img';
      img.alt = $('postReqTipPrompt').textContent;
      img.src = ROOM.tipUrl + '?v=' + encodeURIComponent(String(state.tipUpdatedAt || '1'));
      frame.appendChild(img);
    } else {
      qrWrap.hidden = true;
    }

    renderTipLinksInto($('postReqTipLinks'), getTipLinks(), 'post_request_modal');
    if (analytics() && typeof analytics().track === 'function') {
      analytics().track('tip_open', { cta_surface: 'post_request_modal' });
    }
  }

  function closeSheet() {
    pendingSong = null;
    $('mask').classList.remove('show');
    $('sheetStepConfirm').hidden = false;
    $('sheetStepTip').hidden = true;
  }

  function openWishSheet(prefillTitle) {
    $('wishSong').value = prefillTitle || '';
    $('wishArtist').value = '';
    $('wishNote').value = savedNick();
    $('wishMask').classList.add('show');
    setTimeout(function () { $('wishSong').focus(); }, 60);
  }

  function closeWishSheet() {
    $('wishMask').classList.remove('show');
  }

  function submitWish() {
    var title = $('wishSong').value.trim();
    if (!title) { toast(I18N.t('toastTitleRequired'), true); return; }
    var btn = $('wishSubmitBtn');
    btn.disabled = true;
    fetch(ROOM.api('/wishlist'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Client-Id': CID },
      body: JSON.stringify({
        title: title,
        artist: $('wishArtist').value.trim(),
        note: $('wishNote').value.trim(),
        requester: savedNick(),
        locale: I18N.getLang(),
        gaClientState: window.__srGtmState || 'pending',
      }),
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, data: d }; });
    }).then(function (res) {
      if (!res.ok) {
        toast(I18N.errMessage(res.data, 'toastActionFailed'), true);
        return;
      }
      closeWishSheet();
      toast(I18N.t('toastWishSubmitted', { n: res.data.votes || 1 }));
    }).catch(function () {
      toast(I18N.t('toastNetworkErr'), true);
    }).then(function () {
      btn.disabled = false;
    });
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

    fetch(ROOM.api('/request'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Client-Id': CID },
      body: JSON.stringify({
        songId: song.id,
        nickname: nick,
        message: msg,
        clientId: CID,
        locale: I18N.getLang(),
        gaClientState: window.__srGtmState || 'pending',
      }),
    }).then(function (r) {
      return r.json().then(function (d) { return { ok: r.ok, data: d }; });
    }).then(function (res) {
      if (!res.ok) {
        toast(I18N.errMessage(res.data, 'toastRequestFailed'), true);
        return;
      }
      if (hasAnyTip()) {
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
    renderStatusBanner();
    renderStageOverrides();
    renderHeroMeta();
    renderTabBadges();
    renderLiveStrip();
    renderPublicQueue();
    renderMineTab();
    renderChips();
    renderSongs(false);
    renderTip();
    renderBackTop();

    if (!roomViewTracked) {
      roomViewTracked = true;
      if (analytics() && typeof analytics().track === 'function') {
        analytics().track('room_view', {
          room_accepting: Boolean(state.accepting),
          ui_locale: I18N.getLang(),
        });
      }
    }
  }

  function syncTabFromUrl() {
    try {
      var tab = new URLSearchParams(window.location.search).get('tab');
      if (tab === 'queue' || tab === 'mine' || tab === 'catalog') {
        switchAudTab(tab, false);
      } else {
        switchAudTab('catalog', false);
      }
    } catch (_) {}
  }

  I18N.bindSwitcher(function () { renderAll(); });
  if (THEME) {
    THEME.onChange(renderThemeToggle);
    $('themeBtn').addEventListener('click', function () { THEME.toggle(); });
  }
  I18N.applyDom('audience');
  renderThemeToggle();
  renderStageOverrides();
  renderHeroMeta();
  syncTabFromUrl();

  window.addEventListener('popstate', syncTabFromUrl);

  var es = new EventSource(ROOM.api('/events') + '?clientId=' + encodeURIComponent(CID));
  es.onmessage = function (e) {
    connected = true;
    renderConn();
    try { applyState(JSON.parse(e.data)); } catch (_) {}
  };
  es.onerror = function () {
    connected = false;
    renderConn();
  };

  $('now').addEventListener('click', function () { switchAudTab('queue'); });
  Array.prototype.forEach.call(document.querySelectorAll('#audTabs .tab'), function (tab) {
    tab.addEventListener('click', function () { switchAudTab(tab.getAttribute('data-aud-tab')); });
  });
  $('mineGoPickBtn').addEventListener('click', function () { switchAudTab('catalog'); });

  var qSearchBtn = $('quickSearchBtn');
  if (qSearchBtn) {
    qSearchBtn.addEventListener('click', function () {
      switchAudTab('catalog');
      var inp = $('q');
      if (inp) {
        var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        inp.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
        setTimeout(function () { inp.focus(); }, reduced ? 0 : 180);
      }
    });
  }
  var qWishBtn = $('quickWishBtn');
  if (qWishBtn) {
    qWishBtn.addEventListener('click', function () { openWishSheet(keyword.trim()); });
  }
  var qTipBtn = $('quickTipBtn');
  if (qTipBtn) {
    qTipBtn.addEventListener('click', function () {
      switchAudTab('catalog');
      var card = $('tipCard');
      if (card && !card.hidden) {
        var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        card.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
      }
    });
  }

  $('q').addEventListener('input', function (e) {
    keyword = e.target.value;
    renderSongs(true);
  });
  $('noResultWishBtn').addEventListener('click', function () { openWishSheet(keyword.trim()); });
  $('openWishBtn').addEventListener('click', function () { openWishSheet(keyword.trim()); });
  $('wishCancelBtn').addEventListener('click', closeWishSheet);
  $('wishSubmitBtn').addEventListener('click', submitWish);
  $('wishMask').addEventListener('click', function (e) { if (e.target === $('wishMask')) closeWishSheet(); });

  $('cancelBtn').addEventListener('click', closeSheet);
  $('postReqDoneBtn').addEventListener('click', closeSheet);
  $('sendBtn').addEventListener('click', submit);
  $('mask').addEventListener('click', function (e) { if (e.target === $('mask')) closeSheet(); });
  $('backTopBtn').addEventListener('click', function () {
    var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
  });

  var footCreate = $('footCreateLink');
  if (footCreate) {
    footCreate.addEventListener('click', function () {
      if (analytics() && typeof analytics().trackFlywheel === 'function') {
        analytics().trackFlywheel('room_footer', window.location.host);
      }
    });
  }

  window.addEventListener('scroll', renderBackTop, { passive: true });
  renderBackTop();

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      closeSheet();
      closeWishSheet();
    }
  });
})();
