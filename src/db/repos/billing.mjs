import { toObj, toObjs, withTx } from '../index.mjs';
import {
  clean,
  clampInt,
  shortId,
  sha256Hex,
  normalizeRedeemCode,
  generateRedeemCode,
} from '../../core/sanitize.mjs';
import { hydrateTenant } from './tenants.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;

function hydratePlan(raw) {
  const row = toObj(raw);
  if (!row) return null;
  return {
    id: row.id,
    nameZh: row.name_zh,
    nameEn: row.name_en,
    nameJa: row.name_ja,
    tier: row.tier || 'pro',
    priceCnyCents: Number(row.price_cny_cents) || 0,
    priceUsdCents: Number(row.price_usd_cents) || 0,
    durationDays: Number(row.duration_days) || 0,
    maxRooms: Number(row.max_rooms) || 1,
    maxSongs: Number(row.max_songs) || 50,
    maxSheetsMb: Number(row.max_sheets_mb) || 30,
    maxWaiting: Number(row.max_waiting) || 80,
    allowCustomTip: Boolean(row.allow_custom_tip),
    allowAnalyticsExport: Boolean(row.allow_analytics_export),
    allowCsvImport: Boolean(row.allow_csv_import),
    active: Boolean(row.active),
    sortOrder: Number(row.sort_order) || 0,
  };
}

function hydrateOrder(raw) {
  const row = toObj(raw);
  if (!row) return null;
  let metadata = {};
  try { metadata = JSON.parse(row.metadata_json || '{}'); } catch { metadata = {}; }
  return {
    id: row.id,
    tenantId: row.tenant_id,
    userId: row.user_id,
    provider: row.provider,
    paymentChannel: row.payment_channel || '',
    externalId: row.external_id || null,
    planId: row.plan_id,
    amountCents: Number(row.amount_cents) || 0,
    currency: row.currency || 'CNY',
    status: row.status,
    periodStart: row.period_start || null,
    periodEnd: row.period_end ?? null,
    metadata,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function hydrateRedeemCode(raw) {
  const row = toObj(raw);
  if (!row) return null;
  return {
    codeHash: row.code_hash,
    codePrefix: row.code_prefix,
    planId: row.plan_id,
    durationDays: Number(row.duration_days) || 0,
    maxUses: Number(row.max_uses) || 1,
    usedCount: Number(row.used_count) || 0,
    note: row.note || '',
    expiresAt: row.expires_at || null,
    revokedAt: row.revoked_at || null,
    createdByUserId: row.created_by_user_id || null,
    createdAt: row.created_at,
  };
}

export function createBillingRepo(db) {
  const getPlanStmt = db.prepare('SELECT * FROM plans WHERE id = ?');
  const listActivePlansStmt = db.prepare('SELECT * FROM plans WHERE active = 1 ORDER BY sort_order ASC');
  const listAllPlansStmt = db.prepare('SELECT * FROM plans ORDER BY sort_order ASC');

  function getPlan(planId) {
    if (!planId) return null;
    return hydratePlan(getPlanStmt.get(planId));
  }

  function listPlans({ includeInactive = false } = {}) {
    const stmt = includeInactive ? listAllPlansStmt : listActivePlansStmt;
    return toObjs(stmt.all()).map(hydratePlan);
  }

  function recordAudit({ actorUserId = null, tenantId = null, action, targetType = '', targetId = '', meta = {}, now = Date.now() }) {
    db.prepare(`
      INSERT INTO audit_logs (actor_user_id, tenant_id, action, target_type, target_id, meta_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      actorUserId || null,
      tenantId || null,
      clean(action, 64),
      clean(targetType, 32),
      clean(targetId, 64),
      JSON.stringify(meta || {}),
      now
    );
  }

  function listAuditLogs({ tenantId = '', limit = 100, offset = 0 } = {}) {
    const lim = clampInt(limit, 1, 500, 100);
    const off = clampInt(offset, 0, 100000, 0);
    const rows = tenantId
      ? toObjs(db.prepare('SELECT * FROM audit_logs WHERE tenant_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?').all(tenantId, lim, off))
      : toObjs(db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?').all(lim, off));
    return rows.map((r) => {
      let meta = {};
      try { meta = JSON.parse(r.meta_json || '{}'); } catch { meta = {}; }
      return {
        id: r.id,
        actorUserId: r.actor_user_id || null,
        tenantId: r.tenant_id || null,
        action: r.action,
        targetType: r.target_type || '',
        targetId: r.target_id || '',
        meta,
        createdAt: r.created_at,
      };
    });
  }

  function createRedeemCodesBatch({
    count = 1,
    planId = 'pass_30d',
    durationDays = null,
    maxUses = 1,
    note = '',
    expiresAt = null,
    createdByUserId = null,
    now = Date.now(),
  }) {
    const plan = getPlan(planId);
    if (!plan) {
      const err = new Error('Unknown plan');
      err.code = 'invalid_plan';
      throw err;
    }
    const n = clampInt(count, 1, 100, 1);
    const dur = durationDays !== null && durationDays !== undefined
      ? clampInt(durationDays, 0, 3650, plan.durationDays)
      : plan.durationDays;
    const uses = clampInt(maxUses, 1, 1000, 1);
    const cleanNote = clean(note, 120);

    const ins = db.prepare(`
      INSERT INTO redeem_codes (
        code_hash, code_prefix, plan_id, duration_days, max_uses, used_count,
        note, expires_at, revoked_at, created_by_user_id, created_at
      ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, NULL, ?, ?)
    `);

    const created = [];
    withTx(db, () => {
      for (let i = 0; i < n; i++) {
        const plain = generateRedeemCode('SR');
        const norm = normalizeRedeemCode(plain);
        const hash = sha256Hex(norm);
        const prefix = plain.slice(0, 7);
        ins.run(hash, prefix, plan.id, dur, uses, cleanNote, expiresAt || null, createdByUserId || null, now);
        created.push({
          code: plain,
          codeHash: hash,
          codePrefix: prefix,
          planId: plan.id,
          durationDays: dur,
          maxUses: uses,
          note: cleanNote,
          expiresAt: expiresAt || null,
          createdAt: now,
        });
      }
      recordAudit({
        actorUserId: createdByUserId,
        action: 'redeem_codes_created',
        targetType: 'redeem_code',
        targetId: created[0]?.codePrefix || '',
        meta: { count: n, planId: plan.id, durationDays: dur, maxUses: uses, note: cleanNote },
        now,
      });
    });

    return created;
  }

  function listRedeemCodes({ limit = 100, offset = 0 } = {}) {
    const lim = clampInt(limit, 1, 500, 100);
    const off = clampInt(offset, 0, 100000, 0);
    return toObjs(
      db.prepare('SELECT * FROM redeem_codes ORDER BY created_at DESC LIMIT ? OFFSET ?').all(lim, off)
    ).map(hydrateRedeemCode);
  }

  function revokeRedeemCode(codeHash, actorUserId = null) {
    const now = Date.now();
    const res = db.prepare('UPDATE redeem_codes SET revoked_at = ? WHERE code_hash = ? AND revoked_at IS NULL')
      .run(now, codeHash);
    if (res.changes) {
      recordAudit({
        actorUserId,
        action: 'redeem_code_revoked',
        targetType: 'redeem_code',
        targetId: codeHash.slice(0, 12),
        now,
      });
    }
    return Number(res.changes || 0) > 0;
  }

  function redeemCodeForTenant({ code, tenantId, userId, now = Date.now() }) {
    const norm = normalizeRedeemCode(code);
    if (!norm || norm.length < 8) {
      return { ok: false, status: 400, code: 'invalid_redeem_code' };
    }
    const hash = sha256Hex(norm);

    return withTx(db, () => {
      const codeRow = hydrateRedeemCode(db.prepare('SELECT * FROM redeem_codes WHERE code_hash = ?').get(hash));
      if (!codeRow) return { ok: false, status: 404, code: 'invalid_redeem_code' };
      if (codeRow.revokedAt) return { ok: false, status: 409, code: 'redeem_code_revoked' };
      if (codeRow.expiresAt && codeRow.expiresAt < now) return { ok: false, status: 409, code: 'redeem_code_expired' };
      if (codeRow.usedCount >= codeRow.maxUses) return { ok: false, status: 409, code: 'redeem_code_used' };

      const tenant = hydrateTenant(db.prepare('SELECT * FROM tenants WHERE id = ?').get(tenantId));
      if (!tenant) return { ok: false, status: 404, code: 'tenant_not_found' };
      if (tenant.rentalStatus === 'suspended') return { ok: false, status: 403, code: 'tenant_suspended' };

      const alreadyByTenant = toObj(
        db.prepare('SELECT id FROM redeem_redemptions WHERE code_hash = ? AND tenant_id = ? LIMIT 1').get(hash, tenantId)
      );
      if (alreadyByTenant) {
        return { ok: false, status: 409, code: 'redeem_code_already_applied' };
      }

      const prevExp = tenant.expiresAt;
      const isLifetime = codeRow.durationDays === 0 || codeRow.planId === 'lifetime';
      const baseStart = isLifetime ? now : Math.max(now, prevExp || now);
      const newExp = isLifetime ? null : baseStart + codeRow.durationDays * DAY_MS;

      db.prepare('UPDATE redeem_codes SET used_count = used_count + 1 WHERE code_hash = ?').run(hash);
      db.prepare(`
        UPDATE tenants SET
          plan_id = ?,
          rental_status = 'active',
          expires_at = ?,
          updated_at = ?
        WHERE id = ?
      `).run(codeRow.planId, newExp, now, tenantId);

      const redemptionId = shortId('rd_');
      db.prepare(`
        INSERT INTO redeem_redemptions (id, code_hash, tenant_id, user_id, previous_expires_at, new_expires_at, redeemed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(redemptionId, hash, tenantId, userId, prevExp ?? null, newExp ?? null, now);

      const orderId = shortId('ord_');
      const externalId = `rc_${redemptionId}`;
      const plan = getPlan(codeRow.planId);
      db.prepare(`
        INSERT INTO billing_orders (
          id, tenant_id, user_id, provider, payment_channel, external_id,
          plan_id, amount_cents, currency, status, period_start, period_end,
          metadata_json, created_at, updated_at
        ) VALUES (?, ?, ?, 'redeem', 'redeem_code', ?, ?, 0, 'CNY', 'paid', ?, ?, ?, ?, ?)
      `).run(
        orderId,
        tenantId,
        userId,
        externalId,
        codeRow.planId,
        baseStart,
        newExp ?? null,
        JSON.stringify({ codePrefix: codeRow.codePrefix, durationDays: codeRow.durationDays, planTier: plan?.tier || 'pro' }),
        now,
        now
      );

      recordAudit({
        actorUserId: userId,
        tenantId,
        action: 'redeem_code_applied',
        targetType: 'tenant',
        targetId: tenantId,
        meta: { codePrefix: codeRow.codePrefix, planId: codeRow.planId, durationDays: codeRow.durationDays, newExpiresAt: newExp },
        now,
      });

      return {
        ok: true,
        status: 200,
        order: hydrateOrder(db.prepare('SELECT * FROM billing_orders WHERE id = ?').get(orderId)),
        tenant: hydrateTenant(db.prepare('SELECT * FROM tenants WHERE id = ?').get(tenantId)),
        redemption: {
          id: redemptionId,
          codePrefix: codeRow.codePrefix,
          planId: codeRow.planId,
          durationDays: codeRow.durationDays,
          previousExpiresAt: prevExp ?? null,
          newExpiresAt: newExp ?? null,
        },
      };
    });
  }

  function createPendingOrder({
    id = shortId('ord_'),
    tenantId,
    userId,
    provider = 'stripe',
    paymentChannel = 'stripe_card',
    externalId = null,
    planId,
    amountCents = 0,
    currency = 'USD',
    metadata = {},
    now = Date.now(),
  }) {
    db.prepare(`
      INSERT INTO billing_orders (
        id, tenant_id, user_id, provider, payment_channel, external_id,
        plan_id, amount_cents, currency, status, period_start, period_end,
        metadata_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, ?, ?, ?)
    `).run(
      id, tenantId, userId, provider, clean(paymentChannel, 32), externalId || null,
      planId, Math.max(0, Math.round(Number(amountCents) || 0)),
      clean(String(currency || 'USD').toUpperCase(), 8),
      JSON.stringify(metadata || {}), now, now
    );
    return hydrateOrder(db.prepare('SELECT * FROM billing_orders WHERE id = ?').get(id));
  }

  function getOrderByExternalId(externalId) {
    if (!externalId) return null;
    return hydrateOrder(db.prepare('SELECT * FROM billing_orders WHERE external_id = ?').get(externalId));
  }

  function fulfillExternalOrder({
    externalId,
    tenantId,
    userId,
    planId,
    amountCents = 0,
    currency = 'USD',
    paymentChannel = 'stripe_card',
    provider = 'stripe',
    metadata = {},
    now = Date.now(),
  }) {
    if (!externalId) {
      const err = new Error('externalId required');
      err.code = 'missing_external_id';
      throw err;
    }
    return withTx(db, () => {
      const existing = hydrateOrder(db.prepare('SELECT * FROM billing_orders WHERE external_id = ?').get(externalId));
      if (existing && existing.status === 'paid') {
        const tenant = hydrateTenant(db.prepare('SELECT * FROM tenants WHERE id = ?').get(existing.tenantId));
        return { alreadyFulfilled: true, order: existing, tenant };
      }

      const targetTenantId = existing ? existing.tenantId : tenantId;
      const targetUserId = existing ? existing.userId : userId;
      const targetPlanId = existing ? existing.planId : planId;
      const plan = getPlan(targetPlanId);
      if (!plan) {
        const err = new Error(`Invalid plan ${targetPlanId}`);
        err.code = 'invalid_plan';
        throw err;
      }

      const tenant = hydrateTenant(db.prepare('SELECT * FROM tenants WHERE id = ?').get(targetTenantId));
      if (!tenant) {
        const err = new Error('Tenant not found');
        err.code = 'tenant_not_found';
        throw err;
      }

      const isLifetime = plan.durationDays === 0 || plan.id === 'lifetime';
      const periodStart = isLifetime ? now : Math.max(now, tenant.expiresAt || now);
      const periodEnd = isLifetime ? null : periodStart + plan.durationDays * DAY_MS;

      db.prepare(`
        UPDATE tenants SET
          plan_id = ?,
          rental_status = CASE WHEN rental_status = 'suspended' THEN 'suspended' ELSE 'active' END,
          expires_at = ?,
          updated_at = ?
        WHERE id = ?
      `).run(plan.id, periodEnd, now, targetTenantId);

      let orderId;
      if (existing) {
        orderId = existing.id;
        db.prepare(`
          UPDATE billing_orders SET
            status = 'paid',
            payment_channel = ?,
            amount_cents = ?,
            currency = ?,
            period_start = ?,
            period_end = ?,
            metadata_json = ?,
            updated_at = ?
          WHERE id = ?
        `).run(
          clean(paymentChannel, 32) || existing.paymentChannel,
          Math.max(0, Math.round(Number(amountCents) || existing.amountCents)),
          clean(String(currency || existing.currency || 'USD').toUpperCase(), 8),
          periodStart,
          periodEnd,
          JSON.stringify({ ...existing.metadata, ...metadata }),
          now,
          orderId
        );
      } else {
        orderId = shortId('ord_');
        db.prepare(`
          INSERT INTO billing_orders (
            id, tenant_id, user_id, provider, payment_channel, external_id,
            plan_id, amount_cents, currency, status, period_start, period_end,
            metadata_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'paid', ?, ?, ?, ?, ?)
        `).run(
          orderId, targetTenantId, targetUserId || 'system', provider,
          clean(paymentChannel, 32), externalId, plan.id,
          Math.max(0, Math.round(Number(amountCents) || 0)),
          clean(String(currency || 'USD').toUpperCase(), 8),
          periodStart, periodEnd, JSON.stringify(metadata || {}), now, now
        );
      }

      recordAudit({
        actorUserId: targetUserId,
        tenantId: targetTenantId,
        action: 'billing_order_paid',
        targetType: 'billing_order',
        targetId: orderId,
        meta: { provider, paymentChannel, externalId, planId: plan.id, amountCents, currency, periodEnd },
        now,
      });

      return {
        alreadyFulfilled: false,
        order: hydrateOrder(db.prepare('SELECT * FROM billing_orders WHERE id = ?').get(orderId)),
        tenant: hydrateTenant(db.prepare('SELECT * FROM tenants WHERE id = ?').get(targetTenantId)),
      };
    });
  }

  function listOrdersByTenant(tenantId, { limit = 50 } = {}) {
    const lim = clampInt(limit, 1, 200, 50);
    return toObjs(
      db.prepare('SELECT * FROM billing_orders WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?').all(tenantId, lim)
    ).map(hydrateOrder);
  }

  function listOrdersByUser(userId, { limit = 50 } = {}) {
    const lim = clampInt(limit, 1, 200, 50);
    return toObjs(
      db.prepare('SELECT * FROM billing_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT ?').all(userId, lim)
    ).map(hydrateOrder);
  }

  return {
    getPlan,
    listPlans,
    createRedeemCodesBatch,
    listRedeemCodes,
    revokeRedeemCode,
    redeemCodeForTenant,
    createPendingOrder,
    getOrderByExternalId,
    fulfillExternalOrder,
    listOrdersByTenant,
    listOrdersByUser,
    recordAudit,
    listAuditLogs,
  };
}
