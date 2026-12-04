#!/usr/bin/env node
import http from 'node:http';
import { loadConfig } from './src/config.mjs';
import { openDatabase, checkpointWal } from './src/db/index.mjs';
import { migrateOrSeedDatabase } from './src/db/migrate-legacy.mjs';
import { createTenantsRepo } from './src/db/repos/tenants.mjs';
import { createRepertoireRepo } from './src/db/repos/repertoire.mjs';
import { createQueueRepo } from './src/db/repos/queue.mjs';
import { createBillingRepo } from './src/db/repos/billing.mjs';
import { createAnalyticsRepo } from './src/db/repos/analytics.mjs';
import { createStorageService } from './src/services/storage.mjs';
import { createQuotaService } from './src/services/quota.mjs';
import { createMailerService } from './src/services/mailer.mjs';
import { createTelemetryService } from './src/services/telemetry.mjs';
import { createAuthService } from './src/services/auth.mjs';
import { createAnalyticsServer } from './src/services/analytics-server.mjs';
import { createBillingService } from './src/services/billing.mjs';
import { createSseHub } from './src/http/sse.mjs';
import { audienceOrigin, lanAddresses } from './src/http/utils.mjs';
import {
  buildSharedAudienceSnapshot,
  personalizeAudienceState,
  buildHostState,
} from './src/core/queue-engine.mjs';
import { ownerTagForTenant } from './src/routes/room-public.mjs';
import { createRouter } from './src/routes/router.mjs';

const STARTED_AT = Date.now();
const config = loadConfig(process.env);
const db = openDatabase(config.dbPath);

const storage = createStorageService(config);
const tenantsRepo = createTenantsRepo(db, config);
const repertoireRepo = createRepertoireRepo(db);
const queueRepo = createQueueRepo(db);
const billingRepo = createBillingRepo(db);
const analyticsRepo = createAnalyticsRepo(db);

const quota = createQuotaService({ tenantsRepo, repertoireRepo, billingRepo, config });
const mailer = createMailerService(config);
const telemetry = createTelemetryService(config);
const auth = createAuthService({ db, config, tenantsRepo, mailer, telemetry });

await auth.ensureAuthMigrated();

const boot = migrateOrSeedDatabase({
  db,
  config,
  tenantsRepo,
  repertoireRepo,
  storage,
});

const analyticsServer = createAnalyticsServer({
  config,
  analyticsRepo,
  tenantsRepo,
  db,
  authService: auth,
});

const billingService = createBillingService({
  config,
  billingRepo,
  tenantsRepo,
  quotaService: quota,
  mailer,
  telemetry,
});

let defaultAcceptingCache = boot.tenant ? Boolean(boot.tenant.accepting) : true;

const sse = createSseHub({
  buildSharedAudience: (tenantId) => {
    const tenant = tenantsRepo.getById(tenantId);
    if (!tenant) return null;
    const songs = repertoireRepo.listPublicSongs(tenant.id);
    const queue = queueRepo.listQueue(tenant.id);
    const rentalState = quota.getTenantEntitlement(tenant);
    return buildSharedAudienceSnapshot({
      tenant,
      songs,
      queue,
      ownerTagFn: (cid) => ownerTagForTenant(tenant, cid),
      rentalState,
    });
  },
  personalizeAudience: (snapshot, clientId, tenantId) => {
    const tenant = tenantsRepo.getById(tenantId);
    return personalizeAudienceState(snapshot, clientId, (cid) => ownerTagForTenant(tenant, cid));
  },
  buildHost: (tenantId, req) => {
    const tenant = tenantsRepo.getById(tenantId);
    if (!tenant) return null;
    const songs = repertoireRepo.listSongs(tenant.id, { includeLyrics: false });
    const queue = queueRepo.listQueue(tenant.id);
    const wishlist = repertoireRepo.listWishlist(tenant.id);
    const counts = sse.countsForTenant(tenant.id);
    const ent = quota.getTenantEntitlement(tenant);
    const origin = req ? audienceOrigin(req, config) : config.publicUrl;
    const useRoot = tenant.isFeaturedRoot && config.rootMode === 'default_tenant';
    const roomUrl = origin ? (useRoot ? origin : `${origin}/r/${encodeURIComponent(tenant.slug)}`) : '';
    return buildHostState({
      tenant,
      songs,
      queue,
      wishlist,
      ownerTagFn: (cid) => ownerTagForTenant(tenant, cid),
      counts,
      version: config.version,
      uptimeSec: Math.floor((Date.now() - STARTED_AT) / 1000),
      publicUrl: roomUrl,
      rentalState: ent,
      quotaUsage: ent?.usage || null,
    });
  },
  heartbeatMs: 25000,
});

const ctx = {
  config,
  db,
  repos: {
    tenants: tenantsRepo,
    repertoire: repertoireRepo,
    queue: queueRepo,
    billing: billingRepo,
    analytics: analyticsRepo,
  },
  services: {
    storage,
    quota,
    auth,
    mailer,
    billing: billingService,
    telemetry,
    analyticsServer,
  },
  sse,
  startedAt: STARTED_AT,
  getDefaultAccepting: () => defaultAcceptingCache,
  setDefaultAccepting: (val) => { defaultAcceptingCache = Boolean(val); },
};

const router = createRouter(ctx);
const server = http.createServer((req, res) => {
  void router(req, res);
});

sse.startHeartbeat();

// Daily unref'd maintenance: prune aged analytics & truncate WAL
const maintenanceTimer = setInterval(() => {
  try {
    analyticsRepo.pruneRetention({ rawDays: 90, hourlyDays: 180, songDailyDays: 730 });
    checkpointWal(db);
  } catch (err) {
    console.error('[maintenance] failed:', err?.message || err);
  }
}, 24 * 60 * 60 * 1000);
maintenanceTimer.unref();

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal} received, closing gracefully...`);
  clearInterval(maintenanceTimer);
  sse.closeAll();
  const forceExit = setTimeout(() => process.exit(0), 2500);
  forceExit.unref();
  try {
    await auth.flushPendingMail?.();
  } catch { /* ignore */ }
  server.close(() => {
    try {
      checkpointWal(db);
      db.close();
    } catch { /* ignore */ }
    process.exit(0);
  });
}

process.on('SIGINT', () => { void shutdown('SIGINT'); });
process.on('SIGTERM', () => { void shutdown('SIGTERM'); });

server.listen(config.port, config.bind, () => {
  const ips = lanAddresses();
  const hostBase = config.publicUrl || (ips[0] ? `http://${ips[0]}:${config.port}` : `http://localhost:${config.port}`);
  const rootTenant = boot.tenant || tenantsRepo.getFeaturedRoot();
  const songCounts = rootTenant ? repertoireRepo.countSongs(rootTenant.id) : { enabled: 0, total: 0 };
  const queueCount = rootTenant ? queueRepo.listQueue(rootTenant.id).length : 0;
  const wishCount = rootTenant ? repertoireRepo.listWishlist(rootTenant.id).length : 0;

  const lines = [
    '',
    `  song-request v${config.version} ready (multi-tenant · ${boot.mode})`,
    '',
    config.publicUrl
      ? `  Audience      ${config.publicUrl}`
      : `  Audience      http://localhost:${config.port}`,
    `  Platform      ${hostBase}/start · Workspace ${hostBase}/app`,
    '',
  ];
  if (config.hostKey) {
    lines.push(`  Host Console  ${hostBase}/host (HOST_KEY from env)`);
  } else {
    const k = boot.generatedHostKey || (rootTenant ? tenantsRepo.getPlainStageKey(rootTenant) : '');
    lines.push(`  Host Console  ${hostBase}/host?host=${k}`);
    lines.push(`  Host Key      ${k}`);
  }
  lines.push('');
  lines.push(
    `  Default Room  /${rootTenant?.slug || config.defaultTenantSlug} · Songs ${songCounts.enabled}/${songCounts.total} · Queue ${queueCount} · Wishes ${wishCount} · Accepting ${defaultAcceptingCache ? 'on' : 'off'} · Tip QR ${rootTenant?.hasTipQr ? 'set' : 'none'}`
  );
  lines.push('');
  console.log(lines.join('\n'));
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${config.port} is already in use. Retry with PORT=3001 node server.js`);
  } else {
    console.error('Server startup failed:', err.message);
  }
  process.exit(1);
});
