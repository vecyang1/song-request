// Public catalog & Authenticated Singer Workspace (/api/plans, /api/templates, /api/account/*).
// Enforces strict owner-only tenant boundaries and logs cross_tenant_idor signals to recon-guard.
import { STARTER_TEMPLATES, loadStarterTemplateSongs } from '../config.mjs';
import {
  clean,
  normalizeLocale,
  normalizeSlug,
  normalizeTheme,
  normalizeTimezone,
} from '../core/sanitize.mjs';
import {
  audienceOrigin,
  json,
  readJsonBody,
} from '../http/utils.mjs';

const DELETE_ROOM_RE = /^\/api\/account\/rooms\/([^/]+)$/;

export function createAccountRoutes(ctx) {
  const { config, repos, services } = ctx;

  function serializeRoomSummary(tenant) {
    const ent = services.quota.getTenantEntitlement(tenant);
    const plan = repos.billing.getPlan(tenant.planId);
    return {
      id: tenant.id,
      slug: tenant.slug,
      stageName: tenant.stageName || tenant.displayName || tenant.slug,
      displayName: tenant.displayName || tenant.stageName || tenant.slug,
      locale: tenant.locale,
      timezone: tenant.timezone,
      defaultTheme: tenant.defaultTheme,
      planId: tenant.planId,
      planName: plan?.nameZh || tenant.planId,
      rentalStatus: tenant.rentalStatus,
      effectiveStatus: ent?.effectiveStatus || tenant.rentalStatus,
      expiresAt: ent?.isLifetime ? null : (tenant.expiresAt ?? null),
      daysLeft: ent?.daysLeft ?? null,
      isLifetime: Boolean(ent?.isLifetime),
      isFeaturedRoot: Boolean(tenant.isFeaturedRoot),
      songCount: ent?.usage?.songsUsed || 0,
      maxSongs: ent?.usage?.maxSongs || 50,
      sheetsBytes: ent?.usage?.sheetsBytesUsed || 0,
      sheetsMb: ent?.usage?.sheetsMbUsed || 0,
      maxSheetsMb: ent?.usage?.maxSheetsMb || 30,
      createdAt: tenant.createdAt,
    };
  }

  function resolveOwnedTenant(sess, { tenantId = '', slug = '' }, pathname) {
    let tenant = null;
    if (tenantId) tenant = repos.tenants.getById(clean(String(tenantId), 64));
    if (!tenant && slug) tenant = repos.tenants.getBySlug(slug);
    if (!tenant) {
      return { ok: false, status: 404, error: 'tenant_not_found', message: '房间不存在' };
    }
    const isMine = (tenant.ownerUserId && tenant.ownerUserId === sess.user.id) || sess.isPlatformOwner;
    if (!isMine) {
      services.telemetry?.recordSignal?.('cross_tenant_idor', {
        actorId: sess.user.id,
        pathname,
        reason: `account_foreign_tenant:${tenant.slug}`,
      });
      return { ok: false, status: 403, error: 'forbidden', message: '无权操作该房间' };
    }
    return { ok: true, tenant };
  }

  return async function handleAccountRoutes(req, res, url) {
    const pathname = url.pathname;
    const method = String(req.method || 'GET').toUpperCase();

    // ── Public Plans & Templates ──
    if (pathname === '/api/plans' && method === 'GET') {
      const plans = repos.billing.listPlans({ includeInactive: false });
      json(res, 200, {
        plans,
        stripeEnabled: Boolean(config.stripe?.enabled),
        stripePublishableKey: config.stripe?.publishableKey || '',
        stripeCheckoutUiMode: config.stripe?.checkoutUiMode || 'embedded',
        currency: (config.stripe?.currency || 'usd').toUpperCase(),
      });
      return true;
    }

    if (pathname === '/api/templates' && method === 'GET') {
      const templates = STARTER_TEMPLATES.map((tpl) => {
        const count = tpl.file ? loadStarterTemplateSongs(tpl.id).length : 0;
        return {
          id: tpl.id,
          nameZh: tpl.name_zh,
          nameEn: tpl.name_en,
          nameJa: tpl.name_ja,
          songCount: count,
          count,
        };
      });
      json(res, 200, { templates });
      return true;
    }

    if (!pathname.startsWith('/api/account')) return false;

    // ── Authenticated Account Endpoints ──
    const sess = await services.auth.requireUser(req, res);
    if (!sess) return true;

    if (pathname === '/api/account/me' && method === 'GET') {
      json(res, 200, {
        user: {
          id: sess.user.id,
          email: sess.user.email,
          name: sess.user.name || '',
          emailVerified: Boolean(sess.user.emailVerified),
          createdAt: sess.user.createdAt || null,
        },
        isOwner: Boolean(sess.isPlatformOwner),
        isPlatformOwner: Boolean(sess.isPlatformOwner),
      });
      return true;
    }

    if (pathname === '/api/account/slug-check' && method === 'GET') {
      const raw = url.searchParams.get('slug') || '';
      const result = repos.tenants.isSlugAvailable(raw);
      json(res, 200, result);
      return true;
    }

    if (pathname === '/api/account/rooms' && method === 'GET') {
      const owned = repos.tenants.listByOwner(sess.user.id);
      const roomQuota = services.quota.assertCanCreateRoom(sess.user.id);
      json(res, 200, {
        rooms: owned.map(serializeRoomSummary),
        maxRooms: roomQuota.maxRooms || roomQuota.limit || 1,
        isPlatformOwner: Boolean(sess.isPlatformOwner),
      });
      return true;
    }

    if (pathname === '/api/account/rooms' && method === 'POST') {
      let body;
      try {
        body = await readJsonBody(req, config.limits.bodyBytes);
      } catch (err) {
        json(res, err?.code === 'TOO_LARGE' ? 413 : 400, { error: 'invalid_json', message: '请求格式错误' });
        return true;
      }

      const canCreate = services.quota.assertCanCreateRoom(sess.user.id);
      if (!canCreate.ok) {
        json(res, canCreate.status, {
          error: canCreate.code,
          message: `当前方案最多创建 ${canCreate.limit} 个房间，升级方案后可增加`,
          limit: canCreate.limit,
          current: canCreate.current,
        });
        return true;
      }

      const rawSlug = normalizeSlug(body.slug || '');
      const slugAvail = repos.tenants.isSlugAvailable(rawSlug);
      if (!slugAvail.available) {
        const status = slugAvail.code === 'slug_taken' ? 409 : 400;
        json(res, status, {
          error: slugAvail.code,
          message: slugAvail.code === 'slug_taken' ? '该房间地址已被占用' : '房间地址格式不合法或为系统保留词',
        });
        return true;
      }

      const stageName = clean(String(body.stageName || body.displayName || ''), 40);
      if (!stageName) {
        json(res, 400, { error: 'stage_name_required', message: '请输入舞台名称' });
        return true;
      }

      const locale = normalizeLocale(body.locale, 'zh');
      const defaultTheme = normalizeTheme(body.defaultTheme, 'light');
      const timezone = normalizeTimezone(
        body.timezone,
        locale === 'ja' ? 'Asia/Tokyo' : (locale === 'en' ? 'UTC' : 'Asia/Shanghai')
      );
      const templateId = clean(String(body.templateId || body.template || 'empty'), 32);

      const isOwner = Boolean(sess.isPlatformOwner);
      const { tenant, plainStageKey } = repos.tenants.create({
        ownerUserId: sess.user.id,
        slug: slugAvail.slug,
        displayName: stageName,
        stageName,
        locale,
        timezone,
        defaultTheme,
        planId: isOwner ? 'lifetime' : 'trial',
        rentalStatus: isOwner ? 'active' : 'trial',
        expiresAt: isOwner ? null : undefined,
      });

      services.storage.ensureTenantDirs(tenant.id);

      let seededCount = 0;
      if (templateId && templateId !== 'empty') {
        const templateSongs = loadStarterTemplateSongs(templateId);
        if (templateSongs.length > 0) {
          const imp = repos.repertoire.importSongs(tenant.id, templateSongs, 'merge');
          seededCount = imp.added;
        }
      }

      repos.billing.recordAudit({
        actorUserId: sess.user.id,
        tenantId: tenant.id,
        action: 'tenant_created',
        targetType: 'tenant',
        targetId: tenant.id,
        meta: { slug: tenant.slug, templateId, seededCount },
      });

      void ctx.services.analyticsServer?.emitServerEvent?.({
        tenantId: tenant.id,
        eventName: 'tenant_create',
        req,
        userId: sess.user.id,
        props: { template_id: templateId || 'empty', locale },
      });

      json(res, 201, {
        ok: true,
        room: serializeRoomSummary(tenant),
        stageKey: plainStageKey,
        seededCount,
      });
      return true;
    }

    const delMatch = DELETE_ROOM_RE.exec(pathname);
    if (delMatch && method === 'DELETE') {
      const targetSlug = decodeURIComponent(delMatch[1]);
      const resolved = resolveOwnedTenant(sess, { slug: targetSlug }, pathname);
      if (!resolved.ok) {
        json(res, resolved.status, { error: resolved.error, message: resolved.message });
        return true;
      }
      const tenant = resolved.tenant;
      if (tenant.isFeaturedRoot && !sess.isPlatformOwner) {
        json(res, 403, { error: 'protected_root_room', message: '默认主房间不可删除' });
        return true;
      }

      const deleted = repos.tenants.deleteTenant(tenant.id);
      if (deleted) {
        services.storage.cleanupTenantDir(tenant.id);
        repos.billing.recordAudit({
          actorUserId: sess.user.id,
          tenantId: tenant.id,
          action: 'tenant_deleted',
          targetType: 'tenant',
          targetId: tenant.id,
          meta: { slug: tenant.slug },
        });
      }
      json(res, 200, { ok: true, deleted, slug: tenant.slug });
      return true;
    }

    if (pathname === '/api/account/redeem' && method === 'POST') {
      let body;
      try {
        body = await readJsonBody(req, config.limits.bodyBytes);
      } catch (err) {
        json(res, err?.code === 'TOO_LARGE' ? 413 : 400, { error: 'invalid_json', message: '请求格式错误' });
        return true;
      }

      const resolved = resolveOwnedTenant(sess, { tenantId: body.tenantId, slug: body.slug }, pathname);
      if (!resolved.ok) {
        json(res, resolved.status, { error: resolved.error, message: resolved.message });
        return true;
      }

      const result = await services.billing.redeemCode({
        tenant: resolved.tenant,
        user: sess.user,
        code: body.code || '',
      });

      if (!result.ok) {
        json(res, result.status || 400, {
          error: result.code,
          message: result.code === 'redeem_code_used'
            ? '该激活码已被使用'
            : result.code === 'redeem_code_expired'
              ? '该激活码已过期'
              : result.code === 'redeem_code_revoked'
                ? '该激活码已作废'
                : result.code === 'redeem_code_already_applied'
                  ? '该房间已兑换过此激活码'
                  : '激活码无效，核对后重试',
        });
        return true;
      }

      ctx.sse?.broadcastTenant?.(resolved.tenant.id);

      void ctx.services.analyticsServer?.emitServerEvent?.({
        tenantId: resolved.tenant.id,
        eventName: 'purchase',
        req,
        userId: sess.user.id,
        transactionId: result.order?.id,
        currency: 'CNY',
        value: 0,
        props: {
          provider: 'redeem',
          plan_id: result.redemption?.planId || '',
          duration_days: result.redemption?.durationDays || 0,
        },
      });

      json(res, 200, {
        ok: true,
        room: serializeRoomSummary(result.tenant),
        order: result.order,
        redemption: result.redemption,
      });
      return true;
    }

    if (pathname === '/api/account/checkout' && method === 'POST') {
      let body;
      try {
        body = await readJsonBody(req, config.limits.bodyBytes);
      } catch (err) {
        json(res, err?.code === 'TOO_LARGE' ? 413 : 400, { error: 'invalid_json', message: '请求格式错误' });
        return true;
      }

      const resolved = resolveOwnedTenant(sess, { tenantId: body.tenantId, slug: body.slug }, pathname);
      if (!resolved.ok) {
        json(res, resolved.status, { error: resolved.error, message: resolved.message });
        return true;
      }

      const planId = clean(String(body.planId || ''), 32);
      const uiMode = body.uiMode === 'hosted'
        ? 'hosted'
        : (body.uiMode === 'embedded' ? 'embedded' : (config.stripe?.checkoutUiMode || 'embedded'));
      const rawCurrency = clean(String(body.currency || ''), 8).toLowerCase();
      const currency = rawCurrency === 'cny' || rawCurrency === 'usd' ? rawCurrency : undefined;
      const result = await services.billing.createStripeCheckout({
        tenant: resolved.tenant,
        user: sess.user,
        planId,
        origin: audienceOrigin(req, config),
        uiMode,
        currency,
      });

      if (!result.ok) {
        json(res, result.status || 400, { error: result.code, message: result.message });
        return true;
      }

      void ctx.services.analyticsServer?.emitServerEvent?.({
        tenantId: resolved.tenant.id,
        eventName: 'begin_checkout',
        req,
        userId: sess.user.id,
        currency: result.currency,
        value: (result.amountCents || 0) / 100,
        props: { plan_id: planId, ui_mode: uiMode },
      });

      json(res, 200, result);
      return true;
    }

    if (pathname === '/api/account/checkout/status' && method === 'GET') {
      const sessionId = clean(String(url.searchParams.get('session_id') || ''), 128);
      if (!/^cs_(live|test)_[A-Za-z0-9_]+$/.test(sessionId)) {
        json(res, 400, { error: 'invalid_session_id', message: '无效的支付会话标识' });
        return true;
      }
      const order = repos.billing.getOrderByExternalId(sessionId);
      if (!order) {
        json(res, 404, { error: 'order_not_found', message: '未找到对应订单' });
        return true;
      }
      const tenant = repos.tenants.getById(order.tenantId);
      const isMine = order.userId === sess.user.id ||
        (tenant && tenant.ownerUserId && tenant.ownerUserId === sess.user.id) ||
        sess.isPlatformOwner;
      if (!isMine) {
        services.telemetry?.recordSignal?.('cross_tenant_idor', {
          actorId: sess.user.id,
          pathname,
          reason: `checkout_status_foreign:${order.tenantId}`,
        });
        json(res, 403, { error: 'forbidden', message: '无权查看该订单状态' });
        return true;
      }
      const st = await services.billing.getStripeCheckoutStatus({ sessionId, order });
      json(res, st.status || 200, {
        ok: true,
        sessionId,
        fulfilled: Boolean(st.fulfilled),
        orderStatus: st.orderStatus || order.status,
        stripeStatus: st.stripeStatus ?? null,
        paymentStatus: st.paymentStatus ?? (order.status === 'paid' ? 'paid' : 'unpaid'),
        order: {
          id: order.id,
          tenantId: order.tenantId,
          planId: order.planId,
          amountCents: order.amountCents,
          currency: order.currency,
          status: order.status,
          paymentChannel: order.paymentChannel,
          periodStart: order.periodStart,
          periodEnd: order.periodEnd,
          createdAt: order.createdAt,
          updatedAt: order.updatedAt,
        },
        room: tenant ? serializeRoomSummary(tenant) : null,
      });
      return true;
    }

    if (pathname === '/api/account/orders' && method === 'GET') {
      const orders = repos.billing.listOrdersByUser(sess.user.id, { limit: 100 });
      const ownedRooms = repos.tenants.listByOwner(sess.user.id);
      const slugById = new Map(ownedRooms.map((t) => [t.id, t.slug]));
      const enriched = orders.map((o) => ({
        ...o,
        tenantSlug: slugById.get(o.tenantId) || repos.tenants.getById(o.tenantId)?.slug || '',
      }));
      json(res, 200, { orders: enriched });
      return true;
    }

    return false;
  };
}
