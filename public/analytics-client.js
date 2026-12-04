'use strict';

(function (global) {
  var CONSENT_STORAGE_KEY = 'sr_consent_v1';
  var GTM_IDLE_TIMEOUT_MS = 1500;
  var GTM_WATCHDOG_MS = 3000;
  var POLICY_TIMEOUT_MS = 2500;
  var SEARCH_DEBOUNCE_MS = 1200;

  var PRIVATE_PATH_RE = /^\/(host|admin|platform|app|login|register|auth|billing)(\/|$)|^\/r\/[^/]+\/host(\/|$)/i;

  var ALLOWED_EVENTS = {
    page_view: true,
    room_view: true,
    song_search: true,
    song_request_submit: true,
    song_request_cancel: true,
    wishlist_submit: true,
    tip_open: true,
    view_item: true,
    begin_checkout: true,
    app_flywheel_cta_click: true,
  };

  var PII_DENY_KEYS = {
    email: true,
    email_address: true,
    phone: true,
    tel: true,
    tel_number: true,
    nickname: true,
    nick: true,
    requester: true,
    name: true,
    message: true,
    msg: true,
    note: true,
    keyword: true,
    query: true,
    search_term: true,
    lyrics: true,
    sheet: true,
    filename: true,
    file_name: true,
    hostkey: true,
    host_key: true,
    password: true,
    token: true,
    clientid: true,
    client_id: true,
    ip: true,
    ip_address: true,
  };

  var EMAIL_LIKE_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;

  function readMetaConfig() {
    var fallback = {
      enabled: false,
      surface: 'unknown',
      gtmId: '',
      clarityId: '',
      clarityFallback: false,
      roomSlug: '',
      tenantBucket: '',
    };
    try {
      var meta = global.document && global.document.querySelector('meta[name="sr-analytics"]');
      if (!meta) return fallback;
      var raw = meta.getAttribute('content') || '';
      if (!raw) return fallback;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return fallback;
      return {
        enabled: Boolean(parsed.enabled),
        surface: typeof parsed.surface === 'string' ? parsed.surface : 'unknown',
        gtmId: typeof parsed.gtmId === 'string' ? parsed.gtmId.trim() : '',
        clarityId: typeof parsed.clarityId === 'string' ? parsed.clarityId.trim() : '',
        clarityFallback: Boolean(parsed.clarityFallback),
        roomSlug: typeof parsed.roomSlug === 'string' ? parsed.roomSlug.trim() : '',
        tenantBucket: typeof parsed.tenantBucket === 'string' ? parsed.tenantBucket.trim() : '',
      };
    } catch (_) {
      return fallback;
    }
  }

  function uuid4() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    var buf = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx';
    return buf.replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      var v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function t(key, fallback) {
    if (global.SR_I18N && typeof global.SR_I18N.t === 'function') {
      var translated = global.SR_I18N.t(key);
      if (translated && translated !== key) return translated;
    }
    return fallback || key;
  }

  function currentLocale() {
    if (global.SR_I18N && typeof global.SR_I18N.getLang === 'function') {
      var l = global.SR_I18N.getLang();
      if (l === 'zh' || l === 'en' || l === 'ja') return l;
    }
    var docLang = (global.document && global.document.documentElement.lang || '').toLowerCase();
    if (docLang.indexOf('ja') === 0) return 'ja';
    if (docLang.indexOf('en') === 0) return 'en';
    return 'zh';
  }

  function detectEntrySource() {
    try {
      var sp = new URLSearchParams(global.location.search || '');
      var src = (sp.get('src') || '').toLowerCase();
      if (src === 'qr') return 'qr_scan';
      if (src === 'share') return 'share';
      if (sp.has('utm_source') || sp.has('utm_medium') || sp.has('utm_campaign')) return 'utm';
    } catch (_) {}
    return 'direct';
  }

  function isPreviewRequest() {
    try {
      var sp = new URLSearchParams(global.location.search || '');
      return sp.get('preview') === '1' || sp.get('preview') === 'true';
    } catch (_) {
      return false;
    }
  }

  function sanitizeProps(raw) {
    var out = {};
    if (!raw || typeof raw !== 'object') return out;
    var keys = Object.keys(raw);
    for (var i = 0; i < keys.length; i++) {
      var k = String(keys[i] || '').trim();
      if (!k || k.length > 40) continue;
      if (!/^[a-z][a-z0-9_]*$/.test(k)) continue;
      if (PII_DENY_KEYS[k.toLowerCase()]) continue;
      var v = raw[keys[i]];
      if (v === undefined || v === null) continue;
      if (typeof v === 'boolean' || typeof v === 'number') {
        if (typeof v === 'number' && !isFinite(v)) continue;
        out[k] = v;
      } else if (typeof v === 'string') {
        var trimmed = v.trim();
        if (!trimmed || trimmed.length > 80) continue;
        if (EMAIL_LIKE_RE.test(trimmed)) continue;
        out[k] = trimmed;
      }
    }
    return out;
  }

  function readStoredChoice() {
    try {
      var raw = global.localStorage.getItem(CONSENT_STORAGE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || (parsed.status !== 'granted' && parsed.status !== 'denied')) return null;
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function writeStoredChoice(status, policyVersion) {
    try {
      global.localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify({
        status: status,
        policyVersion: policyVersion || '2026-12-v1',
        updatedAt: Date.now(),
      }));
    } catch (_) {}
  }

  function clearStoredChoice() {
    try {
      global.localStorage.removeItem(CONSENT_STORAGE_KEY);
    } catch (_) {}
  }

  var cfg = readMetaConfig();
  var pathname = (global.location && global.location.pathname) || '/';
  var isPrivateRoute = PRIVATE_PATH_RE.test(pathname);
  var isPublicSurface = !isPrivateRoute && (cfg.surface === 'marketing' || cfg.surface === 'room');
  var isPrivacyPage = pathname === '/privacy' || cfg.surface === 'privacy';
  var gpcActive = Boolean(global.navigator && global.navigator.globalPrivacyControl === true);
  var entrySource = detectEntrySource();
  var previewMode = isPreviewRequest();

  var policy = {
    policy_branch: 'opt_in_required',
    resolver_state: 'pending',
    gpc_honored: true,
    policy_version: '2026-12-v1',
  };

  var consentState = {
    ready: false,
    choice: 'unknown',      // 'granted' | 'denied' | 'unknown'
    analytics: 'denied',    // 'granted' | 'denied'
    ads: 'denied',          // 'granted' | 'denied'
    gpc: gpcActive,
    policyBranch: 'opt_in_required',
    resolverState: 'pending',
    policyVersion: '2026-12-v1',
  };

  var consentListeners = [];
  var pendingDataLayer = [];
  var pendingFallbackEvents = [];
  var defaultConsentEmitted = false;
  var gtmInjected = false;
  var clarityFallbackInjected = false;
  var roomViewSent = false;
  var searchTimer = null;
  var consentBarEl = null;

  global.__srGtmState = 'pending';

  function notifyConsentListeners() {
    var snap = getConsent();
    for (var i = 0; i < consentListeners.length; i++) {
      try { consentListeners[i](snap); } catch (_) {}
    }
  }

  function buildConsentModePayload() {
    var analyticsVal = consentState.analytics === 'granted' ? 'granted' : 'denied';
    var adsVal = (consentState.ads === 'granted' && !consentState.gpc) ? 'granted' : 'denied';
    return {
      ad_personalization: adsVal,
      ad_storage: adsVal,
      ad_user_data: adsVal,
      analytics_storage: analyticsVal,
      personalization_storage: adsVal,
      functionality_storage: 'granted',
      security_storage: 'granted',
    };
  }

  function ensureGtagStub() {
    global.dataLayer = global.dataLayer || [];
    if (typeof global.gtag !== 'function') {
      global.gtag = function () { global.dataLayer.push(arguments); };
    }
  }

  function emitConsentDefault() {
    if (defaultConsentEmitted || !isPublicSurface) return;
    defaultConsentEmitted = true;
    ensureGtagStub();
    var payload = buildConsentModePayload();
    payload.wait_for_update = 500;
    global.gtag('consent', 'default', payload);
  }

  function emitConsentUpdate() {
    if (!isPublicSurface) return;
    ensureGtagStub();
    if (!defaultConsentEmitted) {
      emitConsentDefault();
      return;
    }
    global.gtag('consent', 'update', buildConsentModePayload());
  }

  function removeConsentBar() {
    if (consentBarEl && consentBarEl.parentNode) {
      consentBarEl.parentNode.removeChild(consentBarEl);
    }
    consentBarEl = null;
  }

  function renderConsentBar() {
    if (isPrivateRoute || isPrivacyPage || !global.document || !global.document.body) return;
    removeConsentBar();

    var bar = global.document.createElement('aside');
    bar.className = 'sr-consent-bar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', t('consentBarTitle', 'Analytics Preferences'));

    var inner = global.document.createElement('div');
    inner.className = 'sr-consent-inner';

    var copy = global.document.createElement('div');
    copy.className = 'sr-consent-copy';

    var title = global.document.createElement('p');
    title.className = 'sr-consent-title';
    title.textContent = t('consentBarTitle', 'Analytics Preferences');

    var desc = global.document.createElement('p');
    desc.className = 'sr-consent-text';
    desc.textContent = t(
      'consentBarText',
      'We use privacy-safe analytics on public pages to improve stage reliability and usability. Guest names, dedications, and private sheets are never shared.'
    );

    var link = global.document.createElement('a');
    link.className = 'sr-consent-link';
    link.href = '/privacy';
    link.textContent = t('consentBarLearnMore', 'Privacy & Preferences');

    copy.appendChild(title);
    copy.appendChild(desc);
    copy.appendChild(link);

    var actions = global.document.createElement('div');
    actions.className = 'sr-consent-actions';

    var declineBtn = global.document.createElement('button');
    declineBtn.type = 'button';
    declineBtn.className = 'sr-consent-btn sr-consent-btn-decline';
    declineBtn.textContent = t('consentBtnDecline', 'Essential Only');
    declineBtn.addEventListener('click', function () {
      updateConsent('denied');
    });

    var acceptBtn = global.document.createElement('button');
    acceptBtn.type = 'button';
    acceptBtn.className = 'sr-consent-btn sr-consent-btn-accept';
    acceptBtn.textContent = t('consentBtnAccept', 'Accept Analytics');
    acceptBtn.addEventListener('click', function () {
      updateConsent('granted');
    });

    actions.appendChild(declineBtn);
    actions.appendChild(acceptBtn);

    inner.appendChild(copy);
    inner.appendChild(actions);
    bar.appendChild(inner);

    global.document.body.appendChild(bar);
    consentBarEl = bar;
  }

  function flushPendingDataLayer() {
    if (global.__srGtmState !== 'loaded' || consentState.analytics !== 'granted') return;
    global.dataLayer = global.dataLayer || [];
    while (pendingDataLayer.length > 0) {
      global.dataLayer.push(pendingDataLayer.shift());
    }
  }

  function flushFallbackBeacons() {
    if (global.__srGtmState !== 'blocked' || consentState.analytics !== 'granted') return;
    while (pendingFallbackEvents.length > 0) {
      var item = pendingFallbackEvents.shift();
      item.ga_client_state = 'blocked';
      item.consent_analytics = true;
      dispatchFirstParty(item);
    }
  }

  function loadClarityFallbackIfEligible() {
    if (clarityFallbackInjected) return;
    if (cfg.surface !== 'marketing') return;
    if (!cfg.clarityFallback || !cfg.clarityId) return;
    if (global.__srGtmState !== 'blocked') return;
    if (consentState.analytics !== 'granted') return;
    if (typeof global.clarity === 'function' || global.__srClarityFallbackLoaded) return;
    if (!global.document || !global.document.head) return;

    clarityFallbackInjected = true;
    global.__srClarityFallbackLoaded = true;
    global.clarity = global.clarity || function () {
      (global.clarity.q = global.clarity.q || []).push(arguments);
    };
    var s = global.document.createElement('script');
    s.async = true;
    s.src = 'https://www.clarity.ms/tag/' + encodeURIComponent(cfg.clarityId) + '?ref=cn_fallback';
    global.document.head.appendChild(s);
  }

  function markGtmBlocked() {
    if (global.__srGtmState === 'loaded' || global.__srGtmState === 'blocked') return;
    global.__srGtmState = 'blocked';
    flushFallbackBeacons();
    loadClarityFallbackIfEligible();
  }

  function markGtmLoaded() {
    if (global.__srGtmState === 'loaded') return;
    global.__srGtmState = 'loaded';
    pendingFallbackEvents.length = 0;
    flushPendingDataLayer();
  }

  function injectGtmNow() {
    if (gtmInjected || !isPublicSurface || !cfg.enabled || !cfg.gtmId) return;
    if (consentState.analytics !== 'granted' || previewMode) return;
    if (!global.document) return;

    gtmInjected = true;
    emitConsentDefault();

    global.dataLayer = global.dataLayer || [];
    global.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });

    var script = global.document.createElement('script');
    script.async = true;
    script.src = 'https://www.googletagmanager.com/gtm.js?id=' + encodeURIComponent(cfg.gtmId);

    var watchdog = global.setTimeout(function () {
      var loaded = Boolean(global.google_tag_manager && global.google_tag_manager[cfg.gtmId]);
      if (loaded) markGtmLoaded();
      else markGtmBlocked();
    }, GTM_WATCHDOG_MS);

    script.onload = function () {
      global.clearTimeout(watchdog);
      if (global.google_tag_manager && global.google_tag_manager[cfg.gtmId]) {
        markGtmLoaded();
      } else {
        markGtmBlocked();
      }
    };
    script.onerror = function () {
      global.clearTimeout(watchdog);
      markGtmBlocked();
    };

    var firstScript = global.document.getElementsByTagName('script')[0];
    if (firstScript && firstScript.parentNode) {
      firstScript.parentNode.insertBefore(script, firstScript);
    } else if (global.document.head) {
      global.document.head.appendChild(script);
    }
  }

  function scheduleGtmLoad() {
    if (!isPublicSurface || !cfg.enabled || !cfg.gtmId || previewMode) {
      if (!cfg.enabled || !cfg.gtmId) global.__srGtmState = 'disabled';
      return;
    }
    if (consentState.analytics !== 'granted') return;
    if (typeof global.requestIdleCallback === 'function') {
      global.requestIdleCallback(injectGtmNow, { timeout: GTM_IDLE_TIMEOUT_MS });
    } else {
      global.setTimeout(injectGtmNow, 150);
    }
  }

  function applyPolicyAndStoredChoice() {
    var stored = readStoredChoice();
    consentState.policyBranch = policy.policy_branch === 'opt_out_permitted'
      ? 'opt_out_permitted'
      : 'opt_in_required';
    consentState.resolverState = policy.resolver_state || 'unavailable';
    consentState.policyVersion = policy.policy_version || '2026-12-v1';
    consentState.gpc = gpcActive;

    if (stored && stored.status === 'denied') {
      consentState.choice = 'denied';
      consentState.analytics = 'denied';
      consentState.ads = 'denied';
      removeConsentBar();
    } else if (stored && stored.status === 'granted') {
      consentState.choice = 'granted';
      consentState.analytics = 'granted';
      consentState.ads = gpcActive ? 'denied' : 'granted';
      removeConsentBar();
    } else if (consentState.policyBranch === 'opt_out_permitted') {
      consentState.choice = 'unknown';
      consentState.analytics = 'granted';
      consentState.ads = gpcActive ? 'denied' : 'granted';
      removeConsentBar();
    } else {
      consentState.choice = 'unknown';
      consentState.analytics = 'denied';
      consentState.ads = 'denied';
      if (isPublicSurface && cfg.enabled) {
        renderConsentBar();
      }
    }

    consentState.ready = true;
    emitConsentDefault();
    notifyConsentListeners();

    if (consentState.analytics === 'granted') {
      scheduleGtmLoad();
    }
    maybeSendInitialRoomView();
  }

  function fetchConsentPolicy() {
    if (isPrivateRoute) {
      consentState.ready = true;
      global.__srGtmState = 'disabled';
      return;
    }
    var settled = false;
    function finish(nextPolicy) {
      if (settled) return;
      settled = true;
      if (nextPolicy && typeof nextPolicy === 'object') {
        policy = {
          policy_branch: nextPolicy.policy_branch === 'opt_out_permitted'
            ? 'opt_out_permitted'
            : 'opt_in_required',
          resolver_state: typeof nextPolicy.resolver_state === 'string'
            ? nextPolicy.resolver_state
            : 'unavailable',
          gpc_honored: nextPolicy.gpc_honored !== false,
          policy_version: typeof nextPolicy.policy_version === 'string'
            ? nextPolicy.policy_version
            : '2026-12-v1',
        };
      } else {
        policy = {
          policy_branch: 'opt_in_required',
          resolver_state: 'unavailable',
          gpc_honored: true,
          policy_version: '2026-12-v1',
        };
      }
      applyPolicyAndStoredChoice();
    }

    var timer = global.setTimeout(function () { finish(null); }, POLICY_TIMEOUT_MS);
    try {
      global.fetch('/api/consent/policy', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      }).then(function (r) {
        if (!r.ok) return null;
        return r.json().catch(function () { return null; });
      }).then(function (data) {
        global.clearTimeout(timer);
        finish(data);
      }).catch(function () {
        global.clearTimeout(timer);
        finish(null);
      });
    } catch (_) {
      global.clearTimeout(timer);
      finish(null);
    }
  }

  function dispatchFirstParty(payload) {
    if (isPrivateRoute) return;
    var body = JSON.stringify(payload);
    try {
      if (global.navigator && typeof global.navigator.sendBeacon === 'function') {
        var blob = new global.Blob([body], { type: 'application/json' });
        if (global.navigator.sendBeacon('/api/analytics/collect', blob)) return;
      }
    } catch (_) {}
    try {
      global.fetch('/api/analytics/collect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body,
        keepalive: true,
        credentials: 'same-origin',
      }).catch(function () {});
    } catch (_) {}
  }

  function pushDataLayerEvent(eventName, eventPayload) {
    if (!isPublicSurface || previewMode || consentState.analytics !== 'granted') return;
    var entry = Object.assign({ event: eventName }, eventPayload);
    if (global.__srGtmState === 'loaded') {
      global.dataLayer = global.dataLayer || [];
      global.dataLayer.push(entry);
    } else if (global.__srGtmState === 'pending') {
      if (pendingDataLayer.length < 25) pendingDataLayer.push(entry);
    }
  }

  function track(eventName, props) {
    if (isPrivateRoute) return false;
    if (typeof eventName !== 'string' || !ALLOWED_EVENTS[eventName]) return false;

    var cleanProps = sanitizeProps(props);
    var eventId = uuid4();
    var locale = currentLocale();
    var gaState = global.__srGtmState || 'pending';
    var allowExternal = consentState.analytics === 'granted' && !previewMode;

    var collectPayload = {
      event_id: eventId,
      event_name: eventName,
      room_slug: cfg.roomSlug || '',
      tenant_bucket: cfg.tenantBucket || '',
      entry_source: entrySource,
      ui_locale: locale,
      ga_client_state: allowExternal ? gaState : 'denied',
      consent_analytics: allowExternal,
      preview: previewMode,
      props: cleanProps,
    };

    dispatchFirstParty(collectPayload);

    if (allowExternal && gaState === 'pending' &&
        (eventName === 'room_view' || eventName === 'song_request_submit' ||
         eventName === 'wishlist_submit' || eventName === 'tip_open' || eventName === 'page_view')) {
      if (pendingFallbackEvents.length < 10) {
        pendingFallbackEvents.push(Object.assign({}, collectPayload));
      }
    }

    if (allowExternal) {
      var dlProps = Object.assign({
        event_id: eventId,
        source_app: 'song-request',
        page_surface: cfg.surface || 'customer_app',
        entry_source: entrySource,
        ui_locale: locale,
        transport_mode: 'browser_gtm',
      }, cleanProps);
      pushDataLayerEvent(eventName, dlProps);
    }

    return true;
  }

  function queryLenBucket(len) {
    var n = Number(len) || 0;
    if (n <= 0) return '0';
    if (n <= 3) return '1_3';
    if (n <= 8) return '4_8';
    return '9_plus';
  }

  function resultCountBucket(cnt) {
    var n = Number(cnt) || 0;
    if (n <= 0) return 'zero';
    if (n <= 5) return '1_5';
    return '6_plus';
  }

  function trackSearch(queryLen, resultCount, filterMode) {
    if (isPrivateRoute) return;
    var mode = filterMode === 'tag_chip' || filterMode === 'both' ? filterMode : 'text';
    if (searchTimer) global.clearTimeout(searchTimer);
    searchTimer = global.setTimeout(function () {
      searchTimer = null;
      track('song_search', {
        query_len_bucket: queryLenBucket(queryLen),
        result_bucket: resultCountBucket(resultCount),
        filter_mode: mode,
      });
    }, SEARCH_DEBOUNCE_MS);
  }

  function normalizePlanItem(plan) {
    if (!plan || typeof plan !== 'object') return null;
    var id = String(plan.id || plan.planId || plan.code || '').trim().slice(0, 40);
    if (!id) return null;
    var name = String(plan.name || plan.title || id).trim().slice(0, 60);
    var currency = String(plan.currency || 'USD').toUpperCase().slice(0, 8);
    var price = Number(plan.price !== undefined ? plan.price : (plan.amountCents ? plan.amountCents / 100 : 0));
    if (!isFinite(price) || price < 0) price = 0;
    return {
      currency: currency,
      value: price,
      planTier: String(plan.tier || id).toLowerCase().slice(0, 24),
      item: {
        item_id: id,
        item_name: name,
        item_category: 'stage_pass',
        price: price,
        quantity: 1,
      },
    };
  }

  function trackViewItem(plan) {
    if (isPrivateRoute) return false;
    var norm = normalizePlanItem(plan);
    if (!norm) return false;
    var allowExternal = consentState.analytics === 'granted' && !previewMode;
    if (allowExternal) {
      pushDataLayerEvent('view_item', {
        ecommerce: null,
      });
      pushDataLayerEvent('view_item', {
        source_app: 'song-request',
        ui_locale: currentLocale(),
        plan_tier: norm.planTier,
        ecommerce: {
          currency: norm.currency,
          value: norm.value,
          items: [norm.item],
        },
      });
    }
    dispatchFirstParty({
      event_id: uuid4(),
      event_name: 'view_item',
      room_slug: '',
      tenant_bucket: '',
      entry_source: entrySource,
      ui_locale: currentLocale(),
      ga_client_state: allowExternal ? (global.__srGtmState || 'pending') : 'denied',
      consent_analytics: allowExternal,
      preview: previewMode,
      props: { plan_tier: norm.planTier },
    });
    return true;
  }

  function trackBeginCheckout(plan, channel) {
    if (isPrivateRoute) return false;
    var norm = normalizePlanItem(plan);
    if (!norm) return false;
    var allowedChannels = {
      stripe_card: true,
      stripe_alipay: true,
      stripe_wechat: true,
      redeem_code: true,
    };
    var ch = allowedChannels[channel] ? channel : 'stripe_card';
    var allowExternal = consentState.analytics === 'granted' && !previewMode;
    if (allowExternal) {
      pushDataLayerEvent('begin_checkout', { ecommerce: null });
      pushDataLayerEvent('begin_checkout', {
        source_app: 'song-request',
        ui_locale: currentLocale(),
        plan_tier: norm.planTier,
        payment_channel: ch,
        ecommerce: {
          currency: norm.currency,
          value: norm.value,
          items: [norm.item],
        },
      });
    }
    dispatchFirstParty({
      event_id: uuid4(),
      event_name: 'begin_checkout',
      room_slug: '',
      tenant_bucket: '',
      entry_source: entrySource,
      ui_locale: currentLocale(),
      ga_client_state: allowExternal ? (global.__srGtmState || 'pending') : 'denied',
      consent_analytics: allowExternal,
      preview: previewMode,
      props: { plan_tier: norm.planTier, payment_channel: ch },
    });
    return true;
  }

  function trackFlywheel(ctaSurface, destHost, toolSlug) {
    if (isPrivateRoute) return false;
    var safeSurface = String(ctaSurface || 'app_footer').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40);
    var safeHost = String(destHost || (global.location && global.location.hostname) || '').trim().toLowerCase().slice(0, 80);
    var safeSlug = String(toolSlug || 'stage_cta').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 40);
    return track('app_flywheel_cta_click', {
      source_app: 'song-request',
      cta_surface: safeSurface || 'app_footer',
      tool_slug: safeSlug || 'stage_cta',
      tool_category: 'flywheel',
      destination_host: safeHost,
    });
  }

  function maybeSendInitialRoomView() {
    if (roomViewSent || isPrivateRoute) return;
    if (cfg.surface === 'room') {
      roomViewSent = true;
      track('room_view', {
        entry_source: entrySource,
      });
    }
  }

  function getConsent() {
    return {
      ready: consentState.ready,
      choice: consentState.choice,
      analytics: consentState.analytics,
      ads: consentState.ads,
      gpc: consentState.gpc,
      policyBranch: consentState.policyBranch,
      resolverState: consentState.resolverState,
      policyVersion: consentState.policyVersion,
      gtmState: global.__srGtmState || 'pending',
    };
  }

  function syncServerConsentPreference(choice) {
    if (typeof global.fetch !== 'function') return;
    try {
      global.fetch('/api/consent/preference', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ choice: choice }),
        credentials: 'same-origin',
        keepalive: true,
      }).catch(function () {});
    } catch (_) {}
  }

  function updateConsent(choice) {
    if (choice !== 'granted' && choice !== 'denied') return getConsent();
    writeStoredChoice(choice, consentState.policyVersion);
    syncServerConsentPreference(choice);
    consentState.choice = choice;
    if (choice === 'granted') {
      consentState.analytics = 'granted';
      consentState.ads = gpcActive ? 'denied' : 'granted';
    } else {
      consentState.analytics = 'denied';
      consentState.ads = 'denied';
      pendingDataLayer.length = 0;
      pendingFallbackEvents.length = 0;
    }
    removeConsentBar();
    emitConsentUpdate();
    notifyConsentListeners();

    if (choice === 'granted' && isPublicSurface && cfg.enabled && cfg.gtmId) {
      if (!gtmInjected) {
        scheduleGtmLoad();
      } else if (global.__srGtmState === 'loaded') {
        flushPendingDataLayer();
      }
    }
    return getConsent();
  }

  function resetConsent() {
    clearStoredChoice();
    syncServerConsentPreference('reset');
    applyPolicyAndStoredChoice();
    emitConsentUpdate();
    return getConsent();
  }

  function onConsentChange(fn) {
    if (typeof fn === 'function') consentListeners.push(fn);
  }

  if (global.SR_I18N && typeof global.SR_I18N.bindSwitcher === 'function') {
    global.SR_I18N.bindSwitcher(function () {
      if (consentBarEl) renderConsentBar();
    });
  }

  global.SR_ANALYTICS = {
    track: track,
    trackSearch: trackSearch,
    trackViewItem: trackViewItem,
    trackBeginCheckout: trackBeginCheckout,
    trackFlywheel: trackFlywheel,
    getConsent: getConsent,
    updateConsent: updateConsent,
    resetConsent: resetConsent,
    onConsentChange: onConsentChange,
  };

  if (global.document && global.document.readyState === 'loading') {
    global.document.addEventListener('DOMContentLoaded', fetchConsentPolicy, { once: true });
  } else {
    fetchConsentPolicy();
  }
})(window);
