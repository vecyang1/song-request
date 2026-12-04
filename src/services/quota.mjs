const DAY_MS = 24 * 60 * 60 * 1000;
const MB = 1024 * 1024;

export function evaluateRentalState(tenant, {
  isPlatformOwner = false,
  plan = null,
  graceDays = 3,
  now = Date.now(),
} = {}) {
  if (!tenant) {
    return {
      effectiveStatus: 'expired',
      storedStatus: 'expired',
      isPlatformOwner: false,
      isLifetime: false,
      canAcceptRequests: false,
      canMutateRoom: false,
      canExportData: true,
      isInGrace: false,
      daysLeft: 0,
      expiresAt: null,
      suspendReason: '',
      plan,
    };
  }

  const storedStatus = tenant.rentalStatus || 'trial';
  if (storedStatus === 'suspended') {
    return {
      effectiveStatus: 'suspended',
      storedStatus,
      isPlatformOwner: Boolean(isPlatformOwner),
      isLifetime: false,
      canAcceptRequests: false,
      canMutateRoom: false,
      canExportData: true,
      isInGrace: false,
      daysLeft: 0,
      expiresAt: tenant.expiresAt ?? null,
      suspendReason: tenant.suspendReason || '',
      plan,
    };
  }

  // Permanent platform_owner bypass prevents admin/owner paywall lockout.
  const isLifetime = Boolean(isPlatformOwner) || tenant.planId === 'lifetime' || tenant.expiresAt === null || tenant.expiresAt === undefined;
  if (isLifetime) {
    return {
      effectiveStatus: 'active',
      storedStatus,
      isPlatformOwner: Boolean(isPlatformOwner),
      isLifetime: true,
      canAcceptRequests: true,
      canMutateRoom: true,
      canExportData: true,
      isInGrace: false,
      daysLeft: null,
      expiresAt: null,
      suspendReason: '',
      plan,
    };
  }

  const exp = Number(tenant.expiresAt);
  const graceEnd = exp + Math.max(0, Number(graceDays) || 0) * DAY_MS;

  if (now <= exp) {
    const effectiveStatus = storedStatus === 'trial' ? 'trial' : 'active';
    return {
      effectiveStatus,
      storedStatus,
      isPlatformOwner: false,
      isLifetime: false,
      canAcceptRequests: true,
      canMutateRoom: true,
      canExportData: true,
      isInGrace: false,
      daysLeft: Math.max(1, Math.ceil((exp - now) / DAY_MS)),
      expiresAt: exp,
      suspendReason: '',
      plan,
    };
  }

  if (now <= graceEnd) {
    return {
      effectiveStatus: 'grace',
      storedStatus,
      isPlatformOwner: false,
      isLifetime: false,
      canAcceptRequests: true,
      canMutateRoom: true,
      canExportData: true,
      isInGrace: true,
      daysLeft: 0,
      graceDaysLeft: Math.max(1, Math.ceil((graceEnd - now) / DAY_MS)),
      expiresAt: exp,
      suspendReason: '',
      plan,
    };
  }

  return {
    effectiveStatus: 'expired',
    storedStatus,
    isPlatformOwner: false,
    isLifetime: false,
    canAcceptRequests: false,
    canMutateRoom: false,
    canExportData: true,
    isInGrace: false,
    daysLeft: 0,
    expiresAt: exp,
    suspendReason: '',
    plan,
  };
}

export function createQuotaService({ tenantsRepo, repertoireRepo, billingRepo, config }) {
  const graceDays = config.graceDays ?? 3;

  function resolveIsPlatformOwner(ownerUserId, tenant = null) {
    if (tenant && tenant.isFeaturedRoot && !ownerUserId) return true;
    if (!ownerUserId) return false;
    return tenantsRepo.isPlatformOwner(ownerUserId);
  }

  function getTenantEntitlement(tenant, { now = Date.now() } = {}) {
    if (!tenant) return null;
    const plan = billingRepo.getPlan(tenant.planId) || billingRepo.getPlan('trial');
    const isOwner = resolveIsPlatformOwner(tenant.ownerUserId, tenant);
    const rental = evaluateRentalState(tenant, { isPlatformOwner: isOwner, plan, graceDays, now });
    const songCounts = repertoireRepo.countSongs(tenant.id);
    const sheetsBytes = repertoireRepo.getStorageUsageBytes(tenant.id);

    const maxSongs = isOwner ? 10000 : (plan ? plan.maxSongs : 50);
    const maxSheetsMb = isOwner ? 10240 : (plan ? plan.maxSheetsMb : 30);
    const maxSheetsBytes = maxSheetsMb * MB;
    const maxWaiting = isOwner ? 500 : (plan ? plan.maxWaiting : 80);

    return {
      ...rental,
      planId: tenant.planId,
      planTier: plan ? plan.tier : 'trial',
      usage: {
        songsUsed: songCounts.total,
        songsEnabled: songCounts.enabled,
        maxSongs,
        sheetsBytesUsed: sheetsBytes,
        sheetsMbUsed: Math.round((sheetsBytes / MB) * 100) / 100,
        maxSheetsMb,
        maxSheetsBytes,
        maxWaiting,
        allowCustomTip: isOwner || Boolean(plan?.allowCustomTip),
        allowAnalyticsExport: isOwner || Boolean(plan?.allowAnalyticsExport),
        allowCsvImport: isOwner || Boolean(plan?.allowCsvImport),
      },
    };
  }

  function assertCanMutateRoom(tenant, { now = Date.now() } = {}) {
    const ent = getTenantEntitlement(tenant, { now });
    if (!ent) return { ok: false, status: 404, code: 'tenant_not_found', entitlement: null };
    if (ent.effectiveStatus === 'suspended') {
      return { ok: false, status: 403, code: 'tenant_suspended', entitlement: ent };
    }
    if (!ent.canMutateRoom) {
      return { ok: false, status: 402, code: 'tenant_expired', entitlement: ent };
    }
    return { ok: true, status: 200, entitlement: ent };
  }

  function assertCanAcceptRequests(tenant, { now = Date.now() } = {}) {
    const ent = getTenantEntitlement(tenant, { now });
    if (!ent) return { ok: false, status: 404, code: 'tenant_not_found', entitlement: null };
    if (ent.effectiveStatus === 'suspended') {
      return { ok: false, status: 403, code: 'tenant_suspended', entitlement: ent };
    }
    if (!ent.canAcceptRequests) {
      return { ok: false, status: 402, code: 'tenant_expired', entitlement: ent };
    }
    if (!tenant.accepting) {
      return { ok: false, status: 409, code: 'paused', entitlement: ent };
    }
    return { ok: true, status: 200, entitlement: ent };
  }

  function assertCanAddSongs(tenant, netAdditionalSongs = 1, { now = Date.now() } = {}) {
    const gate = assertCanMutateRoom(tenant, { now });
    if (!gate.ok) return gate;
    const ent = gate.entitlement;
    if (ent.isPlatformOwner) return gate;
    const projected = ent.usage.songsUsed + Math.max(0, Number(netAdditionalSongs) || 0);
    if (projected > ent.usage.maxSongs) {
      return {
        ok: false,
        status: 402,
        code: 'quota_songs_exceeded',
        limit: ent.usage.maxSongs,
        current: ent.usage.songsUsed,
        entitlement: ent,
      };
    }
    return gate;
  }

  function assertCanUploadSheet(tenant, incomingBytes = 0, { now = Date.now() } = {}) {
    const gate = assertCanMutateRoom(tenant, { now });
    if (!gate.ok) return gate;
    const ent = gate.entitlement;
    if (ent.isPlatformOwner) return gate;
    const projected = ent.usage.sheetsBytesUsed + Math.max(0, Number(incomingBytes) || 0);
    if (projected > ent.usage.maxSheetsBytes) {
      return {
        ok: false,
        status: 402,
        code: 'quota_storage_exceeded',
        limitMb: ent.usage.maxSheetsMb,
        usedMb: ent.usage.sheetsMbUsed,
        entitlement: ent,
      };
    }
    return gate;
  }

  function assertCanCreateRoom(userId, { now = Date.now() } = {}) {
    if (!userId) return { ok: false, status: 401, code: 'unauthenticated' };
    if (tenantsRepo.isPlatformOwner(userId)) {
      return { ok: true, status: 200, maxRooms: 99, currentRooms: tenantsRepo.countByOwner(userId), isPlatformOwner: true };
    }
    const owned = tenantsRepo.listByOwner(userId);
    let maxRooms = billingRepo.getPlan('trial')?.maxRooms || 1;
    for (const t of owned) {
      const ent = getTenantEntitlement(t, { now });
      if (ent && (ent.effectiveStatus === 'active' || ent.effectiveStatus === 'trial' || ent.effectiveStatus === 'grace')) {
        const plan = billingRepo.getPlan(t.planId);
        if (plan && plan.maxRooms > maxRooms) maxRooms = plan.maxRooms;
      }
    }
    if (owned.length >= maxRooms) {
      return {
        ok: false,
        status: 402,
        code: 'quota_rooms_exceeded',
        limit: maxRooms,
        current: owned.length,
      };
    }
    return { ok: true, status: 200, maxRooms, currentRooms: owned.length, isPlatformOwner: false };
  }

  function assertCanExportAnalytics(tenant, { now = Date.now() } = {}) {
    const ent = getTenantEntitlement(tenant, { now });
    if (!ent) return { ok: false, status: 404, code: 'tenant_not_found' };
    if (ent.isPlatformOwner || ent.usage.allowAnalyticsExport) {
      return { ok: true, status: 200, entitlement: ent };
    }
    return { ok: false, status: 402, code: 'plan_upgrade_required', entitlement: ent };
  }

  return {
    getTenantEntitlement,
    assertCanMutateRoom,
    assertCanAcceptRequests,
    assertCanAddSongs,
    assertCanUploadSheet,
    assertCanCreateRoom,
    assertCanExportAnalytics,
  };
}
