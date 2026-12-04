// Unified Auth Service:
// 1. Better Auth v1.7 (emailAndPassword + emailOTP + @better-auth/i18n zh + wi-web-kit/pages-auth) on Node 22 node:sqlite.
// 2. Per-tenant Stage Key / legacy HOST_KEY HMAC cookie (`sr_session`), invalidated immediately on key rotation.
// 3. Dedicated Platform Super-Admin auth (`platform_owners` OR `PLATFORM_ADMIN_KEY` -> isolated `sr_platform_session` cookie).
import crypto from 'node:crypto';
import { betterAuth } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { emailOTP } from 'better-auth/plugins';
import { i18n, locales } from '@better-auth/i18n';
import {
  ZH_AUTH_ERROR_OVERRIDES,
  buildTrustedOrigins,
  resolveAuthSecret,
} from 'wi-web-kit/pages-auth';
import { toObj, toObjs } from '../db/index.mjs';
import { clean, normalizeEmail, timingSafeMatch } from '../core/sanitize.mjs';
import {
  clientIp,
  isSecureRequest,
  json,
  parseCookies,
  readRawBody,
  serializeCookie,
} from '../http/utils.mjs';

const MAX_AUTH_BODY_BYTES = 256 * 1024;
const DEV_AUTH_SECRET_FALLBACK = 'song-request-local-dev-auth-secret-not-for-production-001';

const EXTRA_ZH_OVERRIDES = Object.freeze({
  SIGNUP_DISABLED: '当前暂未开放公开注册',
  TOO_MANY_REQUESTS: '操作过于频繁，稍后重试',
  INVALID_OTP: '验证码不正确，核对后重试',
  OTP_EXPIRED: '验证码已过期，重新获取',
  MAX_ATTEMPTS_EXCEEDED: '尝试次数过多，重新获取验证码',
});

function nodeHeadersToWebHeaders(nodeHeaders = {}, remoteAddress = '') {
  const headers = new Headers();
  for (const [key, value] of Object.entries(nodeHeaders || {})) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, String(item));
    } else {
      headers.set(key, String(value));
    }
  }
  if (
    !headers.has('x-forwarded-for') &&
    !headers.has('x-real-ip') &&
    !headers.has('cf-connecting-ip') &&
    remoteAddress
  ) {
    headers.set('x-real-ip', remoteAddress);
  }
  return headers;
}

function resolveIncomingOrigin(req, config) {
  const proto = isSecureRequest(req, config) ? 'https' : 'http';
  const host = req?.headers?.host || `127.0.0.1:${config.port || 3000}`;
  return `${proto}://${host}`;
}

function appendCookieHeader(res, cookieStr) {
  if (!cookieStr) return;
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookieStr);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), cookieStr]);
  }
}

export function createAuthService({
  db,
  config,
  tenantsRepo,
  mailer,
  telemetry = null,
  env = process.env,
  log = (ev, data) => console.info(JSON.stringify({ ts: new Date().toISOString(), service: 'song-request', event: ev, ...data })),
}) {
  const baseURL = config.publicUrl || `http://127.0.0.1:${config.port || 3000}`;
  const envSecretSource = {
    BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET || config.sessionSecret,
  };
  const secretResolution = resolveAuthSecret(envSecretSource, baseURL, DEV_AUTH_SECRET_FALLBACK);
  const authSecret = secretResolution.secret || config.sessionSecret || DEV_AUTH_SECRET_FALLBACK;

  const extraEnvOrigins = String(config.authTrustedOrigins || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const staticTrustedOrigins = buildTrustedOrigins({
    staticOrigins: [
      baseURL,
      `http://127.0.0.1:${config.port || 3000}`,
      `http://localhost:${config.port || 3000}`,
    ],
    envOrigins: [config.publicUrl, ...extraEnvOrigins],
    fallbackOrigin: baseURL,
  });

  function resolveRequestTrustedOrigins(request) {
    const origins = new Set(staticTrustedOrigins);
    try {
      const reqOrigin = request?.headers?.get?.('origin') || '';
      if (reqOrigin) {
        const u = new URL(reqOrigin);
        const h = u.hostname.toLowerCase();
        if (!config.isProd && (h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]')) {
          origins.add(u.origin);
        } else if (!config.publicUrl && request?.url) {
          const reqHostOrigin = new URL(request.url).origin;
          if (u.origin === reqHostOrigin) origins.add(u.origin);
        }
      }
    } catch {
      // Ignore malformed origin header
    }
    return Array.from(origins);
  }

  const useSecureCookies = baseURL.startsWith('https://');
  const rateLimitEnabled = Boolean(config.isProd || String(env.AUTH_RATE_LIMIT || '') === '1');
  const pendingMail = new Set();

  function trackMailPromise(promise) {
    const tracked = Promise.resolve(promise)
      .catch((err) => {
        log('auth.mail.error', { error: String(err?.message || err) });
      })
      .finally(() => pendingMail.delete(tracked));
    pendingMail.add(tracked);
  }

  const zhMessages = Object.freeze({
    ...(locales?.zh || {}),
    ...ZH_AUTH_ERROR_OVERRIDES,
    ...EXTRA_ZH_OVERRIDES,
  });

  const auth = betterAuth({
    appName: config.mail?.fromName || 'Song Request',
    secret: authSecret,
    baseURL,
    basePath: '/api/auth',
    trustedOrigins: resolveRequestTrustedOrigins,
    database: db,
    emailAndPassword: {
      enabled: true,
      disableSignUp: false,
      requireEmailVerification: false,
      autoSignIn: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      resetPasswordTokenExpiresIn: 3600,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        if (mailer?.sendPasswordReset) {
          trackMailPromise(mailer.sendPasswordReset({ to: user.email, url, locale: 'zh', ttlMinutes: 60 }));
        }
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      cookieCache: {
        enabled: true,
        maxAge: 300,
      },
    },
    rateLimit: {
      enabled: rateLimitEnabled,
      storage: 'database',
      window: 60,
      max: 100,
      customRules: {
        '/get-session': false,
        '/ok': false,
        '/sign-in/email': { window: 60, max: 15 },
        '/sign-up/email': { window: 60, max: 8 },
        '/request-password-reset': { window: 60, max: 5 },
        '/email-otp/send-verification-otp': { window: 60, max: 5 },
      },
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            try {
              const norm = normalizeEmail(user?.email || '');
              if (norm && config.adminEmails?.has(norm)) {
                tenantsRepo.ensurePlatformOwner(user.id, 'owner', 'admin_email_bootstrap');
              }
            } catch {
              // Never fail user creation on optional owner bootstrap
            }
          },
        },
      },
    },
    advanced: {
      useSecureCookies,
      database: {
        validateSchema: false,
      },
      ipAddress: {
        ipAddressHeaders: ['cf-connecting-ip', 'x-forwarded-for', 'x-real-ip'],
      },
    },
    plugins: [
      i18n({
        defaultLocale: 'zh',
        detection: ['header', 'cookie'],
        translations: {
          zh: zhMessages,
        },
      }),
      emailOTP({
        otpLength: 6,
        expiresIn: 600,
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (mailer?.sendEmailOtp) {
            trackMailPromise(mailer.sendEmailOtp({ to: email, otp, type, locale: 'zh', ttlMinutes: 10 }));
          }
        },
      }),
    ],
  });

  let migrated = false;

  async function ensureAuthMigrated() {
    if (migrated) return { migrated: false };
    const migration = await getMigrations(auth.options);
    const pending = migration.toBeCreated.length + migration.toBeAdded.length + (migration.toBeAddedIndexes?.length || 0);
    if (pending > 0) {
      await migration.runMigrations();
      log('auth.db.migrated', {
        created: migration.toBeCreated.map((t) => t.table),
        altered: migration.toBeAdded.map((t) => t.table),
      });
    }
    migrated = true;
    return { migrated: pending > 0 };
  }

  // ── Room Stage Key Cookie (`sr_session`) ──
  function signRoomSessionToken(tenant, expSec) {
    const keyMaterial = tenant.isFeaturedRoot && config.hostKey
      ? `root:${config.hostKey}`
      : `hash:${tenant.stageKeyHash}`;
    const sig = crypto
      .createHmac('sha256', `${tenant.secretSalt}:${config.sessionSecret}`)
      .update(`room-session:v2:${tenant.id}:${keyMaterial}:${expSec}`)
      .digest('hex');
    return `v2.${tenant.id}.${expSec}.${sig}`;
  }

  function verifyRoomSessionToken(token, tenant, nowSec = Math.floor(Date.now() / 1000)) {
    if (!token || typeof token !== 'string' || !tenant) return false;
    const parts = token.split('.');
    if (parts.length !== 4 || parts[0] !== 'v2') return false;
    const [, tid, expStr, sig] = parts;
    if (tid !== tenant.id || !/^\d+$/.test(expStr)) return false;
    const expSec = Number.parseInt(expStr, 10);
    if (!Number.isSafeInteger(expSec) || expSec < nowSec) return false;
    const expected = signRoomSessionToken(tenant, expSec).split('.')[3];
    return timingSafeMatch(sig, expected);
  }

  function buildRoomSessionCookie(req, tenant) {
    const ttl = config.limits?.sessionTtlSec || 30 * 24 * 60 * 60;
    const expSec = Math.floor(Date.now() / 1000) + ttl;
    const token = signRoomSessionToken(tenant, expSec);
    return serializeCookie(config.cookies.legacySession, token, {
      path: '/',
      maxAge: ttl,
      httpOnly: true,
      sameSite: 'Lax',
      secure: isSecureRequest(req, config),
    });
  }

  function setRoomSessionCookie(req, res, tenant) {
    const cookie = buildRoomSessionCookie(req, tenant);
    appendCookieHeader(res, cookie);
    return cookie;
  }

  function clearRoomSessionCookie(req, res) {
    const cookie = serializeCookie(config.cookies.legacySession, '', {
      path: '/',
      maxAge: 0,
      httpOnly: true,
      sameSite: 'Lax',
      secure: isSecureRequest(req, config),
    });
    appendCookieHeader(res, cookie);
    return cookie;
  }

  // ── Platform Super-Admin Cookie (`sr_platform_session`) ──
  function verifyPlatformAdminKey(candidate) {
    if (!config.platformAdminKey || typeof candidate !== 'string') return false;
    return timingSafeMatch(candidate.trim(), config.platformAdminKey);
  }

  function signPlatformSessionToken(expSec) {
    const sig = crypto
      .createHmac('sha256', `platform:${config.platformAdminKey}:${config.sessionSecret}`)
      .update(`platform-session:v1:${expSec}`)
      .digest('hex');
    return `p1.${expSec}.${sig}`;
  }

  function verifyPlatformSessionToken(token, nowSec = Math.floor(Date.now() / 1000)) {
    if (!config.platformAdminKey || !token || typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== 'p1') return false;
    const [, expStr, sig] = parts;
    if (!/^\d+$/.test(expStr)) return false;
    const expSec = Number.parseInt(expStr, 10);
    if (!Number.isSafeInteger(expSec) || expSec < nowSec) return false;
    const expected = signPlatformSessionToken(expSec).split('.')[2];
    return timingSafeMatch(sig, expected);
  }

  function setPlatformSessionCookie(req, res) {
    const ttl = config.limits?.platformSessionTtlSec || 12 * 60 * 60;
    const expSec = Math.floor(Date.now() / 1000) + ttl;
    const token = signPlatformSessionToken(expSec);
    const cookie = serializeCookie(config.cookies.platformSession, token, {
      path: '/',
      maxAge: ttl,
      httpOnly: true,
      sameSite: 'Lax',
      secure: isSecureRequest(req, config),
    });
    appendCookieHeader(res, cookie);
    return cookie;
  }

  function clearPlatformSessionCookie(req, res) {
    const cookie = serializeCookie(config.cookies.platformSession, '', {
      path: '/',
      maxAge: 0,
      httpOnly: true,
      sameSite: 'Lax',
      secure: isSecureRequest(req, config),
    });
    appendCookieHeader(res, cookie);
    return cookie;
  }

  // ── Session Resolution & Guards ──
  async function getUserSession(req) {
    try {
      const headers = nodeHeadersToWebHeaders(req?.headers, req?.socket?.remoteAddress);
      const data = await auth.api.getSession({ headers });
      if (!data || !data.user) return null;
      let isPlatformOwner = tenantsRepo.isPlatformOwner(data.user.id);
      const normEmail = normalizeEmail(data.user.email || '');
      if (!isPlatformOwner && normEmail && config.adminEmails?.has(normEmail)) {
        tenantsRepo.ensurePlatformOwner(data.user.id, 'owner', 'admin_email_sync');
        isPlatformOwner = true;
      }
      return {
        user: data.user,
        session: data.session,
        isPlatformOwner,
      };
    } catch {
      return null;
    }
  }

  async function requireUser(req, res) {
    const sess = await getUserSession(req);
    if (!sess) {
      json(res, 401, { error: 'unauthenticated', message: '请先登录账号' });
      return null;
    }
    if (telemetry?.checkActor) {
      const risk = telemetry.checkActor(sess.user.id);
      if (risk.state === 'suspend') {
        json(res, 403, { error: 'account_suspended', message: '账号触发安全风控，暂不可操作' });
        return null;
      }
      if (risk.state === 'throttle') {
        json(res, 429, { error: 'TOO_MANY_REQUESTS', message: '请求过于频繁，稍后重试' }, { 'Retry-After': '60' });
        return null;
      }
    }
    return sess;
  }

  function unwrapUrlArg(urlOrOpts) {
    if (!urlOrOpts) return null;
    if (urlOrOpts instanceof URL || typeof urlOrOpts?.searchParams?.get === 'function') return urlOrOpts;
    return urlOrOpts.url || null;
  }

  async function resolveRoomAuth(req, tenant, urlOrOpts = null) {
    const url = unwrapUrlArg(urlOrOpts);
    const userSess = await getUserSession(req);
    if (userSess) {
      if (userSess.isPlatformOwner) {
        return { authenticated: true, via: 'platform_owner', user: userSess.user, isPlatformOwner: true };
      }
      if (tenant && tenant.ownerUserId && tenant.ownerUserId === userSess.user.id) {
        return { authenticated: true, via: 'user', user: userSess.user, isPlatformOwner: false };
      }
    }

    if (tenant) {
      const headerKey = clean(String(req?.headers?.['x-host-key'] || ''), 128);
      const queryKey = clean(String(url?.searchParams?.get('host') || ''), 128);
      const directKey = headerKey || queryKey;
      if (directKey && tenantsRepo.verifyStageKey(tenant, directKey)) {
        return { authenticated: true, via: 'stage_key', user: userSess?.user || null, isPlatformOwner: false };
      }
      const cookies = parseCookies(req);
      const sessionToken = cookies[config.cookies.legacySession];
      if (sessionToken && verifyRoomSessionToken(sessionToken, tenant)) {
        return { authenticated: true, via: 'stage_key', user: userSess?.user || null, isPlatformOwner: false };
      }
    }

    return {
      authenticated: false,
      via: null,
      user: userSess?.user || null,
      isPlatformOwner: Boolean(userSess?.isPlatformOwner),
    };
  }

  async function requireTenantHost(req, res, tenant, urlOrOpts = null) {
    const url = unwrapUrlArg(urlOrOpts);
    if (!tenant) {
      json(res, 404, { error: 'tenant_not_found', message: '房间不存在' });
      return null;
    }
    const resolved = await resolveRoomAuth(req, tenant, url);
    if (resolved.authenticated) {
      return resolved;
    }
    if (resolved.user) {
      telemetry?.recordSignal('cross_tenant_idor', {
        actorId: resolved.user.id,
        pathname: url?.pathname || req?.url || '',
        reason: `host_access_denied:${tenant.slug}`,
      });
      json(res, 403, { error: 'forbidden', message: '无权访问该房间控制台' });
      return null;
    }
    json(res, 401, { error: 'unauthorized', message: '未登录或会话已失效' });
    return null;
  }

  async function resolvePlatformAdmin(req) {
    const userSess = await getUserSession(req);
    if (userSess?.isPlatformOwner) {
      return { authenticated: true, via: 'platform_owner', user: userSess.user };
    }
    const headerKey = clean(String(req?.headers?.['x-platform-key'] || ''), 128);
    if (headerKey && verifyPlatformAdminKey(headerKey)) {
      return { authenticated: true, via: 'platform_key', user: userSess?.user || null };
    }
    const cookies = parseCookies(req);
    const platCookie = cookies[config.cookies.platformSession];
    if (platCookie && verifyPlatformSessionToken(platCookie)) {
      return { authenticated: true, via: 'platform_key', user: userSess?.user || null };
    }
    return { authenticated: false, via: null, user: userSess?.user || null };
  }

  async function requirePlatformAdmin(req, res) {
    const resolved = await resolvePlatformAdmin(req);
    if (resolved.authenticated) return resolved;
    if (resolved.user) {
      telemetry?.recordSignal('cross_tenant_idor', {
        actorId: resolved.user.id,
        pathname: req?.url || '',
        reason: 'platform_admin_denied',
      });
      json(res, 403, { error: 'forbidden', message: '需要平台管理员权限' });
      return null;
    }
    json(res, 401, { error: 'unauthorized', message: '请先登录平台管理台' });
    return null;
  }

  async function handleBetterAuth(req, res, { rawBodyBuf = null } = {}) {
    const method = String(req.method || 'GET').toUpperCase();
    const origin = resolveIncomingOrigin(req, config);
    const fullUrl = new URL(req.url || '/api/auth/ok', origin);
    const headers = nodeHeadersToWebHeaders(req.headers, req.socket?.remoteAddress);
    if (!headers.has('origin') && method !== 'GET' && method !== 'HEAD') {
      headers.set('origin', origin);
    }

    let body;
    if (method !== 'GET' && method !== 'HEAD') {
      const buf = rawBodyBuf !== null ? rawBodyBuf : await readRawBody(req, MAX_AUTH_BODY_BYTES);
      if (buf && buf.length > 0) body = buf;
    }

    const webRequest = new Request(fullUrl.toString(), { method, headers, body });
    const webResponse = await auth.handler(webRequest);

    const setCookies = typeof webResponse.headers.getSetCookie === 'function'
      ? webResponse.headers.getSetCookie()
      : [];
    const outHeaders = {};
    webResponse.headers.forEach((value, key) => {
      if (key.toLowerCase() === 'set-cookie') return;
      outHeaders[key] = value;
    });
    if (setCookies.length > 0) {
      outHeaders['set-cookie'] = setCookies;
    }
    if (!outHeaders['cache-control']) {
      outHeaders['cache-control'] = 'no-store';
    }

    const responseBuffer = method === 'HEAD'
      ? Buffer.alloc(0)
      : Buffer.from(await webResponse.arrayBuffer());

    res.writeHead(webResponse.status, outHeaders);
    res.end(method === 'HEAD' ? undefined : responseBuffer);

    return {
      status: webResponse.status,
      bodyText: responseBuffer.toString('utf8'),
      headers: webResponse.headers,
      ip: clientIp(req),
    };
  }

  function deriveOpaqueAnalyticsUid(userId) {
    if (!userId) return null;
    const digest = crypto
      .createHmac('sha256', config.analyticsUidSecret || config.sessionSecret)
      .update(`uid:${String(userId)}`)
      .digest('hex')
      .slice(0, 16);
    return `usr_${digest}`;
  }

  function getUserCount() {
    try {
      const row = toObj(db.prepare('SELECT COUNT(*) AS count FROM "user"').get());
      return Number(row?.count || 0);
    } catch {
      return 0;
    }
  }

  function getUserEmailMap(userIds = []) {
    const map = new Map();
    const cleanIds = Array.from(new Set((userIds || []).filter((id) => typeof id === 'string' && id.trim())));
    if (!cleanIds.length) return map;
    try {
      const placeholders = cleanIds.map(() => '?').join(',');
      const rows = toObjs(db.prepare(`SELECT id, email, name FROM "user" WHERE id IN (${placeholders})`).all(...cleanIds));
      for (const r of rows) {
        map.set(r.id, { email: r.email || '', name: r.name || '' });
      }
    } catch {
      // Better Auth user table may not be migrated yet in isolated unit tests
    }
    return map;
  }

  async function flushPendingMail() {
    await Promise.all([...pendingMail]);
  }

  return {
    auth,
    ensureAuthMigrated,
    handleBetterAuth,
    getUserSession,
    requireUser,
    resolveRoomAuth,
    requireTenantHost,
    buildRoomSessionCookie,
    setRoomSessionCookie,
    clearRoomSessionCookie,
    verifyPlatformAdminKey,
    resolvePlatformAdmin,
    requirePlatformAdmin,
    setPlatformSessionCookie,
    clearPlatformSessionCookie,
    deriveOpaqueAnalyticsUid,
    getUserCount,
    getUserEmailMap,
    flushPendingMail,
  };
}
