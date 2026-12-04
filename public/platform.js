'use strict';

(function () {
  var $ = function (id) { return document.getElementById(id); };
  var I18N = window.SR_I18N;
  var THEME = window.SR_THEME;

  var VALID_TABS = ['overview', 'tenants', 'codes', 'security', 'audit'];
  var activeTab = 'overview';
  var authed = false;

  var overviewData = null;
  var tenantsList = [];
  var tenantQuery = '';
  var tenantStatusFilter = '';
  var searchTimer = null;
  var editingTenant = null;

  var codesList = [];
  var lastGeneratedCodes = [];
  var lastGeneratedMeta = null;

  var securityData = null;
  var auditList = [];
  var auditFilter = '';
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
    if (sun) sun.toggleAttribute('hidden', !isDark);
    if (moon) moon.toggleAttribute('hidden', isDark);
    var btn = $('themeBtn');
    if (btn) btn.setAttribute('aria-label', tr(isDark ? 'themeToggleLight' : 'themeToggleDark'));
  }

  function formatBytes(bytes) {
    var n = Number(bytes || 0);
    if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }

  function formatDate(ts) {
    if (!ts) return '—';
    var d = new Date(typeof ts === 'number' && ts < 1e12 ? ts * 1000 : ts);
    if (isNaN(d.getTime())) return '—';
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function formatDateTime(ts) {
    if (!ts) return '—';
    var d = new Date(typeof ts === 'number' && ts < 1e12 ? ts * 1000 : ts);
    if (isNaN(d.getTime())) return '—';
    return formatDate(d.getTime()) + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function makeStatusMark(tone, label) {
    var wrap = el('span', 'status-mark is-' + tone);
    var dot = el('span', 'status-dot is-' + tone);
    dot.setAttribute('aria-hidden', 'true');
    wrap.appendChild(dot);
    wrap.appendChild(el('span', '', label));
    return wrap;
  }

  function statusMark(st) {
    var s = String(st || 'trial').toLowerCase();
    var tone = s === 'active' ? 'ok' : (s === 'trial' || s === 'grace') ? 'accent' : 'closed';
    var key = s === 'active'
      ? 'statusActive'
      : s === 'trial'
        ? 'statusTrial'
        : s === 'grace'
          ? 'statusGrace'
          : s === 'suspended'
            ? 'statusSuspended'
            : 'statusExpired';
    return makeStatusMark(tone, tr(key));
  }

  function readUrlState() {
    var params = new URLSearchParams(window.location.search);
    var t = (params.get('tab') || '').toLowerCase();
    activeTab = VALID_TABS.indexOf(t) !== -1 ? t : 'overview';
    tenantQuery = params.get('q') || '';
    tenantStatusFilter = params.get('status') || '';
    var searchInp = $('tenantSearchInput');
    if (searchInp && searchInp.value !== tenantQuery) searchInp.value = tenantQuery;
    syncTenantStatusFilters();
  }

  function syncUrl(push) {
    try {
      var u = new URL(window.location.href);
      u.searchParams.set('tab', activeTab);
      if (activeTab === 'tenants') {
        if (tenantQuery) u.searchParams.set('q', tenantQuery);
        else u.searchParams.delete('q');
        if (tenantStatusFilter) u.searchParams.set('status', tenantStatusFilter);
        else u.searchParams.delete('status');
      } else {
        u.searchParams.delete('q');
        u.searchParams.delete('status');
      }
      var nextUrl = u.pathname + u.search + u.hash;
      if (push) window.history.pushState({ tab: activeTab, q: tenantQuery, status: tenantStatusFilter }, '', nextUrl);
      else window.history.replaceState({ tab: activeTab, q: tenantQuery, status: tenantStatusFilter }, '', nextUrl);
    } catch (_) {}
  }

  function syncTenantStatusFilters() {
    var btns = document.querySelectorAll('#tenantStatusFilter .seg-btn');
    for (var i = 0; i < btns.length; i++) {
      var act = (btns[i].getAttribute('data-status') || '') === tenantStatusFilter;
      btns[i].classList.toggle('active', act);
    }
  }

  function setTab(next, push) {
    if (VALID_TABS.indexOf(next) === -1) next = 'overview';
    activeTab = next;
    var btns = document.querySelectorAll('#platTabs .tab');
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
    if (!authed) return;
    if (activeTab === 'overview') loadOverview();
    else if (activeTab === 'tenants') loadTenants();
    else if (activeTab === 'codes') loadCodes();
    else if (activeTab === 'security') loadSecurity();
    else if (activeTab === 'audit') loadAudit();
  }

  function handleAuthStatus(res) {
    if (res.status === 401 || res.status === 403) {
      authed = false;
      $('platformApp').hidden = true;
      $('platformGate').hidden = false;
      $('platSignOutBtn').hidden = true;
      return false;
    }
    return true;
  }

  // ── Overview ──
  function renderOverview() {
    var grid = $('overviewKpis');
    var bars = $('overviewStatusBars');
    if (!grid || !bars) return;
    while (grid.firstChild) grid.removeChild(grid.firstChild);
    while (bars.firstChild) bars.removeChild(bars.firstChild);

    var d = overviewData || {};
    var counts = d.tenantsByStatus || d.tenantStatusCounts || d.statusCounts || {};
    var cActive = Number(counts.active || d.activeTenants || 0);
    var cTrial = Number(counts.trial || d.trialTenants || 0);
    var cGrace = Number(counts.grace || d.graceTenants || 0);
    var cExpired = Number(counts.expired || d.expiredTenants || 0);
    var cSuspended = Number(counts.suspended || d.suspendedTenants || 0);
    var totalTenants = Number(d.totalTenants !== undefined ? d.totalTenants : (cActive + cTrial + cGrace + cExpired + cSuspended));

    var dbBytes = Number(d.dbBytes || (d.disk && d.disk.dbBytes) || 0);
    var sheetsBytes = Number(d.sheetsBytes || (d.disk && d.disk.sheetsBytes) || 0);
    var totalBytes = Number(d.totalDiskBytes || (d.disk && d.disk.totalBytes) || (dbBytes + sheetsBytes));

    var req24 = Number(d.requests24h || (d.analytics && d.analytics.requests24h) || 0);
    var req7d = Number(d.requests7d || (d.analytics && d.analytics.requests7d) || 0);
    var views24 = Number(d.views24h || (d.analytics && d.analytics.views24h) || 0);
    var views7d = Number(d.views7d || (d.analytics && d.analytics.views7d) || 0);

    var kpis = [
      { val: String(Number(d.totalUsers || d.usersCount || 0)), label: tr('ovUsers'), sub: '' },
      { val: String(totalTenants), label: tr('ovTenants'), sub: tr('ovActiveTenants', { n: cActive, t: cTrial }) },
      { val: String(Number(d.liveConnections !== undefined ? d.liveConnections : (d.sseClients || 0))), label: tr('ovLiveConns'), sub: '' },
      { val: formatBytes(totalBytes), label: tr('ovDiskUsage'), sub: tr('ovDiskBreakdown', { db: formatBytes(dbBytes), sheets: formatBytes(sheetsBytes) }) },
      { val: String(req24), label: tr('ovReq24h'), sub: tr('ovReq7d', { n: req7d }) },
      { val: String(views24), label: tr('ovViews24h'), sub: tr('ovViews7d', { n: views7d }) },
    ];

    for (var i = 0; i < kpis.length; i++) {
      var card = el('div', 'kpi-card');
      card.appendChild(el('div', 'kpi-val tabular', kpis[i].val));
      card.appendChild(el('div', 'kpi-label', kpis[i].label));
      if (kpis[i].sub) card.appendChild(el('div', 'kpi-sub tabular', kpis[i].sub));
      grid.appendChild(card);
    }

    var denom = Math.max(1, totalTenants);
    var dist = [
      { key: 'statusActive', count: cActive, fillCls: 'quota-fill is-ok' },
      { key: 'statusTrial', count: cTrial, fillCls: 'quota-fill' },
      { key: 'statusGrace', count: cGrace, fillCls: 'quota-fill' },
      { key: 'statusExpired', count: cExpired, fillCls: 'quota-fill is-danger' },
      { key: 'statusSuspended', count: cSuspended, fillCls: 'quota-fill is-danger' },
    ];

    for (var j = 0; j < dist.length; j++) {
      var row = el('div', 'status-bar-row');
      var meta = el('div', 'status-bar-meta tabular');
      meta.appendChild(el('span', '', tr(dist[j].key)));
      meta.appendChild(el('span', '', String(dist[j].count)));
      row.appendChild(meta);
      var track = el('div', 'quota-track');
      var fill = el('div', dist[j].fillCls);
      fill.style.width = Math.round((dist[j].count / denom) * 100) + '%';
      track.appendChild(fill);
      row.appendChild(track);
      bars.appendChild(row);
    }
  }

  function loadOverview() {
    fetch('/api/platform/overview', { credentials: 'same-origin' })
      .then(function (res) {
        if (!handleAuthStatus(res)) return null;
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (!data) return;
        overviewData = data;
        renderOverview();
      })
      .catch(function () { toast(tr('platErrLoad'), true); });
  }

  // ── Tenants ──
  function normalizeTenant(raw) {
    var t = raw || {};
    var sheetsBytes = Number(t.sheetsBytes !== undefined ? t.sheetsBytes : (t.sheets_bytes || 0));
    var sheetsMb = t.sheetsMb !== undefined ? Number(t.sheetsMb) : Math.round((sheetsBytes / (1024 * 1024)) * 10) / 10;
    return {
      id: String(t.id || ''),
      slug: String(t.slug || ''),
      stageName: String(t.stageName || t.stage_name || t.displayName || t.display_name || t.slug || ''),
      ownerEmail: String(t.ownerEmail || t.owner_email || t.ownerUserId || t.owner_user_id || '—'),
      planId: String(t.planId || t.plan_id || 'trial'),
      status: String(t.effectiveStatus || t.rentalStatus || t.rental_status || 'trial').toLowerCase(),
      suspendReason: String(t.suspendReason || t.suspend_reason || ''),
      expiresAt: t.expiresAt !== undefined ? t.expiresAt : (t.expires_at !== undefined ? t.expires_at : null),
      songCount: Number(t.songCount !== undefined ? t.songCount : (t.song_count || 0)),
      sheetsMb: sheetsMb,
      liveClients: Number(t.liveConnections !== undefined ? t.liveConnections : (t.sseClients || 0)),
    };
  }

  function renderTenants() {
    var wrap = $('tenantsTableWrap');
    var tbody = $('tenantsTbody');
    var empty = $('tenantsEmpty');
    if (!tbody) return;
    while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

    if (tenantsList.length === 0) {
      wrap.hidden = true;
      empty.hidden = false;
      return;
    }
    wrap.hidden = false;
    empty.hidden = true;

    for (var i = 0; i < tenantsList.length; i++) {
      (function (ten) {
        var trRow = document.createElement('tr');

        var roomTd = document.createElement('td');
        var roomTitle = el('div', '', ten.stageName);
        var roomSlug = el('a', 'cell-mono text-link-btn', '/r/' + ten.slug);
        roomSlug.href = '/r/' + encodeURIComponent(ten.slug);
        roomSlug.target = '_blank';
        roomSlug.rel = 'noopener';
        roomTd.appendChild(roomTitle);
        roomTd.appendChild(roomSlug);
        trRow.appendChild(roomTd);

        trRow.appendChild(el('td', 'cell-muted', ten.ownerEmail));

        var stTd = document.createElement('td');
        var stWrap = el('div', 'row-acts-compact');
        stWrap.appendChild(statusMark(ten.status));
        stWrap.appendChild(el('span', 'cell-muted mono', ten.planId));
        stTd.appendChild(stWrap);
        trRow.appendChild(stTd);

        trRow.appendChild(el('td', 'tabular', ten.expiresAt ? formatDate(ten.expiresAt) : tr('tenLifetime')));
        trRow.appendChild(el('td', 'tabular', ten.songCount + ' / ' + ten.sheetsMb + ' MB / ' + ten.liveClients));

        var actTd = document.createElement('td');
        var btn = el('button', 'btn-sm accent', tr('tenManageBtn'));
        btn.type = 'button';
        btn.addEventListener('click', function () { openTenantModal(ten); });
        actTd.appendChild(btn);
        trRow.appendChild(actTd);

        tbody.appendChild(trRow);
      })(tenantsList[i]);
    }
  }

  function loadTenants() {
    var qs = new URLSearchParams();
    if (tenantQuery) qs.set('q', tenantQuery);
    if (tenantStatusFilter) qs.set('status', tenantStatusFilter);
    var url = '/api/platform/tenants' + (qs.toString() ? '?' + qs.toString() : '');
    fetch(url, { credentials: 'same-origin' })
      .then(function (res) {
        if (!handleAuthStatus(res)) return null;
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (!data) return;
        var list = Array.isArray(data) ? data : (Array.isArray(data.tenants) ? data.tenants : []);
        tenantsList = list.map(normalizeTenant);
        renderTenants();
      })
      .catch(function () { toast(tr('platErrLoad'), true); });
  }

  function openTenantModal(ten) {
    editingTenant = ten;
    $('tenantModalTitle').textContent = tr('tenModalTitle', { slug: ten.slug });
    $('tenantModalSub').textContent = ten.id + ' · ' + ten.ownerEmail;
    $('tenPlanSelect').value = ten.planId || 'trial';
    $('tenSuspendReason').value = ten.suspendReason || '';
    var susBtn = $('toggleSuspendBtn');
    if (ten.status === 'suspended') {
      susBtn.textContent = tr('tenUnsuspendBtn');
      susBtn.className = 'btn-sm ok-solid';
    } else {
      susBtn.textContent = tr('tenSuspendBtn');
      susBtn.className = 'btn-sm danger';
    }
    $('rotatedKeyBox').hidden = true;
    $('rotatedKeyVal').textContent = '';
    $('tenantModalMask').classList.add('show');
  }

  function closeTenantModal() {
    editingTenant = null;
    $('tenantModalMask').classList.remove('show');
  }

  function patchEditingTenant(payload) {
    if (!editingTenant) return;
    fetch('/api/platform/tenants/' + encodeURIComponent(editingTenant.id), {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(function (res) {
        if (!handleAuthStatus(res)) return null;
        return res.json().catch(function () { return {}; }).then(function (data) {
          return { ok: res.ok, data: data };
        });
      })
      .then(function (r) {
        if (!r) return;
        if (!r.ok) {
          toast((r.data && (r.data.message || r.data.error)) || tr('platErrAction'), true);
          return;
        }
        toast(tr('toastTenantUpdated'));
        if (r.data && r.data.tenant) {
          openTenantModal(normalizeTenant(r.data.tenant));
        }
        loadTenants();
      })
      .catch(function () { toast(tr('platErrAction'), true); });
  }

  // ── Codes ──
  function renderCodes() {
    var wrap = $('codesTableWrap');
    var tbody = $('codesTbody');
    var empty = $('codesEmpty');
    if (!tbody) return;
    while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

    if (codesList.length === 0) {
      wrap.hidden = true;
      empty.hidden = false;
      return;
    }
    wrap.hidden = false;
    empty.hidden = true;

    var now = Date.now();
    for (var i = 0; i < codesList.length; i++) {
      (function (c) {
        var row = document.createElement('tr');
        var prefix = c.codePrefix || c.code_prefix || '—';
        var hash = c.codeHash || c.code_hash || '';
        var used = Number(c.usedCount !== undefined ? c.usedCount : (c.used_count || 0));
        var maxU = Number(c.maxUses !== undefined ? c.maxUses : (c.max_uses || 1));
        var days = Number(c.durationDays !== undefined ? c.durationDays : (c.duration_days || 0));
        var exp = c.expiresAt !== undefined ? c.expiresAt : c.expires_at;
        var rev = c.revokedAt !== undefined ? c.revokedAt : c.revoked_at;

        row.appendChild(el('td', 'cell-mono', prefix));
        row.appendChild(el('td', 'tabular', (c.planId || c.plan_id || '') + ' · ' + (days === 0 ? tr('tenLifetime') : days + 'd')));
        row.appendChild(el('td', 'tabular', used + ' / ' + maxU));
        row.appendChild(el('td', 'cell-muted', c.note || '—'));
        row.appendChild(el('td', 'tabular cell-muted', exp ? formatDate(exp) : '—'));

        var stateTd = document.createElement('td');
        var stKey = 'codeStateActive';
        var tone = 'ok';
        var canRevoke = true;
        if (rev) {
          stKey = 'codeStateRevoked';
          tone = 'closed';
          canRevoke = false;
        } else if (used >= maxU) {
          stKey = 'codeStateDepleted';
          tone = 'muted';
          canRevoke = false;
        } else if (exp && (exp < 1e12 ? exp * 1000 : exp) < now) {
          stKey = 'codeStateExpired';
          tone = 'closed';
          canRevoke = false;
        }
        stateTd.appendChild(makeStatusMark(tone, tr(stKey)));
        row.appendChild(stateTd);

        var actTd = document.createElement('td');
        if (canRevoke && hash) {
          var revBtn = el('button', 'btn-sm danger', tr('codeRevokeBtn'));
          revBtn.type = 'button';
          revBtn.addEventListener('click', function () { revokeCode(hash, prefix); });
          actTd.appendChild(revBtn);
        } else {
          actTd.appendChild(el('span', 'cell-muted', '—'));
        }
        row.appendChild(actTd);

        tbody.appendChild(row);
      })(codesList[i]);
    }
  }

  function loadCodes() {
    fetch('/api/platform/codes', { credentials: 'same-origin' })
      .then(function (res) {
        if (!handleAuthStatus(res)) return null;
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (!data) return;
        codesList = Array.isArray(data) ? data : (Array.isArray(data.codes) ? data.codes : []);
        renderCodes();
      })
      .catch(function () { toast(tr('platErrLoad'), true); });
  }

  function revokeCode(hash, prefix) {
    if (!window.confirm(tr('codeRevokeConfirm', { prefix: prefix }))) return;
    fetch('/api/platform/codes/' + encodeURIComponent(hash), {
      method: 'DELETE',
      credentials: 'same-origin',
    })
      .then(function (res) {
        if (!handleAuthStatus(res)) return null;
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json().catch(function () { return {}; });
      })
      .then(function (data) {
        if (!data) return;
        toast(tr('toastCodeRevoked'));
        loadCodes();
      })
      .catch(function () { toast(tr('platErrAction'), true); });
  }

  function csvCell(val) {
    var s = String(val === undefined || val === null ? '' : val);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (s.indexOf(',') !== -1 || s.indexOf('"') !== -1 || s.indexOf('\n') !== -1) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function downloadGeneratedCsv() {
    if (!lastGeneratedCodes.length) return;
    var meta = lastGeneratedMeta || {};
    var lines = ['code,planId,durationDays,maxUses,note'];
    for (var i = 0; i < lastGeneratedCodes.length; i++) {
      lines.push([
        csvCell(lastGeneratedCodes[i]),
        csvCell(meta.planId || ''),
        csvCell(meta.durationDays !== undefined ? meta.durationDays : ''),
        csvCell(meta.maxUses || 1),
        csvCell(meta.note || ''),
      ].join(','));
    }
    var blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'activation-codes-' + formatDate(Date.now()) + '.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  // ── Security ──
  function renderSecurity() {
    var kpiGrid = $('securityKpis');
    var aWrap = $('secActorsTableWrap');
    var aBody = $('secActorsTbody');
    var aEmpty = $('secActorsEmpty');
    var eWrap = $('secEventsTableWrap');
    var eBody = $('secEventsTbody');
    var eEmpty = $('secEventsEmpty');
    if (!kpiGrid) return;

    while (kpiGrid.firstChild) kpiGrid.removeChild(kpiGrid.firstChild);
    while (aBody.firstChild) aBody.removeChild(aBody.firstChild);
    while (eBody.firstChild) eBody.removeChild(eBody.firstChild);

    var d = securityData || {};
    var summary = d.summary || d.stats || d;
    var actors = Array.isArray(d.actors) ? d.actors : (Array.isArray(d.entries) ? d.entries : []);
    var events = Array.isArray(d.events) ? d.events : (Array.isArray(d.recent) ? d.recent : []);

    var tiles = [
      { val: Number(summary.trackedActors !== undefined ? summary.trackedActors : (summary.totalActors || actors.length || 0)), label: tr('secTracked') },
      { val: Number(summary.throttled !== undefined ? summary.throttled : (summary.throttledCount || 0)), label: tr('secThrottled') },
      { val: Number(summary.suspended !== undefined ? summary.suspended : (summary.suspendedCount || 0)), label: tr('secSuspended') },
      { val: Number(summary.recentEvents !== undefined ? summary.recentEvents : (summary.eventCount || events.length || 0)), label: tr('secEvents') },
    ];
    for (var i = 0; i < tiles.length; i++) {
      var card = el('div', 'kpi-card');
      card.appendChild(el('div', 'kpi-val tabular', String(tiles[i].val)));
      card.appendChild(el('div', 'kpi-label', tiles[i].label));
      kpiGrid.appendChild(card);
    }

    if (actors.length === 0) {
      aWrap.hidden = true;
      aEmpty.hidden = false;
    } else {
      aWrap.hidden = false;
      aEmpty.hidden = true;
      for (var a = 0; a < actors.length; a++) {
        var act = actors[a] || {};
        var row = document.createElement('tr');
        row.appendChild(el('td', 'cell-mono', act.actorId || act.actorKey || act.id || '—'));
        row.appendChild(el('td', 'tabular', String(act.score !== undefined ? act.score : (act.riskScore || 0))));
        var stateTd = document.createElement('td');
        var st = String(act.state || act.action || 'allow').toLowerCase();
        var tone = st.indexOf('suspend') !== -1 ? 'closed' : st.indexOf('throttle') !== -1 ? 'accent' : 'ok';
        var stKey = st.indexOf('suspend') !== -1 ? 'secStateSuspend' : st.indexOf('throttle') !== -1 ? 'secStateThrottle' : 'secStateAllow';
        stateTd.appendChild(makeStatusMark(tone, tr(stKey)));
        row.appendChild(stateTd);
        row.appendChild(el('td', 'cell-muted', act.lastSignal || act.reason || '—'));
        row.appendChild(el('td', 'tabular cell-muted', formatDateTime(act.updatedAt || act.lastSeenAt)));
        aBody.appendChild(row);
      }
    }

    if (events.length === 0) {
      eWrap.hidden = true;
      eEmpty.hidden = false;
    } else {
      eWrap.hidden = false;
      eEmpty.hidden = true;
      for (var e = 0; e < events.length; e++) {
        var ev = events[e] || {};
        var eRow = document.createElement('tr');
        eRow.appendChild(el('td', 'tabular cell-muted', formatDateTime(ev.at || ev.createdAt || ev.timestamp)));
        eRow.appendChild(el('td', 'cell-mono', ev.actorId || ev.actorKey || '—'));
        eRow.appendChild(el('td', '', ev.signal || ev.kind || ev.type || '—'));
        eRow.appendChild(el('td', 'cell-muted', ev.decision || ev.state || '—'));
        eBody.appendChild(eRow);
      }
    }
  }

  function loadSecurity() {
    fetch('/api/platform/security', { credentials: 'same-origin' })
      .then(function (res) {
        if (!handleAuthStatus(res)) return null;
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (!data) return;
        securityData = data;
        renderSecurity();
      })
      .catch(function () { toast(tr('platErrLoad'), true); });
  }

  // ── Audit Log ──
  function formatAuditMeta(meta) {
    if (!meta) return '—';
    if (typeof meta === 'string') {
      try { meta = JSON.parse(meta); } catch (_) { return meta.slice(0, 140); }
    }
    if (typeof meta !== 'object') return String(meta);
    var parts = [];
    for (var k in meta) {
      if (Object.prototype.hasOwnProperty.call(meta, k)) {
        var v = meta[k];
        if (v !== undefined && v !== null && v !== '') {
          parts.push(k + '=' + String(v));
        }
      }
    }
    return parts.length ? parts.join(' · ').slice(0, 180) : '—';
  }

  function renderAudit() {
    var wrap = $('auditTableWrap');
    var tbody = $('auditTbody');
    var empty = $('auditEmpty');
    if (!tbody) return;
    while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

    var q = auditFilter.trim().toLowerCase();
    var filtered = auditList.filter(function (item) {
      if (!q) return true;
      var hay = [
        item.action,
        item.actorUserId || item.actor_user_id || item.actor,
        item.tenantId || item.tenant_id,
        item.targetType || item.target_type,
        item.targetId || item.target_id,
      ].join(' ').toLowerCase();
      return hay.indexOf(q) !== -1;
    });

    if (filtered.length === 0) {
      wrap.hidden = true;
      empty.hidden = false;
      return;
    }
    wrap.hidden = false;
    empty.hidden = true;

    for (var i = 0; i < filtered.length; i++) {
      var ev = filtered[i] || {};
      var row = document.createElement('tr');
      row.appendChild(el('td', 'tabular cell-muted', formatDateTime(ev.createdAt || ev.created_at)));
      var actTd = document.createElement('td');
      actTd.appendChild(el('span', 'action-tag mono', ev.action || '—'));
      row.appendChild(actTd);
      row.appendChild(el('td', 'cell-mono cell-muted', ev.actorEmail || ev.actorUserId || ev.actor_user_id || 'system'));
      var tgt = [ev.targetType || ev.target_type, ev.targetId || ev.target_id || ev.tenantId || ev.tenant_id].filter(Boolean).join(':');
      row.appendChild(el('td', 'cell-mono', tgt || '—'));
      row.appendChild(el('td', 'audit-meta-text', formatAuditMeta(ev.meta || ev.meta_json)));
      tbody.appendChild(row);
    }
  }

  function loadAudit() {
    fetch('/api/platform/audit', { credentials: 'same-origin' })
      .then(function (res) {
        if (!handleAuthStatus(res)) return null;
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (!data) return;
        auditList = Array.isArray(data) ? data : (Array.isArray(data.logs) ? data.logs : (Array.isArray(data.audit) ? data.audit : []));
        renderAudit();
      })
      .catch(function () { toast(tr('platErrLoad'), true); });
  }

  function applyI18n() {
    if (I18N && typeof I18N.applyDom === 'function') {
      I18N.applyDom('platform');
    }
    var nodes = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].textContent = tr(nodes[i].getAttribute('data-i18n'));
    }
    var phs = document.querySelectorAll('[data-i18n-placeholder]');
    for (var j = 0; j < phs.length; j++) {
      phs[j].setAttribute('placeholder', tr(phs[j].getAttribute('data-i18n-placeholder')));
    }
    document.title = tr('platPageTitle');
    renderThemeToggle();
    if (overviewData) renderOverview();
    if (tenantsList.length) renderTenants();
    if (codesList.length) renderCodes();
    if (securityData) renderSecurity();
    if (auditList.length) renderAudit();
  }

  function enterConsole() {
    authed = true;
    $('platformGate').hidden = true;
    $('platformApp').hidden = false;
    $('platSignOutBtn').hidden = false;
    setTab(activeTab, null);
  }

  function checkSession() {
    fetch('/api/platform/me', { credentials: 'same-origin' })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          return { ok: res.ok, status: res.status, data: data };
        });
      })
      .then(function (r) {
        if (r.ok && r.data && r.data.authenticated !== false) {
          enterConsole();
        } else {
          authed = false;
          $('platformGate').hidden = false;
          $('platformApp').hidden = true;
          $('platSignOutBtn').hidden = true;
        }
      })
      .catch(function () {
        $('platformGate').hidden = false;
      });
  }

  // Event bindings
  $('platLoginForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var errBox = $('platGateErr');
    errBox.hidden = true;
    var key = $('platKeyInput').value.trim();
    if (!key) {
      errBox.textContent = tr('platKeyRequired');
      errBox.hidden = false;
      return;
    }
    var btn = $('platKeySubmit');
    btn.disabled = true;
    fetch('/api/platform/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: key }),
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          return { ok: res.ok, data: data };
        });
      })
      .then(function (r) {
        if (!r.ok) {
          errBox.textContent = (r.data && r.data.message) || tr('platKeyInvalid');
          errBox.hidden = false;
          return;
        }
        $('platKeyInput').value = '';
        enterConsole();
      })
      .catch(function () {
        errBox.textContent = tr('platErrLoad');
        errBox.hidden = false;
      })
      .finally(function () {
        btn.disabled = false;
      });
  });

  $('platSignOutBtn').addEventListener('click', function () {
    Promise.all([
      fetch('/api/platform/logout', { method: 'POST', credentials: 'same-origin' }).catch(function () {}),
      fetch('/api/auth/sign-out', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(function () {}),
    ]).finally(function () {
      authed = false;
      $('platformApp').hidden = true;
      $('platformGate').hidden = false;
      $('platSignOutBtn').hidden = true;
      toast(tr('toastLoggedOut'));
    });
  });

  var tabBtns = document.querySelectorAll('#platTabs .tab');
  for (var i = 0; i < tabBtns.length; i++) {
    (function (btn) {
      btn.addEventListener('click', function () { setTab(btn.getAttribute('data-tab'), true); });
    })(tabBtns[i]);
  }

  $('refreshOverviewBtn').addEventListener('click', loadOverview);
  $('refreshTenantsBtn').addEventListener('click', loadTenants);
  $('refreshCodesBtn').addEventListener('click', loadCodes);
  $('refreshSecurityBtn').addEventListener('click', loadSecurity);
  $('refreshAuditBtn').addEventListener('click', loadAudit);

  $('tenantSearchInput').addEventListener('input', function () {
    tenantQuery = $('tenantSearchInput').value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () {
      syncUrl(false);
      loadTenants();
    }, 250);
  });

  var stBtns = document.querySelectorAll('#tenantStatusFilter .seg-btn');
  for (var c = 0; c < stBtns.length; c++) {
    (function (btn) {
      btn.addEventListener('click', function () {
        tenantStatusFilter = btn.getAttribute('data-status') || '';
        syncTenantStatusFilters();
        syncUrl(true);
        loadTenants();
      });
    })(stBtns[c]);
  }

  // Tenant modal actions
  $('ext7Btn').addEventListener('click', function () { patchEditingTenant({ extendDays: 7 }); });
  $('ext30Btn').addEventListener('click', function () { patchEditingTenant({ extendDays: 30 }); });
  $('ext365Btn').addEventListener('click', function () { patchEditingTenant({ extendDays: 365 }); });
  $('extLifetimeBtn').addEventListener('click', function () {
    patchEditingTenant({ planId: 'lifetime', expiresAt: null, rentalStatus: 'active' });
  });
  $('saveTenPlanBtn').addEventListener('click', function () {
    patchEditingTenant({ planId: $('tenPlanSelect').value });
  });
  $('toggleSuspendBtn').addEventListener('click', function () {
    if (!editingTenant) return;
    if (editingTenant.status === 'suspended') {
      patchEditingTenant({ rentalStatus: 'active', suspendReason: '' });
    } else {
      patchEditingTenant({ rentalStatus: 'suspended', suspendReason: $('tenSuspendReason').value.trim() });
    }
  });
  $('rotateKeyBtn').addEventListener('click', function () {
    if (!editingTenant) return;
    var btn = $('rotateKeyBtn');
    btn.disabled = true;
    fetch('/api/platform/tenants/' + encodeURIComponent(editingTenant.id) + '/rotate-key', {
      method: 'POST',
      credentials: 'same-origin',
    })
      .then(function (res) {
        if (!handleAuthStatus(res)) return null;
        return res.json().catch(function () { return {}; }).then(function (data) {
          return { ok: res.ok, data: data };
        });
      })
      .then(function (r) {
        if (!r) return;
        if (!r.ok) {
          toast((r.data && r.data.message) || tr('platErrAction'), true);
          return;
        }
        var newKey = (r.data && (r.data.stageKey || r.data.key || r.data.hostKey)) || '';
        if (newKey) {
          $('rotatedKeyVal').textContent = newKey;
          $('rotatedKeyBox').hidden = false;
        }
        toast(tr('toastKeyRotated'));
      })
      .catch(function () { toast(tr('platErrAction'), true); })
      .finally(function () { btn.disabled = false; });
  });
  $('copyRotatedKeyBtn').addEventListener('click', function () {
    var k = $('rotatedKeyVal').textContent.trim();
    if (k) copyText(k);
  });
  $('closeTenantModalBtn').addEventListener('click', closeTenantModal);
  $('tenantModalMask').addEventListener('click', function (e) {
    if (e.target === $('tenantModalMask')) closeTenantModal();
  });

  // Code generator
  $('codePlanSelect').addEventListener('change', function () {
    var v = $('codePlanSelect').value;
    if (v === 'pass_30d') $('codeDaysInput').value = '30';
    else if (v === 'pass_90d') $('codeDaysInput').value = '90';
    else if (v === 'pass_365d') $('codeDaysInput').value = '365';
    else if (v === 'lifetime') $('codeDaysInput').value = '0';
  });

  $('codeGenForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var count = Math.min(100, Math.max(1, parseInt($('codeCountInput').value, 10) || 1));
    var planId = $('codePlanSelect').value;
    var durationDays = Math.max(0, parseInt($('codeDaysInput').value, 10) || 0);
    var maxUses = Math.max(1, parseInt($('codeMaxUsesInput').value, 10) || 1);
    var expRaw = $('codeExpiresInput').value.trim();
    var expiresInDays = expRaw ? Math.max(1, parseInt(expRaw, 10) || 0) : null;
    var note = $('codeNoteInput').value.trim();

    var btn = $('codeGenSubmit');
    btn.disabled = true;
    btn.textContent = tr('codeGenWorking');
    var payload = {
      count: count,
      planId: planId,
      durationDays: durationDays,
      maxUses: maxUses,
      note: note,
    };
    if (expiresInDays) payload.expiresInDays = expiresInDays;

    fetch('/api/platform/codes', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(function (res) {
        if (!handleAuthStatus(res)) return null;
        return res.json().catch(function () { return {}; }).then(function (data) {
          return { ok: res.ok, data: data };
        });
      })
      .then(function (r) {
        if (!r) return;
        if (!r.ok) {
          toast((r.data && (r.data.message || r.data.error)) || tr('platErrAction'), true);
          return;
        }
        var rawCodes = (r.data && (r.data.codes || r.data.plaintextCodes)) || [];
        lastGeneratedCodes = rawCodes.map(function (c) { return typeof c === 'string' ? c : (c.code || ''); }).filter(Boolean);
        lastGeneratedMeta = payload;
        if (lastGeneratedCodes.length > 0) {
          $('generatedCodesList').textContent = lastGeneratedCodes.join('\n');
          $('generatedCodesPanel').hidden = false;
        }
        toast(tr('toastCodesGenerated', { n: lastGeneratedCodes.length || count }));
        loadCodes();
      })
      .catch(function () { toast(tr('platErrAction'), true); })
      .finally(function () {
        btn.disabled = false;
        btn.textContent = tr('codeGenBtn');
      });
  });

  $('copyGeneratedCodesBtn').addEventListener('click', function () {
    if (lastGeneratedCodes.length) copyText(lastGeneratedCodes.join('\n'));
  });
  $('downloadGeneratedCsvBtn').addEventListener('click', downloadGeneratedCsv);

  $('auditFilterInput').addEventListener('input', function () {
    auditFilter = $('auditFilterInput').value;
    renderAudit();
  });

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
    if (e.key === 'Escape') closeTenantModal();
  });

  readUrlState();
  applyI18n();
  checkSession();
})();
