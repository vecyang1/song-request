'use strict';

(function () {
  var $ = function (id) { return document.getElementById(id); };
  var I18N = window.SR_I18N;
  var THEME = window.SR_THEME;

  var PAID_PLAN_ORDER = ['pass_30d', 'pass_90d', 'pass_365d'];
  var plans = [];
  var plansLoaded = false;
  var plansError = false;
  var trackedViewItem = false;
  var activeCurrency = 'cny';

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

  function applyI18n() {
    if (I18N && typeof I18N.applyDom === 'function') {
      I18N.applyDom('start');
    }
    var nodes = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < nodes.length; i++) {
      var k = nodes[i].getAttribute('data-i18n');
      nodes[i].textContent = tr(k);
    }
    document.title = tr('startPageTitle');
    renderThemeToggle();
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function svgCheckIcon() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'icon icon-sm plan-spec-icon');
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

  function updateNavScroll() {
    var nav = $('editorialNav');
    if (!nav) return;
    nav.classList.toggle('is-scrolled', window.scrollY > 32);
  }

  function readCurrencyFromUrl() {
    try {
      var params = new URLSearchParams(window.location.search);
      var c = (params.get('currency') || '').toLowerCase();
      if (c === 'cny' || c === 'usd') return c;
    } catch (_) {}
    var lang = I18N ? I18N.getLang() : 'zh';
    return lang === 'zh' ? 'cny' : 'usd';
  }

  function syncCurrencyUrl(currency, push) {
    try {
      var u = new URL(window.location.href);
      u.searchParams.set('currency', currency);
      var nextUrl = u.pathname + u.search + u.hash;
      if (push) window.history.pushState({ currency: currency }, '', nextUrl);
      else window.history.replaceState({ currency: currency }, '', nextUrl);
    } catch (_) {}
  }

  function setCurrency(next, push) {
    var norm = next === 'usd' ? 'usd' : 'cny';
    activeCurrency = norm;
    var btns = document.querySelectorAll('#currencySwitch .seg-btn');
    for (var i = 0; i < btns.length; i++) {
      var isAct = btns[i].getAttribute('data-currency') === norm;
      btns[i].classList.toggle('active', isAct);
      btns[i].setAttribute('aria-selected', isAct ? 'true' : 'false');
    }
    if (push !== null) syncCurrencyUrl(norm, !!push);
    if (plansLoaded) renderPlans();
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

  function planDisplayName(plan) {
    var lang = I18N ? I18N.getLang() : 'zh';
    if (lang === 'en') return plan.nameEn || plan.nameZh;
    if (lang === 'ja') return plan.nameJa || plan.nameEn || plan.nameZh;
    return plan.nameZh || plan.nameEn;
  }

  function formatAmount(cents, currency) {
    if (!cents || cents <= 0) return tr('planFreeLabel');
    var val = cents / 100;
    var text = Number.isInteger(val) ? String(val) : val.toFixed(2);
    return currency === 'usd' ? '$' + text : '\u00a5' + text;
  }

  function analyticsPlanPayload(plan) {
    return {
      id: plan.id,
      tier: plan.id,
      name: plan.nameEn || plan.id,
      currency: activeCurrency.toUpperCase(),
      price: (activeCurrency === 'usd' ? plan.priceUsdCents : plan.priceCnyCents) / 100,
      duration_days: plan.durationDays,
    };
  }

  function fireViewItem(plan) {
    try {
      if (window.SR_ANALYTICS && typeof window.SR_ANALYTICS.trackViewItem === 'function') {
        window.SR_ANALYTICS.trackViewItem(analyticsPlanPayload(plan));
      }
    } catch (_) {}
  }

  function fireFlywheel(surface, slug) {
    try {
      if (window.SR_ANALYTICS && typeof window.SR_ANALYTICS.trackFlywheel === 'function') {
        window.SR_ANALYTICS.trackFlywheel(surface, window.location.host, slug || 'stage_cta');
      }
    } catch (_) {}
  }

  function renderPlans() {
    var grid = $('planGrid');
    if (!grid) return;
    while (grid.firstChild) grid.removeChild(grid.firstChild);

    if (plansError) {
      var errBox = el('div', 'empty plan-loading-card');
      errBox.appendChild(el('span', '', tr('plansLoadErr')));
      var retryBtn = el('button', 'btn-sm accent', tr('planRetry'));
      retryBtn.type = 'button';
      retryBtn.addEventListener('click', loadPlans);
      errBox.appendChild(retryBtn);
      grid.appendChild(errBox);
      return;
    }

    if (!plansLoaded) {
      grid.appendChild(el('div', 'empty plan-loading-card', tr('plansLoading')));
      return;
    }

    // 3 balanced paid passes (pass_30d, pass_90d, pass_365d); 14-day free trial lives cleanly in .trial-ribbon
    var visible = plans.filter(function (p) {
      if (!p.active) return false;
      if (p.id === 'trial' || p.id === 'lifetime') return false;
      return PAID_PLAN_ORDER.indexOf(p.id) !== -1 || (p.priceCnyCents > 0 || p.priceUsdCents > 0);
    });

    visible.sort(function (a, b) {
      var ia = PAID_PLAN_ORDER.indexOf(a.id);
      var ib = PAID_PLAN_ORDER.indexOf(b.id);
      if (ia === -1 && ib === -1) return a.durationDays - b.durationDays;
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });

    for (var i = 0; i < visible.length; i++) {
      (function (plan) {
        var isFeatured = plan.id === 'pass_90d';
        var card = el('article', 'plan-card' + (isFeatured ? ' plan-featured' : ''));

        var head = el('div', 'plan-head');
        head.appendChild(el('h3', 'plan-name', planDisplayName(plan)));
        var durText = plan.durationDays > 0
          ? tr('planDaysLabel', { days: plan.durationDays })
          : tr('planLifetimeLabel');
        head.appendChild(el('p', 'plan-duration tabular', durText));
        card.appendChild(head);

        var priceBlock = el('div', 'plan-price-block tabular');
        if (activeCurrency === 'usd') {
          priceBlock.appendChild(el('div', 'plan-price-main', formatAmount(plan.priceUsdCents, 'usd')));
          priceBlock.appendChild(el('div', 'plan-price-alt', formatAmount(plan.priceCnyCents, 'cny')));
        } else {
          priceBlock.appendChild(el('div', 'plan-price-main', formatAmount(plan.priceCnyCents, 'cny')));
          priceBlock.appendChild(el('div', 'plan-price-alt', formatAmount(plan.priceUsdCents, 'usd')));
        }
        card.appendChild(priceBlock);

        var list = el('ul', 'plan-specs');
        var specs = [
          tr('planSpecRooms', { n: plan.maxRooms }),
          tr('planSpecSongs', { n: plan.maxSongs }),
          tr('planSpecSheets', { n: plan.maxSheetsMb }),
          tr(plan.allowExport ? 'planSpecExportYes' : 'planSpecExportNo'),
          tr('planSpecTip'),
        ];
        for (var s = 0; s < specs.length; s++) {
          var li = el('li', 'plan-spec-item');
          li.appendChild(svgCheckIcon());
          li.appendChild(el('span', '', specs[s]));
          list.appendChild(li);
        }
        card.appendChild(list);

        var cta = el('a', 'btn plan-cta ' + (isFeatured ? 'btn-primary' : 'btn-ghost'));
        var nextTarget = '/app?tab=billing&plan=' + encodeURIComponent(plan.id) + '&currency=' + encodeURIComponent(activeCurrency);
        cta.href = '/register?next=' + encodeURIComponent(nextTarget);
        cta.textContent = tr('planCtaBuy');
        cta.addEventListener('click', function () {
          fireViewItem(plan);
          fireFlywheel('pricing_plan_cta');
        });
        card.appendChild(cta);

        grid.appendChild(card);

        if (!trackedViewItem && isFeatured) {
          trackedViewItem = true;
          fireViewItem(plan);
        }
      })(visible[i]);
    }

    if (!trackedViewItem && visible.length > 0) {
      trackedViewItem = true;
      fireViewItem(visible[0]);
    }
  }

  function loadPlans() {
    plansError = false;
    plansLoaded = false;
    renderPlans();
    fetch('/api/plans', { credentials: 'same-origin' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        var rawList = Array.isArray(data) ? data : (Array.isArray(data && data.plans) ? data.plans : []);
        plans = rawList.map(normalizePlan);
        plansLoaded = true;
        renderPlans();
      })
      .catch(function () {
        plansError = true;
        renderPlans();
      });
  }

  // Bind controls
  var themeBtn = $('themeBtn');
  if (themeBtn && THEME) {
    themeBtn.addEventListener('click', function () { THEME.toggle(); });
    THEME.onChange(renderThemeToggle);
  }

  var currBtns = document.querySelectorAll('#currencySwitch .seg-btn');
  for (var i = 0; i < currBtns.length; i++) {
    (function (btn) {
      btn.addEventListener('click', function () {
        setCurrency(btn.getAttribute('data-currency'), true);
      });
    })(currBtns[i]);
  }

  var heroStartCta = $('heroStartCta');
  if (heroStartCta) {
    heroStartCta.addEventListener('click', function () { fireFlywheel('landing_hero_cta'); });
  }
  var heroDemoLink = $('heroDemoLink');
  if (heroDemoLink) {
    heroDemoLink.addEventListener('click', function () { fireFlywheel('landing_demo_link'); });
  }
  var trialRibbonCta = $('trialRibbonCta');
  if (trialRibbonCta) {
    trialRibbonCta.addEventListener('click', function () { fireFlywheel('landing_trial_ribbon'); });
  }

  if (I18N && typeof I18N.bindSwitcher === 'function') {
    I18N.bindSwitcher(function () {
      applyI18n();
      if (plansLoaded || plansError) renderPlans();
    });
  }

  function hydrateStateFromUrl() {
    var params = new URLSearchParams(window.location.search);
    var c = (params.get('currency') || '').toLowerCase();
    var resolved = (c === 'cny' || c === 'usd') ? c : readCurrencyFromUrl();
    setCurrency(resolved, null);
  }

  window.addEventListener('popstate', function () {
    hydrateStateFromUrl();
  });
  window.addEventListener('scroll', updateNavScroll, { passive: true });

  // Boot
  applyI18n();
  hydrateStateFromUrl();
  updateNavScroll();
  loadPlans();

  if (window.location.pathname === '/pricing') {
    var pricingEl = $('pricing');
    if (pricingEl && typeof pricingEl.scrollIntoView === 'function') {
      var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      pricingEl.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    }
  }
})();
