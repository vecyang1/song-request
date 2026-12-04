import crypto from 'node:crypto';
import {
  clean,
  uuid,
  sha256Hex,
  normalizeLocale,
  sanitizeAnalyticsProps,
} from '../core/sanitize.mjs';
import {
  ALLOWED_ANALYTICS_EVENTS,
} from '../db/repos/analytics.mjs';
import {
  parseCookies,
  isSecureRequest,
  serializeCookie,
  clientIp,
  ipSubnetPrefix,
  classifyVisitor,
  deriveDailyVisitorHash,
  extractAttributionParams,
} from '../http/utils.mjs';

export const POLICY_VERSION = '2026-12-v1';
export const ITP_COOKIE_MAX_AGE_SEC = 90 * 24 * 60 * 60; // 7776000s (90d)
export const CONSENT_COOKIE_NAME = 'sr_consent';

// EU/EEA + UK + Switzerland require opt-in before non-essential analytics/ad cookies.
export const EEA_UK_CH_COUNTRIES = Object.freeze(new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR',
  'DE', 'GR', 'HU', 'IS', 'IE', 'IT', 'LV', 'LI', 'LT', 'LU',
  'MT', 'NL', 'NO', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
  'GB', 'UK', 'CH',
]));

const PUBLIC_ANALYTICS_SURFACES = new Set(['marketing', 'room', 'privacy']);
const SERVER_AUTH_EVENTS = new Set([
  'sign_up',
  'login',
  'tenant_create',
  'purchase',
  'qr_export',
  'playlist_update',
]);
const GA4_MP_AUTH_EVENTS = new Set([
  'sign_up',
  'login',
  'tenant_create',
  'purchase',
  'qr_export',
]);
const GA4_MP_FALLBACK_EVENTS = new Set([
  'page_view',
  'room_view',
  'song_request_submit',
  'wishlist_submit',
  'tip_open',
]);

const EXTRA_PII_KEY_RE = /^(email|e_mail|phone|mobile|tel|tel_number|nickname|nick|requester|name|full_name|message|msg|note|notes|keyword|query|search_term|search_text|lyrics|sheet|sheet_name|filename|file_name|hostkey|host_key|password|token|secret|cookie|clientid|client_id|ip|ip_address)$/i;
const EMAIL_VALUE_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;

function readHeader(req, name) {
  const headers = req?.headers;
  if (!headers || typeof headers !== 'object') return undefined;
  const target = name.toLowerCase();
  if (headers[target] !== undefined) return headers[target];
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return undefined;
}

function resolveAnalyticsConfig(config = {}) {
  const nested = config?.analytics && typeof config.analytics === 'object' ? config.analytics : {};
  const enabled = nested.enabled !== undefined
    ? Boolean(nested.enabled)
    : (config?.analyticsEnabled !== undefined ? Boolean(config.analyticsEnabled) : true);
  const gtmId = clean(String(nested.gtmId ?? config?.gtmContainerId ?? config?.gtmId ?? ''), 32);
  const clarityId = clean(String(nested.clarityId ?? config?.clarityProjectId ?? config?.clarityId ?? ''), 32);
  const clarityCnFallback = Boolean(nested.clarityCnFallback ?? config?.clarityCnFallback ?? false);
  const ga4MeasurementId = clean(String(nested.ga4MeasurementId ?? config?.ga4MeasurementId ?? ''), 32);
  const ga4ApiSecret = clean(String(nested.ga4ApiSecret ?? config?.ga4MpApiSecret ?? config?.ga4ApiSecret ?? ''), 128);
  return {
    enabled,
    gtmId,
    clarityId,
    clarityCnFallback,
    ga4MeasurementId,
    ga4ApiSecret,
  };
}

function strictCleanProps(raw) {
  const base = sanitizeAnalyticsProps(raw);
  const out = {};
  for (const [k, v] of Object.entries(base)) {
    if (EXTRA_PII_KEY_RE.test(k)) continue;
    if (typeof v === 'string' && EMAIL_VALUE_RE.test(v)) continue;
    out[k] = v;
  }
  return out;
}

function extractGaCookieClientId(cookies) {
  const raw = cookies?._ga;
  if (!raw || typeof raw !== 'string') return '';
  // GA4 _ga cookie format: GA1.1.<rand>.<ts>
  const parts = raw.split('.');
  if (parts.length >= 4 && /^\d+$/.test(parts[2]) && /^\d+$/.test(parts[3])) {
    return `${parts[2]}.${parts[3]}`;
  }
  return '';
}

export function deriveGaClientId(seed, fallbackTs = Date.now()) {
  const digest = crypto.createHash('sha256').update(String(seed || uuid())).digest();
  const partA = digest.readUInt32BE(0) || 100001;
  const partB = Math.floor(Number(fallbackTs || Date.now()) / 1000);
  return `${partA}.${partB}`;
}

export function evaluateConsentPolicy(req) {
  const rawHeader = readHeader(req, 'cf-ipcountry');
  const gpcHeader = String(readHeader(req, 'sec-gpc') || '').trim();
  const gpcDetected = gpcHeader === '1';

  const cookies = parseCookies(req);
  const rawChoice = String(cookies[CONSENT_COOKIE_NAME] || '').trim().toLowerCase();
  const choice = rawChoice === 'granted' || rawChoice === 'denied' ? rawChoice : 'unknown';

  let resolverState = 'unavailable';
  let policyBranch = 'opt_in_required';

  if (rawHeader !== undefined && rawHeader !== null) {
    const code = clean(String(rawHeader), 8).toUpperCase();
    if (!code || code === 'XX' || code === 'T1' || !/^[A-Z]{2}$/.test(code)) {
      resolverState = 'empty_country';
      policyBranch = 'opt_in_required';
    } else {
      resolverState = 'resolved';
      policyBranch = EEA_UK_CH_COUNTRIES.has(code) ? 'opt_in_required' : 'opt_out_permitted';
    }
  }

  let analyticsPermitted = false;
  if (choice === 'denied') {
    analyticsPermitted = false;
  } else if (choice === 'granted') {
    analyticsPermitted = true;
  } else {
    analyticsPermitted = policyBranch === 'opt_out_permitted';
  }

  // Raw country code is strictly policy-only and never returned.
  return {
    policy_branch: policyBranch,
    resolver_state: resolverState,
    gpc_honored: true,
    gpc_detected: gpcDetected,
    choice,
    analytics_permitted: analyticsPermitted,
    policy_version: POLICY_VERSION,
  };
}

function sanitizeItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  const out = [];
  for (const item of rawItems.slice(0, 10)) {
    if (!item || typeof item !== 'object') continue;
    const itemId = clean(String(item.item_id || item.id || ''), 40);
    if (!itemId) continue;
    const price = Number(item.price ?? 0);
    const qty = Math.max(1, Math.min(100, Math.round(Number(item.quantity ?? 1) || 1)));
    out.push({
      item_id: itemId,
      item_name: clean(String(item.item_name || item.name || itemId), 64),
      item_category: clean(String(item.item_category || 'stage_pass'), 40),
      price: Number.isFinite(price) && price >= 0 ? Math.round(price * 100) / 100 : 0,
      quantity: qty,
    });
  }
  return out;
}

export function createAnalyticsServer({
  config = {},
  analyticsRepo,
  tenantsRepo = null,
  db = null,
  authService = null,
  fetchFn = null,
} = {}) {
  const acfg = resolveAnalyticsConfig(config);
  const vidCookieName = config?.cookies?.visitorId || 'sr_vid';
  const attrCookieName = config?.cookies?.attribution || 'sr_attr';
  const httpFetch = typeof fetchFn === 'function' ? fetchFn : globalThis.fetch;

  const recentForwarded = new Set();

  function rememberForwarded(eventId) {
    recentForwarded.add(eventId);
    if (recentForwarded.size > 2000) {
      const first = recentForwarded.values().next().value;
      if (first) recentForwarded.delete(first);
    }
  }

  function getEventForwardState(eventId) {
    if (recentForwarded.has(eventId)) return 1;
    if (!db) return 0;
    try {
      const row = db.prepare('SELECT ga_forwarded FROM analytics_events WHERE event_id = ?').get(eventId);
      return row ? Number(row.ga_forwarded || 0) : 0;
    } catch {
      return 0;
    }
  }

  function deriveOpaqueUid(userId) {
    if (!userId) return '';
    if (authService && typeof authService.deriveOpaqueAnalyticsUid === 'function') {
      return authService.deriveOpaqueAnalyticsUid(userId) || '';
    }
    const secret = config?.analyticsUidSecret || config?.sessionSecret || '';
    if (!secret) return '';
    const hex = crypto.createHmac('sha256', secret).update('uid:' + String(userId)).digest('hex').slice(0, 16);
    return `usr_${hex}`;
  }

  function attachAttributionCookies(req, res, url, policyOverride = null) {
    const policy = policyOverride || evaluateConsentPolicy(req);
    if (!policy.analytics_permitted) {
      return { setCookies: [], visitorId: null, attribution: null, policy };
    }

    const cookies = parseCookies(req);
    const secure = isSecureRequest(req, config);
    const setCookies = [];

    let visitorId = clean(String(cookies[vidCookieName] || ''), 64);
    if (!visitorId || !/^[a-zA-Z0-9_-]{8,64}$/.test(visitorId)) {
      visitorId = uuid();
      setCookies.push(serializeCookie(vidCookieName, visitorId, {
        path: '/',
        maxAge: ITP_COOKIE_MAX_AGE_SEC,
        httpOnly: true,
        sameSite: 'Lax',
        secure,
      }));
    }

    const attribution = extractAttributionParams(url);
    if (attribution) {
      const encoded = JSON.stringify(attribution);
      if (encoded.length <= 512) {
        setCookies.push(serializeCookie(attrCookieName, encoded, {
          path: '/',
          maxAge: ITP_COOKIE_MAX_AGE_SEC,
          httpOnly: true,
          sameSite: 'Lax',
          secure,
        }));
      }
    }

    if (setCookies.length > 0 && res && typeof res.setHeader === 'function') {
      const existing = typeof res.getHeader === 'function' ? res.getHeader('Set-Cookie') : null;
      const merged = Array.isArray(existing)
        ? [...existing, ...setCookies]
        : (existing ? [existing, ...setCookies] : setCookies);
      res.setHeader('Set-Cookie', merged);
    }

    return { setCookies, visitorId, attribution, policy };
  }

  function buildAnalyticsMeta({ surface, tenant = null } = {}) {
    if (!PUBLIC_ANALYTICS_SURFACES.has(surface)) {
      return null;
    }

    if (surface === 'privacy') {
      return {
        enabled: false,
        surface: 'privacy',
        gtmId: '',
        clarityId: '',
        clarityFallback: false,
        roomSlug: '',
        tenantBucket: '',
      };
    }

    const salt = tenant ? (tenant.secretSalt ?? tenant.secret_salt ?? '') : '';
    const tenantBucket = tenant && tenant.id
      ? sha256Hex(`${salt}:${tenant.id}`).slice(0, 10)
      : '';
    const roomSlug = tenant && tenant.slug ? String(tenant.slug) : '';
    const isMarketing = surface === 'marketing';
    const allowClarityFallback = Boolean(acfg.enabled && isMarketing && acfg.clarityCnFallback && acfg.clarityId);

    return {
      enabled: Boolean(acfg.enabled && acfg.gtmId),
      surface,
      gtmId: acfg.enabled ? acfg.gtmId : '',
      clarityId: allowClarityFallback ? acfg.clarityId : '',
      clarityFallback: allowClarityFallback,
      roomSlug: surface === 'room' ? roomSlug : '',
      tenantBucket: surface === 'room' ? tenantBucket : '',
    };
  }

  function buildAnalyticsMetaJson(args) {
    const obj = buildAnalyticsMeta(args);
    return obj ? JSON.stringify(obj) : null;
  }

  async function forwardToGa4Mp({
    eventId,
    eventName,
    clientId,
    opaqueUid,
    transportMode,
    props,
    transactionId,
    currency,
    value,
    items,
  }) {
    if (!acfg.ga4MeasurementId || !acfg.ga4ApiSecret || typeof httpFetch !== 'function') {
      return { forwarded: false, reason: 'unconfigured' };
    }

    const params = {
      ...strictCleanProps(props),
      event_id: eventId,
      source_app: 'song-request',
      transport_mode: transportMode,
      engagement_time_msec: 1,
    };

    if (transactionId) params.transaction_id = clean(String(transactionId), 64);
    if (currency) params.currency = clean(String(currency), 8).toUpperCase();
    if (value !== undefined && value !== null && Number.isFinite(Number(value))) {
      params.value = Math.round(Number(value) * 100) / 100;
    }
    const cleanItems = sanitizeItems(items);
    if (cleanItems.length > 0) params.items = cleanItems;

    const bodyObj = {
      client_id: clientId,
      events: [{ name: eventName, params }],
    };
    if (opaqueUid) {
      bodyObj.user_id = opaqueUid;
    }

    const endpoint = `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(acfg.ga4MeasurementId)}&api_secret=${encodeURIComponent(acfg.ga4ApiSecret)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
      const resp = await httpFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyObj),
        signal: ctrl.signal,
      });
      const ok = Boolean(resp && resp.ok);
      if (ok) rememberForwarded(eventId);
      if (analyticsRepo && typeof analyticsRepo.markGaForwarded === 'function') {
        analyticsRepo.markGaForwarded(eventId, ok ? 1 : -1);
      }
      return { forwarded: ok, status: resp?.status || 0 };
    } catch (err) {
      if (analyticsRepo && typeof analyticsRepo.markGaForwarded === 'function') {
        analyticsRepo.markGaForwarded(eventId, -1);
      }
      return { forwarded: false, error: err?.name || 'fetch_error' };
    } finally {
      clearTimeout(timer);
    }
  }

  function emitServerEvent({
    tenantId = '__platform__',
    eventName,
    req = null,
    url = null,
    userId = null,
    isOperator = false,
    preview = false,
    songId = null,
    songTitleSnapshot = '',
    props = {},
    transactionId = null,
    currency = null,
    value = null,
    items = null,
    gaClientState = 'pending',
    consentAnalytics = undefined,
    eventId = null,
    uiLocale = null,
    entrySource = null,
  } = {}) {
    if (!ALLOWED_ANALYTICS_EVENTS.has(eventName)) {
      return { recorded: false, ignored: 'disallowed_event', eventId: eventId || null, mpPromise: Promise.resolve({ forwarded: false }) };
    }

    const isServerAuth = SERVER_AUTH_EVENTS.has(eventName);
    const safeEventId = clean(String(eventId || uuid()), 96) || uuid();

    let cls = { kind: 'visitor', deviceClass: 'other', countryCode: 'ZZ', entrySource: 'direct' };
    if (req) {
      cls = classifyVisitor(req, { url, isOperator: Boolean(isOperator || preview) });
      if (!isServerAuth && cls.kind !== 'visitor') {
        return {
          recorded: false,
          ignored: cls.kind,
          eventId: safeEventId,
          mpPromise: Promise.resolve({ forwarded: false, reason: cls.kind }),
        };
      }
    } else if (!isServerAuth && (isOperator || preview)) {
      return {
        recorded: false,
        ignored: 'operator',
        eventId: safeEventId,
        mpPromise: Promise.resolve({ forwarded: false, reason: 'operator' }),
      };
    }

    const cleanProps = strictCleanProps(props);
    if (transactionId && !cleanProps.transaction_id) {
      cleanProps.transaction_id = clean(String(transactionId), 64);
    }

    const safeTenantId = clean(String(tenantId || '__platform__'), 64) || '__platform__';
    let tenantSalt = config?.sessionSecret || 'salt';
    if (safeTenantId !== '__platform__' && tenantsRepo && typeof tenantsRepo.getById === 'function') {
      const tRow = tenantsRepo.getById(safeTenantId);
      if (tRow && (tRow.secretSalt || tRow.secret_salt)) {
        tenantSalt = tRow.secretSalt || tRow.secret_salt;
      }
    }

    const cookies = req ? parseCookies(req) : {};
    const vid = clean(String(cookies[vidCookieName] || ''), 64);
    const ua = String(readHeader(req, 'user-agent') || '');
    const rawVisitorKey = vid || (userId ? `u:${userId}` : `${ipSubnetPrefix(clientIp(req))}|${ua.slice(0, 64)}`);
    const visitorHash = deriveDailyVisitorHash(tenantSalt, safeTenantId, rawVisitorKey);

    const safeEntry = entrySource || cls.entrySource || 'direct';
    const safeLocale = normalizeLocale(uiLocale || 'zh', 'zh');

    let inserted = false;
    if (analyticsRepo && typeof analyticsRepo.recordEvent === 'function') {
      const rec = analyticsRepo.recordEvent({
        tenantId: safeTenantId,
        eventId: safeEventId,
        eventName,
        visitorHash,
        entrySource: safeEntry,
        deviceClass: cls.deviceClass,
        uiLocale: safeLocale,
        countryCode: cls.countryCode,
        songId,
        songTitleSnapshot,
        props: cleanProps,
        gaForwarded: 0,
      });
      inserted = Boolean(rec?.inserted);
    }

    // Decide GA4 Measurement Protocol forwarding (strict mutual exclusion + consent respect).
    const policy = req ? evaluateConsentPolicy(req) : null;
    const explicitDenied = consentAnalytics === false || policy?.choice === 'denied';
    const permittedForPublic = !explicitDenied && (
      consentAnalytics === true
        ? true
        : (policy ? policy.analytics_permitted : false)
    );

    let shouldForward = false;
    let transportMode = '';

    if (acfg.ga4MeasurementId && acfg.ga4ApiSecret && !explicitDenied) {
      if (GA4_MP_AUTH_EVENTS.has(eventName)) {
        if (inserted || getEventForwardState(safeEventId) === 0) {
          shouldForward = true;
          transportMode = 'server_mp_auth';
        }
      } else if (GA4_MP_FALLBACK_EVENTS.has(eventName)) {
        if (gaClientState === 'blocked' && permittedForPublic) {
          if (getEventForwardState(safeEventId) === 0) {
            shouldForward = true;
            transportMode = 'server_mp_fallback';
          }
        }
      }
    }

    let mpPromise = Promise.resolve({ forwarded: false, reason: 'not_eligible' });
    if (shouldForward) {
      const gaCid = extractGaCookieClientId(cookies) || deriveGaClientId(vid || userId || safeEventId);
      const opaqueUid = userId && !explicitDenied ? deriveOpaqueUid(userId) : '';
      // Mark optimistically in memory so concurrent retries with same event_id never double-send.
      rememberForwarded(safeEventId);
      mpPromise = forwardToGa4Mp({
        eventId: safeEventId,
        eventName,
        clientId: gaCid,
        opaqueUid,
        transportMode,
        props: {
          ...cleanProps,
          ui_locale: safeLocale,
          entry_source: safeEntry,
          device_class: cls.deviceClass,
        },
        transactionId,
        currency,
        value,
        items,
      });
    } else if (explicitDenied && inserted && analyticsRepo && typeof analyticsRepo.markGaForwarded === 'function') {
      analyticsRepo.markGaForwarded(safeEventId, -1);
    }

    return {
      recorded: inserted,
      duplicate: !inserted,
      ignored: null,
      eventId: safeEventId,
      gaEligible: shouldForward,
      transportMode: transportMode || null,
      mpPromise,
    };
  }

  return {
    evaluateConsentPolicy,
    attachAttributionCookies,
    buildAnalyticsMeta,
    buildAnalyticsMetaJson,
    emitServerEvent,
  };
}
