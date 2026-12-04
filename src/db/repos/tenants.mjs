import crypto from 'node:crypto';
import { toObj, toObjs, withTx } from '../index.mjs';
import {
  clean,
  clampInt,
  shortId,
  normalizeSlug,
  validateSlug,
  normalizeLocale,
  normalizeTheme,
  normalizeTimezone,
  normalizeTipLinks,
  timingSafeMatch,
} from '../../core/sanitize.mjs';

function deriveAesKey(masterSecret) {
  return crypto.createHash('sha256').update(String(masterSecret || 'dev-secret')).digest();
}

export function hashStageKey(plainKey, salt) {
  return crypto.createHmac('sha256', String(salt || 'salt')).update('stage-key:' + String(plainKey || '')).digest('hex');
}

export function encryptStageKey(plainKey, masterSecret) {
  if (!plainKey) return '';
  const key = deriveAesKey(masterSecret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plainKey), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

export function decryptStageKey(packed, masterSecret) {
  if (!packed || typeof packed !== 'string') return '';
  const parts = packed.split('.');
  if (parts.length !== 3) return '';
  try {
    const key = deriveAesKey(masterSecret);
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const data = Buffer.from(parts[2], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

export function hydrateTenant(rawRow) {
  const row = toObj(rawRow);
  if (!row) return null;
  let tipLinks = [];
  try {
    tipLinks = normalizeTipLinks(row.tip_links_json);
  } catch {
    tipLinks = [];
  }
  return {
    id: row.id,
    ownerUserId: row.owner_user_id || null,
    slug: row.slug,
    displayName: row.display_name || '',
    stageName: row.stage_name || '',
    bio: row.bio || '',
    locale: row.locale || 'zh',
    timezone: row.timezone || 'Asia/Shanghai',
    defaultTheme: row.default_theme || 'light',
    accepting: Boolean(row.accepting),
    fairQueue: Boolean(row.fair_queue),
    maxPerUser: Number(row.max_per_user) || 3,
    maxWaiting: Number(row.max_waiting) || 80,
    tipPrompt: row.tip_prompt || '',
    tipLinks,
    hasTipQr: Boolean(row.has_tip_qr),
    tipQrMime: row.tip_qr_mime || 'image/png',
    tipQrUpdatedAt: row.tip_qr_updated_at || null,
    secretSalt: row.secret_salt,
    stageKeyHash: row.stage_key_hash || '',
    stageKeyPlainEnc: row.stage_key_plain_enc || '',
    planId: row.plan_id || 'trial',
    rentalStatus: row.rental_status || 'trial',
    suspendReason: row.suspend_reason || '',
    trialEndsAt: row.trial_ends_at || null,
    expiresAt: row.expires_at ?? null,
    isFeaturedRoot: Boolean(row.is_featured_root),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createTenantsRepo(db, config) {
  const getByIdStmt = db.prepare('SELECT * FROM tenants WHERE id = ?');
  const getBySlugStmt = db.prepare('SELECT * FROM tenants WHERE slug = ? COLLATE NOCASE');
  const getFeaturedStmt = db.prepare('SELECT * FROM tenants WHERE is_featured_root = 1 ORDER BY created_at ASC LIMIT 1');
  const listByOwnerStmt = db.prepare('SELECT * FROM tenants WHERE owner_user_id = ? ORDER BY created_at ASC');
  const countByOwnerStmt = db.prepare('SELECT COUNT(*) AS count FROM tenants WHERE owner_user_id = ?');
  const countAllStmt = db.prepare('SELECT COUNT(*) AS count FROM tenants');
  const ownerCheckStmt = db.prepare('SELECT * FROM platform_owners WHERE user_id = ?');

  function getById(id) {
    if (!id) return null;
    return hydrateTenant(getByIdStmt.get(id));
  }

  function getBySlug(slug) {
    const norm = normalizeSlug(slug);
    if (!norm) return null;
    return hydrateTenant(getBySlugStmt.get(norm));
  }

  function getFeaturedRoot() {
    const featured = hydrateTenant(getFeaturedStmt.get());
    if (featured) return featured;
    const byDefaultSlug = getBySlug(config.defaultTenantSlug);
    if (byDefaultSlug) return byDefaultSlug;
    return getById(config.defaultTenantId);
  }

  function listByOwner(ownerUserId) {
    if (!ownerUserId) return [];
    return toObjs(listByOwnerStmt.all(ownerUserId)).map(hydrateTenant);
  }

  function countByOwner(ownerUserId) {
    if (!ownerUserId) return 0;
    const row = toObj(countByOwnerStmt.get(ownerUserId));
    return Number(row?.count || 0);
  }

  function countAll() {
    const row = toObj(countAllStmt.get());
    return Number(row?.count || 0);
  }

  function isSlugAvailable(rawSlug, { allowDefault = false } = {}) {
    const check = validateSlug(rawSlug, { allowDefault });
    if (!check.ok) return { available: false, code: check.code, slug: check.slug };
    const existing = getBySlugStmt.get(check.slug);
    if (existing) return { available: false, code: 'slug_taken', slug: check.slug };
    return { available: true, code: 'ok', slug: check.slug };
  }

  function create({
    id = shortId('t_'),
    ownerUserId = null,
    slug,
    displayName = '',
    stageName = '',
    bio = '',
    locale = 'zh',
    timezone = 'Asia/Shanghai',
    defaultTheme = 'light',
    accepting = true,
    fairQueue = true,
    maxPerUser = config.defaultMaxPerUser || 3,
    maxWaiting = config.defaultMaxWaiting || 80,
    tipPrompt = '',
    tipLinks = [],
    planId = 'trial',
    rentalStatus = 'trial',
    trialEndsAt = null,
    expiresAt,
    isFeaturedRoot = false,
    stageKey = '',
    allowDefaultSlug = false,
    now = Date.now(),
  }) {
    const slugCheck = validateSlug(slug, { allowDefault: allowDefaultSlug });
    if (!slugCheck.ok) {
      const err = new Error(`Invalid slug: ${slugCheck.code}`);
      err.code = slugCheck.code;
      throw err;
    }
    const secretSalt = crypto.randomBytes(32).toString('hex');
    const plainStageKey = clean(stageKey, 128) || shortId('k');
    const stageKeyHash = hashStageKey(plainStageKey, secretSalt);
    const stageKeyPlainEnc = encryptStageKey(plainStageKey, config.sessionSecret);

    const normLocale = normalizeLocale(locale, 'zh');
    const normTz = normalizeTimezone(timezone, normLocale === 'ja' ? 'Asia/Tokyo' : (normLocale === 'en' ? 'UTC' : 'Asia/Shanghai'));
    const normTheme = normalizeTheme(defaultTheme, 'light');
    const normTipLinks = JSON.stringify(normalizeTipLinks(tipLinks));

    const trialMs = (config.trialDays || 14) * 24 * 60 * 60 * 1000;
    const resolvedTrialEnds = trialEndsAt !== undefined && trialEndsAt !== null
      ? trialEndsAt
      : (planId === 'trial' ? now + trialMs : null);
    const resolvedExpires = expiresAt !== undefined
      ? expiresAt
      : (planId === 'lifetime' ? null : resolvedTrialEnds);

    db.prepare(`
      INSERT INTO tenants (
        id, owner_user_id, slug, display_name, stage_name, bio,
        locale, timezone, default_theme, accepting, fair_queue,
        max_per_user, max_waiting, tip_prompt, tip_links_json,
        has_tip_qr, tip_qr_mime, tip_qr_updated_at,
        secret_salt, stage_key_hash, stage_key_plain_enc,
        plan_id, rental_status, suspend_reason, trial_ends_at, expires_at,
        is_featured_root, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        0, 'image/png', NULL,
        ?, ?, ?,
        ?, ?, '', ?, ?,
        ?, ?, ?
      )
    `).run(
      id,
      ownerUserId || null,
      slugCheck.slug,
      clean(displayName || stageName || slugCheck.slug, 60),
      clean(stageName, 40),
      clean(bio, 200),
      normLocale,
      normTz,
      normTheme,
      accepting ? 1 : 0,
      fairQueue ? 1 : 0,
      clampInt(maxPerUser, 1, 10, 3),
      clampInt(maxWaiting, 5, 500, 80),
      clean(tipPrompt, 80),
      normTipLinks,
      secretSalt,
      stageKeyHash,
      stageKeyPlainEnc,
      planId,
      rentalStatus,
      resolvedTrialEnds,
      resolvedExpires,
      isFeaturedRoot ? 1 : 0,
      now,
      now
    );

    return { tenant: getById(id), plainStageKey };
  }

  function updateSettings(tenantId, patch = {}) {
    const cur = getById(tenantId);
    if (!cur) return null;

    const nextStageName = typeof patch.stageName === 'string' ? clean(patch.stageName, 40) : cur.stageName;
    const nextDisplayName = typeof patch.displayName === 'string' ? clean(patch.displayName, 60) : cur.displayName;
    const nextBio = typeof patch.bio === 'string' ? clean(patch.bio, 200) : cur.bio;
    const nextTipPrompt = typeof patch.tipPrompt === 'string' ? clean(patch.tipPrompt, 80) : cur.tipPrompt;
    const nextTipLinks = patch.tipLinks !== undefined ? normalizeTipLinks(patch.tipLinks) : cur.tipLinks;
    const rawMax = patch.maxPerUser !== undefined ? patch.maxPerUser : patch.maxPending;
    const nextMaxPerUser = rawMax !== undefined ? clampInt(rawMax, 1, 10, cur.maxPerUser) : cur.maxPerUser;
    const nextMaxWaiting = patch.maxWaiting !== undefined ? clampInt(patch.maxWaiting, 5, 500, cur.maxWaiting) : cur.maxWaiting;
    const nextFairQueue = typeof patch.fairQueue === 'boolean' ? patch.fairQueue : cur.fairQueue;
    const nextTheme = patch.defaultTheme !== undefined ? normalizeTheme(patch.defaultTheme, cur.defaultTheme) : cur.defaultTheme;
    const nextLocale = patch.locale !== undefined ? normalizeLocale(patch.locale, cur.locale) : cur.locale;
    const nextTimezone = patch.timezone !== undefined ? normalizeTimezone(patch.timezone, cur.timezone) : cur.timezone;
    const nextAccepting = typeof patch.accepting === 'boolean' ? patch.accepting : cur.accepting;
    const now = Date.now();

    db.prepare(`
      UPDATE tenants SET
        display_name = ?,
        stage_name = ?,
        bio = ?,
        tip_prompt = ?,
        tip_links_json = ?,
        max_per_user = ?,
        max_waiting = ?,
        fair_queue = ?,
        default_theme = ?,
        locale = ?,
        timezone = ?,
        accepting = ?,
        updated_at = ?
      WHERE id = ?
    `).run(
      nextDisplayName,
      nextStageName,
      nextBio,
      nextTipPrompt,
      JSON.stringify(nextTipLinks),
      nextMaxPerUser,
      nextMaxWaiting,
      nextFairQueue ? 1 : 0,
      nextTheme,
      nextLocale,
      nextTimezone,
      nextAccepting ? 1 : 0,
      now,
      tenantId
    );
    return getById(tenantId);
  }

  function updateTipMeta(tenantId, { hasTipQr, mime = 'image/png', updatedAt = null }) {
    db.prepare(`
      UPDATE tenants SET
        has_tip_qr = ?,
        tip_qr_mime = ?,
        tip_qr_updated_at = ?,
        updated_at = ?
      WHERE id = ?
    `).run(hasTipQr ? 1 : 0, mime || 'image/png', updatedAt, Date.now(), tenantId);
    return getById(tenantId);
  }

  function updateRental(tenantId, { planId, rentalStatus, expiresAt, suspendReason }) {
    const cur = getById(tenantId);
    if (!cur) return null;
    const nextPlan = planId !== undefined ? planId : cur.planId;
    const nextStatus = rentalStatus !== undefined ? rentalStatus : cur.rentalStatus;
    const nextExpires = expiresAt !== undefined ? expiresAt : cur.expiresAt;
    const nextReason = suspendReason !== undefined ? clean(String(suspendReason), 200) : cur.suspendReason;

    db.prepare(`
      UPDATE tenants SET
        plan_id = ?,
        rental_status = ?,
        expires_at = ?,
        suspend_reason = ?,
        updated_at = ?
      WHERE id = ?
    `).run(nextPlan, nextStatus, nextExpires, nextReason, Date.now(), tenantId);
    return getById(tenantId);
  }

  function assignOwner(tenantId, ownerUserId) {
    db.prepare('UPDATE tenants SET owner_user_id = ?, updated_at = ? WHERE id = ?').run(
      ownerUserId || null,
      Date.now(),
      tenantId
    );
    return getById(tenantId);
  }

  function rotateStageKey(tenantId, explicitKey = '') {
    const cur = getById(tenantId);
    if (!cur) return null;
    const plainStageKey = clean(explicitKey, 128) || shortId('k');
    const stageKeyHash = hashStageKey(plainStageKey, cur.secretSalt);
    const stageKeyPlainEnc = encryptStageKey(plainStageKey, config.sessionSecret);
    db.prepare(`
      UPDATE tenants SET
        stage_key_hash = ?,
        stage_key_plain_enc = ?,
        updated_at = ?
      WHERE id = ?
    `).run(stageKeyHash, stageKeyPlainEnc, Date.now(), tenantId);
    return { tenant: getById(tenantId), plainStageKey };
  }

  function getPlainStageKey(tenant) {
    if (!tenant) return '';
    if (tenant.isFeaturedRoot && config.hostKey) {
      return config.hostKey;
    }
    return decryptStageKey(tenant.stageKeyPlainEnc, config.sessionSecret);
  }

  function verifyStageKey(tenant, candidate) {
    if (!tenant || !candidate || typeof candidate !== 'string') return false;
    if (tenant.isFeaturedRoot && config.hostKey) {
      return timingSafeMatch(candidate, config.hostKey);
    }
    if (!tenant.stageKeyHash) return false;
    const computed = hashStageKey(candidate, tenant.secretSalt);
    return timingSafeMatch(computed, tenant.stageKeyHash);
  }

  function listAll({ q = '', status = '', limit = 100, offset = 0 } = {}) {
    const clauses = [];
    const params = [];
    const kw = clean(q, 80);
    if (kw) {
      clauses.push('(slug LIKE ? OR stage_name LIKE ? OR display_name LIKE ? OR id = ?)');
      const like = `%${kw}%`;
      params.push(like, like, like, kw);
    }
    if (status && ['trial', 'active', 'grace', 'expired', 'suspended'].includes(status)) {
      clauses.push('rental_status = ?');
      params.push(status);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const lim = clampInt(limit, 1, 500, 100);
    const off = clampInt(offset, 0, 100000, 0);
    const rows = toObjs(
      db.prepare(`SELECT * FROM tenants ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(...params, lim, off)
    );
    return rows.map(hydrateTenant);
  }

  function deleteTenant(tenantId) {
    return withTx(db, () => {
      db.prepare('DELETE FROM analytics_events WHERE tenant_id = ?').run(tenantId);
      db.prepare('DELETE FROM analytics_hourly_rollups WHERE tenant_id = ?').run(tenantId);
      db.prepare('DELETE FROM analytics_song_daily WHERE tenant_id = ?').run(tenantId);
      const res = db.prepare('DELETE FROM tenants WHERE id = ?').run(tenantId);
      return Number(res.changes || 0) > 0;
    });
  }

  function isPlatformOwner(userId) {
    if (!userId) return false;
    return Boolean(toObj(ownerCheckStmt.get(userId)));
  }

  function getPlatformOwner(userId) {
    if (!userId) return null;
    return toObj(ownerCheckStmt.get(userId));
  }

  function ensurePlatformOwner(userId, role = 'owner', note = '') {
    if (!userId) return null;
    const safeRole = role === 'superadmin' ? 'superadmin' : 'owner';
    db.prepare(`
      INSERT INTO platform_owners (user_id, role, note, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET role = excluded.role, note = excluded.note
    `).run(userId, safeRole, clean(note, 120), Date.now());
    return getPlatformOwner(userId);
  }

  function listPlatformOwners() {
    return toObjs(db.prepare('SELECT * FROM platform_owners ORDER BY created_at ASC').all());
  }

  return {
    getById,
    getBySlug,
    getFeaturedRoot,
    listByOwner,
    countByOwner,
    countAll,
    listAll,
    isSlugAvailable,
    create,
    updateSettings,
    updateTipMeta,
    updateRental,
    assignOwner,
    rotateStageKey,
    getPlainStageKey,
    verifyStageKey,
    deleteTenant,
    isPlatformOwner,
    getPlatformOwner,
    ensurePlatformOwner,
    listPlatformOwners,
  };
}
