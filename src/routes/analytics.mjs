import { clean, normalizeSlug } from '../core/sanitize.mjs';
import { ALLOWED_CLIENT_EVENTS } from '../db/repos/analytics.mjs';
import {
  json,
  readJsonBody,
  isSecureRequest,
  serializeCookie,
  appendSetCookie,
  clientIp,
  createSlidingRateLimiter,
} from '../http/utils.mjs';
import {
  CONSENT_COOKIE_NAME,
  createAnalyticsServer,
} from '../services/analytics-server.mjs';

const VALID_RANGES = new Set(['today', '24h', '7d', '30d', '90d']);
const CONSENT_TTL_SEC = 365 * 24 * 60 * 60;

function extractTipSurfaceCounts(db, tenantId, sinceMs) {
  if (!db) return { tipPostRequest: 0, tipCardViews: 0 };
  try {
    const rows = db.prepare(`
      SELECT props_json
      FROM analytics_events
      WHERE tenant_id = ? AND event_name = 'tip_open' AND occurred_at >= ?
    `).all(tenantId, sinceMs);
    let tipPostRequest = 0;
    let tipCardViews = 0;
    for (const r of rows) {
      let props = {};
      try { props = JSON.parse(r.props_json || '{}'); } catch { props = {}; }
      const s = String(props.cta_surface || '');
      if (s === 'post_request_modal') tipPostRequest += 1;
      else if (s === 'catalog_tip_card' || s === 'tip_qr_press') tipCardViews += 1;
    }
    return { tipPostRequest, tipCardViews };
  } catch {
    return { tipPostRequest: 0, tipCardViews: 0 };
  }
}

export function createAnalyticsRoutes(ctx) {
  const { config = {}, db = null, repos = {}, services = {} } = ctx || {};
  const analyticsRepo = repos.analytics;
  const tenantsRepo = repos.tenants;
  const repertoireRepo = repos.repertoire;
  const quotaService = services.quota;
  const authService = services.auth;
  const analyticsServer = services.analyticsServer || createAnalyticsServer({
    config,
    analyticsRepo,
    tenantsRepo,
    db,
    authService,
  });

  const collectLimiter = createSlidingRateLimiter({ windowMs: 60_000, max: 120 });
  const maxEventBytes = config?.limits?.analyticsEventBytes || 4096;
  const vidCookieName = config?.cookies?.visitorId || 'sr_vid';
  const attrCookieName = config?.cookies?.attribution || 'sr_attr';

  function resolveTargetTenant(slugParam) {
    if (!tenantsRepo) return null;
    if (slugParam) {
      return tenantsRepo.getBySlug(normalizeSlug(slugParam));
    }
    return tenantsRepo.getFeaturedRoot();
  }

  function matchHostAnalyticsRoute(pathname) {
    // Scoped: /api/r/:slug/host/analytics/summary | /api/r/:slug/analytics | /api/r/:slug/host/analytics/export | /api/r/:slug/analytics/export
    const scopedSummary = pathname.match(/^\/api\/r\/([^/]+)\/(?:host\/analytics\/summary|analytics)$/);
    if (scopedSummary) return { kind: 'summary', slug: decodeURIComponent(scopedSummary[1]) };

    const scopedExport = pathname.match(/^\/api\/r\/([^/]+)\/(?:host\/analytics\/export|analytics\/export)$/);
    if (scopedExport) return { kind: 'export', slug: decodeURIComponent(scopedExport[1]) };

    // Legacy unscoped default-tenant routes
    if (pathname === '/api/host/analytics/summary' || pathname === '/api/analytics/summary') {
      return { kind: 'summary', slug: '' };
    }
    if (pathname === '/api/host/analytics/export' || pathname === '/api/analytics/export') {
      return { kind: 'export', slug: '' };
    }
    return null;
  }

  return async function handleAnalyticsRoutes(req, res, url) {
    const pathname = url.pathname;
    const method = (req.method || 'GET').toUpperCase();

    // 1. Cache-neutral regional consent policy (zero raw country exposed)
    if (pathname === '/api/consent/policy' && method === 'GET') {
      const policy = analyticsServer.evaluateConsentPolicy(req);
      json(res, 200, policy, { 'Cache-Control': 'private, no-store' });
      return true;
    }

    // 2. Persist or revoke consent preference & clear measurement cookies on deny/reset
    if (pathname === '/api/consent/preference' && method === 'POST') {
      let body;
      try {
        body = await readJsonBody(req, maxEventBytes);
      } catch (err) {
        const code = err?.code === 'TOO_LARGE' ? 413 : 400;
        json(res, code, { code: code === 413 ? 'payload_too_large' : 'invalid_json', error: 'Invalid request body' });
        return true;
      }

      const choice = String(body.choice || '').trim().toLowerCase();
      if (!['granted', 'denied', 'reset'].includes(choice)) {
        json(res, 400, { code: 'invalid_choice', error: 'Choice must be granted, denied, or reset' });
        return true;
      }

      const secure = isSecureRequest(req, config);
      const headers = { 'Cache-Control': 'private, no-store' };

      if (choice === 'granted') {
        appendSetCookie(headers, serializeCookie(CONSENT_COOKIE_NAME, 'granted', {
          path: '/',
          maxAge: CONSENT_TTL_SEC,
          httpOnly: true,
          sameSite: 'Lax',
          secure,
        }));
      } else if (choice === 'denied') {
        appendSetCookie(headers, serializeCookie(CONSENT_COOKIE_NAME, 'denied', {
          path: '/',
          maxAge: CONSENT_TTL_SEC,
          httpOnly: true,
          sameSite: 'Lax',
          secure,
        }));
        appendSetCookie(headers, serializeCookie(vidCookieName, '', { path: '/', maxAge: 0, httpOnly: true, sameSite: 'Lax', secure }));
        appendSetCookie(headers, serializeCookie(attrCookieName, '', { path: '/', maxAge: 0, httpOnly: true, sameSite: 'Lax', secure }));
      } else {
        appendSetCookie(headers, serializeCookie(CONSENT_COOKIE_NAME, '', { path: '/', maxAge: 0, httpOnly: true, sameSite: 'Lax', secure }));
        appendSetCookie(headers, serializeCookie(vidCookieName, '', { path: '/', maxAge: 0, httpOnly: true, sameSite: 'Lax', secure }));
        appendSetCookie(headers, serializeCookie(attrCookieName, '', { path: '/', maxAge: 0, httpOnly: true, sameSite: 'Lax', secure }));
      }

      const basePolicy = analyticsServer.evaluateConsentPolicy(req);
      const effectiveChoice = choice === 'reset' ? 'unknown' : choice;
      const analyticsPermitted = effectiveChoice === 'denied'
        ? false
        : (effectiveChoice === 'granted' ? true : basePolicy.policy_branch === 'opt_out_permitted');

      json(res, 200, {
        ok: true,
        choice: effectiveChoice,
        policy: {
          ...basePolicy,
          choice: effectiveChoice,
          analytics_permitted: analyticsPermitted,
        },
      }, headers);
      return true;
    }

    // 3. Public first-party event collector (rate-limited, <=4KB, allowlist-only, zero-PII)
    if (pathname === '/api/analytics/collect' && method === 'POST') {
      const ip = clientIp(req);
      const rate = collectLimiter.check(ip);
      if (!rate.allowed) {
        json(res, 429, { code: 'rate_limited', error: 'Too many analytics events' }, {
          'Retry-After': String(rate.retryAfterSec),
        });
        return true;
      }

      let body;
      try {
        body = await readJsonBody(req, maxEventBytes);
      } catch (err) {
        const code = err?.code === 'TOO_LARGE' ? 413 : 400;
        json(res, code, { code: code === 413 ? 'payload_too_large' : 'invalid_json', error: 'Invalid analytics payload' });
        return true;
      }

      const eventName = clean(String(body.event_name || body.eventName || ''), 40);
      if (!ALLOWED_CLIENT_EVENTS.has(eventName)) {
        json(res, 400, { code: 'disallowed_event', error: 'Event is not permitted on client collector' });
        return true;
      }

      const roomSlug = normalizeSlug(String(body.room_slug || body.roomSlug || ''));
      let tenant = null;
      if (roomSlug && tenantsRepo) {
        tenant = tenantsRepo.getBySlug(roomSlug);
      }
      const tenantId = tenant ? tenant.id : '__platform__';

      let isOperator = Boolean(body.preview);
      if (!isOperator && tenant && authService && typeof authService.resolveRoomAuth === 'function') {
        try {
          const authState = await authService.resolveRoomAuth(req, tenant);
          if (authState && authState.authenticated) isOperator = true;
        } catch {
          // treat as non-operator on auth lookup error
        }
      }

      const gaClientState = clean(String(body.ga_client_state || body.gaClientState || 'pending'), 24).toLowerCase();
      const consentAnalytics = body.consent_analytics !== undefined
        ? Boolean(body.consent_analytics)
        : (body.consentAnalytics !== undefined ? Boolean(body.consentAnalytics) : undefined);

      const resObj = analyticsServer.emitServerEvent({
        tenantId,
        eventName,
        req,
        url,
        isOperator,
        preview: Boolean(body.preview),
        songId: body.song_id || body.songId || null,
        props: body.props && typeof body.props === 'object' ? body.props : {},
        gaClientState,
        consentAnalytics,
        eventId: body.event_id || body.eventId || null,
        uiLocale: body.ui_locale || body.uiLocale || 'zh',
        entrySource: body.entry_source || body.entrySource || null,
      });

      json(res, 200, {
        ok: true,
        recorded: Boolean(resObj.recorded),
        duplicate: Boolean(resObj.duplicate),
        ignored: resObj.ignored || null,
        eventId: resObj.eventId,
      });
      return true;
    }

    // 4 & 5. Host-authenticated Per-Tenant Insights Summary & Export
    const hostMatch = matchHostAnalyticsRoute(pathname);
    if (hostMatch && method === 'GET') {
      const tenant = resolveTargetTenant(hostMatch.slug);
      if (!tenant) {
        json(res, 404, { code: 'tenant_not_found', error: 'Room not found' });
        return true;
      }

      if (!authService || typeof authService.requireTenantHost !== 'function') {
        json(res, 500, { code: 'auth_unavailable', error: 'Auth service unavailable' });
        return true;
      }
      const authOk = await authService.requireTenantHost(req, res, tenant);
      if (!authOk) return true;

      const rawRange = clean(String(url.searchParams.get('range') || '7d'), 16).toLowerCase();
      const range = VALID_RANGES.has(rawRange) ? rawRange : '7d';

      if (hostMatch.kind === 'summary') {
        const report = analyticsRepo.summary(tenant.id, { range, timezone: tenant.timezone });
        const ent = quotaService ? quotaService.getTenantEntitlement(tenant) : null;
        const canExport = Boolean(ent?.isPlatformOwner || ent?.usage?.allowAnalyticsExport);

        // Merge top pending wishlist gaps from repertoireRepo if available
        let wishlistGaps = Array.isArray(report.wishlistGaps) ? report.wishlistGaps : [];
        if (wishlistGaps.length === 0 && repertoireRepo && typeof repertoireRepo.listWishlist === 'function') {
          wishlistGaps = repertoireRepo.listWishlist(tenant.id)
            .filter((w) => w.status === 'pending')
            .slice(0, 10)
            .map((w) => ({
              id: w.id,
              title: w.title,
              artist: w.artist || '',
              votes: Number(w.votes) || 1,
              status: w.status,
              updatedAt: w.updatedAt || w.updated_at || null,
            }));
        }

        const tipSplit = extractTipSurfaceCounts(db, tenant.id, report.sinceMs);
        const kpis = {
          ...report.kpis,
          tipPostRequest: tipSplit.tipPostRequest,
          tipCardViews: tipSplit.tipCardViews,
          sampleThreshold: report.kpis.minSample,
        };

        json(res, 200, {
          ...report,
          kpis,
          canExport,
          wishlistGaps,
          // Compatibility aliases matching public/host-analytics.js expectations
          hourly: report.hourlyActivity,
          devices: report.deviceSplit,
          locales: report.localeSplit,
          countries: report.countrySplit,
        });
        return true;
      }

      // Export endpoint: enforce entitlement gate (402 on trial unless platform_owner)
      if (quotaService && typeof quotaService.assertCanExportAnalytics === 'function') {
        const gate = quotaService.assertCanExportAnalytics(tenant);
        if (!gate.ok) {
          json(res, gate.status || 402, {
            code: gate.code || 'plan_upgrade_required',
            error: 'Analytics export requires an active pass',
          });
          return true;
        }
      }

      const rawFormat = clean(String(url.searchParams.get('format') || 'csv'), 16).toLowerCase();
      const format = rawFormat === 'json' ? 'json' : 'csv';
      const exported = analyticsRepo.exportData(tenant.id, {
        range,
        format,
        timezone: tenant.timezone,
      });

      const safeFileSlug = String(tenant.slug || 'stage').replace(/[^a-z0-9_-]/gi, '') || 'stage';
      const filename = `insights-${safeFileSlug}-${range}.${exported.ext}`;
      const buf = Buffer.from(exported.body, 'utf8');
      res.writeHead(200, {
        'Content-Type': exported.contentType,
        'Content-Length': buf.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': `attachment; filename="${filename}"`,
      });
      res.end(buf);
      return true;
    }

    return false;
  };
}
