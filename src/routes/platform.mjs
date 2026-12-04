// Platform Super-Admin Console API (/api/platform/*).
// Isolated from per-room stage keys (`HOST_KEY` / `sr_session`) via dedicated `PLATFORM_ADMIN_KEY`
// (`sr_platform_session`) or Better Auth `platform_owners` membership.
import { RENTAL_STATUSES } from '../config.mjs';
import { clampInt, clean, safeId } from '../core/sanitize.mjs';
import {
  clientIp,
  createSlidingRateLimiter,
  json,
  readJsonBody,
} from '../http/utils.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const TENANT_PATCH_RE = /^\/api\/platform\/tenants\/([^/]+)$/;
const TENANT_ROTATE_RE = /^\/api\/platform\/tenants\/([^/]+)\/rotate-key$/;
const CODE_DELETE_RE = /^\/api\/platform\/codes\/([a-f0-9]{16,128})$/i;

function parseIntParam(raw, min, max, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  return clampInt(raw, min, max, fallback);
}

export function createPlatformRoutes(ctx) {
  const { config, repos, services } = ctx;
  const loginLimiter = createSlidingRateLimiter({ windowMs: 60_000, max: config.isProd ? 10 : 120 });

  function enrichTenant(tenant, emailMap) {
    const ent = services.quota.getTenantEntitlement(tenant);
    const ownerInfo = tenant.ownerUserId ? emailMap.get(tenant.ownerUserId) : null;
    const sseCounts = ctx.sse?.countsForTenant ? ctx.sse.countsForTenant(tenant.id) : { total: 0 };
    return {
      id: tenant.id,
      slug: tenant.slug,
      stageName: tenant.stageName || tenant.displayName || tenant.slug,
      displayName: tenant.displayName || tenant.stageName || tenant.slug,
      ownerUserId: tenant.ownerUserId,
      ownerEmail: ownerInfo?.email || (tenant.isFeaturedRoot ? 'default-root' : ''),
      planId: tenant.planId,
      rentalStatus: tenant.rentalStatus,
      effectiveStatus: ent?.effectiveStatus || tenant.rentalStatus,
      suspendReason: tenant.suspendReason || '',
      expiresAt: ent?.isLifetime ? null : (tenant.expiresAt ?? null),
      daysLeft: ent?.daysLeft ?? null,
      isLifetime: Boolean(ent?.isLifetime),
      isFeaturedRoot: Boolean(tenant.isFeaturedRoot),
      songCount: ent?.usage?.songsUsed || 0,
      sheetsBytes: ent?.usage?.sheetsBytesUsed || 0,
      sheetsMb: ent?.usage?.sheetsMbUsed || 0,
      liveConnections: Number(sseCounts?.total || 0),
      createdAt: tenant.createdAt,
      updatedAt: tenant.updatedAt,
    };
  }

  return async function handlePlatformRoutes(req, res, url) {
    const pathname = url.pathname;
    if (!pathname.startsWith('/api/platform')) return false;
    const method = String(req.method || 'GET').toUpperCase();

    // ── Platform Session Probes & Login/Logout ──
    if (pathname === '/api/platform/me' && method === 'GET') {
      const resolved = await services.auth.resolvePlatformAdmin(req);
      json(res, 200, {
        authenticated: Boolean(resolved.authenticated),
        via: resolved.via,
        user: resolved.user
          ? { id: resolved.user.id, email: resolved.user.email, name: resolved.user.name || '' }
          : null,
      });
      return true;
    }

    if (pathname === '/api/platform/login' && method === 'POST') {
      const ip = clientIp(req);
      const gate = loginLimiter.check(`platform-login:${ip}`);
      if (!gate.allowed) {
        json(res, 429, { error: 'too_many_requests', message: '尝试过于频繁，稍后重试' }, {
          'Retry-After': String(gate.retryAfterSec),
        });
        return true;
      }

      if (!config.platformAdminKey) {
        json(res, 503, { error: 'platform_key_not_configured', message: '平台管理密钥未配置，请使用管理员账号登录' });
        return true;
      }

      let body;
      try {
        body = await readJsonBody(req, config.limits.bodyBytes);
      } catch (err) {
        json(res, err?.code === 'TOO_LARGE' ? 413 : 400, { error: 'invalid_json', message: '请求格式错误' });
        return true;
      }

      const key = clean(String(body.key || body.password || ''), 128);
      if (!services.auth.verifyPlatformAdminKey(key)) {
        json(res, 401, { error: 'invalid_platform_key', message: '平台管理密钥不正确' });
        return true;
      }

      services.auth.setPlatformSessionCookie(req, res);
      repos.billing.recordAudit({
        actorUserId: 'platform_key',
        action: 'platform_login',
        targetType: 'platform',
        targetId: 'console',
      });
      json(res, 200, { ok: true, authenticated: true, via: 'platform_key' });
      return true;
    }

    if (pathname === '/api/platform/logout' && method === 'POST') {
      services.auth.clearPlatformSessionCookie(req, res);
      json(res, 200, { ok: true, authenticated: false });
      return true;
    }

    // ── Super-Admin Guarded Surface ──
    const admin = await services.auth.requirePlatformAdmin(req, res);
    if (!admin) return true;
    const actorId = admin.user?.id || 'platform_key';

    if (pathname === '/api/platform/overview' && method === 'GET') {
      const allTenants = repos.tenants.listAll({ limit: 500, offset: 0 });
      const statusCounts = { active: 0, trial: 0, grace: 0, expired: 0, suspended: 0 };
      for (const t of allTenants) {
        const ent = services.quota.getTenantEntitlement(t);
        const eff = ent?.effectiveStatus || t.rentalStatus;
        if (Object.prototype.hasOwnProperty.call(statusCounts, eff)) {
          statusCounts[eff] += 1;
        }
      }
      const disk = services.storage.measureDiskUsage();
      const analyticsOv = repos.analytics.platformOverview();
      const totalUsers = services.auth.getUserCount();
      const liveConnections = ctx.sse?.totalClients ? ctx.sse.totalClients() : 0;
      const activeSseRooms = ctx.sse?.activeTenantCount ? ctx.sse.activeTenantCount() : 0;

      json(res, 200, {
        totalUsers,
        totalTenants: allTenants.length,
        tenantsByStatus: statusCounts,
        liveConnections,
        activeSseRooms,
        dbBytes: disk.dbBytes + disk.walBytes,
        sheetsBytes: disk.tenantsBytes,
        totalDiskBytes: disk.totalBytes,
        disk: {
          dbBytes: disk.dbBytes + disk.walBytes,
          sheetsBytes: disk.tenantsBytes,
          totalBytes: disk.totalBytes,
        },
        views24h: analyticsOv.views24h,
        requests24h: analyticsOv.requests24h,
        views7d: analyticsOv.views7d,
        requests7d: analyticsOv.requests7d,
        analytics: analyticsOv,
      });
      return true;
    }

    if (pathname === '/api/platform/tenants' && method === 'GET') {
      const q = clean(url.searchParams.get('q') || '', 80);
      const statusFilter = clean(url.searchParams.get('status') || '', 24).toLowerCase();
      const limit = parseIntParam(url.searchParams.get('limit'), 1, 500, 100);
      const offset = parseIntParam(url.searchParams.get('offset'), 0, 100000, 0);

      // Fetch without stored-status pre-filter when filtering by derived states (`grace`/`expired`)
      const rawTenants = repos.tenants.listAll({ q, status: '', limit: 500, offset: 0 });
      const emailMap = services.auth.getUserEmailMap(rawTenants.map((t) => t.ownerUserId));
      let enriched = rawTenants.map((t) => enrichTenant(t, emailMap));

      if (statusFilter && RENTAL_STATUSES.includes(statusFilter)) {
        enriched = enriched.filter((t) => t.effectiveStatus === statusFilter);
      }

      const total = enriched.length;
      const page = enriched.slice(offset, offset + limit);
      json(res, 200, { tenants: page, total });
      return true;
    }

    const patchMatch = TENANT_PATCH_RE.exec(pathname);
    if (patchMatch && method === 'PATCH') {
      const tenantId = decodeURIComponent(patchMatch[1]);
      if (!safeId(tenantId)) {
        json(res, 400, { error: 'invalid_tenant_id' });
        return true;
      }
      const tenant = repos.tenants.getById(tenantId);
      if (!tenant) {
        json(res, 404, { error: 'tenant_not_found', message: '房间不存在' });
        return true;
      }

      let body;
      try {
        body = await readJsonBody(req, config.limits.bodyBytes);
      } catch (err) {
        json(res, err?.code === 'TOO_LARGE' ? 413 : 400, { error: 'invalid_json', message: '请求格式错误' });
        return true;
      }

      const now = Date.now();
      let nextPlanId = tenant.planId;
      let nextStatus = tenant.rentalStatus;
      let nextExpiresAt = tenant.expiresAt;
      let nextSuspendReason = tenant.suspendReason;

      if (typeof body.planId === 'string' && body.planId.trim()) {
        const plan = repos.billing.getPlan(body.planId.trim());
        if (!plan) {
          json(res, 400, { error: 'invalid_plan', message: '未知套餐方案' });
          return true;
        }
        nextPlanId = plan.id;
        if (plan.id === 'lifetime') {
          nextExpiresAt = null;
          if (nextStatus !== 'suspended') nextStatus = 'active';
        }
      }

      if (body.extendDays !== undefined && body.extendDays !== null && body.extendDays !== '') {
        const days = clampInt(body.extendDays, 1, 3650, 0);
        if (days > 0) {
          const base = Math.max(now, tenant.expiresAt || now);
          nextExpiresAt = base + days * DAY_MS;
          if (nextStatus !== 'suspended') nextStatus = 'active';
          if (nextPlanId === 'trial') nextPlanId = 'pass_30d';
        }
      }

      if (body.expiresAt !== undefined) {
        if (body.expiresAt === null || body.expiresAt === '') {
          nextExpiresAt = null;
        } else {
          const parsedExp = Number(body.expiresAt);
          if (Number.isFinite(parsedExp) && parsedExp > 0) {
            nextExpiresAt = parsedExp < 1e12 ? parsedExp * 1000 : Math.floor(parsedExp);
          }
        }
      }

      if (typeof body.rentalStatus === 'string' && RENTAL_STATUSES.includes(body.rentalStatus)) {
        nextStatus = body.rentalStatus;
        if (nextStatus !== 'suspended') nextSuspendReason = '';
      }

      if (typeof body.suspendReason === 'string') {
        nextSuspendReason = clean(body.suspendReason, 200);
      }

      const updated = repos.tenants.updateRental(tenant.id, {
        planId: nextPlanId,
        rentalStatus: nextStatus,
        expiresAt: nextExpiresAt,
        suspendReason: nextSuspendReason,
      });

      repos.billing.recordAudit({
        actorUserId: actorId,
        tenantId: tenant.id,
        action: 'platform_tenant_updated',
        targetType: 'tenant',
        targetId: tenant.id,
        meta: {
          slug: tenant.slug,
          planId: updated.planId,
          rentalStatus: updated.rentalStatus,
          expiresAt: updated.expiresAt,
          extendDays: body.extendDays || undefined,
          suspendReason: updated.suspendReason || undefined,
        },
      });

      ctx.sse?.broadcastTenant?.(tenant.id);
      const emailMap = services.auth.getUserEmailMap([updated.ownerUserId]);
      json(res, 200, { ok: true, tenant: enrichTenant(updated, emailMap) });
      return true;
    }

    const rotateMatch = TENANT_ROTATE_RE.exec(pathname);
    if (rotateMatch && method === 'POST') {
      const tenantId = decodeURIComponent(rotateMatch[1]);
      if (!safeId(tenantId)) {
        json(res, 400, { error: 'invalid_tenant_id' });
        return true;
      }
      const rotated = repos.tenants.rotateStageKey(tenantId);
      if (!rotated) {
        json(res, 404, { error: 'tenant_not_found', message: '房间不存在' });
        return true;
      }
      repos.billing.recordAudit({
        actorUserId: actorId,
        tenantId: rotated.tenant.id,
        action: 'platform_stage_key_rotated',
        targetType: 'tenant',
        targetId: rotated.tenant.id,
        meta: { slug: rotated.tenant.slug },
      });
      json(res, 200, {
        ok: true,
        stageKey: rotated.plainStageKey,
        tenantId: rotated.tenant.id,
        slug: rotated.tenant.slug,
      });
      return true;
    }

    if (pathname === '/api/platform/codes' && method === 'GET') {
      const limit = parseIntParam(url.searchParams.get('limit'), 1, 500, 100);
      const offset = parseIntParam(url.searchParams.get('offset'), 0, 100000, 0);
      const codes = repos.billing.listRedeemCodes({ limit, offset });
      json(res, 200, { codes });
      return true;
    }

    if (pathname === '/api/platform/codes' && method === 'POST') {
      let body;
      try {
        body = await readJsonBody(req, config.limits.bodyBytes);
      } catch (err) {
        json(res, err?.code === 'TOO_LARGE' ? 413 : 400, { error: 'invalid_json', message: '请求格式错误' });
        return true;
      }

      const count = parseIntParam(body.count, 1, 100, 1);
      const planId = clean(String(body.planId || 'pass_30d'), 32);
      const durationDays = body.durationDays !== undefined && body.durationDays !== null && body.durationDays !== ''
        ? parseIntParam(body.durationDays, 0, 3650, 30)
        : null;
      const maxUses = parseIntParam(body.maxUses, 1, 1000, 1);
      const note = clean(String(body.note || ''), 120);
      let expiresAt = null;
      if (body.expiresInDays !== undefined && body.expiresInDays !== null && body.expiresInDays !== '') {
        const expDays = clampInt(body.expiresInDays, 1, 3650, 0);
        if (expDays > 0) expiresAt = Date.now() + expDays * DAY_MS;
      }

      try {
        const codes = repos.billing.createRedeemCodesBatch({
          count,
          planId,
          durationDays,
          maxUses,
          note,
          expiresAt,
          createdByUserId: actorId,
        });
        json(res, 201, { ok: true, codes });
      } catch (err) {
        json(res, 400, { error: err?.code || 'code_create_failed', message: String(err?.message || '生成失败') });
      }
      return true;
    }

    const delCodeMatch = CODE_DELETE_RE.exec(pathname);
    if (delCodeMatch && method === 'DELETE') {
      const hash = delCodeMatch[1];
      const revoked = repos.billing.revokeRedeemCode(hash, actorId);
      if (!revoked) {
        json(res, 404, { error: 'code_not_found', message: '激活码不存在或已作废' });
        return true;
      }
      json(res, 200, { ok: true, revoked: true });
      return true;
    }

    if (pathname === '/api/platform/security' && method === 'GET') {
      const status = services.telemetry?.getStatus
        ? services.telemetry.getStatus()
        : { summary: { trackedActors: 0, throttled: 0, suspended: 0, recentEvents: 0 }, actors: [], events: [] };
      json(res, 200, status);
      return true;
    }

    if (pathname === '/api/platform/security/unsuspend' && method === 'POST') {
      let body;
      try {
        body = await readJsonBody(req, config.limits.bodyBytes);
      } catch {
        json(res, 400, { error: 'invalid_json' });
        return true;
      }
      const targetActor = clean(String(body.actorId || ''), 80);
      const cleared = Boolean(targetActor && services.telemetry?.unsuspendActor?.(targetActor));
      if (cleared) {
        repos.billing.recordAudit({
          actorUserId: actorId,
          action: 'platform_actor_unsuspended',
          targetType: 'actor',
          targetId: targetActor,
        });
      }
      json(res, 200, { ok: true, cleared, actorId: targetActor });
      return true;
    }

    if (pathname === '/api/platform/audit' && method === 'GET') {
      const limit = parseIntParam(url.searchParams.get('limit'), 1, 500, 100);
      const offset = parseIntParam(url.searchParams.get('offset'), 0, 100000, 0);
      const tenantId = clean(url.searchParams.get('tenantId') || '', 64);
      const logs = repos.billing.listAuditLogs({ tenantId, limit, offset });
      const emailMap = services.auth.getUserEmailMap(logs.map((l) => l.actorUserId));
      const enriched = logs.map((l) => ({
        ...l,
        actorEmail: l.actorUserId ? (emailMap.get(l.actorUserId)?.email || l.actorUserId) : 'system',
      }));
      json(res, 200, { logs: enriched });
      return true;
    }

    return false;
  };
}
