// Auth Routes:
// - Legacy & tenant-scoped stage-key auth: GET/POST /api/auth/{me,login,logout} & /api/r/:slug/auth/{me,login,logout}
// - Full Better Auth delegation for /api/auth/* (sign-up/email, sign-in/email, sign-out,
//   request-password-reset, reset-password, email-otp/send-verification-otp, sign-in/email-otp, get-session, ok)
// - Server-authoritative sign_up / login analytics emission on HTTP 200 responses.
import { clean, normalizeEmail, normalizeSlug } from '../core/sanitize.mjs';
import {
  clientIp,
  createSlidingRateLimiter,
  json,
  readJsonBody,
  readRawBody,
} from '../http/utils.mjs';

const ROOM_AUTH_RE = /^\/api\/r\/([^/]+)\/auth\/(me|login|logout)$/;
const MAX_AUTH_BODY = 256 * 1024;

function parseJsonSafe(rawText) {
  try {
    const parsed = JSON.parse(rawText || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function createAuthRoutes(ctx) {
  const { config, repos, services } = ctx;
  const loginLimiter = createSlidingRateLimiter({ windowMs: 60_000, max: config.isProd ? 15 : 120 });

  function resolveTargetTenant(slugHint) {
    const cleanSlug = normalizeSlug(slugHint || '');
    if (cleanSlug) {
      return repos.tenants.getBySlug(cleanSlug);
    }
    return repos.tenants.getFeaturedRoot();
  }

  return async function handleAuthRoutes(req, res, url) {
    const pathname = url.pathname;
    const method = String(req.method || 'GET').toUpperCase();

    const roomMatch = ROOM_AUTH_RE.exec(pathname);
    const isLegacyAuth = pathname === '/api/auth/me' || pathname === '/api/auth/login' || pathname === '/api/auth/logout';
    const isBetterAuthPath = pathname === '/api/auth' || pathname.startsWith('/api/auth/');

    if (!roomMatch && !isBetterAuthPath) return false;

    // ── Room / Legacy Stage-Key Auth Endpoints ──
    if (roomMatch || isLegacyAuth) {
      const action = roomMatch ? roomMatch[2] : pathname.slice('/api/auth/'.length);
      const slugFromRoute = roomMatch ? decodeURIComponent(roomMatch[1]) : (url.searchParams.get('slug') || '');

      if (action === 'me' && method === 'GET') {
        const tenant = resolveTargetTenant(slugFromRoute);
        const resolved = await services.auth.resolveRoomAuth(req, tenant, { url });
        json(res, 200, {
          authenticated: Boolean(resolved.authenticated),
          via: resolved.via,
          tenantSlug: tenant?.slug || null,
          isPlatformOwner: Boolean(resolved.isPlatformOwner),
          user: resolved.user
            ? { id: resolved.user.id, email: resolved.user.email, name: resolved.user.name || '' }
            : null,
        });
        return true;
      }

      if (action === 'login' && method === 'POST') {
        const ip = clientIp(req);
        const gate = loginLimiter.check(`room-login:${ip}`);
        if (!gate.allowed) {
          json(res, 429, { error: 'too_many_requests', message: '尝试过于频繁，稍后重试' }, {
            'Retry-After': String(gate.retryAfterSec),
          });
          return true;
        }

        let body;
        try {
          body = await readJsonBody(req, config.limits.bodyBytes);
        } catch (err) {
          json(res, err?.code === 'TOO_LARGE' ? 413 : 400, { error: 'invalid_json', message: '请求格式错误' });
          return true;
        }

        const slug = slugFromRoute || body.slug || '';
        const tenant = resolveTargetTenant(slug);
        if (!tenant) {
          json(res, 404, { error: 'tenant_not_found', message: '房间不存在' });
          return true;
        }

        const candidate = clean(String(body.password ?? body.key ?? body.hostKey ?? ''), 128);
        if (!candidate || !repos.tenants.verifyStageKey(tenant, candidate)) {
          json(res, 401, { error: 'invalid_key', message: '主持人密钥不正确' });
          return true;
        }

        const cookie = services.auth.buildRoomSessionCookie(req, tenant);
        json(res, 200, {
          ok: true,
          authenticated: true,
          via: 'stage_key',
          tenantSlug: tenant.slug,
        }, { 'Set-Cookie': cookie });

        void ctx.services.analyticsServer?.emitServerEvent?.({
          tenantId: tenant.id,
          eventName: 'login',
          req,
          props: { method: 'stage_key' },
        });
        return true;
      }

      if (action === 'logout' && method === 'POST') {
        services.auth.clearRoomSessionCookie(req, res);
        json(res, 200, { ok: true, authenticated: false });
        return true;
      }

      json(res, 405, { error: 'method_not_allowed' });
      return true;
    }

    // ── Better Auth Delegation (/api/auth/*) ──
    let rawBodyBuf = null;
    const isSignUp = pathname === '/api/auth/sign-up/email' && method === 'POST';
    const isEmailSignIn = pathname === '/api/auth/sign-in/email' && method === 'POST';
    const isOtpSignIn = pathname === '/api/auth/sign-in/email-otp' && method === 'POST';

    if (isSignUp) {
      try {
        rawBodyBuf = await readRawBody(req, MAX_AUTH_BODY);
      } catch (err) {
        json(res, err?.code === 'TOO_LARGE' ? 413 : 400, { error: 'invalid_body', message: '请求内容过大或无效' });
        return true;
      }
      const parsed = parseJsonSafe(rawBodyBuf.toString('utf8'));
      const honeypot = clean(String(parsed.website || parsed.company_url || parsed.hp || ''), 64);
      if (honeypot) {
        services.telemetry?.recordSignal?.('honeypot_route', {
          actorId: `ip:${clientIp(req)}`,
          pathname,
          reason: 'signup_honeypot_filled',
        });
        json(res, 400, { code: 'VALIDATION_ERROR', message: '提交内容格式有误' });
        return true;
      }

      if (!config.allowPublicSignup) {
        const email = normalizeEmail(parsed.email || '');
        const userCount = services.auth.getUserCount();
        const isBootstrap = userCount === 0 || (email && config.adminEmails?.has(email));
        if (!isBootstrap) {
          json(res, 403, { code: 'SIGNUP_DISABLED', message: '当前暂未开放公开注册' });
          return true;
        }
      }
    }

    const result = await services.auth.handleBetterAuth(req, res, { rawBodyBuf });

    if (result.status === 200 && (isSignUp || isEmailSignIn || isOtpSignIn)) {
      const respObj = parseJsonSafe(result.bodyText);
      const userId = respObj?.user?.id || null;
      const eventName = isSignUp ? 'sign_up' : 'login';
      const authMethod = isOtpSignIn ? 'email_otp' : 'email';
      void ctx.services.analyticsServer?.emitServerEvent?.({
        tenantId: '__platform__',
        eventName,
        req,
        userId,
        props: { method: authMethod },
      });
    }

    return true;
  };
}
