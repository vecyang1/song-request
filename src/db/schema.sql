-- Song Request Multi-Tenant Platform v3.0 Schema
-- Runs on Node 22 built-in node:sqlite (DatabaseSync, WAL mode).
-- Better Auth owns: user, session, account, verification, rateLimit (migrated separately).

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

-- Permanent platform owner/superadmin entitlement & governance bypass
CREATE TABLE IF NOT EXISTS platform_owners (
  user_id TEXT PRIMARY KEY,
  role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'superadmin')),
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

-- Rental Plans (Prepaid Time Passes + Free Trial + Lifetime)
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  name_zh TEXT NOT NULL,
  name_en TEXT NOT NULL,
  name_ja TEXT NOT NULL,
  tier TEXT NOT NULL DEFAULT 'pro' CHECK (tier IN ('trial', 'pro', 'venue')),
  price_cny_cents INTEGER NOT NULL DEFAULT 0,
  price_usd_cents INTEGER NOT NULL DEFAULT 0,
  duration_days INTEGER NOT NULL DEFAULT 30,
  max_rooms INTEGER NOT NULL DEFAULT 1,
  max_songs INTEGER NOT NULL DEFAULT 50,
  max_sheets_mb INTEGER NOT NULL DEFAULT 30,
  max_waiting INTEGER NOT NULL DEFAULT 80,
  allow_custom_tip INTEGER NOT NULL DEFAULT 1,
  allow_analytics_export INTEGER NOT NULL DEFAULT 0,
  allow_csv_import INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- Tenants (Stage Rooms)
CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT,
  slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL DEFAULT '',
  stage_name TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  locale TEXT NOT NULL DEFAULT 'zh' CHECK (locale IN ('zh', 'en', 'ja')),
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  default_theme TEXT NOT NULL DEFAULT 'light' CHECK (default_theme IN ('light', 'dark', 'system')),
  accepting INTEGER NOT NULL DEFAULT 1,
  fair_queue INTEGER NOT NULL DEFAULT 1,
  max_per_user INTEGER NOT NULL DEFAULT 3,
  max_waiting INTEGER NOT NULL DEFAULT 80,
  tip_prompt TEXT NOT NULL DEFAULT '',
  tip_links_json TEXT NOT NULL DEFAULT '[]',
  has_tip_qr INTEGER NOT NULL DEFAULT 0,
  tip_qr_mime TEXT NOT NULL DEFAULT 'image/png',
  tip_qr_updated_at INTEGER,
  secret_salt TEXT NOT NULL,
  stage_key_hash TEXT NOT NULL DEFAULT '',
  stage_key_plain_enc TEXT NOT NULL DEFAULT '',
  plan_id TEXT NOT NULL DEFAULT 'trial' REFERENCES plans(id),
  rental_status TEXT NOT NULL DEFAULT 'trial' CHECK (rental_status IN ('trial', 'active', 'grace', 'expired', 'suspended')),
  suspend_reason TEXT NOT NULL DEFAULT '',
  trial_ends_at INTEGER,
  expires_at INTEGER,
  is_featured_root INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tenants_owner ON tenants (owner_user_id);
CREATE INDEX IF NOT EXISTS idx_tenants_status_exp ON tenants (rental_status, expires_at);

-- Tenant-Scoped Repertoire
CREATE TABLE IF NOT EXISTS songs (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  artist TEXT NOT NULL DEFAULT '',
  tag TEXT NOT NULL DEFAULT '',
  key_note TEXT NOT NULL DEFAULT '',
  bpm TEXT NOT NULL DEFAULT '',
  chord_progression TEXT NOT NULL DEFAULT '',
  lyrics TEXT NOT NULL DEFAULT '',
  external_tab_url TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS idx_songs_tenant_enabled ON songs (tenant_id, enabled, sort_order, created_at);

CREATE TABLE IF NOT EXISTS song_sheets (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  song_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  ext TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL DEFAULT '',
  uploaded_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, song_id) REFERENCES songs(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_sheets_tenant_song ON song_sheets (tenant_id, song_id);

-- Tenant-Scoped Live Queue
CREATE TABLE IF NOT EXISTS queue_items (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  song_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  artist TEXT NOT NULL DEFAULT '',
  key_note TEXT NOT NULL DEFAULT '',
  nickname TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'playing', 'done', 'skipped', 'cancelled')),
  pinned INTEGER NOT NULL DEFAULT 0,
  pin_order INTEGER NOT NULL DEFAULT 0,
  client_id TEXT NOT NULL DEFAULT '',
  owner_tag TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS idx_queue_tenant_status ON queue_items (tenant_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_queue_tenant_client ON queue_items (tenant_id, client_id, status);

-- Tenant-Scoped Custom Song Wishlist
CREATE TABLE IF NOT EXISTS wishlist_items (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  norm_key TEXT NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL DEFAULT '',
  votes INTEGER NOT NULL DEFAULT 1,
  voters_json TEXT NOT NULL DEFAULT '[]',
  notes_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'learning', 'learned', 'dismissed')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, norm_key)
);
CREATE INDEX IF NOT EXISTS idx_wishlist_tenant_sort ON wishlist_items (tenant_id, status, votes DESC, updated_at DESC);

-- Redeem / Activation Codes & Billing Ledger
CREATE TABLE IF NOT EXISTS redeem_codes (
  code_hash TEXT PRIMARY KEY,
  code_prefix TEXT NOT NULL,
  plan_id TEXT NOT NULL REFERENCES plans(id),
  duration_days INTEGER NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  expires_at INTEGER,
  revoked_at INTEGER,
  created_by_user_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS redeem_redemptions (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL REFERENCES redeem_codes(code_hash),
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  previous_expires_at INTEGER,
  new_expires_at INTEGER,
  redeemed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_redemptions_tenant ON redeem_redemptions (tenant_id, redeemed_at DESC);

CREATE TABLE IF NOT EXISTS billing_orders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('stripe', 'redeem', 'manual')),
  payment_channel TEXT NOT NULL DEFAULT '',
  external_id TEXT UNIQUE,
  plan_id TEXT NOT NULL REFERENCES plans(id),
  amount_cents INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'CNY',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'refunded', 'failed')),
  period_start INTEGER,
  period_end INTEGER,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_tenant ON billing_orders (tenant_id, created_at DESC);

-- First-Party Zero-PII Analytics (Aligned with Measurement Architecture v1)
-- tenant_id = '__platform__' for marketing/pricing/checkout macro events
CREATE TABLE IF NOT EXISTS analytics_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  event_id TEXT NOT NULL UNIQUE,
  event_name TEXT NOT NULL,
  visitor_hash TEXT NOT NULL,
  entry_source TEXT NOT NULL DEFAULT 'direct',
  device_class TEXT NOT NULL DEFAULT 'other',
  ui_locale TEXT NOT NULL DEFAULT 'zh',
  country_code TEXT NOT NULL DEFAULT 'ZZ',
  song_id TEXT,
  props_json TEXT NOT NULL DEFAULT '{}',
  ga_forwarded INTEGER NOT NULL DEFAULT 0,
  occurred_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ae_tenant_time ON analytics_events (tenant_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_ae_tenant_event_time ON analytics_events (tenant_id, event_name, occurred_at);

CREATE TABLE IF NOT EXISTS analytics_hourly_rollups (
  tenant_id TEXT NOT NULL,
  hour_utc TEXT NOT NULL,
  event_name TEXT NOT NULL,
  entry_source TEXT NOT NULL,
  device_class TEXT NOT NULL,
  ui_locale TEXT NOT NULL,
  event_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, hour_utc, event_name, entry_source, device_class, ui_locale)
);
CREATE INDEX IF NOT EXISTS idx_ahr_tenant_hour ON analytics_hourly_rollups (tenant_id, hour_utc);

CREATE TABLE IF NOT EXISTS analytics_song_daily (
  tenant_id TEXT NOT NULL,
  day_utc TEXT NOT NULL,
  song_id TEXT NOT NULL,
  title_snapshot TEXT NOT NULL,
  requests_count INTEGER NOT NULL DEFAULT 0,
  played_count INTEGER NOT NULL DEFAULT 0,
  cancelled_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, day_utc, song_id)
);
CREATE INDEX IF NOT EXISTS idx_asd_tenant_day ON analytics_song_daily (tenant_id, day_utc);

-- Platform Governance & Billing Audit Log
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id TEXT,
  tenant_id TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_logs (created_at DESC);
