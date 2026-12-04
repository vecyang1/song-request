import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

import { loadConfig, PUBLIC_DIR } from '../src/config.mjs';
import { openDatabase } from '../src/db/index.mjs';
import { createTenantsRepo } from '../src/db/repos/tenants.mjs';
import { createRepertoireRepo } from '../src/db/repos/repertoire.mjs';
import { createBillingRepo } from '../src/db/repos/billing.mjs';
import { createAnalyticsRepo } from '../src/db/repos/analytics.mjs';
import { createQuotaService } from '../src/services/quota.mjs';
import {
  createAnalyticsServer,
  evaluateConsentPolicy,
  ITP_COOKIE_MAX_AGE_SEC,
} from '../src/services/analytics-server.mjs';
import { createAnalyticsRoutes } from '../src/routes/analytics.mjs';

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-analytics-test-'));
  const config = loadConfig({
    DATA_DIR: dir,
    NODE_ENV: 'test',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    ANALYTICS_ENABLED: 'true',
    GTM_CONTAINER_ID: 'GTM-TEST0001',
    CLARITY_PROJECT_ID: 'cltest0001',
    CLARITY_CN_FALLBACK: 'true',
    GA4_MEASUREMENT_ID: 'G-TEST000001',
    GA4_API_SECRET: 'test-mp-secret-xyz',
    PUBLIC_URL: 'https://song.example.com',
  });
  const db = openDatabase(config.dbPath);
  const tenants = createTenantsRepo(db, config);
  const repertoire = createRepertoireRepo(db);
  const billing = createBillingRepo(db);
  const analytics = createAnalyticsRepo(db);
  const quota = createQuotaService({
    tenantsRepo: tenants,
    repertoireRepo: repertoire,
    billingRepo: billing,
    config,
  });

  const mpCalls = [];
  const mockFetch = async (url, init) => {
    mpCalls.push({
      url: String(url),
      method: init?.method || 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    return { ok: true, status: 204 };
  };

  const authStub = {
    deriveOpaqueAnalyticsUid(userId) {
      return `usr_opaque_${String(userId).slice(0, 8)}`;
    },
    async resolveRoomAuth(req, tenant) {
      const hdr = req.headers['x-test-host-tenant'];
      if (hdr && hdr === tenant.slug) {
        return { authenticated: true, via: 'stage_key', user: null };
      }
      return { authenticated: false, via: null, user: null };
    },
    async requireTenantHost(req, res, tenant) {
      const hdr = req.headers['x-test-host-tenant'];
      if (!hdr) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ code: 'unauthorized', error: 'Authentication required' }));
        return false;
      }
      if (hdr !== tenant.slug) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ code: 'forbidden', error: 'Wrong tenant' }));
        return false;
      }
      return true;
    },
  };

  const analyticsServer = createAnalyticsServer({
    config,
    analyticsRepo: analytics,
    tenantsRepo: tenants,
    db,
    authService: authStub,
    fetchFn: mockFetch,
  });

  const handleRoutes = createAnalyticsRoutes({
    config,
    db,
    repos: { tenants, repertoire, billing, analytics },
    services: { quota, auth: authStub, analyticsServer },
  });

  return {
    dir,
    config,
    db,
    repos: { tenants, repertoire, billing, analytics },
    services: { quota, auth: authStub, analyticsServer },
    mpCalls,
    handleRoutes,
    cleanup() {
      try { db.close(); } catch {}
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function startTestServer(handleRoutes, analyticsServer) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/__test_landing') {
      analyticsServer.attachAttributionCookies(req, res, url);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body>ok</body></html>');
      return;
    }
    const handled = await handleRoutes(req, res, url);
    if (!handled) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found' }));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('1. Regional consent policy handles all 5 paths and never leaks raw country', async () => {
  const env = makeTempEnv();
  const srv = await startTestServer(env.handleRoutes, env.services.analyticsServer);
  try {
    // 1a. Non-EEA (CN) -> opt_out_permitted
    const rCn = await fetch(`${srv.baseUrl}/api/consent/policy`, {
      headers: { 'CF-IPCountry': 'CN' },
    });
    assert.equal(rCn.status, 200);
    assert.equal(rCn.headers.get('cache-control'), 'private, no-store');
    const cnText = await rCn.text();
    assert(!cnText.includes('"CN"'), 'Raw country code must never appear in policy JSON');
    const cn = JSON.parse(cnText);
    assert.equal(cn.policy_branch, 'opt_out_permitted');
    assert.equal(cn.resolver_state, 'resolved');
    assert.equal(cn.analytics_permitted, true);

    // 1b. EEA/UK/CH (DE) -> opt_in_required
    const rDe = await fetch(`${srv.baseUrl}/api/consent/policy`, {
      headers: { 'CF-IPCountry': 'DE' },
    });
    const deText = await rDe.text();
    assert(!deText.includes('"DE"'), 'Raw EEA country code must never appear in policy JSON');
    const de = JSON.parse(deText);
    assert.equal(de.policy_branch, 'opt_in_required');
    assert.equal(de.resolver_state, 'resolved');
    assert.equal(de.analytics_permitted, false);

    // 1c. Empty / XX / T1 country -> empty_country, fails protective to opt_in_required
    for (const val of ['', 'XX', 'T1']) {
      const p = evaluateConsentPolicy({ headers: { 'cf-ipcountry': val } });
      assert.equal(p.resolver_state, 'empty_country');
      assert.equal(p.policy_branch, 'opt_in_required');
      assert.equal(p.analytics_permitted, false);
    }

    // 1d. Missing header -> unavailable, fails protective to opt_in_required
    const rMissing = await fetch(`${srv.baseUrl}/api/consent/policy`);
    const missing = await rMissing.json();
    assert.equal(missing.resolver_state, 'unavailable');
    assert.equal(missing.policy_branch, 'opt_in_required');
    assert.equal(missing.analytics_permitted, false);

    // 1e. Sec-GPC: 1 detected & honored
    const rGpc = await fetch(`${srv.baseUrl}/api/consent/policy`, {
      headers: { 'CF-IPCountry': 'US', 'Sec-GPC': '1' },
    });
    const gpc = await rGpc.json();
    assert.equal(gpc.gpc_honored, true);
    assert.equal(gpc.gpc_detected, true);
  } finally {
    await srv.close();
    env.cleanup();
  }
});

test('2. Safari ITP Set-Cookie issues sr_vid/sr_attr only when permitted and clears on deny/reset', async () => {
  const env = makeTempEnv();
  const srv = await startTestServer(env.handleRoutes, env.services.analyticsServer);
  try {
    // Permitted branch (CN + UTMs + gclid) -> HttpOnly Max-Age=7776000 Set-Cookie
    const rOk = await fetch(`${srv.baseUrl}/__test_landing?utm_source=wechat&utm_medium=qr&gclid=abc123`, {
      headers: { 'CF-IPCountry': 'CN', 'X-Forwarded-Proto': 'https' },
    });
    const setCookies = rOk.headers.getSetCookie();
    const vidCookie = setCookies.find((c) => c.startsWith('sr_vid='));
    const attrCookie = setCookies.find((c) => c.startsWith('sr_attr='));
    assert(vidCookie, 'Expected sr_vid Set-Cookie on permitted branch');
    assert(attrCookie, 'Expected sr_attr Set-Cookie on permitted branch with UTMs');
    assert(vidCookie.includes(`Max-Age=${ITP_COOKIE_MAX_AGE_SEC}`), 'Expected 90d Max-Age');
    assert(vidCookie.includes('HttpOnly'), 'Expected HttpOnly');
    assert(vidCookie.includes('SameSite=Lax'), 'Expected SameSite=Lax');
    assert(vidCookie.includes('Secure'), 'Expected Secure over HTTPS');
    assert(attrCookie.includes('wechat') && attrCookie.includes('gclid'));

    // Unknown EEA opt_in_required branch -> ZERO measurement cookies
    const rEea = await fetch(`${srv.baseUrl}/__test_landing?utm_source=google`, {
      headers: { 'CF-IPCountry': 'FR' },
    });
    assert.equal(rEea.headers.getSetCookie().length, 0, 'Must not set cookies on unknown EEA opt-in branch');

    // Denied cookie branch in CN -> ZERO measurement cookies
    const rDenied = await fetch(`${srv.baseUrl}/__test_landing?utm_source=google`, {
      headers: { 'CF-IPCountry': 'CN', Cookie: 'sr_consent=denied' },
    });
    assert.equal(rDenied.headers.getSetCookie().length, 0, 'Must not set cookies when denied');

    // POST /api/consent/preference denied -> clears sr_vid & sr_attr with Max-Age=0
    const rPrefDeny = await fetch(`${srv.baseUrl}/api/consent/preference`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-IPCountry': 'CN' },
      body: JSON.stringify({ choice: 'denied' }),
    });
    assert.equal(rPrefDeny.status, 200);
    const denyCookies = rPrefDeny.headers.getSetCookie();
    assert(denyCookies.some((c) => c.startsWith('sr_consent=denied')));
    assert(denyCookies.some((c) => c.startsWith('sr_vid=') && c.includes('Max-Age=0')));
    assert(denyCookies.some((c) => c.startsWith('sr_attr=') && c.includes('Max-Age=0')));

    // POST /api/consent/preference reset -> clears sr_consent, sr_vid, sr_attr
    const rPrefReset = await fetch(`${srv.baseUrl}/api/consent/preference`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-IPCountry': 'DE' },
      body: JSON.stringify({ choice: 'reset' }),
    });
    assert.equal(rPrefReset.status, 200);
    const resetCookies = rPrefReset.headers.getSetCookie();
    assert(resetCookies.some((c) => c.startsWith('sr_consent=') && c.includes('Max-Age=0')));
    assert(resetCookies.some((c) => c.startsWith('sr_vid=') && c.includes('Max-Age=0')));
    assert(resetCookies.some((c) => c.startsWith('sr_attr=') && c.includes('Max-Age=0')));
  } finally {
    await srv.close();
    env.cleanup();
  }
});

test('3. 4-class visitor classifier drops operator, automation, and scanner with zero SQLite writes', async () => {
  const env = makeTempEnv();
  const { tenant } = env.repos.tenants.create({ slug: 'dali-stage', displayName: 'Dali Stage' });
  const srv = await startTestServer(env.handleRoutes, env.services.analyticsServer);
  try {
    const cases = [
      {
        label: 'operator via host auth',
        headers: { 'User-Agent': 'Mozilla/5.0 iPhone', 'x-test-host-tenant': 'dali-stage', 'CF-IPCountry': 'CN' },
        body: { event_name: 'room_view', room_slug: 'dali-stage' },
        expectedIgnored: 'operator',
      },
      {
        label: 'operator via preview flag',
        headers: { 'User-Agent': 'Mozilla/5.0 iPhone', 'CF-IPCountry': 'CN' },
        body: { event_name: 'room_view', room_slug: 'dali-stage', preview: true },
        expectedIgnored: 'operator',
      },
      {
        label: 'automation Uptime-Kuma',
        headers: { 'User-Agent': 'Uptime-Kuma/1.23.13', 'CF-IPCountry': 'DE' },
        body: { event_name: 'room_view', room_slug: 'dali-stage' },
        expectedIgnored: 'automation',
      },
      {
        label: 'automation Playwright',
        headers: { 'User-Agent': 'Mozilla/5.0 HeadlessChrome Playwright/1.48', 'CF-IPCountry': 'US' },
        body: { event_name: 'room_view', room_slug: 'dali-stage' },
        expectedIgnored: 'automation',
      },
      {
        label: 'scanner Slackbot',
        headers: { 'User-Agent': 'Slackbot-LinkExpanding 1.0', 'CF-IPCountry': 'US' },
        body: { event_name: 'room_view', room_slug: 'dali-stage' },
        expectedIgnored: 'scanner',
      },
    ];

    for (const c of cases) {
      const resp = await fetch(`${srv.baseUrl}/api/analytics/collect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...c.headers },
        body: JSON.stringify(c.body),
      });
      assert.equal(resp.status, 200, c.label);
      const data = await resp.json();
      assert.equal(data.recorded, false, c.label);
      assert.equal(data.ignored, c.expectedIgnored, c.label);
    }

    const rowCount = env.db.prepare('SELECT COUNT(*) AS c FROM analytics_events').get().c;
    assert.equal(rowCount, 0, 'Dropped classes must produce zero SQLite rows');
  } finally {
    await srv.close();
    env.cleanup();
  }
});

test('4. Strict zero-PII stripping and client event allowlist enforcement', async () => {
  const env = makeTempEnv();
  const { tenant } = env.repos.tenants.create({ slug: 'clean-stage', displayName: 'Clean Stage' });
  const srv = await startTestServer(env.handleRoutes, env.services.analyticsServer);
  try {
    // Disallowed server-only event rejected from client collector
    const rBad = await fetch(`${srv.baseUrl}/api/analytics/collect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 iPhone MicroMessenger/8.0' },
      body: JSON.stringify({ event_name: 'purchase', props: { value: 99 } }),
    });
    assert.equal(rBad.status, 400);

    // Allowed client event with PII keys -> PII stripped, safe keys kept
    const rGood = await fetch(`${srv.baseUrl}/api/analytics/collect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) MicroMessenger/8.0',
        'CF-IPCountry': 'CN',
      },
      body: JSON.stringify({
        event_name: 'tip_open',
        room_slug: 'clean-stage',
        entry_source: 'qr_scan',
        ui_locale: 'zh',
        ga_client_state: 'loaded',
        props: {
          cta_surface: 'post_request_modal',
          email: 'singer@example.com',
          nickname: 'Bob',
          message: 'Happy birthday!',
          note: 'Private note',
          keyword: 'raw search text',
          hostKey: 'super-secret-key',
          clientId: 'raw-client-uuid',
          sneaky_field: 'leak@example.com',
        },
      }),
    });
    assert.equal(rGood.status, 200);
    const out = await rGood.json();
    assert.equal(out.recorded, true);

    const saved = env.db.prepare('SELECT props_json FROM analytics_events WHERE event_id = ?').get(out.eventId);
    const parsedProps = JSON.parse(saved.props_json);
    assert.deepEqual(parsedProps, { cta_surface: 'post_request_modal' });
  } finally {
    await srv.close();
    env.cleanup();
  }
});

test('5. CN blocked-GTM GA4 MP mutual exclusion and server-authoritative purchase forwarding', async () => {
  const env = makeTempEnv();
  const { tenant } = env.repos.tenants.create({ slug: 'cn-stage', displayName: 'CN Stage' });
  try {
    const cnReq = {
      method: 'POST',
      headers: {
        'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) MicroMessenger/8.0',
        'cf-ipcountry': 'CN',
        cookie: 'sr_vid=visitor-cn-12345678',
      },
      socket: { remoteAddress: '10.0.0.1' },
    };

    // 5a. Browser loaded GTM -> 0 MP duplicates
    const rLoaded = env.services.analyticsServer.emitServerEvent({
      tenantId: tenant.id,
      eventName: 'room_view',
      req: cnReq,
      gaClientState: 'loaded',
      consentAnalytics: true,
      entrySource: 'qr_scan',
      uiLocale: 'zh',
    });
    await rLoaded.mpPromise;
    assert.equal(rLoaded.recorded, true);
    assert.equal(env.mpCalls.length, 0, 'Loaded browser GTM must trigger 0 MP duplicates');

    // 5b. Browser pending first, then retries same event_id as blocked -> 1 SQLite row, 1 MP fallback hit
    const sharedEventId = 'evt-cn-retry-001';
    const rPending = env.services.analyticsServer.emitServerEvent({
      tenantId: tenant.id,
      eventId: sharedEventId,
      eventName: 'room_view',
      req: cnReq,
      gaClientState: 'pending',
      consentAnalytics: true,
      entrySource: 'qr_scan',
    });
    await rPending.mpPromise;
    assert.equal(env.mpCalls.length, 0);

    const rBlocked = env.services.analyticsServer.emitServerEvent({
      tenantId: tenant.id,
      eventId: sharedEventId,
      eventName: 'room_view',
      req: cnReq,
      gaClientState: 'blocked',
      consentAnalytics: true,
      entrySource: 'qr_scan',
    });
    await rBlocked.mpPromise;
    assert.equal(rBlocked.duplicate, true, 'SQLite must deduplicate same event_id');
    assert.equal(env.mpCalls.length, 1, 'Blocked CN fallback must send exactly 1 MP hit');
    assert.equal(env.mpCalls[0].body.events[0].name, 'room_view');
    assert.equal(env.mpCalls[0].body.events[0].params.transport_mode, 'server_mp_fallback');

    // Repeating blocked retry must NOT send a 2nd MP hit
    const rBlockedAgain = env.services.analyticsServer.emitServerEvent({
      tenantId: tenant.id,
      eventId: sharedEventId,
      eventName: 'room_view',
      req: cnReq,
      gaClientState: 'blocked',
      consentAnalytics: true,
    });
    await rBlockedAgain.mpPromise;
    assert.equal(env.mpCalls.length, 1, 'Idempotent guard must prevent 2nd MP hit');

    // 5c. Denied consent suppresses MP even when blocked
    const rDenied = env.services.analyticsServer.emitServerEvent({
      tenantId: tenant.id,
      eventName: 'room_view',
      req: { ...cnReq, headers: { ...cnReq.headers, cookie: 'sr_consent=denied' } },
      gaClientState: 'blocked',
      consentAnalytics: false,
    });
    await rDenied.mpPromise;
    assert.equal(env.mpCalls.length, 1, 'Denied consent must never forward to GA4 MP');

    // 5d. Authoritative server purchase -> 1 server_mp_auth hit with transaction_id + opaque user_id
    const rPurchase = env.services.analyticsServer.emitServerEvent({
      tenantId: tenant.id,
      eventName: 'purchase',
      userId: 'user_raw_abc999',
      transactionId: 'pi_test_12345',
      currency: 'USD',
      value: 13,
      items: [{ item_id: 'pass_90d', item_name: '90-Day Season Pass', price: 13, quantity: 1 }],
      props: { payment_channel: 'stripe_alipay', plan_tier: 'pro', email: 'must-strip@example.com' },
    });
    await rPurchase.mpPromise;
    assert.equal(env.mpCalls.length, 2);
    const mpPurchase = env.mpCalls[1].body;
    assert.equal(mpPurchase.user_id, 'usr_opaque_user_raw');
    assert.equal(mpPurchase.events[0].name, 'purchase');
    assert.equal(mpPurchase.events[0].params.transport_mode, 'server_mp_auth');
    assert.equal(mpPurchase.events[0].params.transaction_id, 'pi_test_12345');
    assert.equal(mpPurchase.events[0].params.currency, 'USD');
    assert.equal(mpPurchase.events[0].params.value, 13);
    assert.equal(mpPurchase.events[0].params.email, undefined);
  } finally {
    env.cleanup();
  }
});

test('6. Host insights auth isolation, export quota gating, and CSV formula neutralization + UTF-8 BOM', async () => {
  const env = makeTempEnv();
  const { tenant: trialTenant } = env.repos.tenants.create({
    slug: 'trial-room',
    displayName: 'Trial Room',
    planId: 'trial',
  });
  const { tenant: proTenant } = env.repos.tenants.create({
    slug: 'pro-room',
    displayName: 'Pro Room',
    planId: 'pass_30d',
    rentalStatus: 'active',
    expiresAt: Date.now() + 30 * 86400 * 1000,
  });

  // Seed song + wishlist with spreadsheet formula injection payloads on proTenant
  env.repos.analytics.recordEvent({
    tenantId: proTenant.id,
    eventName: 'room_view',
    visitorHash: 'vh_1',
    entrySource: 'qr_scan',
    deviceClass: 'wechat',
    uiLocale: 'zh',
    countryCode: 'CN',
  });
  env.repos.analytics.recordEvent({
    tenantId: proTenant.id,
    eventName: 'song_request_submit',
    visitorHash: 'vh_1',
    songId: 's_formula_1',
    songTitleSnapshot: '=SUM(A1:A10)',
  });
  env.repos.repertoire.submitWish(proTenant.id, {
    title: '+CMD|calc',
    artist: '@evil',
    voterTag: 'vt_1',
  });
  env.repos.repertoire.submitWish(proTenant.id, {
    title: '-1+1',
    artist: 'Band',
    voterTag: 'vt_2',
  });

  const srv = await startTestServer(env.handleRoutes, env.services.analyticsServer);
  try {
    // 401 unauthenticated
    const r401 = await fetch(`${srv.baseUrl}/api/r/pro-room/host/analytics/summary?range=7d`);
    assert.equal(r401.status, 401);

    // 403 cross-tenant access
    const r403 = await fetch(`${srv.baseUrl}/api/r/pro-room/host/analytics/summary?range=7d`, {
      headers: { 'x-test-host-tenant': 'trial-room' },
    });
    assert.equal(r403.status, 403);

    // 200 owner summary
    const r200 = await fetch(`${srv.baseUrl}/api/r/pro-room/host/analytics/summary?range=7d`, {
      headers: { 'x-test-host-tenant': 'pro-room' },
    });
    assert.equal(r200.status, 200);
    const summary = await r200.json();
    assert.equal(summary.canExport, true);
    assert.equal(summary.kpis.roomViews, 1);
    assert.equal(summary.kpis.qrScans, 1);
    assert.equal(summary.kpis.songsRequested, 1);
    assert.equal(summary.kpis.sampleSufficient, false);
    assert.equal(summary.hourly.length, 24);
    assert.equal(summary.topSongs.length, 1);
    assert.equal(summary.wishlistGaps.length, 2);

    // 402 trial tenant export blocked
    const rTrialExp = await fetch(`${srv.baseUrl}/api/r/trial-room/host/analytics/export?range=7d&format=csv`, {
      headers: { 'x-test-host-tenant': 'trial-room' },
    });
    assert.equal(rTrialExp.status, 402);

    // 200 pro tenant CSV export with UTF-8 BOM and formula neutralization
    const rCsv = await fetch(`${srv.baseUrl}/api/r/pro-room/host/analytics/export?range=7d&format=csv`, {
      headers: { 'x-test-host-tenant': 'pro-room' },
    });
    assert.equal(rCsv.status, 200);
    assert(rCsv.headers.get('content-type').includes('text/csv'));
    assert(rCsv.headers.get('content-disposition').includes('insights-pro-room-7d.csv'));
    const csvBuf = Buffer.from(await rCsv.arrayBuffer());
    assert.deepEqual([...csvBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'CSV wire bytes must begin with UTF-8 BOM (EF BB BF)');
    const csvText = csvBuf.subarray(3).toString('utf8');
    assert(csvText.includes("'=SUM(A1:A10)"), 'Expected = formula neutralized');
    assert(csvText.includes("'+CMD|calc"), 'Expected + formula neutralized');
    assert(csvText.includes("'-1+1"), 'Expected - formula neutralized');
    assert(csvText.includes("'@evil"), 'Expected @ formula neutralized');
  } finally {
    await srv.close();
    env.cleanup();
  }
});

test('7. Static hygiene gate: zero 3P analytics on private pages & buildAnalyticsMeta returns null on private surfaces', () => {
  const env = makeTempEnv();
  try {
    const { tenant } = env.repos.tenants.create({ slug: 'meta-room', displayName: 'Meta Room' });
    // Private surfaces return null
    for (const priv of ['host', 'admin', 'platform', 'auth', 'portal', '', null]) {
      assert.equal(env.services.analyticsServer.buildAnalyticsMeta({ surface: priv, tenant }), null);
    }
    // Public room meta has tenantBucket & clarityFallback=false
    const roomMeta = env.services.analyticsServer.buildAnalyticsMeta({ surface: 'room', tenant });
    assert.equal(roomMeta.enabled, true);
    assert.equal(roomMeta.surface, 'room');
    assert.equal(roomMeta.gtmId, 'GTM-TEST0001');
    assert.equal(roomMeta.clarityFallback, false);
    assert.equal(roomMeta.clarityId, '');
    assert.equal(roomMeta.roomSlug, 'meta-room');
    assert.match(roomMeta.tenantBucket, /^[a-f0-9]{10}$/);

    // Marketing surface enables clarityFallback when configured
    const mktMeta = env.services.analyticsServer.buildAnalyticsMeta({ surface: 'marketing' });
    assert.equal(mktMeta.clarityFallback, true);
    assert.equal(mktMeta.clarityId, 'cltest0001');

    // Static scan of private HTML/JS files for forbidden 3P analytics signatures
    const privateFiles = [
      'host.html',
      'host.js',
      'auth.html',
      'portal.html',
      'platform.html',
    ];
    const forbiddenRe = /(googletagmanager\.com|google-analytics\.com|clarity\.ms|\bgtag\s*\(|analytics-client\.js)/i;
    for (const fname of privateFiles) {
      const fullPath = path.join(PUBLIC_DIR, fname);
      if (!fs.existsSync(fullPath)) continue;
      const content = fs.readFileSync(fullPath, 'utf8');
      assert.equal(forbiddenRe.test(content), false, `Forbidden 3P analytics signature found in public/${fname}`);
    }
  } finally {
    env.cleanup();
  }
});
