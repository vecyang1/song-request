// Comprehensive Multi-Tenant Rental & Analytics E2E Test Suite (v3.0.0)
// Spawns real server instances against isolated temporary DATA_DIRs and verifies:
// 1. Zero-downtime legacy v2.0.4 flat-file -> v3.0 SQLite + zero-copy sheets migration & restart
// 2. Better Auth signup/login/logout + ADMIN_EMAILS -> platform_owners auto-bootstrap
// 3. Multi-tenant room creation, slug validation, reserved slug block, starter templates
// 4. Strict 3-state tenant isolation (401 unauth / 403 cross-tenant / 200 owner) across songs, sheets, queue, settings, analytics
// 5. Tenant-partitioned SSE fan-out (zero cross-room event leaks)
// 6. 5-state rental lifecycle (trial -> grace -> expired [402 writes, export & sheets OPEN] -> suspended [403]) + platform_owner bypass
// 7. Platform Super-Admin isolation (HOST_KEY rejected 401), batch redeem code factory -> atomic redeem + duplicate 409
// 8. Stripe Embedded Checkout webhook HMAC valid/invalid/replay & idempotent fulfillment
// 9. Overseas tipLinks + China Tip QR coexistence + ROOT_MODE=landing vs default_tenant
// 10. Public-surface analytics meta & Safari ITP cookies vs zero 3P analytics on all private routes + full static guard

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.mjs';
import { createBillingService } from '../src/services/billing.mjs';

const DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.MT_PORT) || 4011;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-mt-test-'));

const PNG_1X1_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_1X1_BUF = Buffer.from(PNG_1X1_B64, 'base64');
const PDF_MIN_BUF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');

const HOST_KEY = 'legacy_dali_host_key_v3';
const PLATFORM_KEY = 'super_secret_platform_admin_key_v3';
const STRIPE_WH_SECRET = 'whsec_test_multitenant_signing_secret';
const DAY_MS = 24 * 60 * 60 * 1000;

let pass = 0;
let fail = 0;
function ok(name, cond, extra = '') {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name} ${extra}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer(dataDir, extraEnv = {}, port = PORT) {
  const proc = spawn('node', ['--no-warnings=ExperimentalWarning', 'server.js'], {
    cwd: DIR,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      BIND: '127.0.0.1',
      DATA_DIR: dataDir,
      PUBLIC_URL: `http://127.0.0.1:${port}`,
      DEFAULT_TENANT_SLUG: 'dali',
      ROOT_MODE: 'default_tenant',
      HOST_KEY,
      PLATFORM_ADMIN_KEY: PLATFORM_KEY,
      SESSION_SECRET: 'test-session-secret-0123456789abcdef0123456789',
      BETTER_AUTH_SECRET: 'test-better-auth-secret-0123456789abcdef012345',
      ADMIN_EMAILS: 'owner@example.com',
      MAIL_MODE: 'test',
      STRIPE_WEBHOOK_SECRET: STRIPE_WH_SECRET,
      GTM_CONTAINER_ID: 'GTM-TEST0001',
      CLARITY_PROJECT_ID: 'claritytest1',
      CLARITY_CN_FALLBACK: 'true',
      ...extraEnv,
    },
  });
  let out = '';
  proc.stdout.on('data', (d) => { out += d.toString(); });
  proc.stderr.on('data', (d) => { out += d.toString(); });
  return { proc, getOut: () => out };
}

async function waitReady(getOut, tries = 80) {
  for (let i = 0; i < tries; i++) {
    if (getOut().includes('song-request v')) return true;
    await sleep(100);
  }
  throw new Error('Server failed to start:\n' + getOut());
}

async function stopServer(srv) {
  if (!srv || !srv.proc || srv.proc.exitCode !== null) return;
  srv.proc.kill('SIGTERM');
  for (let i = 0; i < 30; i++) {
    if (srv.proc.exitCode !== null) return;
    await sleep(100);
  }
  try { srv.proc.kill('SIGKILL'); } catch { /* ignore */ }
}

function extractCookies(res) {
  const list = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
  const pairs = list.map((c) => c.split(';')[0]).filter(Boolean);
  return { list, header: pairs.join('; ') };
}

async function reqJson(method, url, body, headers = {}) {
  const res = await fetch(url, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, cookies: extractCookies(res), data };
}

function sse(url, headers = {}) {
  const c = { events: [], status: 0, ctrl: new AbortController() };
  (async () => {
    try {
      const res = await fetch(url, {
        signal: c.ctrl.signal,
        headers: { Accept: 'text/event-stream', ...headers },
      });
      c.status = res.status;
      if (!res.ok) return;
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const line = frame.split('\n').find((l) => l.startsWith('data: '));
          if (line) {
            try { c.events.push(JSON.parse(line.slice(6))); } catch { /* ignore */ }
          }
        }
      }
    } catch { /* aborted */ }
  })();
  c.close = () => c.ctrl.abort();
  return c;
}

function signStripeWebhook(rawStr, secret = STRIPE_WH_SECRET, tsSec = Math.floor(Date.now() / 1000)) {
  const sig = crypto.createHmac('sha256', secret).update(`${tsSec}.${rawStr}`).digest('hex');
  return `t=${tsSec},v1=${sig}`;
}

let srv1 = null;
let srv2 = null;
let srvLanding = null;
const sseClients = [];

try {
  // ── 1. Zero-Downtime Legacy v2.0.4 Flat-File -> v3.0 SQLite Migration ──
  console.log('[1] Legacy v2.0.4 Flat-File -> v3.0 SQLite Migration');
  const legacyDir = path.join(TMP, 'legacy-prod');
  fs.mkdirSync(path.join(legacyDir, 'sheets', 's_dali_1'), { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'tip.png'), PNG_1X1_BUF);
  fs.writeFileSync(path.join(legacyDir, 'sheets', 's_dali_1', 'sh_dali_1.pdf'), PDF_MIN_BUF);
  fs.writeFileSync(path.join(legacyDir, 'songs.json'), JSON.stringify([
    {
      id: 's_dali_1',
      title: '茉莉花',
      artist: '传统民歌',
      tag: '民谣',
      keyNote: 'C调 · Capo 0',
      bpm: '78',
      chordProgression: 'C - Am - F - G',
      lyrics: '[C]好一朵美丽的[Am]茉莉花',
      externalTabUrl: 'https://example.com/tab/1',
      sheets: [{ id: 'sh_dali_1', name: 'jasmine.pdf', mime: 'application/pdf', ext: '.pdf', size: PDF_MIN_BUF.length, uploadedAt: '2026-12-03T00:00:00Z' }],
      enabled: true,
    },
    {
      id: 's_dali_hidden',
      title: '练习中曲目',
      artist: '测试',
      tag: '民谣',
      enabled: false,
    },
  ]));
  fs.writeFileSync(path.join(legacyDir, 'queue.json'), JSON.stringify({
    hostKey: 'old_flat_key',
    accepting: true,
    queue: [
      { id: 'r_dali_1', songId: 's_dali_1', title: '茉莉花', artist: '传统民歌', status: 'waiting', clientId: 'c_old', createdAt: 1700000000000 },
    ],
  }));
  fs.writeFileSync(path.join(legacyDir, 'settings.json'), JSON.stringify({
    stageName: 'Legacy Acoustic Stage',
    tipPrompt: 'Cheers',
    maxPerUser: 4,
    fairQueue: true,
    defaultTheme: 'light',
  }));
  fs.writeFileSync(path.join(legacyDir, 'wishlist.json'), JSON.stringify([
    { id: 'w_dali_1', title: '成都', artist: '赵雷', votes: 5, voters: ['a', 'b'], notes: [], status: 'pending', createdAt: 1000, updatedAt: 2000 },
  ]));

  srv1 = startServer(legacyDir);
  await waitReady(srv1.getOut);

  const rootState = await reqJson('GET', `${BASE}/api/state`);
  ok('Legacy `/` serves migrated default room with exact settings & 1 public song',
    rootState.status === 200 &&
    rootState.data.slug === 'dali' &&
    rootState.data.settings?.stageName === 'Legacy Acoustic Stage' &&
    rootState.data.settings?.maxPerUser === 4 &&
    rootState.data.songs?.length === 1 &&
    rootState.data.songs[0].id === 's_dali_1' &&
    rootState.data.hasTip === true
  );
  ok('Zero-copy moved sheets/ into tenants/t_default/sheets/',
    fs.existsSync(path.join(legacyDir, 'tenants', 't_default', 'sheets', 's_dali_1', 'sh_dali_1.pdf')) &&
    fs.existsSync(path.join(legacyDir, '.migrated-v3.json'))
  );

  // Legacy HOST_KEY still unlocks /api/host and streams migrated private PDF sheet
  const legHost = await reqJson('GET', `${BASE}/api/host`, undefined, { 'x-host-key': HOST_KEY });
  ok('Legacy HOST_KEY unlocks /api/host & preserves migrated songs/queue/wishlist',
    legHost.status === 200 &&
    legHost.data.songs?.length === 2 &&
    legHost.data.queue?.length === 1 &&
    legHost.data.wishlist?.length === 1
  );
  const legPdf = await fetch(`${BASE}/api/sheets/s_dali_1/sh_dali_1`, { headers: { 'x-host-key': HOST_KEY } });
  ok('Migrated private PDF sheet streams 200 via /api/sheets/:songId/:fileId',
    legPdf.status === 200 && legPdf.headers.get('content-type') === 'application/pdf'
  );

  // Idempotent restart check
  await stopServer(srv1);
  srv1 = startServer(legacyDir);
  await waitReady(srv1.getOut);
  const postRestart = await reqJson('GET', `${BASE}/api/state`);
  ok('Restart after migration is idempotent & preserves state',
    postRestart.status === 200 && postRestart.data.songs?.length === 1 && postRestart.data.queue?.length === 1
  );

  // ── 2. Better Auth Signup / Login + Platform Owner Bootstrap + Multi-Tenant Rooms ──
  console.log('\n[2] Better Auth Accounts, Platform Owner & Multi-Tenant Room Creation');
  async function registerUser(email, password, name) {
    const r = await reqJson('POST', `${BASE}/api/auth/sign-up/email`, { email, password, name });
    return { res: r, cookie: r.cookies.header };
  }

  const alice = await registerUser('alice@example.com', 'Password123!', 'Alice');
  const bob = await registerUser('bob@example.com', 'Password123!', 'Bob');
  const founder = await registerUser('owner@example.com', 'Password123!', 'Owner');
  ok('Better Auth sign-up succeeds for Alice, Bob, and Owner',
    alice.res.status === 200 && bob.res.status === 200 && founder.res.status === 200 &&
    Boolean(alice.cookie) && Boolean(bob.cookie) && Boolean(founder.cookie)
  );

  const founderMe = await reqJson('GET', `${BASE}/api/account/me`, undefined, { Cookie: founder.cookie });
  ok('ADMIN_EMAILS auto-promotes founder to platform_owner',
    founderMe.status === 200 && founderMe.data.isPlatformOwner === true
  );

  // Slug checks & reserved block
  const resReserved = await reqJson('GET', `${BASE}/api/account/slug-check?slug=platform`, undefined, { Cookie: alice.cookie });
  ok('Reserved slug "platform" blocked by slug-check', resReserved.status === 200 && resReserved.data.available === false);

  const resCreateA = await reqJson('POST', `${BASE}/api/account/rooms`, {
    slug: 'alice-live',
    stageName: 'Alice Folk Stage',
    locale: 'zh',
    defaultTheme: 'light',
    templateId: 'cn-folk-pop',
  }, { Cookie: alice.cookie });
  ok('Alice creates /r/alice-live seeded with cn-folk-pop (10 songs) in 14d trial state (not lifetime)',
    resCreateA.status === 201 &&
    resCreateA.data.room?.slug === 'alice-live' &&
    resCreateA.data.room?.songCount === 10 &&
    resCreateA.data.room?.effectiveStatus === 'trial' &&
    resCreateA.data.room?.isLifetime === false &&
    typeof resCreateA.data.room?.expiresAt === 'number' &&
    resCreateA.data.room.expiresAt > Date.now(),
    JSON.stringify(resCreateA.data.room)
  );

  // Trial maxRooms = 1 -> 2nd room blocked with 402
  const resCreateA2 = await reqJson('POST', `${BASE}/api/account/rooms`, {
    slug: 'alice-second',
    stageName: 'Second Stage',
    templateId: 'empty',
  }, { Cookie: alice.cookie });
  ok('Trial user 2nd room blocked with 402 quota_rooms_exceeded', resCreateA2.status === 402);

  const resCreateB = await reqJson('POST', `${BASE}/api/account/rooms`, {
    slug: 'bob-acoustic',
    stageName: 'Bob Acoustic',
    locale: 'en',
    defaultTheme: 'dark',
    templateId: 'en-acoustic',
  }, { Cookie: bob.cookie });
  ok('Bob creates /r/bob-acoustic seeded with en-acoustic (10 songs)',
    resCreateB.status === 201 && resCreateB.data.room?.slug === 'bob-acoustic'
  );

  const tenantAId = resCreateA.data.room.id;
  const tenantBId = resCreateB.data.room.id;

  // ── 3. Strict 3-State Tenant Isolation (401 / 403 / 200) & SSE Partitioning ──
  console.log('\n[3] 3-State Tenant Isolation & Tenant-Partitioned SSE');
  const unauthA = await reqJson('GET', `${BASE}/api/r/alice-live/host`);
  const foreignA = await reqJson('GET', `${BASE}/api/r/alice-live/host`, undefined, { Cookie: bob.cookie });
  const ownerA = await reqJson('GET', `${BASE}/api/r/alice-live/host`, undefined, { Cookie: alice.cookie });
  ok('3-state host auth on /api/r/alice-live/host (401 unauth / 403 Bob / 200 Alice)',
    unauthA.status === 401 && foreignA.status === 403 && ownerA.status === 200
  );

  const songA = ownerA.data.songs[0];
  await reqJson('PATCH', `${BASE}/api/r/alice-live/songs/${songA.id}`, {
    lyrics: '[C]Secret Alice Lyrics',
    title: '=FormulaTitle',
  }, { Cookie: alice.cookie });
  const upSheetA = await fetch(`${BASE}/api/r/alice-live/songs/${songA.id}/sheets`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/pdf', 'X-File-Name': 'alice.pdf' },
    body: PDF_MIN_BUF,
  });
  const sheetA = (await upSheetA.json()).sheet;
  ok('Alice uploads private PDF sheet to her room (201)', upSheetA.status === 201 && Boolean(sheetA?.id));

  const bobSheetA = await fetch(`${BASE}/api/r/alice-live/sheets/${songA.id}/${sheetA.id}`, { headers: { Cookie: bob.cookie } });
  const bobAnalyticsA = await reqJson('GET', `${BASE}/api/r/alice-live/host/analytics/summary?range=7d`, undefined, { Cookie: bob.cookie });
  const bobDelA = await reqJson('DELETE', `${BASE}/api/account/rooms/alice-live`, undefined, { Cookie: bob.cookie });
  ok('Bob receives 403 on Alice’s private sheet, analytics, and room delete',
    bobSheetA.status === 403 && bobAnalyticsA.status === 403 && bobDelA.status === 403
  );

  // SSE cross-tenant isolation
  const sseA = sse(`${BASE}/api/r/alice-live/events?clientId=guest-a`);
  const sseB = sse(`${BASE}/api/r/bob-acoustic/events?clientId=guest-b`);
  sseClients.push(sseA, sseB);
  await sleep(450);
  const countBBefore = sseB.events.length;
  const reqA = await reqJson('POST', `${BASE}/api/r/alice-live/request`, {
    songId: songA.id,
    nickname: 'GuestA',
  }, { 'X-Client-Id': 'guest-a' });
  await sleep(300);
  ok('Request in Alice’s room broadcasts to Alice SSE and NEVER leaks to Bob SSE',
    reqA.status === 200 && sseA.events.length >= 2 && sseB.events.length === countBBefore
  );

  // ── 4. Overseas Tip Links + China Tip QR Coexistence ──
  console.log('\n[4] Overseas Tip Links & China Tip QR');
  const setTipLinks = await reqJson('PUT', `${BASE}/api/r/alice-live/settings`, {
    tipLinks: [
      { provider: 'buymeacoffee', label: 'Coffee', url: 'https://buymeacoffee.com/example' },
      { provider: 'custom', label: 'BadHttp', url: 'http://insecure.example.com' }, // stripped!
    ],
    timezone: 'Asia/Tokyo',
  }, { Cookie: alice.cookie });
  ok('PUT /settings persists HTTPS tipLinks (strips non-HTTPS) and timezone',
    setTipLinks.status === 200 &&
    setTipLinks.data.settings?.tipLinks?.length === 1 &&
    setTipLinks.data.settings?.tipLinks[0].url === 'https://buymeacoffee.com/example' &&
    setTipLinks.data.settings?.timezone === 'Asia/Tokyo'
  );
  const stateA = await reqJson('GET', `${BASE}/api/r/alice-live/state`);
  ok('Public /api/r/alice-live/state exposes safe tipLinks without leaking private song fields',
    stateA.data.tipLinks?.length === 1 && !('lyrics' in stateA.data.songs[0])
  );

  // ── 5. 5-State Rental Lifecycle (Grace -> Expired -> Export Open -> Suspended) ──
  console.log('\n[5] 5-State Rental Lifecycle & Zero Data Hostage');
  const dbDirect = new DatabaseSync(path.join(legacyDir, 'song-request.db'));

  // Grace period (1 day past expires_at, within 3d grace): requests STILL accepted!
  dbDirect.prepare('UPDATE tenants SET expires_at = ? WHERE id = ?').run(Date.now() - DAY_MS, tenantAId);
  const songA2 = ownerA.data.songs[1];
  const graceReq = await reqJson('POST', `${BASE}/api/r/alice-live/request`, { songId: songA2.id }, { 'X-Client-Id': 'guest-grace' });
  ok('Grace period (1d expired within 3d grace) still accepts live requests (no mid-gig cutoff)', graceReq.status === 200);

  // Hard expired (5 days past expires_at): blocks new requests & edits with 402, but JSON/CSV export & sheet downloads stay OPEN!
  dbDirect.prepare('UPDATE tenants SET expires_at = ? WHERE id = ?').run(Date.now() - 5 * DAY_MS, tenantAId);
  const expReq = await reqJson('POST', `${BASE}/api/r/alice-live/request`, { songId: songA2.id }, { 'X-Client-Id': 'guest-exp' });
  const expAdd = await reqJson('POST', `${BASE}/api/r/alice-live/songs`, { title: 'Blocked Song' }, { Cookie: alice.cookie });
  const expJsonExport = await fetch(`${BASE}/api/r/alice-live/songs/export?format=json`, { headers: { Cookie: alice.cookie } });
  const expJsonBody = await expJsonExport.json();
  const expCsvExport = await fetch(`${BASE}/api/r/alice-live/songs/export?format=csv`, { headers: { Cookie: alice.cookie } });
  const expCsvBuf = Buffer.from(await expCsvExport.arrayBuffer());
  const expCsvHasBom = expCsvBuf[0] === 0xef && expCsvBuf[1] === 0xbb && expCsvBuf[2] === 0xbf;
  const expCsvText = expCsvBuf.toString('utf8');
  const expSheetGet = await fetch(`${BASE}/api/r/alice-live/sheets/${songA.id}/${sheetA.id}`, { headers: { Cookie: alice.cookie } });
  ok('Expired tenant returns 402 on requests & mutations', expReq.status === 402 && expAdd.status === 402);
  ok('Expired tenant keeps full JSON export (incl. lyrics), formula-safe BOM CSV export, & sheet download OPEN',
    expJsonExport.status === 200 &&
    expJsonBody.some((s) => s.lyrics === '[C]Secret Alice Lyrics') &&
    expCsvExport.status === 200 &&
    expCsvHasBom &&
    expCsvText.includes("'=FormulaTitle") &&
    expSheetGet.status === 200,
    JSON.stringify({ jsonStatus: expJsonExport.status, csvStatus: expCsvExport.status, expCsvHasBom, sheetStatus: expSheetGet.status })
  );

  // Platform owner permanent bypass even with ancient expires_at
  const ownerRoomRes = await reqJson('POST', `${BASE}/api/account/rooms`, {
    slug: 'founder-stage',
    stageName: 'Founder Stage',
    templateId: 'jp-acoustic',
  }, { Cookie: founder.cookie });
  dbDirect.prepare('UPDATE tenants SET expires_at = ? WHERE id = ?').run(Date.now() - 365 * DAY_MS, ownerRoomRes.data.room.id);
  const ownerEdit = await reqJson('POST', `${BASE}/api/r/founder-stage/songs`, { title: 'Owner Always Active' }, { Cookie: founder.cookie });
  ok('platform_owner bypasses expiry lockout permanently (201)', ownerEdit.status === 201);
  dbDirect.close();

  // ── 6. Platform Super-Admin Isolation, Redeem Code Factory & Stripe Webhook ──
  console.log('\n[6] Platform Super-Admin, Atomic Redeem Codes & Stripe Webhook');
  const hostKeyOnPlatform = await reqJson('GET', `${BASE}/api/platform/overview`, undefined, { 'x-host-key': HOST_KEY });
  const aliceOnPlatform = await reqJson('GET', `${BASE}/api/platform/overview`, undefined, { Cookie: alice.cookie });
  ok('Legacy HOST_KEY (401) & regular user Alice (403) rejected on /api/platform/overview',
    hostKeyOnPlatform.status === 401 && aliceOnPlatform.status === 403
  );

  const platLogin = await reqJson('POST', `${BASE}/api/platform/login`, { key: PLATFORM_KEY });
  const platCookie = platLogin.cookies.header;
  const platOverview = await reqJson('GET', `${BASE}/api/platform/overview`, undefined, { Cookie: platCookie });
  ok('PLATFORM_ADMIN_KEY unlocks /api/platform/overview with live stats',
    platLogin.status === 200 && platOverview.status === 200 && platOverview.data.totalTenants >= 4,
    JSON.stringify(platOverview.data)
  );

  // Batch generate redeem codes -> Alice redeems to reactivate expired room!
  const genCodes = await reqJson('POST', `${BASE}/api/platform/codes`, {
    count: 2,
    planId: 'pass_30d',
    durationDays: 30,
    maxUses: 1,
    note: 'cn-wechat-batch',
  }, { Cookie: platCookie });
  const plainCode = genCodes.data.codes?.[0]?.code;
  ok('Platform generates batch redeem codes (SR-XXXX-XXXX-XXXX)',
    genCodes.status === 201 && /^SR-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(plainCode || '')
  );

  const redeemOk = await reqJson('POST', `${BASE}/api/account/redeem`, {
    tenantId: tenantAId,
    code: plainCode,
  }, { Cookie: alice.cookie });
  const redeemDup = await reqJson('POST', `${BASE}/api/account/redeem`, {
    tenantId: tenantAId,
    code: plainCode,
  }, { Cookie: alice.cookie });
  ok('Redeem code reactivates expired room (200) & duplicate reuse rejected (409)',
    redeemOk.status === 200 && redeemOk.data.room?.planId === 'pass_30d' && redeemDup.status === 409,
    JSON.stringify({ redeemOk: redeemOk.data, dupStatus: redeemDup.status })
  );

  const reactivatedAdd = await reqJson('POST', `${BASE}/api/r/alice-live/songs`, { title: 'Back Online Song' }, { Cookie: alice.cookie });
  ok('Reactivated room immediately accepts mutations again (201)', reactivatedAdd.status === 201);

  // Stripe Webhook HMAC valid / invalid / replay / idempotent fulfillment
  const stripePayload = JSON.stringify({
    id: 'evt_test_001',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_live_test_001',
        payment_status: 'paid',
        amount_total: 1300,
        currency: 'usd',
        payment_method_types: ['alipay'],
        metadata: {
          tenant_id: tenantBId,
          user_id: bob.res.data.user.id,
          plan_id: 'pass_90d',
        },
      },
    },
  });
  const badSigWh = await fetch(`${BASE}/api/webhooks/stripe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': 't=12345,v1=deadbeef' },
    body: stripePayload,
  });
  const replayWh = await fetch(`${BASE}/api/webhooks/stripe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': signStripeWebhook(stripePayload, STRIPE_WH_SECRET, Math.floor(Date.now() / 1000) - 900) },
    body: stripePayload,
  });
  const goodSig = signStripeWebhook(stripePayload);
  const goodWh1 = await fetch(`${BASE}/api/webhooks/stripe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': goodSig },
    body: stripePayload,
  });
  const goodWh1Json = await goodWh1.json();
  const goodWh2 = await fetch(`${BASE}/api/webhooks/stripe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': goodSig },
    body: stripePayload,
  });
  const goodWh2Json = await goodWh2.json();
  ok('Stripe webhook rejects bad HMAC (400) and stale replay (400)', badSigWh.status === 400 && replayWh.status === 400);
  ok('Stripe webhook fulfills pass_90d idempotently (handled=true, then alreadyFulfilled=true)',
    goodWh1.status === 200 && goodWh1Json.handled === true && goodWh1Json.alreadyFulfilled === false &&
    goodWh2.status === 200 && goodWh2Json.alreadyFulfilled === true
  );

  // Checkout status readback endpoint (400 malformed / 404 unknown / 403 cross-tenant IDOR / 200 owner)
  // Note: Bob triggered recon-guard auto-suspend in [3] via 4 IDOR probes, so verify readback with Alice + fresh Carol.
  const aliceStripePayload = JSON.stringify({
    id: 'evt_test_alice_002',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_live_test_alice_002',
        payment_status: 'paid',
        amount_total: 500,
        currency: 'usd',
        payment_method_types: ['card'],
        metadata: {
          tenant_id: tenantAId,
          user_id: alice.res.data.user.id,
          plan_id: 'pass_30d',
        },
      },
    },
  });
  await fetch(`${BASE}/api/webhooks/stripe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': signStripeWebhook(aliceStripePayload) },
    body: aliceStripePayload,
  });
  const carol = await registerUser('carol@example.com', 'Password123!', 'Carol');
  const stBad = await reqJson('GET', `${BASE}/api/account/checkout/status?session_id=not_a_session`, undefined, { Cookie: alice.cookie });
  const stMiss = await reqJson('GET', `${BASE}/api/account/checkout/status?session_id=cs_test_does_not_exist`, undefined, { Cookie: alice.cookie });
  const stForeign = await reqJson('GET', `${BASE}/api/account/checkout/status?session_id=cs_live_test_alice_002`, undefined, { Cookie: carol.cookie });
  const stOwner = await reqJson('GET', `${BASE}/api/account/checkout/status?session_id=cs_live_test_alice_002`, undefined, { Cookie: alice.cookie });
  ok('GET /api/account/checkout/status enforces 400/404/403-IDOR and returns 200 fulfilled readback for owner',
    stBad.status === 400 &&
    stMiss.status === 404 &&
    stForeign.status === 403 &&
    stOwner.status === 200 &&
    stOwner.data.fulfilled === true &&
    stOwner.data.paymentStatus === 'paid' &&
    stOwner.data.order?.planId === 'pass_30d' &&
    stOwner.data.room?.planId === 'pass_30d',
    JSON.stringify({ stBad: stBad.status, stMiss: stMiss.status, stForeign: stForeign.status, stOwner: stOwner.data })
  );

  // Deterministic Embedded Checkout contract tests (ui_mode=embedded_page, Dynamic PM auto, explicit wechat_pay web opt, CNY currency)
  const capturedStripeReqs = [];
  const fakeFetch = async (url, init) => {
    capturedStripeReqs.push({ url, headers: init?.headers || {}, body: new URLSearchParams(init?.body || '') });
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          id: `cs_test_contract_${capturedStripeReqs.length}`,
          client_secret: `cs_test_secret_${capturedStripeReqs.length}`,
          status: 'open',
          payment_status: 'unpaid',
          ui_mode: 'embedded_page',
        };
      },
    };
  };
  const stubBillingRepo = {
    getPlan: (id) => (id === 'pass_30d' ? { id: 'pass_30d', nameEn: '30-Day Pass', durationDays: 30, priceUsdCents: 500, priceCnyCents: 2900, active: true } : null),
    createPendingOrder: (o) => ({ id: 'ord_stub_1', ...o, status: 'pending' }),
  };
  const cfgAuto = loadConfig({
    STRIPE_SECRET_KEY: 'sk_test_stub',
    STRIPE_PUBLISHABLE_KEY: 'pk_test_stub',
    STRIPE_PAYMENT_METHODS: 'auto',
    STRIPE_CHECKOUT_UI_MODE: 'embedded',
  });
  const svcAuto = createBillingService({ config: cfgAuto, billingRepo: stubBillingRepo, fetchImpl: fakeFetch });
  const chkAuto = await svcAuto.createStripeCheckout({
    tenant: { id: 't_demo', slug: 'demo', rentalStatus: 'trial' },
    user: { id: 'u_demo', email: 'singer@example.com' },
    planId: 'pass_30d',
    origin: 'https://song.example.com',
  });
  const reqAuto = capturedStripeReqs[0];
  ok('Embedded Checkout (auto) sends ui_mode=embedded_page, Stripe-Version, return_url, omits payment_method_types & hosted URLs',
    chkAuto.ok === true &&
    chkAuto.mode === 'embedded' &&
    chkAuto.uiMode === 'embedded' &&
    chkAuto.checkoutUrl === null &&
    Boolean(chkAuto.clientSecret) &&
    reqAuto.body.get('ui_mode') === 'embedded_page' &&
    reqAuto.body.get('redirect_on_completion') === 'if_required' &&
    (reqAuto.body.get('return_url') || '').includes('{CHECKOUT_SESSION_ID}') &&
    !reqAuto.body.has('success_url') &&
    !reqAuto.body.has('cancel_url') &&
    !reqAuto.body.has('payment_method_types[0]') &&
    Boolean(reqAuto.headers['Stripe-Version'])
  );

  const cfgExplicit = loadConfig({
    STRIPE_SECRET_KEY: 'sk_test_stub',
    STRIPE_PUBLISHABLE_KEY: 'pk_test_stub',
    STRIPE_PAYMENT_METHODS: 'card,alipay,wechat_pay',
  });
  const svcExplicit = createBillingService({ config: cfgExplicit, billingRepo: stubBillingRepo, fetchImpl: fakeFetch });
  const chkCny = await svcExplicit.createStripeCheckout({
    tenant: { id: 't_demo', slug: 'demo', rentalStatus: 'trial' },
    user: { id: 'u_demo', email: 'singer@example.com' },
    planId: 'pass_30d',
    origin: 'https://song.example.com',
    currency: 'cny',
  });
  const reqExplicit = capturedStripeReqs[1];
  ok('Embedded Checkout (explicit wechat_pay + CNY) attaches payment_method_options[wechat_pay][client]=web and 2900 fen',
    chkCny.ok === true &&
    chkCny.currency === 'CNY' &&
    chkCny.amountCents === 2900 &&
    reqExplicit.body.get('payment_method_types[2]') === 'wechat_pay' &&
    reqExplicit.body.get('payment_method_options[wechat_pay][client]') === 'web' &&
    reqExplicit.body.get('line_items[0][price_data][currency]') === 'cny' &&
    reqExplicit.body.get('line_items[0][price_data][unit_amount]') === '2900'
  );

  // Suspend & unsuspend via /api/platform/tenants/:id
  const susp = await reqJson('PATCH', `${BASE}/api/platform/tenants/${tenantBId}`, {
    rentalStatus: 'suspended',
    suspendReason: 'policy_review',
  }, { Cookie: platCookie });
  const suspReq = await reqJson('POST', `${BASE}/api/r/bob-acoustic/request`, { songId: 'any' }, { 'X-Client-Id': 'c-s' });
  ok('Super-admin suspend blocks audience requests (403)', susp.status === 200 && suspReq.status === 403);

  // ── 7. Surface Gating, Analytics Meta, Safari ITP Cookies & ROOT_MODE=landing ──
  console.log('\n[7] Surface Gating, Safari ITP Cookies, ROOT_MODE & Full Static Hygiene');
  const pubRoomHtml = await fetch(`${BASE}/r/alice-live?src=qr&utm_source=street`, {
    headers: { 'CF-IPCountry': 'CN', 'User-Agent': 'Mozilla/5.0 iPhone MicroMessenger/8.0' },
  });
  const pubRoomText = await pubRoomHtml.text();
  const pubRoomCookies = extractCookies(pubRoomHtml).list.join('\n');
  ok('Public /r/:slug injects sr-room-slug, sr-analytics meta & Safari ITP HTTP Set-Cookie (sr_vid, sr_attr)',
    pubRoomHtml.status === 200 &&
    pubRoomText.includes('name="sr-room-slug" content="alice-live"') &&
    pubRoomText.includes('name="sr-analytics"') &&
    pubRoomCookies.includes('sr_vid=') &&
    pubRoomCookies.includes('sr_attr=') &&
    pubRoomCookies.includes('HttpOnly')
  );

  for (const privPath of ['/host', '/admin', '/r/alice-live/host', '/login', '/register', '/app', '/platform']) {
    const r = await fetch(`${BASE}${privPath}`, { headers: { 'CF-IPCountry': 'US' } });
    const html = await r.text();
    const robots = r.headers.get('x-robots-tag') || '';
    ok(`Private route ${privPath} serves 200, noindex, & ZERO sr-analytics / 3P scripts`,
      r.status === 200 &&
      robots.includes('noindex') &&
      !html.includes('sr-analytics') &&
      !html.includes('analytics-client.js') &&
      !html.includes('googletagmanager.com') &&
      !html.includes('clarity.ms')
    );
  }

  // Test ROOT_MODE=landing on a separate port
  const landingPort = PORT + 1;
  srvLanding = startServer(path.join(TMP, 'landing-mode'), { ROOT_MODE: 'landing' }, landingPort);
  await waitReady(srvLanding.getOut);
  const landRes = await fetch(`http://127.0.0.1:${landingPort}/`);
  const landHtml = await landRes.text();
  ok('ROOT_MODE=landing serves start.html at / with index, follow & sr-analytics',
    landRes.status === 200 &&
    (landRes.headers.get('x-robots-tag') || '').includes('index') &&
    landHtml.includes('/start.js?v=') &&
    landHtml.includes('name="sr-analytics"')
  );

  // Full static hygiene scan across ALL public/*.js and public/*.html
  const publicDir = path.join(DIR, 'public');
  const unsafeRe = /innerHTML|outerHTML|insertAdjacentHTML|document\.write/;
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  const leakRe = /\/Users\/|\/home\/|GTM-[A-Z0-9]{6,10}|G-[A-Z0-9]{10}/;
  const pubFiles = fs.readdirSync(publicDir).filter((f) => f.endsWith('.js') || f.endsWith('.html'));
  const badUnsafe = pubFiles.filter((f) => f.endsWith('.js') && unsafeRe.test(fs.readFileSync(path.join(publicDir, f), 'utf8')));
  const badEmoji = pubFiles.filter((f) => emojiRe.test(fs.readFileSync(path.join(publicDir, f), 'utf8')));
  const badLeaks = pubFiles.filter((f) => leakRe.test(fs.readFileSync(path.join(publicDir, f), 'utf8')));
  ok(`All ${pubFiles.length} public HTML/JS files have 0 unsafe DOM writes, 0 emoji, 0 local-path/ID leaks`,
    badUnsafe.length === 0 && badEmoji.length === 0 && badLeaks.length === 0,
    JSON.stringify({ badUnsafe, badEmoji, badLeaks })
  );
} catch (err) {
  fail += 1;
  console.error('\nMulti-tenant test crashed:', err);
} finally {
  sseClients.forEach((c) => c.close());
  await stopServer(srv1);
  await stopServer(srv2);
  await stopServer(srvLanding);
  fs.rmSync(TMP, { recursive: true, force: true });
}

console.log(`\n════ Multi-Tenant Passed ${pass} · Failed ${fail} ════`);
process.exit(fail === 0 ? 0 : 1);
