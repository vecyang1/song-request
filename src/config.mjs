import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const ROOT_DIR = path.resolve(__dirname, '..');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
export const SEED_SONGS_FILE = path.join(ROOT_DIR, 'data', 'songs.json');
export const SAMPLE_SONGS_FILE = path.join(ROOT_DIR, 'data', 'songs.sample.json');
export const TEMPLATES_DIR = path.join(ROOT_DIR, 'data', 'templates');

export const PKG_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')).version || '3.0.0';
  } catch {
    return '3.0.0';
  }
})();

export const RESERVED_SLUGS = Object.freeze(new Set([
  'admin',
  'analytics',
  'api',
  'app',
  'assets',
  'auth',
  'billing',
  'checkout',
  'dashboard',
  'demo',
  'docs',
  'favicon',
  'health',
  'help',
  'host',
  'insights',
  'login',
  'logout',
  'new',
  'platform',
  'pricing',
  'privacy',
  'public',
  'r',
  'register',
  'robots',
  'room',
  'rooms',
  's',
  'settings',
  'signin',
  'signup',
  'sitemap',
  'stage',
  'start',
  'static',
  'status',
  'studio',
  'support',
  'terms',
  'tip',
  'vendor',
  'webhooks',
  'www',
]));

export const PLAN_KEYS = Object.freeze(['trial', 'pass_30d', 'pass_90d', 'pass_365d', 'lifetime']);
export const RENTAL_STATUSES = Object.freeze(['trial', 'active', 'grace', 'expired', 'suspended']);
export const QUEUE_STATUSES = Object.freeze(['waiting', 'playing', 'done', 'skipped', 'cancelled']);
export const WISH_STATUSES = Object.freeze(['pending', 'learning', 'learned', 'dismissed']);
export const SUPPORTED_LOCALES = Object.freeze(['zh', 'en', 'ja']);
export const SUPPORTED_THEMES = Object.freeze(['light', 'dark', 'system']);

export const DEFAULT_PLANS = Object.freeze([
  {
    id: 'trial',
    name_zh: '免费试用',
    name_en: 'Free Trial',
    name_ja: '無料トライアル',
    tier: 'trial',
    price_cny_cents: 0,
    price_usd_cents: 0,
    duration_days: 14,
    max_rooms: 1,
    max_songs: 50,
    max_sheets_mb: 30,
    max_waiting: 80,
    allow_custom_tip: 1,
    allow_analytics_export: 0,
    allow_csv_import: 1,
    active: 1,
    sort_order: 1,
  },
  {
    id: 'pass_30d',
    name_zh: '30天月卡',
    name_en: '30-Day Pass',
    name_ja: '30日パス',
    tier: 'pro',
    price_cny_cents: 2900,
    price_usd_cents: 500,
    duration_days: 30,
    max_rooms: 2,
    max_songs: 300,
    max_sheets_mb: 150,
    max_waiting: 120,
    allow_custom_tip: 1,
    allow_analytics_export: 1,
    allow_csv_import: 1,
    active: 1,
    sort_order: 2,
  },
  {
    id: 'pass_90d',
    name_zh: '90天季卡',
    name_en: '90-Day Season Pass',
    name_ja: '90日シーズンパス',
    tier: 'pro',
    price_cny_cents: 7900,
    price_usd_cents: 1300,
    duration_days: 90,
    max_rooms: 3,
    max_songs: 500,
    max_sheets_mb: 300,
    max_waiting: 160,
    allow_custom_tip: 1,
    allow_analytics_export: 1,
    allow_csv_import: 1,
    active: 1,
    sort_order: 3,
  },
  {
    id: 'pass_365d',
    name_zh: '365天年卡',
    name_en: '365-Day Annual Pass',
    name_ja: '365日年間パス',
    tier: 'pro',
    price_cny_cents: 19900,
    price_usd_cents: 3900,
    duration_days: 365,
    max_rooms: 5,
    max_songs: 1000,
    max_sheets_mb: 512,
    max_waiting: 200,
    allow_custom_tip: 1,
    allow_analytics_export: 1,
    allow_csv_import: 1,
    active: 1,
    sort_order: 4,
  },
  {
    id: 'lifetime',
    name_zh: '永久专业版',
    name_en: 'Lifetime Pro',
    name_ja: '永久プロ版',
    tier: 'venue',
    price_cny_cents: 0,
    price_usd_cents: 0,
    duration_days: 0,
    max_rooms: 10,
    max_songs: 2000,
    max_sheets_mb: 2048,
    max_waiting: 300,
    allow_custom_tip: 1,
    allow_analytics_export: 1,
    allow_csv_import: 1,
    active: 0,
    sort_order: 5,
  },
]);

export const STARTER_TEMPLATES = Object.freeze([
  {
    id: 'cn-folk-pop',
    file: 'cn-folk-pop.json',
    name_zh: '华语民谣流行（10首）',
    name_en: 'Mandarin Folk & Pop (10)',
    name_ja: '中国語フォーク・ポップ（10曲）',
  },
  {
    id: 'en-acoustic',
    file: 'en-acoustic.json',
    name_zh: '欧美原声弹唱（10首）',
    name_en: 'English Acoustic (10)',
    name_ja: '洋楽アコースティック（10曲）',
  },
  {
    id: 'jp-acoustic',
    file: 'jp-acoustic.json',
    name_zh: '日语弹唱精选（8首）',
    name_en: 'Japanese Acoustic (8)',
    name_ja: '邦楽弾き語り（8曲）',
  },
  {
    id: 'empty',
    file: null,
    name_zh: '空白歌单（自行导入）',
    name_en: 'Empty Setlist',
    name_ja: '空のセットリスト',
  },
]);

export const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.bcmap': 'application/octet-stream',
  '.csv': 'text/csv; charset=utf-8',
});

export const VERSIONED_ASSETS = Object.freeze(new Set([
  '/tokens.css',
  '/style.css',
  '/landing.css',
  '/portal.css',
  '/analytics.css',
  '/theme.js',
  '/room-context.js',
  '/i18n.js',
  '/i18n-portal.js',
  '/i18n-analytics.js',
  '/i18n-platform.js',
  '/chordpro.js',
  '/analytics-client.js',
  '/app.js',
  '/host.js',
  '/host-analytics.js',
  '/start.js',
  '/auth.js',
  '/portal.js',
  '/platform.js',
  '/privacy.js',
]));

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function parseBool(val, fallback) {
  if (typeof val === 'boolean') return val;
  if (val === undefined || val === null || val === '') return fallback;
  const s = String(val).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return fallback;
}

function cleanEnv(val, max = 256) {
  if (typeof val !== 'string') return '';
  return val.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

function normalizeDefaultSlug(raw) {
  const s = cleanEnv(raw, 32).toLowerCase().replace(/[^a-z0-9-]/g, '');
  return s && /^[a-z0-9][a-z0-9-]{1,31}$/.test(s) ? s : 'default';
}

export function loadConfig(env = process.env) {
  const dataDir = env.DATA_DIR ? path.resolve(env.DATA_DIR) : path.join(ROOT_DIR, 'data');
  const dbPath = env.DB_PATH ? path.resolve(env.DB_PATH) : path.join(dataDir, 'song-request.db');
  const port = clampInt(env.PORT, 1, 65535, 3000);
  const bind = cleanEnv(env.BIND, 64) || '0.0.0.0';
  const publicUrl = cleanEnv(env.PUBLIC_URL, 256).replace(/\/+$/, '');
  const rootModeRaw = cleanEnv(env.ROOT_MODE, 32).toLowerCase();
  const rootMode = rootModeRaw === 'landing' ? 'landing' : 'default_tenant';
  const defaultTenantSlug = normalizeDefaultSlug(env.DEFAULT_TENANT_SLUG || 'default');
  const defaultTenantId = 't_default';

  const nodeEnv = cleanEnv(env.NODE_ENV, 32).toLowerCase() || 'development';
  const isProd = nodeEnv === 'production';

  const hostKey = cleanEnv(env.HOST_KEY, 128);
  const platformAdminKey = cleanEnv(env.PLATFORM_ADMIN_KEY, 128);
  const sessionSecretRaw = cleanEnv(env.SESSION_SECRET || env.BETTER_AUTH_SECRET, 256);
  const sessionSecret = sessionSecretRaw || crypto.createHash('sha256')
    .update(`song-request-ephemeral:${dataDir}:${hostKey || 'dev'}`)
    .digest('hex');

  const analyticsUidSecret = cleanEnv(env.ANALYTICS_UID_SECRET, 256) ||
    crypto.createHmac('sha256', sessionSecret).update('analytics-uid-v1').digest('hex');

  const adminEmails = new Set(
    cleanEnv(env.ADMIN_EMAILS, 1024)
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );

  const rawStripeMethods = cleanEnv(env.STRIPE_PAYMENT_METHODS, 128).toLowerCase();
  const stripePaymentMethodsAuto = !rawStripeMethods || rawStripeMethods === 'auto' || rawStripeMethods === 'dynamic';
  const stripePaymentMethods = stripePaymentMethodsAuto
    ? []
    : rawStripeMethods
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
  const stripeCheckoutUiMode = cleanEnv(env.STRIPE_CHECKOUT_UI_MODE, 32).toLowerCase() === 'hosted'
    ? 'hosted'
    : 'embedded';
  const stripeApiVersion = cleanEnv(env.STRIPE_API_VERSION, 48) || '2026-04-22.dahlia';
  const stripeSecretKey = cleanEnv(env.STRIPE_SECRET_KEY, 256);
  const stripePublishableKey = cleanEnv(env.STRIPE_PUBLISHABLE_KEY, 256);

  return {
    rootDir: ROOT_DIR,
    publicDir: PUBLIC_DIR,
    dataDir,
    dbPath,
    tenantsDir: path.join(dataDir, 'tenants'),
    backupsDir: path.join(dataDir, 'backups'),
    seedSongsFile: SEED_SONGS_FILE,
    sampleSongsFile: SAMPLE_SONGS_FILE,
    templatesDir: TEMPLATES_DIR,
    version: PKG_VERSION,
    nodeEnv,
    isProd,
    port,
    bind,
    publicUrl,
    rootMode,
    defaultTenantSlug,
    defaultTenantId,
    hostKey,
    platformAdminKey,
    sessionSecret,
    analyticsUidSecret,
    adminEmails,
    allowPublicSignup: parseBool(env.ALLOW_PUBLIC_SIGNUP, true),
    authTrustedOrigins: cleanEnv(env.AUTH_TRUSTED_ORIGINS, 1024),
    defaultMaxPerUser: clampInt(env.MAX_PER_USER ?? env.MAX_PENDING, 1, 10, 3),
    defaultMaxWaiting: clampInt(env.MAX_WAITING, 5, 500, 80),
    trialDays: clampInt(env.TRIAL_DAYS, 1, 365, 14),
    graceDays: clampInt(env.GRACE_DAYS, 0, 30, 3),
    limits: {
      bodyBytes: 512 * 1024,
      importBytes: 2 * 1024 * 1024,
      tipMaxBytes: 2 * 1024 * 1024,
      tipJsonBytes: Math.ceil(2 * 1024 * 1024 * 1.45) + 4096,
      sheetMaxBytes: 15 * 1024 * 1024,
      analyticsEventBytes: 4 * 1024,
      sessionTtlSec: 30 * 24 * 60 * 60,
      platformSessionTtlSec: 12 * 60 * 60,
    },
    cookies: {
      legacySession: 'sr_session',
      platformSession: 'sr_platform_session',
      visitorId: 'sr_vid',
      attribution: 'sr_attr',
    },
    mail: {
      mode: cleanEnv(env.MAIL_MODE, 32).toLowerCase() || (isProd ? 'jmap' : 'test'),
      from: cleanEnv(env.MAIL_FROM, 128),
      fromName: cleanEnv(env.MAIL_FROM_NAME, 64) || 'Song Request',
      jmapSessionUrl: cleanEnv(env.JMAP_SESSION_URL, 256),
      jmapUsername: cleanEnv(env.JMAP_USERNAME, 128),
      jmapPassword: cleanEnv(env.JMAP_PASSWORD, 256),
      notifyWebhookUrl: cleanEnv(env.NOTIFY_WEBHOOK_URL, 256),
      notifyWebhookSecret: cleanEnv(env.NOTIFY_WEBHOOK_SECRET, 256),
    },
    stripe: {
      secretKey: stripeSecretKey,
      publishableKey: stripePublishableKey,
      webhookSecret: cleanEnv(env.STRIPE_WEBHOOK_SECRET, 256),
      paymentMethods: stripePaymentMethods,
      paymentMethodsMode: stripePaymentMethodsAuto ? 'auto' : 'explicit',
      checkoutUiMode: stripeCheckoutUiMode,
      apiVersion: stripeApiVersion,
      currency: (cleanEnv(env.STRIPE_CURRENCY, 8) || 'usd').toLowerCase(),
      enabled: Boolean(
        stripeSecretKey &&
        (stripeCheckoutUiMode === 'hosted' || stripePublishableKey)
      ),
    },
    turnstile: {
      siteKey: cleanEnv(env.TURNSTILE_SITE_KEY, 128),
      secretKey: cleanEnv(env.TURNSTILE_SECRET_KEY, 128),
      enabled: Boolean(cleanEnv(env.TURNSTILE_SITE_KEY, 128) && cleanEnv(env.TURNSTILE_SECRET_KEY, 128)),
    },
    analytics: {
      enabled: parseBool(env.ANALYTICS_ENABLED, true),
      gtmId: cleanEnv(env.GTM_CONTAINER_ID, 32),
      clarityId: cleanEnv(env.CLARITY_PROJECT_ID, 32),
      clarityCnFallback: parseBool(env.CLARITY_CN_FALLBACK, false),
      ga4MeasurementId: cleanEnv(env.GA4_MEASUREMENT_ID, 32),
      ga4ApiSecret: cleanEnv(env.GA4_API_SECRET, 128),
    },
    observability: {
      sentryDsn: cleanEnv(env.SENTRY_DSN, 256),
      hyperdxEndpoint: cleanEnv(env.HYPERDX_OTLP_ENDPOINT, 256),
      hyperdxApiKey: cleanEnv(env.HYPERDX_API_KEY, 256),
    },
    startedAt: Date.now(),
  };
}

export function loadStarterTemplateSongs(templateId) {
  const meta = STARTER_TEMPLATES.find((t) => t.id === templateId);
  if (!meta || !meta.file) return [];
  const filePath = path.join(TEMPLATES_DIR, meta.file);
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
