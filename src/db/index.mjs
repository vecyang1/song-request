import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_PLANS } from '../config.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_FILE = path.join(__dirname, 'schema.sql');
const CURRENT_SCHEMA_VERSION = 3;

export function toObj(row) {
  if (!row || typeof row !== 'object') return null;
  return { ...row };
}

export function toObjs(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map((r) => (r && typeof r === 'object' ? { ...r } : r));
}

export function withTx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback error if transaction was already closed
    }
    throw err;
  }
}

export function seedDefaultPlans(db) {
  const stmt = db.prepare(`
    INSERT INTO plans (
      id, name_zh, name_en, name_ja, tier,
      price_cny_cents, price_usd_cents, duration_days,
      max_rooms, max_songs, max_sheets_mb, max_waiting,
      allow_custom_tip, allow_analytics_export, allow_csv_import,
      active, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `);

  withTx(db, () => {
    for (const p of DEFAULT_PLANS) {
      stmt.run(
        p.id, p.name_zh, p.name_en, p.name_ja, p.tier,
        p.price_cny_cents, p.price_usd_cents, p.duration_days,
        p.max_rooms, p.max_songs, p.max_sheets_mb, p.max_waiting,
        p.allow_custom_tip, p.allow_analytics_export, p.allow_csv_import,
        p.active, p.sort_order
      );
    }
  });
}

export function openDatabase(dbPath) {
  const target = String(dbPath || ':memory:').trim();
  if (target !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
  }
  const db = new DatabaseSync(target);
  if (target !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA cache_size = -8000;');
  db.exec('PRAGMA mmap_size = 0;');

  const ddl = fs.readFileSync(SCHEMA_FILE, 'utf8');
  db.exec(ddl);

  const existingMig = toObj(
    db.prepare('SELECT version FROM schema_migrations WHERE version = ?').get(CURRENT_SCHEMA_VERSION)
  );
  if (!existingMig) {
    db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
      CURRENT_SCHEMA_VERSION,
      Date.now()
    );
  }

  seedDefaultPlans(db);
  return db;
}

export function checkDbHealth(db) {
  try {
    const row = toObj(db.prepare('SELECT 1 AS ok').get());
    return row?.ok === 1;
  } catch {
    return false;
  }
}

export function vacuumIntoBackup(db, destPath) {
  const resolved = path.resolve(destPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  if (fs.existsSync(resolved)) {
    fs.unlinkSync(resolved);
  }
  const escaped = resolved.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}'`);
  return resolved;
}

export function checkpointWal(db) {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    return true;
  } catch {
    return false;
  }
}
